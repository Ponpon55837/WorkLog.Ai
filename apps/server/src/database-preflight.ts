import { createHash } from "node:crypto";
import { accessSync, copyFileSync, constants as fsConstants, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defaultBackupDirectory, LATEST_SCHEMA_VERSION, preserveUnfinishedChange } from "@work-intelligence/storage";
import {
  normalizePathForCompare,
  readFileIdentity,
  sameFileIdentity,
  type FileIdentity,
} from "@work-intelligence/shared/file-identity";
import { readOnlyTableExists, readSchemaVersion, type ReadOnlySqliteDatabase } from "./database-inspection.js";

export interface DatabaseIdentity {
  realPath: string;
  fileId: { device: string; inode: string } | null;
  lineageId: string | null;
}

/**
 * `busy`: another connection held the file's lock past the read's bounded wait (a writer in exclusive locking mode, or
 * the last connection's closing checkpoint of a large WAL). Not known yet, so the caller retries; never a file problem.
 * `needs-recovery`: a hot rollback journal is beside the file (a write cut off in a rollback-journal file). A read may
 * not apply it, so nothing could be read and nothing was written; only `recover` applies it.
 */
export type DatabasePreflightStatus =
  "missing" | "offline" | "denied" | "unreadable" | "busy" | "needs-recovery" | "unsupported-schema" | "ok";

export type SchemaCompatibility = "empty" | "current" | "older-needs-migration" | "newer-unsupported";

export interface SidecarFileState {
  exists: boolean;
  size: number;
}

export interface SidecarState {
  wal: SidecarFileState;
  shm: SidecarFileState;
}

export interface DatabasePreflightResult {
  status: DatabasePreflightStatus;
  identity?: DatabaseIdentity;
  schemaVersion?: number;
  compatibility?: SchemaCompatibility;
  projectCount?: number;
  projectNames?: string[];
  /** A read-only open is not guaranteed to be 0-write, so the difference is evidence. */
  sidecars?: { before: SidecarState; after: SidecarState };
  detail?: string;
}

export interface PreflightOptions {
  supportedSchemaVersion?: number;
  quickCheck?: boolean;
  /** Read while holding the write lock, waiting for it without a limit (`waitForWriteLock`). */
  settled?: boolean;
  /** How long one attempt at the write lock waits before the event loop runs again (tests shorten it). */
  lockAttemptMs?: number;
  /** How long the plain read waits for another connection's lock before it answers `busy` (tests shorten it). */
  busyTimeoutMs?: number;
  /**
   * Only for the configured database the App is about to open for writing (#677 round 3): a hot journal beside it is
   * applied once the file and the journal are kept unchanged in `backupDirectory` (`applyHotJournal`). Without it the
   * preflight writes nothing and answers `needs-recovery`.
   */
  recover?: { backupDirectory?: string };
}

export interface VerifiedDatabaseConfig {
  path: string;
  identity: DatabaseIdentity;
  backupDirectory?: string;
}

export type RevalidationFailureReason =
  "missing" | "offline" | "denied" | "unreadable" | "busy" | "path-replaced" | "file-replaced" | "lineage-changed";

export type RevalidationResult =
  { ok: true; identity: DatabaseIdentity } | { ok: false; reason: RevalidationFailureReason; detail: string };

// SQLite primary result codes (sqlite3.h) used to classify node:sqlite errors without matching on message text alone.
const SQLITE_PERM = 3;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_READONLY = 8;
const SQLITE_CORRUPT = 11;
const SQLITE_CANTOPEN = 14;
const SQLITE_NOTADB = 26;
/**
 * Extended code: a read-only connection found a hot rollback journal (left by a writer that stopped mid-transaction in
 * a rollback-journal file, such as a restored backup) and may not roll it back. Not a permission problem.
 */
const SQLITE_READONLY_ROLLBACK = 776;

function sidecarState(path: string): SidecarFileState {
  try {
    return { exists: true, size: statSync(path).size };
  } catch {
    return { exists: false, size: 0 };
  }
}

function readSidecars(databasePath: string): SidecarState {
  return { wal: sidecarState(`${databasePath}-wal`), shm: sidecarState(`${databasePath}-shm`) };
}

