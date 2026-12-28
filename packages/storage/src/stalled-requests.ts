import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "@work-intelligence/shared";
import { readFor, UNDER_LOCK, writeFor, type WriteScope } from "./observation-stamp.js";
import type { Refusal } from "./policy-helper.js";
import { type GaveUp, runReadUpkeep } from "./read-upkeep.js";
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

/** The stalled requests of a queue as `r`: its one value is the cutoff, now − timeout. */
const stalledSql = ({ from, only }: RequestQueue): string =>
  `SELECT r.id FROM ${from} WHERE r.status = 'processing' AND r.started_at < ?${only ? ` AND ${only}` : ""}`;

const cutoffAt = (now: number): string => new Date(now - PROCESSING_TIMEOUT_MS).toISOString();

/**
 *   stalled(r) ⟺ processing(r) ∧ now − started_at(r) > timeout
 *   started_at(r) = max(claim, every read of its context and every write into it by the Agent)
 *
 * A stalled request is marked failed, so it can be tried again. Every read of a queue asks for this first, so with none
 * stalled it takes no lock, and it never waits for one: the next read finds what another writer kept this one from
 * marking, which the answer tells. A write that decides by a request's status, and the read of a context, ask inside the transaction that
 * writes: there the lock is held, so nothing is passed over.
 */
export function failStalledRequests(db: DatabaseSync, queue: RequestQueue, now = Date.now()): GaveUp {
  const { table, failureReason } = queue;
  const cutoff = cutoffAt(now);
  const stalled = stalledSql(queue);
  if (!db.prepare(`${stalled} LIMIT 1`).get(cutoff)) return undefined;
  const fail = `UPDATE ${table} SET status = 'failed', failure_reason = ?, completed_at = NULL WHERE id IN (${stalled})`;
  return runReadUpkeep(() =>
    withoutBusyWait(db, () => runImmediateTransaction(db, () => db.prepare(fail).run(failureReason, cutoff))),
  );
}

/**
 * The Agent wrote into the request or read its context, in the caller's write transaction: only a processing row moves,
 * so no status changes.
 */
export function markActive(db: DatabaseSync, { table }: RequestQueue, requestId: string, now = nowIso()): void {
  db.prepare(`UPDATE ${table} SET started_at = ? WHERE id = ? AND status = 'processing' AND started_at < ?`).run(
    now,
    requestId,
    now,
  );
}

/**
 * The context of a request, all of one snapshot. The Agent takes the request first: a stalled one fails, `claim` starts
 * one it may start, and a processing one is marked active.
 *
 *   answered without the lock ⟺ ¬stalled(r) ∧ read() ≠ undefined, both of one snapshot
 *
 * `read` answers undefined for a request that must be taken before it can be read. Only for that one and a stalled one
 * is the lock waited for, and the taking and the answer are one transaction. A processing request that has not stalled
 * answers the same while another writer holds the lock, and its mark is left to the next read.
 */
export function readContext<Answer, Identity extends object>(
  db: DatabaseSync,
  queue: RequestQueue,
  scope: WriteScope<Identity>,
  requestId: string,
  claim: (now: string) => void,
  read: () => Answer | undefined,
): Answer | Refusal<Identity> {
  const take = (): void => {
    const now = nowIso();
    failStalledRequests(db, queue);
    claim(now);
    markActive(db, queue, requestId, now);
  };
  const taken = (): Answer => {
    take();
    return read()!;
  };
  const row = db.prepare(`SELECT status FROM ${queue.table} WHERE id = ?`).get(requestId);
  if (row?.status === "processing")
    runReadUpkeep(() => withoutBusyWait(db, () => writeFor(db, scope, UNDER_LOCK, take)));
  const unlessStalled = (): Answer | undefined =>
    db.prepare(`${stalledSql(queue)} AND r.id = ?`).get(cutoffAt(Date.now()), requestId) ? undefined : read();
  return readFor(db, scope, unlessStalled) ?? writeFor(db, scope, UNDER_LOCK, taken);
}
