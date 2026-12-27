/*
 * Long writes (#659): an upgrade, a permanent deletion, an import, a rewrite of the file. Each holds the write lock for
 * as long as the data is large, so each announces itself first (U, `announceLongWrite`) and gives U back last:
 *
 *   long(w) => U before the write lock, one order everywhere, so no two of them wait for each other in a circle
 *   entry(request) = repeat { probe; busy and announced => sleep } until free, or not announced, or D has passed
 *   request        = entry ; write        the write runs in every case, and it alone answers for the request
 *
 * A request that writes waits at its entry, on a timer, so the thread goes on answering others. After it, everything
 * waits as its connection does, at most B = `DEFAULT_BUSY_TIMEOUT_MS` in one synchronous call. After an entry that ended
 * at D no lock is waited for again (`runWaitedOut`): what a call sent again is owed is read without one (`writeFor`),
 * and any other write says what is running.
 */
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import {
  announceLongWrite,
  databaseName,
  databaseNameOf,
  DEFAULT_BUSY_TIMEOUT_MS,
  isLongWriteAnnounced,
} from "./database-open.js";
import { isDatabaseBusyError, LongWriteInProgressError } from "./sqlite-errors.js";
import { hasWaitedOut, runWaitedOut, withoutBusyWait } from "./sqlite-transaction.js";

/** D: with one wait of a connection (B) after it, below the 60 s a client of the MCP TypeScript SDK gives a tool call. */
export const SAVE_WAIT_MS = 45_000;
const POLL_MS = 100;

/** The connections whose own long write is announced: what is inside it needs no announcement of its own. */
const announcing = new WeakSet<DatabaseSync>();

export function usesExclusiveLocking(db: DatabaseSync): boolean {
  const row = db.prepare("PRAGMA locking_mode").get() as { locking_mode?: string } | undefined;
  return row?.locking_mode?.toLowerCase() === "exclusive";
}

/**
 * `attempt(0)` again, `POLL_MS` apart and without holding the thread, while it finds the database at `path` busy and a
 * long write on it is announced; `LongWriteInProgressError` once `deadline` (`performance.now()`) has passed. Busy with
 * nobody announcing: `attempt(B)` once. The argument is how long the attempt may wait for a lock, in ms.
 */
export async function outwaitLongWrite<T>(path: string, deadline: number, attempt: (waitMs: number) => T): Promise<T> {
  for (;;) {
    try {
      return attempt(0);
    } catch (error) {
      if (!isDatabaseBusyError(error)) throw error;
      if (!isLongWriteAnnounced(databaseName(path))) return attempt(DEFAULT_BUSY_TIMEOUT_MS);
      if (performance.now() >= deadline) throw new LongWriteInProgressError({ cause: error });
    }
    await sleep(POLL_MS);
  }
}

/** `write`, a request's on `db`, once the write lock is free or nobody announced a long write, and at `deadline` at last. */
export async function enterWrite<T>(db: DatabaseSync, deadline: number, write: () => T): Promise<Awaited<T>> {
  const name = databaseNameOf(db);
  if (name === undefined || db.isTransaction) return await write();
  try {
    await outwaitLongWrite(name, deadline, () => withoutBusyWait(db, () => db.exec("BEGIN IMMEDIATE; ROLLBACK")));
  } catch (error) {
    if (error instanceof LongWriteInProgressError) return await runWaitedOut(write);
    // Whatever else the probe met, the write meets it and answers for it.
  }
  return await write();
}

/**
 * U on the name of `path`, once no other process has it; `LongWriteInProgressError` when `waitMs` pass first. A
 * connection that has a lock already only tries: the next in line has U and waits for that lock, so waiting for it
 * would be a circle.
 */
function announce(db: DatabaseSync, path: string, waitMs: number): DatabaseSync | undefined {
  const holdsLock = db.isTransaction || usesExclusiveLocking(db);
  try {
    return announceLongWrite(path, holdsLock || hasWaitedOut() ? 0 : waitMs);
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
  { path = databaseNameOf(db), waitMs = DEFAULT_BUSY_TIMEOUT_MS }: { path?: string; waitMs?: number } = {},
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