/**
 * How long a read waits for another connection's lock, as the store's connections do (`busy_timeout` 5000). The last
 * connection to close takes the file's exclusive lock while it checkpoints the WAL; without a wait, a read in that
 * window failed at once with SQLITE_BUSY (B32 round 4, graph red team M1).
 */
const READ_BUSY_TIMEOUT_MS = 5_000;

/** Opens the file read-only. Never `immutable`: that would ignore a live WAL and show stale, possibly torn, data. */
function openReadOnly(path: string, busyTimeoutMs = READ_BUSY_TIMEOUT_MS): ReadOnlySqliteDatabase {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    database.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`);
  } catch (error) {
    database.close();
    throw error;
  }
  return database as unknown as ReadOnlySqliteDatabase;
}

/** True when the OS refuses read access to the file; SQLite's CANTOPEN message ("unable to open database file") omits why. */
function readAccessDenied(path: string): boolean {
  try {
    accessSync(path, fsConstants.R_OK);
    return false;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return code === "EACCES" || code === "EPERM";
  }
}

function sqliteErrorStatus(error: unknown, path: string): "denied" | "unreadable" | "busy" {
  const { errcode, code, message } = (error ?? {}) as { errcode?: unknown; code?: unknown; message?: unknown };
  const primary = typeof errcode === "number" ? errcode & 0xff : undefined;
  const text = typeof message === "string" ? message : "";
  if (primary === SQLITE_BUSY || primary === SQLITE_LOCKED) return "busy";
  if (code === "EACCES" || code === "EPERM") return "denied";
  if (primary === SQLITE_PERM || primary === SQLITE_READONLY) return "denied";
  if (primary === SQLITE_NOTADB || primary === SQLITE_CORRUPT) return "unreadable";
  if (/permission|access is denied/i.test(text)) return "denied";
  if (primary === SQLITE_CANTOPEN) return readAccessDenied(path) ? "denied" : "unreadable";
  return "unreadable";
}

function isHotJournal(error: unknown): boolean {
  return (error as { errcode?: unknown } | null)?.errcode === SQLITE_READONLY_ROLLBACK;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The oldest `schema_migrations` row is written once at creation and survives copies, so it names the lineage, not the file.
export function readLineageId(database: ReadOnlySqliteDatabase): string | null {
  if (!readOnlyTableExists(database, "schema_migrations")) return null;
  const row = database
    .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC LIMIT 1")
    .get() as { version: number | bigint; name: string; applied_at: string } | undefined;
  if (!row) return null;
  return createHash("sha256").update(`${row.version}|${row.name}|${row.applied_at}`).digest("hex");
}

export const PREVIEW_PROJECT_NAMES = 5;
export const PREVIEW_PROJECT_NAME_LENGTH = 120;

function readProjectNames(database: ReadOnlySqliteDatabase): string[] | undefined {
  if (!readOnlyTableExists(database, "projects")) return undefined;
  let rows: { name: unknown }[];
  try {
    rows = database
      // The limit is a constant integer; the read-only wrapper binds no parameters.
      .prepare(`SELECT name FROM projects ORDER BY updated_at DESC, name ASC LIMIT ${PREVIEW_PROJECT_NAMES}`)
      .all() as { name: unknown }[];
  } catch {
    return undefined;
  }
  return rows
    .map((row) => (typeof row.name === "string" ? row.name.slice(0, PREVIEW_PROJECT_NAME_LENGTH) : ""))
    .filter((name) => name.length > 0);
}

function readProjectCount(database: ReadOnlySqliteDatabase): number | undefined {
  if (!readOnlyTableExists(database, "projects")) return undefined;
  const row = database.prepare("SELECT COUNT(*) AS total FROM projects").get() as { total: number | bigint };
  return Number(row.total);
}

const LEGACY_CORE_TABLES = ["projects", "sessions"];

function readUserTables(database: ReadOnlySqliteDatabase): Set<string> {
  const rows = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  return new Set(rows.map((row) => row.name));
}

function classifyUntracked(database: ReadOnlySqliteDatabase): "empty" | "legacy" | "foreign" {
  const tables = readUserTables(database);
  if (tables.size === 0) return "empty";
  return LEGACY_CORE_TABLES.every((name) => tables.has(name)) ? "legacy" : "foreign";
}

function compatibilityOf(schemaVersion: number, supported: number): SchemaCompatibility {
  if (schemaVersion > supported) return "newer-unsupported";
  return schemaVersion === supported ? "current" : "older-needs-migration";
}

function quickCheckPasses(database: ReadOnlySqliteDatabase): boolean {
  const rows = database.prepare("PRAGMA quick_check").all() as { quick_check?: unknown }[];
  return rows.length === 1 && rows[0]?.quick_check === "ok";
}

/** Fixed details of `needs-recovery`: what became of the journal. They name no path. */
export const RECOVERY_DETAILS = {
  found: "a rollback journal of an unfinished change is beside the file; nothing was written",
  notKept: "the file and its journal could not be copied to the backups folder, so the journal was not applied",
  notApplied: "the file and its journal were kept in the backups folder, but the journal could not be applied",
  setAside:
    "the journal did not fit the file, so the file was put back as it was and the journal is kept only in the backups folder",
  notPutBack:
    "the journal did not fit the file, and the file could not be put back; both are kept in the backups folder",
} as const;

function preflightSync(
  path: string,
  supportedSchemaVersion: number,
  quickCheck: boolean,
  busyTimeoutMs: number | undefined,
): DatabasePreflightResult {
  const located = readFileIdentity(path);
  if (!located.ok) {
    return { status: located.kind, detail: `${located.code}: ${located.message}` };
  }
  const { realPath, fileId } = located.identity;
  const before = readSidecars(realPath);
  const finish = (result: DatabasePreflightResult): DatabasePreflightResult => ({
    ...result,
    sidecars: { before, after: readSidecars(realPath) },
  });

  let database: ReadOnlySqliteDatabase | undefined;
  try {
    database = openReadOnly(realPath, busyTimeoutMs);
    const schemaVersion = readSchemaVersion(database);
    const lineageId = readLineageId(database);
    const identity: DatabaseIdentity = { realPath, fileId, lineageId };
    if (schemaVersion === null) {
      return finish({ status: "unreadable", identity, detail: "schema_migrations holds an invalid version" });
    }
    if (lineageId === null && !readOnlyTableExists(database, "schema_migrations")) {
      const kind = classifyUntracked(database);
      if (kind === "foreign") {
        return finish({
          status: "unsupported-schema",
          identity,
          schemaVersion,
          detail: "not-work-intelligence",
        });
      }
      if (kind === "empty") {
        return finish({ status: "ok", identity, schemaVersion, compatibility: "empty" });
      }
    }
    const compatibility = compatibilityOf(schemaVersion, supportedSchemaVersion);
    if (quickCheck && compatibility !== "newer-unsupported" && !quickCheckPasses(database)) {
      return finish({ status: "unreadable", identity, schemaVersion, compatibility, detail: "quick_check failed" });
    }
    const projectCount = readProjectCount(database);
    const projectNames = readProjectNames(database);
    return finish({
      status: compatibility === "newer-unsupported" ? "unsupported-schema" : "ok",
      identity,
      schemaVersion,
      compatibility,
      ...(projectCount === undefined ? {} : { projectCount }),
      ...(projectNames === undefined ? {} : { projectNames }),
      ...(compatibility === "newer-unsupported"
        ? { detail: `schema version ${schemaVersion} is newer than the supported ${supportedSchemaVersion}` }
        : {}),
    });
  } catch (error) {
    if (isHotJournal(error)) {
      return finish({
        status: "needs-recovery",
        identity: { realPath, fileId, lineageId: null },
        detail: RECOVERY_DETAILS.found,
      });
    }
    return finish({
      status: sqliteErrorStatus(error, realPath),
      identity: { realPath, fileId, lineageId: null },
      detail: describeError(error),
    });
  } finally {
    try {
      database?.close();
    } catch {
      // Closing a handle that failed to open cleanly must not mask the probe result.
    }
  }
}

const LOCK_ATTEMPT_MS = 200;

function isBusy(error: unknown): boolean {
  const errcode = (error as { errcode?: unknown } | null)?.errcode;
  return typeof errcode === "number" && ((errcode & 0xff) === SQLITE_BUSY || (errcode & 0xff) === SQLITE_LOCKED);
}

/** A writable connection that waits `busyTimeoutMs` for another connection's lock. */
function openWriter(path: string, busyTimeoutMs: number): DatabaseSync {
  const writer = new DatabaseSync(path);
  try {
    writer.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`);
  } catch (error) {
    writer.close();
    throw error;
  }
  return writer;
}

