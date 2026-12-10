import { lstatSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { SQLITE_SIDE_FILE_SUFFIXES } from "@work-intelligence/shared/database-path";
import type { DatabaseSync } from "node:sqlite";
import { readFileIdentity, sameFileIdentity, type FileIdentityResult } from "@work-intelligence/shared/file-identity";
import { openDatabaseConnection, removeDatabaseFiles, writeDatabaseCopy } from "@work-intelligence/storage";
import {
  isHotJournal,
  preflightDatabase,
  UNFINISHED_CHANGE_DETAIL,
  type DatabaseIdentity,
} from "./database-preflight.js";

export type DatabaseCopyStatus = "ok" | "no-space" | "target-exists" | "integrity-failed" | "needs-recovery" | "failed";

export interface DatabaseCopyResult {
  status: DatabaseCopyStatus;
  identity?: DatabaseIdentity;
  detail?: string;
}

export interface DatabaseCopyOptions {
  verifySnapshot?: (path: string, label: string) => void;
}

const SQLITE_FULL = 13;

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

function outOfSpace(error: unknown): boolean {
  const { code, errcode, message } = (error ?? {}) as { code?: unknown; errcode?: unknown; message?: unknown };
  if (code === "ENOSPC" || code === "EDQUOT") return true;
  if (typeof errcode === "number" && (errcode & 0xff) === SQLITE_FULL) return true;
  return typeof message === "string" && /database or disk is full|no space left/i.test(message);
}

function describeFailure(error: unknown): DatabaseCopyResult {
  // The source is read only, so a hot journal beside it stays as it is, and so does the source (#677).
  if (isHotJournal(error)) return { status: "needs-recovery", detail: UNFINISHED_CHANGE_DETAIL };
  if (outOfSpace(error)) return { status: "no-space", detail: "the target disk is full" };
  const message = error instanceof Error ? error.message : "";
  if (/integrity check/i.test(message))
    return { status: "integrity-failed", detail: "the copy failed its integrity check" };
  if (/target already exists/i.test(message)) return { status: "target-exists", detail: "the target already exists" };
  return { status: "failed", detail: "the copy could not be made" };
}

/** Whether the file at `path` is still the one published (`published`, read right after the publish). */
function stillPublished(path: string, published: FileIdentityResult): boolean {
  const now = readFileIdentity(path);
  return published.ok && now.ok && sameFileIdentity(published.identity, now.identity);
}

export async function copyDatabaseConsistently(
  source: string,
  target: string,
  options: DatabaseCopyOptions = {},
): Promise<DatabaseCopyResult> {
  if (exists(target)) return { status: "target-exists", detail: "the target already exists" };
  if (!exists(source)) return { status: "failed", detail: "the source database is missing" };
  let database: DatabaseSync | undefined;
  let published: FileIdentityResult;
  try {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    // The read-only open reads the header at once: a hot journal beside the source answers it with SQLITE_READONLY_ROLLBACK, which
    // the copy's own error would report only as a read-only database (#677).
    database = openDatabaseConnection(source, { readOnly: true });
    // The target becomes a database's name, so it is published as one: under its name lock, never over a file (#659 M-r2).
    writeDatabaseCopy(database, target, options.verifySnapshot);
    published = readFileIdentity(target);
  } catch (error) {
    return describeFailure(error);
  } finally {
    try {
      database?.close();
    } catch {
      // Closing a connection that failed to open cleanly must not mask the result.
    }
  }
  const read = await preflightDatabase(target);
  if (read.status !== "ok" || !read.identity) {
    // Under the name lock and only the file this copy published (rule M): a database another process made at the name
    // since stays with its WAL. Held or replaced: left for the user, as a failed removal was.
    removeDatabaseFiles(target, () => stillPublished(target, published));
    return { status: "integrity-failed", detail: "the copy could not be read back" };
  }
  return { status: "ok", identity: read.identity };
}

export type DatabaseRemoval = "removed" | "absent" | "kept";

/** Whether `path` names the file `meant` named: by file id when both have one, else by real path. */
function namesFile(
  path: string,
  meant: { readonly realPath: string; readonly fileId: DatabaseIdentity["fileId"] },
): boolean {
  const now = readFileIdentity(path);
  if (!now.ok) return false;
  if (meant.fileId !== null && now.identity.fileId !== null) return sameFileIdentity(meant, now.identity);
  return meant.realPath === now.identity.realPath;
}

/**
 * Removes a database the App made and no longer wants (#659 M-r2): a copy that did not take (`meant` is its identity,
 * so only that very file goes), or an orphan copy (no identity: a regular file, or only side files left). Under the
 * database name's lock (`removeDatabaseFiles`), in this child process, so the App's main process never loads SQLite;
 * `kept` when the file there is another one or the name is held.
 */
export function removeMadeDatabase(path: string, meant?: DatabaseIdentity): DatabaseRemoval {
  const there = lstatSync(path, { throwIfNoEntry: false });
  if (!there && (meant !== undefined || !SQLITE_SIDE_FILE_SUFFIXES.some((suffix) => exists(`${path}${suffix}`))))
    return "absent";
  const isTheOne = (): boolean => {
    const now = lstatSync(path, { throwIfNoEntry: false });
    return meant === undefined ? now === undefined || now.isFile() : namesFile(path, meant);
  };
  return removeDatabaseFiles(path, isTheOne) ? "removed" : "kept";
}
