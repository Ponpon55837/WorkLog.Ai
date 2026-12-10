import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  DatabaseBackup,
  DatabaseBackupCreated,
  DatabaseBackupDeleteResult,
  DatabaseBackupKind,
  DatabaseBackupList,
} from "@work-intelligence/core";
import {
  backupPrefix,
  isSafeDatabaseBackupFileName,
  parseDatabaseBackupFileName,
  type BackupNameKind,
  toLocalCalendarDate,
} from "@work-intelligence/shared";
import {
  KEPT_SET_MARK,
  leftoversWithoutDatabase,
  SQLITE_SIDE_FILE_SUFFIXES,
} from "@work-intelligence/shared/database-path";
import { pathsReferToSameFile } from "@work-intelligence/shared/file-identity";
import { assertDatabaseSchemaVersion, openDatabaseConnection } from "./database-connection.js";
import { remapPathPrefix } from "./project-path-remap.js";
import { renameSyncWithRetry } from "./rename-retry.js";
import { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";
import { isDatabaseBusyError } from "./sqlite-errors.js";
import { holdWriteLock } from "./sqlite-transaction.js";

export { isSafeDatabaseBackupFileName };
export const DEFAULT_BACKUP_KEEP = 3;
const DEFAULT_AUTOMATIC_BACKUP_KEEP = 3;
/** @internal test-only */
export const SESSION_DELETION_BACKUP_KEEP = 3;
/**
 * @internal test-only. Pre-migration backups keep their own two: a retried upgrade writes another copy of the same
 * state, which must not push the user's manual, pre-delete or pre-maintenance backups out (#667).
 */
export const MIGRATION_BACKUP_KEEP = 2;

type RetentionBucket = "automatic" | "session_deletion" | "import" | "migration" | "manual";

export interface BackupRetentionOptions {
  directory?: string;
  keep?: number;
  automaticKeep?: number;
}

export interface BackupWriteOptions extends BackupRetentionOptions {
  kind?: "automatic" | "manual";
  now?: Date;
  /**
   * A manual or automatic backup only: the schema version the connection being backed up reads. A copy of any other
   * version (another process upgraded the file) is refused with `DatabaseSchemaChangedError` before it takes a name, so
   * nothing in the folder changes. No write follows these backups, so the copy is the one thing there is to judge. A
   * backup taken before a write is judged by the write gate instead, under the write's own lock (`backupBeforeWrite`).
   */
  expectedSchemaVersion?: number;
}

export function defaultBackupDirectory(databasePath: string): string {
  return join(dirname(databasePath), "backups");
}

function timestamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

type Equal<Left, Right> = (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

/** Compile-time only: the build fails if the shared file-name kinds and the core API kinds drift apart. */
const kindsAgree: Assert<Equal<BackupNameKind, DatabaseBackupKind>> = true;
void kindsAgree;

function retentionBucket(kind: DatabaseBackupKind): RetentionBucket {
  return kind === "automatic" || kind === "session_deletion" || kind === "import" || kind === "migration"
    ? kind
    : "manual";
}

export function listDatabaseBackups(
  databasePath: string,
  directory = defaultBackupDirectory(databasePath),
): DatabaseBackup[] {
  let directoryStats;
  try {
    directoryStats = lstatSync(directory);
  } catch {
    return [];
  }
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
    return [];
  }
  return readdirSync(directory)
    .flatMap((fileName) => {
      const parsed = parseDatabaseBackupFileName(databasePath, fileName);
      if (!parsed) {
        return [];
      }
      let stats;
      try {
        stats = lstatSync(join(directory, fileName));
      } catch {
        return [];
      }
      if (!stats.isFile() || stats.isSymbolicLink()) {
        return [];
      }
      const bytes = stats.size;
      return [
        { backup: { kind: parsed.kind, fileName, createdAt: parsed.createdAt, bytes }, sequence: parsed.sequence },
      ];
    })
    .sort((left, right) =>
      left.backup.createdAt === right.backup.createdAt
        ? right.sequence - left.sequence
        : left.backup.createdAt < right.backup.createdAt
          ? 1
          : -1,
    )
    .map((entry) => entry.backup);
}

/** The backups and how many of each are kept: read from the folder alone, so it needs no connection to the database. */
export function databaseBackupList(databasePath: string, options: BackupRetentionOptions = {}): DatabaseBackupList {
  return {
    outcome: "database_backups",
    keep: options.keep ?? DEFAULT_BACKUP_KEEP,
    automaticKeep: options.automaticKeep ?? DEFAULT_AUTOMATIC_BACKUP_KEEP,
    backups: listDatabaseBackups(databasePath, options.directory ?? defaultBackupDirectory(databasePath)),
  };
}

function assertHealthy(path: string, label: string, expectedSchemaVersion?: number): void {
  const check = openDatabaseConnection(path, { readOnly: true });
  try {
    const result = check.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;
    if (result?.quick_check !== "ok") {
      throw new Error(`${label} failed its integrity check: ${result?.quick_check ?? "no result"}`);
    }
    if (expectedSchemaVersion !== undefined) assertDatabaseSchemaVersion(check, expectedSchemaVersion);
  } finally {
    check.close();
  }
}

function processIsAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return code !== "ESRCH";
  }
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

const SNAPSHOT_TARGET_EXISTS_MESSAGE = "The snapshot target already exists.";
const MAX_SNAPSHOT_TARGET_ATTEMPTS = 5;

/** A publish found a file at its target name (`publishNoClobber`). @internal test-only outside this module. */
export class SnapshotTargetExistsError extends Error {
  public constructor(options?: ErrorOptions) {
    super(SNAPSHOT_TARGET_EXISTS_MESSAGE, options);
    this.name = "SnapshotTargetExistsError";
  }
}

