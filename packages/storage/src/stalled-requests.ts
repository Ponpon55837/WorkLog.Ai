import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "@work-intelligence/shared";
import { readFor, UNDER_LOCK, writeFor, type WriteScope } from "./observation-stamp.js";
import type { Refusal } from "./policy-helper.js";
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
 *   stalled(r) ⟺ processing(r) ∧ now − started_at(r) > timeout
 *   started_at(r) = max(claim, every read of its context and every write into it by the Agent)
 *
 * A stalled request is marked failed, so it can be tried again. Every read of a queue asks for this first, so with none
 * stalled it takes no lock, and it never waits for one: the next read finds what another writer kept this one from
 * marking. A write that decides by a request's status, and the read of a context, ask inside the transaction that
 * writes: there the lock is held, so nothing is passed over.
 */
export function failStalledRequests(
  db: DatabaseSync,
  { table, from, failureReason, only }: RequestQueue,
  now = Date.now(),
): void {
  const cutoff = new Date(now - PROCESSING_TIMEOUT_MS).toISOString();
  const stalled = `SELECT r.id FROM ${from}
    WHERE r.status = 'processing' AND r.started_at < ?${only ? ` AND ${only}` : ""}`;
  if (!db.prepare(`${stalled} LIMIT 1`).get(cutoff)) return;
  const fail = `UPDATE ${table} SET status = 'failed', failure_reason = ?, completed_at = NULL WHERE id IN (${stalled})`;
  runReadUpkeep(() =>
    withoutBusyWait(db, () => runImmediateTransaction(db, () => db.prepare(fail).run(failureReason, cutoff))),
  );
}

/** The Agent wrote into the request or read its context: only a processing row moves, so no status changes. */
export function markActive(db: DatabaseSync, { table }: RequestQueue, requestId: string): void {
  const now = nowIso();
  runImmediateTransaction(db, () =>
    db
      .prepare(`UPDATE ${table} SET started_at = ? WHERE id = ? AND status = 'processing' AND started_at < ?`)
      .run(now, requestId, now),
  );
}

/**
 * `markActive` for a read, unless the request has stalled: then it is failed, and no mark brings it back. A read answers
 * the same when another writer holds the lock, and leaves both to the next one. A project the scope no longer allows is
 * not marked.
 */
export function markRead<Identity extends object>(
  db: DatabaseSync,
  queue: RequestQueue,
  scope: WriteScope<Identity>,
  requestId: string,
): void {
  runReadUpkeep(() =>
    withoutBusyWait(db, () =>
      writeFor(db, scope, UNDER_LOCK, () => {
        failStalledRequests(db, queue);
        markActive(db, queue, requestId);
      }),
    ),
  );
}

/**
 * The context of a request, all of one snapshot. `read` answers undefined for a request that must first be claimed: only
 * then is the lock waited for, and the claim and the answer are one transaction. After `claim`, `read` always answers.
 */
export function readContext<Answer, Identity extends object>(
  db: DatabaseSync,
  queue: RequestQueue,
  scope: WriteScope<Identity>,
  requestId: string,
  claim: () => void,
  read: () => Answer | undefined,
): Answer | Refusal<Identity> {
  const row = db.prepare(`SELECT status FROM ${queue.table} WHERE id = ?`).get(requestId);
  if (row?.status === "processing") markRead(db, queue, scope, requestId);
  const claimed = (): Answer => {
    failStalledRequests(db, queue);
    claim();
    return read()!;
  };
  return readFor(db, scope, read) ?? writeFor(db, scope, UNDER_LOCK, claimed);
}
