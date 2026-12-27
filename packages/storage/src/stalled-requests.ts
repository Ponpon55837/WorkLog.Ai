import type { DatabaseSync } from "node:sqlite";
import { runReadUpkeep } from "./read-upkeep.js";
import { runImmediateTransaction, withoutBusyWait } from "./sqlite-transaction.js";

const PROCESSING_TIMEOUT_MS = 30 * 60 * 1000;

export interface RequestQueue {
  readonly table:
    | "agent_review_requests"
    | "knowledge_candidate_requests"
    | "metadata_backfill_requests"
    | "report_synthesis_requests";
  /** The table as `r` in a FROM, through the index that finds its processing requests where it has one. */
  readonly from: string;
  /** What the user reads on a request that stalled. */
  readonly failureReason: string;
  /** A condition on the row as `r`: the requests it leaves out stay as they are. */
  readonly only?: string;
}

/**
 * A request stalls when it has been processed for longer than the timeout: it is marked failed, so it can be tried
 * again. Every read of a queue asks for this first, so with none stalled it takes no lock, and it never waits for one:
 * the next read finds what another writer kept this one from marking. A write that decides by a request's status asks
 * inside its own transaction: there the lock is held, so nothing is passed over.
 */
export function failStalledRequests(
  db: DatabaseSync,
  { table, from, failureReason, only }: RequestQueue,
  now = Date.now(),
): void {
  const cutoff = new Date(now - PROCESSING_TIMEOUT_MS).toISOString();
  const stalled = `SELECT r.id FROM ${from}
    WHERE r.status = 'processing' AND r.started_at <= ?${only ? ` AND ${only}` : ""}`;
  if (!db.prepare(`${stalled} LIMIT 1`).get(cutoff)) return;
  const fail = `UPDATE ${table} SET status = 'failed', failure_reason = ?, completed_at = NULL WHERE id IN (${stalled})`;
  runReadUpkeep(() =>
    withoutBusyWait(db, () => runImmediateTransaction(db, () => db.prepare(fail).run(failureReason, cutoff))),
  );
}