/**
 * Gives `staging` the name `target` without ever replacing a file there: a hard link publishes the whole file at once
 * or fails with EEXIST (`SnapshotTargetExistsError`): link(2) on Linux and macOS, CreateHardLinkW on Windows (NTFS,
 * ReFS) all refuse an existing name. Node has no no-replace rename (its rename replaces on every platform, MoveFileEx
 * with REPLACE_EXISTING on Windows). Where the file system has no hard links (FAT, exFAT, some network shares), the
 * target is reserved as an empty file first and the staging file renamed over it, so for that moment an empty file is
 * visible under the target name.
 */
function publishNoClobber(staging: string, target: string): void {
  try {
    // linkSync atomically publishes without replacing a target created by another process.
    linkSync(staging, target);
    return;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "EEXIST") throw new SnapshotTargetExistsError({ cause: error });
  }

  // Reserve the destination exclusively before rename so unsupported hard links have a safe fallback.
  let reservation: number;
  try {
    reservation = openSync(target, "wx", 0o600);
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "EEXIST") throw new SnapshotTargetExistsError({ cause: error });
    throw error;
  }

  let reservationOpen = true;
  try {
    closeSync(reservation);
    reservationOpen = false;
    renameSync(staging, target);
  } catch (error) {
    if (reservationOpen) {
      try {
        closeSync(reservation);
      } catch {
        // Keep the publication error.
      }
    }
    try {
      unlinkSync(target);
    } catch {
      // Keep the publication error.
    }
    throw error;
  }
}

/**
 * The one way a finished database file takes a database's name: never over anything already there. True when it took
 * the name; false when another process published or created a database there first. A new database
 * (`createDatabaseFile`) and a restore to a name with no database both come through here.
 */
export function publishDatabaseFile(file: string, databasePath: string): boolean {
  try {
    publishNoClobber(file, databasePath);
    return true;
  } catch (error) {
    if (error instanceof SnapshotTargetExistsError) return false;
    throw error;
  }
}

/**
 * A private staging directory's name in the folder a file is published to; `cleanupOrphanedStagingDirectories` reads it.
 * The id is drawn from `randomBytes`, not `randomUUID`: a name is not a record's id, and taking one from the sequence
 * the work bench seeds (`seedRandomUuids`) would shift every id after it.
 */
export function stagingDirectoryName(): string {
  const hex = randomBytes(16).toString("hex");
  return `.wi-${process.pid}-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}.tmp`;
}

/** Removes the staging directories (`stagingDirectoryName`) in `directory` whose process is gone. */
export function cleanupOrphanedStagingDirectories(
  directory: string,
  isProcessAlive: (processId: number) => boolean = processIsAlive,
): void {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const match = /^\.wi-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i.exec(entry.name);
    if (!match) continue;
    const ownerProcessId = Number(match[1]);
    if (!Number.isSafeInteger(ownerProcessId) || ownerProcessId < 1 || isProcessAlive(ownerProcessId)) continue;

    const stagingDirectory = join(directory, entry.name);
    try {
      const stats = lstatSync(stagingDirectory);
      if (!stats.isDirectory() || stats.isSymbolicLink()) continue;
      rmSync(stagingDirectory, { recursive: true, force: true });
    } catch {
      // A staging directory can disappear between listing it and checking its owner.
    }
  }
}

/**
 * VACUUM INTO gives a consistent copy even while other connections write through WAL. With `retarget`, a target taken
 * by another process is replaced by the next name and the already verified copy is published again; returns the path.
 */
export function writeSnapshot(
  db: DatabaseSync,
  target: string,
  verifySnapshot: (path: string, label: string) => void = assertHealthy,
  retarget?: () => string,
): string {
  let published = target;
  let attempts = 1;
  const moveToNextTarget = (error: SnapshotTargetExistsError): void => {
    if (!retarget || attempts >= MAX_SNAPSHOT_TARGET_ATTEMPTS) throw error;
    attempts += 1;
    published = retarget();
  };
  while (pathExists(published)) {
    moveToNextTarget(new SnapshotTargetExistsError());
  }
  const targetDirectory = dirname(published);
  cleanupOrphanedStagingDirectories(targetDirectory);
  const stagingDirectory = join(targetDirectory, stagingDirectoryName());
  mkdirSync(stagingDirectory, { mode: 0o700 });
  const staging = join(stagingDirectory, "snapshot.sqlite");
  try {
    db.prepare("VACUUM INTO ?").run(staging);
    // The private staging directory protects the file while it is created; chmod it before publication.
    chmodSync(staging, 0o600);
    verifySnapshot(staging, "The snapshot");
    for (;;) {
      try {
        // Prefer a hard link; an exclusive target reservation makes the rename fallback no-clobber.
        publishNoClobber(staging, published);
        return published;
      } catch (error) {
        if (!(error instanceof SnapshotTargetExistsError)) throw error;
        moveToNextTarget(error);
      }
    }
  } finally {
    try {
      rmSync(stagingDirectory, { recursive: true, force: true });
    } catch {
      // An orphaned staging directory is not a valid backup name, so it is harmless.
    }
  }
}

export interface ExportOptions {
  /** False for a staging copy read once and removed: SQLite then skips the fsyncs that are most of `VACUUM INTO`. */
  readonly durable?: boolean;
}

function withoutSync<T>(db: DatabaseSync, run: () => T): T {
  const level = (db.prepare("PRAGMA synchronous").get() as { synchronous?: unknown } | undefined)?.synchronous;
  // 0-3 (OFF, NORMAL, FULL, EXTRA) are the only levels SQLite reports; anything else is restored as its default, FULL.
  const previous = typeof level === "number" && Number.isInteger(level) && level >= 0 && level <= 3 ? level : 2;
  db.exec("PRAGMA synchronous = OFF");
  try {
    return run();
  } finally {
    db.exec(`PRAGMA synchronous = ${previous}`);
  }
}

export function exportDatabase(db: DatabaseSync, target: string, options: ExportOptions = {}): { bytes: number } {
  if (options.durable === false) withoutSync(db, () => writeSnapshot(db, target));
  else writeSnapshot(db, target);
  return { bytes: statSync(target).size };
}

