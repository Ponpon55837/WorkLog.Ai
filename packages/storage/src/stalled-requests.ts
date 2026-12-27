import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "@work-intelligence/shared";
import { writeFor } from "./observation-stamp.js";
import { prepared } from "./prepared-statements.js";
import { runReadUpkeep } from "./read-upkeep.js";
import { runImmediateTransaction, withoutBusyWait } from "./sqlite-transaction.js";

type MemberDecision = Parameters<typeof writeFor>[1];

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
 * marking. A write that decides by a request's status asks inside its own transaction: there the lock is held, so
 * nothing is passed over.
 */
export function failStalledRequests(
  db: DatabaseSync,
  { table, from, failureReason, only }: RequestQueue,
  now = Date.now(),
): void {
  const cutoff = new Date(now - PROCESSING_TIMEOUT_MS).toISOString();
  const stalled = `SELECT r.id FROM ${from}
    WHERE r.status = 'processing' AND r.started_at < ?${only ? ` AND ${only}` : ""}`;
  if (!prepared(db, `${stalled} LIMIT 1`).get(cutoff)) return;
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
 * `markActive` for a read, which answers the same when another writer holds the lock: the mark is then left to the
 * next read. Returns `writeFor`'s refusal for a member folder whose project changed.
 */
export function markRead(db: DatabaseSync, queue: RequestQueue, requestId: string, decision?: MemberDecision) {
  let moved: ReturnType<typeof writeFor<void>> | undefined;
  runReadUpkeep(() =>
    withoutBusyWait(db, () => {
      moved = writeFor(db, decision, () => markActive(db, queue, requestId));
    }),
  );
  return moved;
}

/** A context read of a queue whose claim also resumes: a processing request is only marked, any other is claimed. */
export function takeRequest<Claimed>(
  db: DatabaseSync,
  queue: RequestQueue,
  { id, status }: { readonly id: string; readonly status: string },
  decision: MemberDecision | undefined,
  claim: () => Claimed,
) {
  return status === "processing" ? markRead(db, queue, id, decision) : writeFor(db, decision, claim);
}
