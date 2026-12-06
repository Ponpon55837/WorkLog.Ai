import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { SQLITE_SIDE_FILE_SUFFIXES } from "@work-intelligence/shared/database-path";
import { openDatabaseConnection, writeSnapshot } from "@work-intelligence/storage";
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

function removeBestEffort(path: string): void {
  for (const suffix of ["", ...SQLITE_SIDE_FILE_SUFFIXES]) {
    try {
      rmSync(`${path}${suffix}`, { force: true });
    } catch {
      // A leftover sidecar of a copy that was never published is harmless.
    }
  }
}

export async function copyDatabaseConsistently(
  source: string,
  target: string,
  options: DatabaseCopyOptions = {},
): Promise<DatabaseCopyResult> {
  if (exists(target)) return { status: "target-exists", detail: "the target already exists" };
  if (!exists(source)) return { status: "failed", detail: "the source database is missing" };
  let database: DatabaseSync | undefined;
  try {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    database = openDatabaseConnection(source, { readOnly: true });
    // A read first: a hot journal beside the source answers it with SQLITE_READONLY_ROLLBACK, which the copy's own error
    // reports only as a read-only database (#677).
    database.prepare("SELECT count(*) FROM sqlite_master").get();
    writeSnapshot(database, target, options.verifySnapshot);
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
    removeBestEffort(target);
    return { status: "integrity-failed", detail: "the copy could not be read back" };
  }
  return { status: "ok", identity: read.identity };
}