/**
 * A backup ranked out of its group's kept count, held open from that moment until it is removed (#659 M-r1, rule I).
 * While a file is open the file system does not give its identity, `(dev, ino)` (the volume and file index on Windows),
 * to another file, so a name that still yields the same identity names the same file. A name alone does not: the same
 * second's next backup takes the freed name of one deleted meanwhile, and on ext4 even its inode number.
 */
interface HeldBackup {
  readonly path: string;
  readonly fd: number;
}

interface WrittenBackup {
  readonly directory: string;
  readonly target: string;
  readonly kind: "manual" | "automatic";
  readonly keep: number;
  readonly automaticKeep: number;
  readonly kindKeep: number;
  /** The copy's size, read before it took its name: once named, another backup's prune may remove it. */
  readonly bytes: number;
  /** `D(b)`: what this backup ranks out of its group, held until it is removed or let go (`removeHeld`, `letGo`). */
  readonly doomed: HeldBackup[];
}

/**
 * Opens the backups of `bucket` past the newest `room` of them: the folder as it is before the caller publishes its own
 * (rules P and I), so a backup that takes its name after this one is never among them. One that cannot be opened (gone
 * already) is not held and so never removed here; the next backup of the group ranks it again.
 */
function holdStale(databasePath: string, directory: string, bucket: RetentionBucket, room: number): HeldBackup[] {
  return listDatabaseBackups(databasePath, directory)
    .filter((backup) => retentionBucket(backup.kind) === bucket)
    .slice(room)
    .flatMap(({ fileName }) => {
      const path = join(directory, fileName);
      try {
        return [{ path, fd: openSync(path, "r") }];
      } catch {
        return [];
      }
    });
}

/** Whether `path` still names the file `fd` holds: equal `(dev, ino)`, read as bigints so no index is rounded. */
function namesHeldFile(path: string, fd: number): boolean {
  let named;
  try {
    named = lstatSync(path, { bigint: true });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "ENOENT") return false;
    throw error;
  }
  const held = fstatSync(fd, { bigint: true });
  return named.dev === held.dev && named.ino === held.ino;
}

/**
 * Removes each held backup whose name still names it, and closes it. A name another backup took meanwhile is left to
 * that backup; one already gone is skipped. Throws the first failure, leaving the rest held for `letGo`.
 */
function removeHeld(held: HeldBackup[]): void {
  for (let next = held.shift(); next; next = held.shift()) {
    try {
      if (namesHeldFile(next.path, next.fd)) unlinkSync(next.path);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== "ENOENT") throw error;
    } finally {
      closeSync(next.fd);
    }
  }
}

/** Closes what is still held without removing it; called again it does nothing. */
function letGo(held: HeldBackup[]): void {
  for (let next = held.shift(); next; next = held.shift()) closeSync(next.fd);
}

function writeBackupFile(
  db: DatabaseSync,
  databasePath: string,
  options: BackupWriteOptions,
  filePrefix: string,
  bucket: RetentionBucket,
  /** Only a manual or automatic backup passes it (`BackupWriteOptions.expectedSchemaVersion`). */
  expectedSchemaVersion?: number,
): WrittenBackup {
  const directory = options.directory ?? defaultBackupDirectory(databasePath);
  const kind = options.kind ?? "manual";
  const keep = Math.max(1, Math.trunc(options.keep ?? DEFAULT_BACKUP_KEEP));
  const automaticKeep = Math.max(1, Math.trunc(options.automaticKeep ?? DEFAULT_AUTOMATIC_BACKUP_KEEP));
  const kindKeep =
    bucket === "automatic" || bucket === "import"
      ? automaticKeep
      : bucket === "session_deletion"
        ? SESSION_DELETION_BACKUP_KEEP
        : bucket === "migration"
          ? MIGRATION_BACKUP_KEEP
          : keep;
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  const base = `${backupPrefix(databasePath)}${filePrefix}${timestamp(options.now ?? new Date())}`;
  // Past the highest copy of this second, not the first free name: a freed lower number would sort oldest and be pruned.
  const nextTarget = (): string => {
    let sequence = 1;
    for (const name of readdirSync(directory)) {
      const match = name.startsWith(base) ? /^(?:-(\d+))?\.sqlite$/.exec(name.slice(base.length)) : null;
      if (match) {
        sequence = Math.max(sequence, Number(match[1] ?? 1) + 1);
      }
    }
    return join(directory, sequence === 1 ? `${base}.sqlite` : `${base}-${sequence}.sqlite`);
  };
  // The copy itself is what is judged, not the live file a moment before it was taken. Its size is read there too,
  // before it takes its name: once named, another backup's prune may already have ranked it out and removed it.
  let bytes = 0;
  const verify = (path: string, label: string): void => {
    assertHealthy(path, label, expectedSchemaVersion);
    bytes = statSync(path).size;
  };
  // The new backup takes one of the kept places; the newest kindKeep − 1 of the others keep the rest, whatever its name
  // sorts as (a clock set back), so it is not ranked itself.
  const doomed = holdStale(databasePath, directory, bucket, kindKeep - 1);
  try {
    const target = writeSnapshot(db, nextTarget(), verify, nextTarget);
    return { directory, target, kind, keep, automaticKeep, kindKeep, bytes, doomed };
  } catch (error) {
    letGo(doomed);
    throw error;
  }
}

/**
 * Removes what `written` ranked out, under the database's write lock (rule R): no other write's pending backup exists
 * while it is held, so none is removed. A pre-write or pre-migration backup comes here only after its write committed.
 */
function removeRankedOut(db: DatabaseSync, written: WrittenBackup): void {
  try {
    holdWriteLock(db, () => removeHeld(written.doomed));
  } finally {
    letGo(written.doomed);
  }
}

function createdResult(databasePath: string, written: WrittenBackup): DatabaseBackupCreated {
  const { directory, target, kind, keep, automaticKeep, bytes } = written;
  const fileName = basename(target);
  const kept = listDatabaseBackups(databasePath, directory);
  const created = kept.find((backup) => backup.fileName === fileName) ?? {
    kind,
    fileName,
    createdAt: new Date().toISOString(),
    bytes,
  };
  return { outcome: "database_backups", keep, automaticKeep, backups: kept, created };
}