/**
 * Takes the database's write lock and holds it until `release`, writing nothing. A busy file means another writer is
 * still at work: in its transaction (an upgrade left running by an App that died, an MCP write) or checkpointing the
 * WAL under the file's exclusive lock as it closes. That is "not known yet", never "broken", so every step, opening the
 * read-only anchor as much as taking the lock, waits without a limit. Each attempt waits `attemptMs` and then lets the
 * event loop run, so the parent's stop or a disconnect ends the wait. The read-only anchor is opened first and closed
 * last, so the writable connection is never the last to close and never checkpoints the file on its way out.
 * `undefined` when the file cannot be opened for writing (read-only, denied) or the anchor cannot read it (a hot
 * journal, which only `recover` applies): then no writer of this user can be in a transaction on it either, and the
 * plain read stands.
 */
async function waitForWriteLock(path: string, attemptMs: number): Promise<{ release(): void } | undefined> {
  let anchor: ReadOnlySqliteDatabase | undefined;
  let writer: DatabaseSync | undefined;
  const close = () => {
    for (const database of [writer, anchor]) {
      try {
        database?.close();
      } catch {
        // Nothing was written; a close failure changes no answer.
      }
    }
  };
  const pause = () => new Promise<void>((resolve) => setTimeout(resolve, Math.max(1, Math.trunc(attemptMs))));
  for (;;) {
    try {
      anchor ??= openReadOnly(path, attemptMs);
      anchor.prepare("SELECT count(*) AS n FROM sqlite_master").get();
      break;
    } catch (error) {
      if (!isBusy(error)) {
        close();
        return undefined;
      }
      await pause();
    }
  }
  try {
    writer = openWriter(path, attemptMs);
  } catch {
    close();
    return undefined;
  }
  for (;;) {
    try {
      writer.exec("BEGIN IMMEDIATE");
      break;
    } catch (error) {
      if (!isBusy(error)) {
        close();
        return undefined;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  const held = writer;
  return {
    release: () => {
      try {
        held.exec("ROLLBACK");
      } finally {
        close();
      }
    },
  };
}

function quickCheckOk(path: string, busyTimeoutMs: number): boolean {
  let database: ReadOnlySqliteDatabase | undefined;
  try {
    database = openReadOnly(path, busyTimeoutMs);
    return quickCheckPasses(database);
  } catch {
    return false;
  } finally {
    try {
      database?.close();
    } catch {
      // The check already answered.
    }
  }
}

/**
 * Applies a hot journal, which only a writable connection may do (#677). SQLite cannot tell whether the journal belongs
 * to the file beside it, so the file and the journal are first copied unchanged into the backups folder; when that fails
 * nothing is applied. Taking the write lock (`BEGIN IMMEDIATE`, then `ROLLBACK`, writing nothing of its own) makes SQLite
 * restore the pages the cut-off transaction changed and delete the journal. A file that then fails its check had
 * another file's journal applied: the kept copy is put back, and the journal stays only in the backups folder. Returns
 * the `needs-recovery` detail when the journal was not applied cleanly, `undefined` when the file is recovered.
 */
function applyHotJournal(path: string, backupDirectory: string, busyTimeoutMs: number): string | undefined {
  let kept: string;
  try {
    kept = preserveUnfinishedChange(path, backupDirectory);
  } catch {
    return RECOVERY_DETAILS.notKept;
  }
  let writer: DatabaseSync | undefined;
  try {
    writer = openWriter(path, busyTimeoutMs);
    writer.exec("BEGIN IMMEDIATE");
    writer.exec("ROLLBACK");
  } catch {
    return RECOVERY_DETAILS.notApplied;
  } finally {
    try {
      writer?.close();
    } catch {
      // Nothing of this connection's own was written.
    }
  }
  if (quickCheckOk(path, busyTimeoutMs)) return undefined;
  // Put back whole or not at all: the copy is renamed over the file, so a stop halfway never leaves half of each.
  const staging = `${path}.recovering`;
  try {
    copyFileSync(join(kept, basename(path)), staging);
    renameSync(staging, path);
  } catch {
    try {
      rmSync(staging, { force: true });
    } catch {
      // A leftover copy beside the file is never opened as the database.
    }
    return RECOVERY_DETAILS.notPutBack;
  }
  return RECOVERY_DETAILS.setAside;
}

/**
 * Synchronous SQLite and file work behind an async signature: the desktop host must run it off any UI thread. A read
 * writes nothing: a hot journal beside the file (an upgrade or other write cut off in a rollback-journal file) is
 * reported as `needs-recovery`, and only a preflight with `recover` applies it (`applyHotJournal`) and reads again.
 */
export async function preflightDatabase(
  path: string,
  options: PreflightOptions = {},
): Promise<DatabasePreflightResult> {
  const read = () =>
    preflightSync(
      path,
      options.supportedSchemaVersion ?? LATEST_SCHEMA_VERSION,
      options.quickCheck === true,
      options.busyTimeoutMs,
    );
  const located = readFileIdentity(path);
  if (!located.ok) return read();
  const { realPath } = located.identity;
  const readOnce = async () => {
    if (!options.settled) return read();
    const lock = await waitForWriteLock(realPath, options.lockAttemptMs ?? LOCK_ATTEMPT_MS);
    try {
      return read();
    } finally {
      lock?.release();
    }
  };
  const first = await readOnce();
  if (first.status !== "needs-recovery" || !options.recover) return first;
  const failed = applyHotJournal(
    realPath,
    options.recover.backupDirectory ?? defaultBackupDirectory(path),
    options.busyTimeoutMs ?? READ_BUSY_TIMEOUT_MS,
  );
  return failed ? { ...first, detail: failed } : readOnce();
}

function sameKnownFile(expected: DatabaseIdentity, actual: FileIdentity): boolean {
  return sameFileIdentity({ realPath: expected.realPath, fileId: expected.fileId }, actual);
}

/** Lineage rule: both known must match; a null expectation may only gain a lineage in the very same file (first migration). */
function lineageStillValid(expected: string | null, actual: string | null, sameFile: boolean): boolean {
  if (expected === null) return actual === null || sameFile;
  return actual === expected;
}

/**
 * TOCTOU guard: re-reads path, file id and lineage right before the store opens. A file id that still matches wins over a
 * changed path; a null lineage may appear only in that same file (the first migration wrote it).
 */
export function revalidateBeforeCommit(
  path: string,
  expected: DatabaseIdentity,
  options: { busyTimeoutMs?: number } = {},
): RevalidationResult {
  const located = readFileIdentity(path);
  if (!located.ok) {
    return { ok: false, reason: located.kind, detail: `${located.code}: ${located.message}` };
  }
  const actual = located.identity;
  const sameFile = sameKnownFile(expected, actual);
  const samePath = normalizePathForCompare(actual.realPath) === normalizePathForCompare(expected.realPath);
  if (!sameFile && !samePath) {
    return { ok: false, reason: "path-replaced", detail: `${expected.realPath} now resolves to ${actual.realPath}` };
  }
  if (!sameFile && expected.fileId && actual.fileId) {
    return {
      ok: false,
      reason: "file-replaced",
      detail: "the file at this path is no longer the one that was checked",
    };
  }

  let lineageId: string | null;
  let database: ReadOnlySqliteDatabase | undefined;
  try {
    database = openReadOnly(actual.realPath, options.busyTimeoutMs);
    lineageId = readLineageId(database);
  } catch (error) {
    return { ok: false, reason: sqliteErrorStatus(error, actual.realPath), detail: describeError(error) };
  } finally {
    try {
      database?.close();
    } catch {
      // A close failure after a completed read changes nothing about the answer.
    }
  }
  if (!lineageStillValid(expected.lineageId, lineageId, sameFile)) {
    return {
      ok: false,
      reason: "lineage-changed",
      detail: "the database history differs from the one that was checked",
    };
  }
  return { ok: true, identity: { realPath: actual.realPath, fileId: actual.fileId, lineageId } };
}

export function readOpenedIdentity(path: string): DatabaseIdentity | undefined {
  const located = readFileIdentity(path);
  if (!located.ok) return undefined;
  let database: ReadOnlySqliteDatabase | undefined;
  try {
    database = openReadOnly(located.identity.realPath);
    return { realPath: located.identity.realPath, fileId: located.identity.fileId, lineageId: readLineageId(database) };
  } catch {
    return undefined;
  } finally {
    try {
      database?.close();
    } catch {
      // The identity was already read; a close failure changes nothing.
    }
  }
}
