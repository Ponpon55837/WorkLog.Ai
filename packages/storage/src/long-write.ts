/*
 * long(w) => U (`announceLongWrite`) before the write lock and given back last: one order everywhere, so no two long
 * writes wait for each other in a circle.
 *   wait(x)  = repeat { probe; busy => sleep } until free, or t >= min(D', max(begun(x), last announced(x)) + B)
 *   request  = wait(open) ; wait(write) ; write        D' = entered + D, one for the whole request
 * After a wait that ended without the lock none is waited for again (`runWaitedOut`).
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

/** Only time in which no long write is announced counts towards B; `deadline` (`performance.now()`) ends the wait anyway. */
export async function outwaitLongWrite<T>(path: string, deadline: number, attempt: () => T): Promise<T> {
  let until = Math.min(deadline, performance.now() + DEFAULT_BUSY_TIMEOUT_MS);
  for (let waited = false; ; waited = true) {
    const now = performance.now();
    // Read before the attempt: a long write that ends in between leaves the attempt a free lock, not a refusal.
    const announced = (waited || now >= until) && isLongWriteAnnounced(databaseName(path));
    if (announced) until = Math.min(deadline, now + DEFAULT_BUSY_TIMEOUT_MS);
    try {
      return attempt();
    } catch (error) {
      if (!isDatabaseBusyError(error)) throw error;
      if (now >= until) throw announced ? new LongWriteInProgressError({ cause: error }) : error;
    }
    await sleep(POLL_MS);
  }
}

export async function enterWrite<T>(db: DatabaseSync, deadline: number, write: () => T): Promise<Awaited<T>> {
  const name = databaseNameOf(db);
  if (name === undefined || db.isTransaction) return await write();
  try {
    await outwaitLongWrite(name, deadline, () => withoutBusyWait(db, () => db.exec("BEGIN IMMEDIATE; ROLLBACK")));
  } catch (error) {
    if (isDatabaseBusyError(error)) return await runWaitedOut(write, error);
    // Whatever else the probe met, the write meets it and answers for it.
  }
  return await write();
}

/** A connection that has a lock already only tries: the next in line has U and waits for that lock. */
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

/** `path` is for a connection the product did not open. */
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