/** A backup no write follows: a write lock it cannot take now leaves what it ranked out to the group's next backup. */
function settleStandalone(db: DatabaseSync, databasePath: string, written: WrittenBackup): DatabaseBackupCreated {
  try {
    removeRankedOut(db, written);
  } catch (error) {
    if (!isDatabaseBusyError(error)) throw error;
  }
  return createdResult(databasePath, written);
}

export function deleteDatabaseBackup(
  databasePath: string,
  fileName: string,
  options: BackupRetentionOptions = {},
): DatabaseBackupDeleteResult {
  if (!isSafeDatabaseBackupFileName(databasePath, fileName)) {
    return { outcome: "invalid_backup_file_name" };
  }

  const directory = options.directory ?? defaultBackupDirectory(databasePath);
  const keep = Math.max(1, Math.trunc(options.keep ?? DEFAULT_BACKUP_KEEP));
  const automaticKeep = Math.max(1, Math.trunc(options.automaticKeep ?? DEFAULT_AUTOMATIC_BACKUP_KEEP));
  const existing = listDatabaseBackups(databasePath, directory).find((backup) => backup.fileName === fileName);
  if (!existing) {
    return { outcome: "backup_not_found" };
  }

  try {
    const directoryStats = lstatSync(directory);
    if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
      return { outcome: "backup_not_found" };
    }
    const realDirectory = realpathSync(directory);
    const target = join(realDirectory, fileName);
    const targetStats = lstatSync(target);
    if (!targetStats.isFile() || targetStats.isSymbolicLink()) {
      return { outcome: "backup_not_found" };
    }
    const realTarget = realpathSync(target);
    if (dirname(realTarget) !== realDirectory || basename(realTarget) !== fileName) {
      return { outcome: "backup_not_found" };
    }
    unlinkSync(target);
  } catch {
    return { outcome: "backup_unavailable", reason: "備份檔案無法刪除。" };
  }

  return {
    outcome: "backup_deleted",
    deleted: existing,
    keep,
    automaticKeep,
    backups: listDatabaseBackups(databasePath, directory),
  };
}

/**
 * A snapshot whose fate follows the write it was taken before: an upgrade, or a write a person asked for (an import, a
 * project or Session deletion). Nothing older is pruned until the write has committed, so a write that does not commit
 * leaves the older snapshots as it found them; its own goes only when the file is shown unchanged, and otherwise stays
 * beside them (B32 round 10, L-1). The older snapshots it ranked out are held open until `keep`, `discard` or `close`.
 */
export interface PendingBackup {
  readonly fileName: string;
  readonly bytes: number;
  /** The write committed: the snapshot stays, and what it ranked out goes under `db`'s write lock. */
  keep(db: DatabaseSync): DatabaseBackupCreated;
  /** The write was shown to have rolled back whole: the snapshot copies the file as it still is, so it goes. */
  discard(): void;
  /** Lets go of what it ranked out without removing it; `keep` and `discard` end with it, and a second call does nothing. */
  close(): void;
}

function pendingBackup(databasePath: string, written: WrittenBackup): PendingBackup {
  const close = (): void => letGo(written.doomed);
  return {
    fileName: basename(written.target),
    bytes: written.bytes,
    keep: (db) => {
      removeRankedOut(db, written);
      return createdResult(databasePath, written);
    },
    discard: () => {
      try {
        rmSync(written.target, { force: true });
      } finally {
        close();
      }
    },
    close,
  };
}

const BACKUP_READER_BUSY_TIMEOUT_MS = 5000;

/*
 * A backup taken under a write lock this process holds on another connection: VACUUM INTO cannot run inside that
 * connection's own transaction, but a separate read-only connection reads the content from before it, in both
 * rollback-journal and WAL mode, as long as the transaction has written nothing yet (in rollback-journal mode a write
 * that spilled out of the page cache takes the lock readers need, and the read fails as busy). The holder of the write
 * lock is the only writer, so the copy is the state the write starts from, and no other process can write a second
 * backup of it.
 */
export function backupFromSeparateReader<T>(databasePath: string, backUp: (source: DatabaseSync) => T): T {
  const source = openDatabaseConnection(databasePath, { readOnly: true, busyTimeoutMs: BACKUP_READER_BUSY_TIMEOUT_MS });
  try {
    return backUp(source);
  } finally {
    source.close();
  }
}

export function backupDatabaseBeforeMigration(
  db: DatabaseSync,
  databasePath: string,
  schemaVersion: number,
  options: BackupRetentionOptions = {},
): PendingBackup {
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
    throw new TypeError("The pre-migration schema version must be a positive integer.");
  }
  // What earlier attempts left goes down to the kept count first (an attempt that did not commit prunes nothing, and
  // one killed or not shown to have rolled back leaves its copy), so the snapshots of upgrades never pass that count by
  // more than this one. Only such an extra copy is removed here; an attempt that discards this one leaves the count.
  // The caller holds the write lock (rule R), so what is ranked out here goes at once.
  const stale = holdStale(
    databasePath,
    options.directory ?? defaultBackupDirectory(databasePath),
    "migration",
    MIGRATION_BACKUP_KEEP,
  );
  try {
    removeHeld(stale);
  } finally {
    letGo(stale);
  }
  const written = writeBackupFile(
    db,
    databasePath,
    { ...options, kind: "manual" },
    `pre-migration-v${schemaVersion}-`,
    "migration",
  );
  return pendingBackup(databasePath, written);
}

/** The writes a person asks for that are backed up first, with each one's file name prefix and retention group. */
export type PreWriteBackupKind = "project_deletion" | "session_deletion" | "import";

