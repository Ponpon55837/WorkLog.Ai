/*
 * Long writes (#659): an upgrade, a permanent deletion, an import, a rewrite of the file. Each holds the write lock for
 * as long as the data is large, so each announces itself first (U, `announceLongWrite`) and gives U back last:
 *
 *   long(w) => U before the write lock, one order everywhere, so no two of them wait for each other in a circle
 *   wait(save) = busy and announced ? until min(the lock is free, D) : its connection's own wait
 *
 * D is one deadline for all a save waits for (`withWaitDeadline`): opening the database, another's announcement, the lock.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";
import {
  announceLongWrite,
  databaseName,
  databaseNameOf,
  DEFAULT_BUSY_TIMEOUT_MS,
  isLongWriteAnnounced,
} from "./database-open.js";
import { hasSqliteBusyCode, isDatabaseBusyError, LongWriteInProgressError } from "./sqlite-errors.js";

/** Below the 60 s a client of the MCP TypeScript SDK gives a tool call. */
export const SAVE_WAIT_MS = 45_000;

const deadlines = new AsyncLocalStorage<number>();

/** The connections whose own long write is announced: what they wait for is not their own announcement. */
const announcing = new WeakSet<DatabaseSync>();

/** Everything `operation` waits for, also after an `await`, ends `ms` from now, or earlier when a caller said so. */
export function withWaitDeadline<T>(ms: number, operation: () => T): T {
  return deadlines.run(Math.min(deadlines.getStore() ?? Infinity, performance.now() + ms), operation);
}

/** `ms`, or what the caller's deadline leaves of it. */
export function waitLeft(ms: number): number {
  return Math.max(0, Math.min(ms, (deadlines.getStore() ?? Infinity) - performance.now()));
}

function busyTimeoutOf(db: DatabaseSync): number {
  return Number((db.prepare("PRAGMA busy_timeout").get() as { timeout?: number } | undefined)?.timeout ?? 0);
}

export function usesExclusiveLocking(db: DatabaseSync): boolean {
  const row = db.prepare("PRAGMA locking_mode").get() as { locking_mode?: string } | undefined;
  return row?.locking_mode?.toLowerCase() === "exclusive";
}

/**
 * `attempt(atMostMs)` again while it finds the database busy and a long write is announced. It fails only after a whole
 * attempt with nobody announcing: the attempt during which a long write ended is followed by one more, since others that
 * waited for it may go first.
 */
function outwait<T>(announced: () => boolean, attempt: (atMostMs: number) => T): T {
  const deadline = performance.now() + waitLeft(SAVE_WAIT_MS);
  for (let before = false; ;) {
    try {
      return attempt(Math.max(0, deadline - performance.now()));
    } catch (error) {
      if (!hasSqliteBusyCode(error)) throw error;
      const now = announced();
      if (!now && !before) throw error;
      if (performance.now() >= deadline) throw new LongWriteInProgressError({ cause: error });
      before = now;
    }
  }
}

/** Opens `path` by `open(busyTimeoutMs)`, waiting out a long write that keeps every other connection off the file. */
export function openOutwaiting(path: string, open: (busyTimeoutMs: number) => DatabaseSync): DatabaseSync {
  return outwait(
    () => path !== ":memory:" && isLongWriteAnnounced(databaseName(path)),
    (atMostMs) => {
      if (atMostMs >= DEFAULT_BUSY_TIMEOUT_MS) return open(DEFAULT_BUSY_TIMEOUT_MS);
      const db = open(atMostMs);
      db.prepare(`PRAGMA busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`).run();
      return db;
    },
  );
}

/**
 * `BEGIN IMMEDIATE`, waiting out another's long write. A connection that does not wait for a lock does not wait here, and
 * one that announced its own waits as it always does: the time its backup or rewrite took is not a wait of the caller.
 */
export function beginImmediate(db: DatabaseSync): void {
  if (announcing.has(db)) return db.exec("BEGIN IMMEDIATE");
  const name = databaseNameOf(db);
  outwait(
    () => name !== undefined && busyTimeoutOf(db) > 0 && isLongWriteAnnounced(name),
    (atMostMs) => {
      if (atMostMs >= DEFAULT_BUSY_TIMEOUT_MS) return db.exec("BEGIN IMMEDIATE");
      const own = busyTimeoutOf(db);
      db.prepare(`PRAGMA busy_timeout = ${Math.trunc(Math.min(own, atMostMs))}`).run();
      try {
        db.exec("BEGIN IMMEDIATE");
      } finally {
        db.prepare(`PRAGMA busy_timeout = ${own}`).run();
      }
    },
  );
}

/**
 * U on the name of `path`, once no other process has it; `LongWriteInProgressError` when `waitMs` pass first. A
 * connection that has a lock already only tries: the next in line has U and waits for that lock, so waiting for it
 * would be a circle.
 */
function announce(db: DatabaseSync, path: string, waitMs: number): DatabaseSync | undefined {
  const holdsLock = db.isTransaction || usesExclusiveLocking(db);
  try {
    return announceLongWrite(path, holdsLock ? 0 : waitLeft(waitMs));
  } catch (error) {
    if (!isDatabaseBusyError(error)) throw error;
    if (holdsLock) return undefined;
    throw new LongWriteInProgressError({ cause: error });
  }
}

/**
 * Runs `operation`, a long write on `db`, announced from before its first lock until it returns; one inside another is
 * under the first one's announcement. `path` is for a connection the product did not open.
 */
export function duringLongWrite<T>(
  db: DatabaseSync,
  operation: () => T,
  { path = databaseNameOf(db), waitMs = SAVE_WAIT_MS }: { path?: string; waitMs?: number } = {},
): T {
  if (path === undefined || announcing.has(db)) return operation();
  const announcement = announce(db, path, waitMs);
  announcing.add(db);
  try {
    return operation();
  } finally {
    announcing.delete(db);
    announcement?.close();
  }
}

/**
 * Announces every write of `db` until it closes, for a command that keeps everyone else off the file for its whole life.
 * It does not wait: SQLite's busy error when another long write is announced.
 */
export function announceUntilClosed(db: DatabaseSync): void {
  const name = databaseNameOf(db);
  if (name === undefined || announcing.has(db)) return;
  const announcement = announceLongWrite(name, 0);
  if (!announcement) return;
  announcing.add(db);
  const close = db.close.bind(db);
  db.close = () => {
    try {
      close();
    } finally {
      announcement.close();
    }
  };
}
