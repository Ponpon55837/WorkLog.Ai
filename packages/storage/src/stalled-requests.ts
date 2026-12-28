import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { throughIndex } from "./database-schema.js";
import { readFor, UNDER_LOCK, writeFor, type WriteScope } from "./observation-stamp.js";
import type { Refusal } from "./policy-helper.js";
import { prepared } from "./prepared-statements.js";
import { TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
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

export const AGENT_REVIEW_REQUESTS: RequestQueue = {
  table: "agent_review_requests",
  from: "agent_review_requests r",
  failureReason: "Agent 審查超過 30 分鐘仍未完成，可重新處理。",
};
export const CANDIDATE_REQUESTS: RequestQueue = {
  table: "knowledge_candidate_requests",
  from: throughIndex("idx_knowledge_candidate_requests_processing", "r"),
  failureReason: "Knowledge 候選整理超過 30 分鐘仍未完成，可重新處理。",
};
export const BACKFILL_REQUESTS: RequestQueue = {
  table: "metadata_backfill_requests",
  from: throughIndex("idx_metadata_backfill_requests_status", "r"),
  failureReason: "Metadata 回補超過 30 分鐘仍未完成，已標記為可重試；原有 Session 資料未被清除。",
  only: `(r.project_id IS NULL OR ${TRACKED_PROJECT_SQL("r")})`,
};
export const SYNTHESIS_REQUESTS: RequestQueue = {
  table: "report_synthesis_requests",
  from: throughIndex("idx_report_synthesis_requests_status", "r"),
  failureReason: "報告提煉超過 30 分鐘仍未完成，已標記為可重試；原始報告與既有摘要未受影響。",
};

const QUEUES: readonly RequestQueue[] = [
  AGENT_REVIEW_REQUESTS,
  CANDIDATE_REQUESTS,
  BACKFILL_REQUESTS,
  SYNTHESIS_REQUESTS,
];

/** The stalled requests of a queue as `r`: its one value is the cutoff, now − timeout. */
const stalledSql = ({ from, only }: RequestQueue): string =>
  `SELECT r.id FROM ${from} WHERE r.status = 'processing' AND r.started_at < ?${only ? ` AND ${only}` : ""}`;

const cutoffAt = (now: number): string => new Date(now - PROCESSING_TIMEOUT_MS).toISOString();

/** What marking leaves in a stalled request's row: the columns the UPDATE below writes, which its ledger reads there. */
const markedFailed = ({ failureReason }: RequestQueue) => ({
  status: "failed",
  failure_reason: failureReason,
  completed_at: null,
});

/**
 *   stalled(r) ⟺ processing(r) ∧ now − started_at(r) > timeout
 *   started_at(r) = max(claim, every read of its context and every write into it by the Agent)
 *
 * A stalled request is marked failed, so it can be tried again. Every read of a queue asks for this first, so with none
 * stalled it takes no lock, and it never waits for one: the next read finds what another writer kept this one from
 * marking, which the answer tells. A write that decides by a request's status, and the read of a context, ask inside
 * the transaction that writes: there the lock is held, so nothing is passed over.
 */
export function failStalledRequests(db: DatabaseSync, queue: RequestQueue, now = Date.now()): GaveUp {
  const { table, failureReason } = queue;
  const cutoff = cutoffAt(now);
  const stalled = stalledSql(queue);
  if (!prepared(db, `${stalled} LIMIT 1`).get(cutoff)) return undefined;
  const fail = `UPDATE ${table} SET status = 'failed', failure_reason = ?, completed_at = NULL WHERE id IN (${stalled})`;
  return runReadUpkeep(() =>
    withoutBusyWait(db, () => runImmediateTransaction(db, () => db.prepare(fail).run(failureReason, cutoff))),
  );
}

/**
 * A table's rows as `failStalledRequests` would leave them, without writing, so that for an export
 * export(db, now) = export(mark(db, now), now). Algorithm: one indexed read of the stalled ids, then O(1) per row.
 */
export function rowsAsMarked(db: DatabaseSync, table: string): (row: ProjectDataRow) => ProjectDataRow {
  const queue = QUEUES.find((candidate) => candidate.table === table);
  if (!queue) return (row) => row;
  const stalled = new Set(
    db
      .prepare(stalledSql(queue))
      .all(cutoffAt(Date.now()))
      .map((row) => row.id),
  );
  return (row) => (stalled.has(row.id as string) ? { ...row, ...markedFailed(queue) } : row);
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