const PRE_WRITE_BACKUPS: Record<PreWriteBackupKind, readonly [string, RetentionBucket]> = {
  project_deletion: ["pre-delete-", "manual"],
  session_deletion: ["pre-session-delete-", "session_deletion"],
  import: ["pre-import-", "import"],
};

/**
 * The snapshot before an import or a deletion, taken under that write's own lock (`runImmediateTransactionWithBackup`),
 * after the write gate passed there: no schema check of the copy, since a write the gate refuses never gets here and no
 * upgrade can land before the write commits.
 */
export function backupBeforeWrite(
  db: DatabaseSync,
  databasePath: string,
  kind: PreWriteBackupKind,
  options: BackupRetentionOptions = {},
): PendingBackup {
  const [filePrefix, bucket] = PRE_WRITE_BACKUPS[kind];
  const written = writeBackupFile(db, databasePath, { ...options, kind: "manual" }, filePrefix, bucket);
  return pendingBackup(databasePath, written);
}

export function backupDatabaseBeforeMaintenance(
  db: DatabaseSync,
  databasePath: string,
  options: BackupRetentionOptions = {},
): DatabaseBackupCreated {
  const written = writeBackupFile(db, databasePath, { ...options, kind: "manual" }, "pre-maintenance-", "manual");
  return settleStandalone(db, databasePath, written);
}

export function backupDatabase(
  db: DatabaseSync,
  databasePath: string,
  options: BackupWriteOptions = {},
): DatabaseBackupCreated {
  const kind = options.kind ?? "manual";
  const bucket = kind === "automatic" ? "automatic" : "manual";
  const written = writeBackupFile(db, databasePath, options, `${kind}-`, bucket, options.expectedSchemaVersion);
  return settleStandalone(db, databasePath, written);
}

/**
 * One automatic backup per day of the machine's own calendar, read in the server's zone on purpose: the schedule
 * belongs to the machine that keeps the database, not to whoever is viewing it, so no viewer zone applies here.
 */
export function isBackupDue(databasePath: string, directory?: string, now = new Date()): boolean {
  const latest = listDatabaseBackups(databasePath, directory).find((backup) => backup.kind === "automatic");
  return !latest || toLocalCalendarDate(latest.createdAt) !== toLocalCalendarDate(now);
}

const RESTORE_VERIFY_MESSAGE = "還原用的資料庫副本在升級後未通過完整性檢查；目前的資料庫沒有被取代。請改用其他備份檔。";

export type RestoreDatabaseErrorCode =
  | "RESTORE_VERIFY_FAILED"
  | "RESTORE_SOURCE_MISSING"
  | "RESTORE_SAME_FILE"
  | "RESTORE_NOT_DATABASE"
  | "RESTORE_SOURCE_CORRUPT"
  | "RESTORE_SCHEMA_TOO_NEW"
  | "RESTORE_DATABASE_IN_USE"
  | "RESTORE_FILES_LOCKED";

/**
 * Always raised before the current database is replaced, so nothing was lost when it is thrown. With `previousKeptAs`,
 * the current database could not be put back under its own name: it is whole, unchanged, under that name instead.
 */
export class RestoreDatabaseError extends Error {
  public readonly previousKeptAs?: string;

  public constructor(
    public readonly code: RestoreDatabaseErrorCode,
    message: string,
    options?: ErrorOptions & { previousKeptAs?: string },
  ) {
    super(message, options);
    this.name = "RestoreDatabaseError";
    if (options?.previousKeptAs) this.previousKeptAs = options.previousKeptAs;
  }
}

export interface RestorePathRemap {
  from: string;
  to: string;
}

export interface RestoreDatabaseResult {
  schemaVersion: number;
  projects: number;
  sessions: number;
  remapped: { projects: number; handoffSnapshots: number };
  safetyBackup?: string;
  /**
   * The previous database could not be read, so it and its side files were renamed, unchanged; this names the database
   * file, or, when only side files were there, the first of them (its name ends in that side file's suffix).
   */
  previousKeptAs?: string;
}

export type BackupInspection =
  | { status: "ok"; schemaVersion: number; projects: number; sessions: number }
  | { status: "newer-schema"; schemaVersion: number }
  | { status: "not-database" }
  | { status: "corrupt"; detail?: string }
  | { status: "unreadable" };

const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;
const SQLITE_CANTOPEN = 14;
const SQLITE_PERM = 3;
const SQLITE_BUSY = 5;
const SQLITE_READONLY = 8;
const SQLITE_IOERR = 10;

function sqliteResultCode(error: unknown): number | undefined {
  const { errcode } = (error ?? {}) as { errcode?: unknown };
  return typeof errcode === "number" ? errcode & 0xff : undefined;
}

function classifyOpenFailure(error: unknown): BackupInspection {
  const code = sqliteResultCode(error);
  if (code === SQLITE_NOTADB) return { status: "not-database" };
  if (code === SQLITE_CANTOPEN || code === SQLITE_PERM || code === SQLITE_BUSY || code === SQLITE_READONLY) {
    return { status: "unreadable" };
  }
  if (code === SQLITE_IOERR) return { status: "unreadable" };
  if (code === SQLITE_CORRUPT) return { status: "corrupt" };
  const fsCode = (error as { code?: unknown } | null)?.code;
  if (fsCode === "EACCES" || fsCode === "EPERM" || fsCode === "EBUSY" || fsCode === "ENOENT") {
    return { status: "unreadable" };
  }
  return { status: "not-database" };
}

/** The schema version is decided before the integrity check, so a newer App's file is reported as such. Never throws. */
export function inspectDatabaseBackup(
  source: string,
  options: { integrity?: boolean; full?: boolean } = {},
): BackupInspection {
  let db: DatabaseSync | undefined;
  try {
    db = openDatabaseConnection(source, { readOnly: true });
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    );
    if (!tables.has("projects") || !tables.has("sessions")) return { status: "not-database" };
    const schemaVersion = tables.has("schema_migrations")
      ? ((db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number | null })
          .version ?? 0)
      : 0;
    if (schemaVersion > LATEST_SCHEMA_VERSION) return { status: "newer-schema", schemaVersion };
    if (options.integrity !== false) {
      const pragma = options.full ? "integrity_check" : "quick_check";
      const checked = db.prepare(`PRAGMA ${pragma}`).get() as Record<string, string> | undefined;
      if (checked?.[pragma] !== "ok") {
        return { status: "corrupt", detail: checked?.[pragma] ?? "no result" };
      }
    }
    const count = (table: string): number =>
      (db?.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total;
    return { status: "ok", schemaVersion, projects: count("projects"), sessions: count("sessions") };
  } catch (error) {
    return classifyOpenFailure(error);
  } finally {
    try {
      db?.close();
    } catch {
      // Best effort.
    }
  }
}

function inspectSnapshot(source: string): { schemaVersion: number; projects: number; sessions: number } {
  const found = inspectDatabaseBackup(source, { full: true });
  if (found.status === "ok") return found;
  if (found.status === "newer-schema") {
    throw new RestoreDatabaseError(
      "RESTORE_SCHEMA_TOO_NEW",
      `The file uses schema version ${found.schemaVersion}, newer than this version supports (${LATEST_SCHEMA_VERSION}); update Work Intelligence first.`,
    );
  }
  if (found.status === "not-database") {
    throw new RestoreDatabaseError("RESTORE_NOT_DATABASE", "The file is not a Work Intelligence database.");
  }
  throw new RestoreDatabaseError(
    "RESTORE_SOURCE_CORRUPT",
    `The file to restore failed its integrity check: ${found.status === "corrupt" ? (found.detail ?? "damaged") : "unreadable"}`,
  );
}

const IN_USE_MESSAGE = "The database is in use. Stop the API server and close Agents first.";

function inUseError(): RestoreDatabaseError {
  return new RestoreDatabaseError("RESTORE_DATABASE_IN_USE", IN_USE_MESSAGE);
}

/**
 * Only a lock means another program has the file open (`isDatabaseBusyError`). Any other failure is the file's own and
 * goes up unchanged, never "stop the API server": a file with an unfinished change (`DATABASE_NEEDS_RECOVERY`, from the
 * factory's look before it opens for writing), a file that is not a database (#677).
 */
function isInUse(databasePath: string): boolean {
  // No wait: a busy lock is the answer, whether the open's settings or the lock itself meets it.
  let probe: DatabaseSync | undefined;
  try {
    probe = openDatabaseConnection(databasePath, { busyTimeoutMs: 0 });
    probe.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
    return false;
  } catch (error) {
    if (isDatabaseBusyError(error)) return true;
    throw error;
  } finally {
    probe?.close();
  }
}

/**
 * Which database a file holds and how far it has changed: every write raises a revision through the triggers, and a
 * restore gives the file a new `database_id`. Two equal readings mean nothing was written and nothing replaced the file
 * in between (a write that touches no table with a revision trigger is not seen).
 */
export interface ChangeRevisions {
  readonly databaseId: string;
  readonly dataRevision: number;
  readonly auditRevision: number;
}

export function readChangeRevisions(database: DatabaseSync): ChangeRevisions {
  const exists = database
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'change_revisions'")
    .get();
  if (!exists) return { databaseId: "", dataRevision: 0, auditRevision: 0 };
  const row = database
    .prepare(
      `SELECT database_id AS databaseId, data_revision AS dataRevision, audit_revision AS auditRevision
       FROM change_revisions WHERE singleton = 1`,
    )
    .get() as { databaseId?: string; dataRevision?: number; auditRevision?: number } | undefined;
  return {
    databaseId: String(row?.databaseId ?? ""),
    dataRevision: Number(row?.dataRevision ?? 0),
    auditRevision: Number(row?.auditRevision ?? 0),
  };
}

export function sameChangeRevisions(left: ChangeRevisions, right: ChangeRevisions): boolean {
  return (
    left.databaseId === right.databaseId &&
    left.dataRevision === right.dataRevision &&
    left.auditRevision === right.auditRevision
  );
}

/** Checked after migration and remap, because the snapshot check ran before them. */
function assertRestoredCopyHealthy(db: DatabaseSync): void {
  let healthy: boolean;
  try {
    const checked = db.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check: string }>;
    healthy =
      checked.length === 1 &&
      checked[0]?.integrity_check === "ok" &&
      db.prepare("PRAGMA foreign_key_check").all().length === 0;
  } catch (error) {
    throw new RestoreDatabaseError("RESTORE_VERIFY_FAILED", RESTORE_VERIFY_MESSAGE, { cause: error });
  }
  if (!healthy) {
    throw new RestoreDatabaseError("RESTORE_VERIFY_FAILED", RESTORE_VERIFY_MESSAGE);
  }
}

/**
 * Reads the database being replaced once, without writing (#677): its revisions, or `undefined` when it cannot be read
 * (a hot rollback journal beside it, a damaged file, not a database). A writable connection would make SQLite apply such
 * a journal, which may not even be this file's, so an unreadable file is never opened for writing here.
 */
function readCurrentRevisions(databasePath: string): ChangeRevisions | undefined {
  let reader: DatabaseSync | undefined;
  try {
    reader = openDatabaseConnection(databasePath, { readOnly: true });
    return readChangeRevisions(reader);
  } catch (error) {
    if (isDatabaseBusyError(error)) throw inUseError();
    return undefined;
  } finally {
    try {
      reader?.close();
    } catch {
      // The answer is already known.
    }
  }
}

const LOCKED_MESSAGE =
  "The current database's files are held by another program (an antivirus scanner or an indexer). Try again in a moment.";
/** The database file moves first and comes back last: it is never at a name without the journal that belongs to it. */
const SET_FORWARD = ["", ...SQLITE_SIDE_FILE_SUFFIXES] as const;
const SET_BACKWARD = [...SQLITE_SIDE_FILE_SUFFIXES, ""] as const;

/**
 * The kept name to report: the database file when it is there, else the first side file that is (its name then ends in
 * that side file's suffix, which is how a reader tells that only side files were kept).
 */
function keptName(kept: string): string {
  return basename(SET_FORWARD.map((suffix) => `${kept}${suffix}`).find((path) => existsSync(path)) ?? kept);
}

/** Moves every file of a set from one name to another in `order`, stopping at the first that will not move. True when none is left at `from`. */
function moveSet(from: string, to: string, order: readonly string[]): boolean {
  for (const suffix of order) {
    if (!existsSync(`${from}${suffix}`)) continue;
    try {
      renameSyncWithRetry(`${from}${suffix}`, `${to}${suffix}`);
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Puts a set moved aside back under the database's name, all or nothing: when the database file will not go back, the
 * side files that did go back return under the kept name, so the set stays whole in one place. Answers where it is;
 * "split" only when even that second move failed.
 */
function putBack(databasePath: string, kept: string): "back" | "kept" | "split" {
  if (moveSet(kept, databasePath, SET_BACKWARD)) return "back";
  return moveSet(databasePath, kept, SET_FORWARD) ? "kept" : "split";
}

/** The set could not take its place or be put back: the error names where it is. */
function keptError(databasePath: string, kept: string, where: "kept" | "split", cause: unknown): RestoreDatabaseError {
  const name = keptName(kept);
  return new RestoreDatabaseError(
    "RESTORE_FILES_LOCKED",
    where === "kept"
      ? `The current database's files could not stay under their own name and could not be put back: they are kept together, unchanged, under names starting with "${name}" in the same folder.`
      : `The current database's files could not be put back together: the database file is kept, unchanged, as "${name}", and some of its side files (such as "-journal") are still under "${basename(databasePath)}". Rename those to start with "${name}" before anything opens them.`,
    { cause, previousKeptAs: name },
  );
}

/**
 * Moves the database that could not be read, with every side file beside it, to one new name in the same folder, so the
 * set stays whole and unchanged and nothing is copied. A rename that fails puts the set back, before anything was
 * replaced. A stop between two renames can still leave the journal at the old name without its file: usually for
 * microseconds, but each rename can wait out a lock for the sum of `renameSyncWithRetry`'s delays (about 0.75 s, an
 * antivirus scanner on Windows), and a failure passes several in a row (the journal's, the database file's way back,
 * then the side files' move to the kept name): about 1.5 s when the file goes back, 2.25 s or more when it does not.
 * Nothing records that, and the next restore keeps that journal under a name of its own.
 */
function setAsideUnreadable(databasePath: string): string {
  const kept = `${databasePath}${KEPT_SET_MARK}${timestamp(new Date())}-${randomUUID().slice(0, 8)}`;
  if (moveSet(databasePath, kept, SET_FORWARD)) return kept;
  const where = putBack(databasePath, kept);
  if (where === "back") throw new RestoreDatabaseError("RESTORE_FILES_LOCKED", LOCKED_MESSAGE);
  throw keptError(databasePath, kept, where, undefined);
}

/** A second look for another user right before anything is moved; an error that is not a lock means nobody holds it. */
function stillInUse(databasePath: string): boolean {
  try {
    return isInUse(databasePath);
  } catch {
    return false;
  }
}

/** Nothing is removed yet: if the replacement is refused, the WAL was already checkpointed into the database. */
function emptySideFile(path: string): boolean {
  try {
    // Truncating never creates the file.
    truncateSync(path, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === "ENOENT";
  }
}

function removeEmptiedSideFile(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Already empty, so SQLite starts from nothing beside the new file.
  }
}

/**
 * The file a restore replaces: the one a symbolic link at `path` points to, where SQLite also keeps the side files, or
 * `path` itself. Only a link to an existing file is resolved, so any other path stays as given (a folder link such as
 * macOS's /var is left alone, and a dangling link is handled as before).
 */
function restoreTarget(path: string): string {
  try {
    return lstatSync(path).isSymbolicLink() && existsSync(path) ? realpathSync(path) : path;
  } catch {
    return path;
  }
}

export function restoreDatabase(options: {
  source: string;
  databasePath: string;
  remap?: readonly RestorePathRemap[];
  initializeStaging: (database: DatabaseSync) => void;
  backupDirectory?: string;
}): RestoreDatabaseResult {
  const { source } = options;
  // Replacing a link itself would cut the setup it stands for (#659 red team p1b L-r1). Backups keep the path as given,
  // so they are named and placed as the store that opens that path names and places them.
  const databasePath = restoreTarget(options.databasePath);
  if (!existsSync(source)) {
    throw new RestoreDatabaseError("RESTORE_SOURCE_MISSING", "The file to restore does not exist.");
  }
  if (existsSync(databasePath) && pathsReferToSameFile(source, databasePath)) {
    throw new RestoreDatabaseError("RESTORE_SAME_FILE", "The file to restore is the current database.");
  }
  const inspected = inspectSnapshot(source);
  // The restore never depends on the database it replaces being readable: one that is not is kept whole under another
  // name below instead of being backed up (#677).
  const present = existsSync(databasePath);
  const current = present ? readCurrentRevisions(databasePath) : undefined;
  // Side files with no database file beside them (a stray rollback journal) leave with it too, never emptied unseen.
  let unreadable = (present && current === undefined) || leftoversWithoutDatabase(databasePath) === "side-files";
  if (current && isInUse(databasePath)) throw inUseError();

  let safetyBackup: string | undefined;
  const previousRevisions = current ?? { databaseId: "", dataRevision: 0, auditRevision: 0 };
  if (current) {
    let writer: DatabaseSync | undefined;
    try {
      // No wait: a reader that keeps the checkpoint from finishing means the database is in use.
      writer = openDatabaseConnection(databasePath, { busyTimeoutMs: 0, backupDirectory: options.backupDirectory });
      safetyBackup = backupDatabase(writer, options.databasePath, { directory: options.backupDirectory }).created
        .fileName;
      // Everything the WAL holds goes into the database file, so the WAL beside it can be emptied before the replacement.
      const checkpoint = writer.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy?: number } | undefined;
      if (checkpoint?.busy) throw inUseError();
    } catch (error) {
      // A file damaged past its first pages reads its revisions and then fails its backup: it is kept whole instead.
      if (isDatabaseBusyError(error)) throw inUseError();
      const code = sqliteResultCode(error);
      if (code !== SQLITE_CORRUPT && code !== SQLITE_NOTADB) throw error;
      unreadable = true;
    } finally {
      writer?.close();
    }
  }

  // This restore's own directory beside the database (the same disk, so the swap is a rename): its copy is built,
  // checked and published from a name no other restore can reach, and whatever is left of it leaves with the directory.
  const directory = dirname(databasePath);
  cleanupOrphanedStagingDirectories(directory);
  const own = join(directory, stagingDirectoryName());
  mkdirSync(own, { mode: 0o700 });
  const staging = join(own, basename(databasePath));
  try {
    const remapped = { projects: 0, handoffSnapshots: 0 };
    // A leftover WAL or rollback journal would be applied to the new file, so the old side files must be neutralized,
    // and that is settled before the replacement: if a lock keeps them from being emptied, nothing has changed yet and
    // the restore is refused. An unreadable database leaves with its side files, so none of them is emptied.
    const sideFiles = SQLITE_SIDE_FILE_SUFFIXES.map((suffix) => `${databasePath}${suffix}`);
    let setAside: string | undefined;
    // Copying through SQLite, not the file system, includes writes still in the source's WAL.
    const reader = openDatabaseConnection(source, { readOnly: true });
    try {
      reader.prepare("VACUUM INTO ?").run(staging);
    } finally {
      reader.close();
    }
    chmodSync(staging, 0o600);
    const db = openDatabaseConnection(staging);
    try {
      options.initializeStaging(db);
      db.exec("BEGIN IMMEDIATE");
      for (const entry of options.remap ?? []) {
        const move = (table: string, column: string): number => {
          const rows = db.prepare(`SELECT ${column} AS path FROM ${table} WHERE ${column} IS NOT NULL`).all() as Array<{
            path: string;
          }>;
          let updated = 0;
          for (const row of rows) {
            const replacement = remapPathPrefix(row.path, entry);
            if (replacement !== row.path) {
              db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(replacement, row.path);
              updated += 1;
            }
          }
          return updated;
        };
        remapped.projects += move("projects", "root_path");
        remapped.handoffSnapshots += move("raw_snapshots", "source_path");
      }
      const restoredRevisions = readChangeRevisions(db);
      db.prepare(
        `UPDATE change_revisions
         SET database_id = ?, data_revision = ?, audit_revision = ?
         WHERE singleton = 1`,
      ).run(
        randomUUID(),
        Math.max(previousRevisions.dataRevision, restoredRevisions.dataRevision) + 1,
        Math.max(previousRevisions.auditRevision, restoredRevisions.auditRevision) + 1,
      );
      db.exec("COMMIT");
      assertRestoredCopyHealthy(db);
    } finally {
      // Closing rolls back a transaction left open; the copy is discarded with it.
      db.close();
    }
    // The staging copy took a while: an Agent or the API may have opened the database since the first check, and
    // emptying its WAL or moving the file from under it could drop what it writes. Look once more right before anything
    // is touched. A look that fails for any other reason (the file is no longer a database, a folder took its name, an
    // unfinished change) is the answer as it is. A program that wrote and closed meanwhile (a hook, a command, another
    // restore's swap) holds nothing to see, so the revisions read before the safety backup are read again: any
    // difference means the file is no longer the one the safety backup holds, and replacing it would lose that write.
    if (current && (unreadable ? stillInUse(databasePath) : existsSync(databasePath) && isInUse(databasePath))) {
      throw inUseError();
    }
    if (current && !unreadable) {
      const now = readCurrentRevisions(databasePath);
      if (!now || !sameChangeRevisions(now, current)) throw inUseError();
    }
    if (unreadable) setAside = setAsideUnreadable(databasePath);
    const result: RestoreDatabaseResult = {
      ...inspected,
      schemaVersion: LATEST_SCHEMA_VERSION,
      remapped,
      ...(safetyBackup ? { safetyBackup } : {}),
      ...(setAside ? { previousKeptAs: keptName(setAside) } : {}),
    };
    if (!present) {
      // No database was there when the restore began: the restored file takes the name the way a new database does,
      // never over one another process created meanwhile, whose side files are its own and are left alone. The set kept
      // aside (stray side files) stays under its kept name rather than going back beside someone else's database.
      let published: boolean;
      try {
        published = publishDatabaseFile(staging, databasePath);
      } catch (error) {
        const where = setAside ? putBack(databasePath, setAside) : "back";
        throw setAside && where !== "back" ? keptError(databasePath, setAside, where, error) : error;
      }
      if (!published) {
        throw new RestoreDatabaseError("RESTORE_DATABASE_IN_USE", IN_USE_MESSAGE, {
          ...(setAside ? { previousKeptAs: keptName(setAside) } : {}),
        });
      }
      return result;
    }
    if (!sideFiles.every(emptySideFile)) {
      throw new RestoreDatabaseError("RESTORE_FILES_LOCKED", LOCKED_MESSAGE);
    }
    try {
      renameSyncWithRetry(staging, databasePath);
    } catch (error) {
      // A file lock (Windows EBUSY / EPERM) that outlasted the retries refuses the replacement, and a set moved aside goes
      // back under its names. The error keeps its errno unless the set could not go back; then it names where the set is.
      const where = setAside ? putBack(databasePath, setAside) : "back";
      throw setAside && where !== "back" ? keptError(databasePath, setAside, where, error) : error;
    }
    for (const side of sideFiles) removeEmptiedSideFile(side);
    return result;
  } finally {
    try {
      rmSync(own, { recursive: true, force: true });
    } catch {
      // Once this process is gone, the next restore or creation in this folder removes it.
    }
  }
}
