import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { throughIndex } from "./database-schema.js";
import { readFor, UNDER_LOCK, writeFor, type WriteScope } from "./observation-stamp.js";
import type { Refusal } from "./policy-helper.js";
import { prepared } from "./prepared-statements.js";
import { TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import { type GaveUp, runReadUpkeep } from "./read-upkeep.js";
import { openStatusSql } from "./request-statuses.js";
import { runImmediateTransaction, withoutBusyWait } from "./sqlite-transaction.js";

const PROCESSING_TIMEOUT_MS = 30 * 60 * 1000;

export interface RequestQueue {
  readonly table:
    | "agent_review_requests"
    | "knowledge_candidate_requests"
    | "metadata_backfill_requests"
    | "report_synthesis_requests";
  /** The table as `r` in a FROM, through the index that finds its processing requests: of every project, and of one. */
  readonly from: string;
  readonly ofProject: string;
  /** What the user reads on a request that stalled. */
  readonly failureReason: string;
  /** A condition on the row as `r`: the requests it leaves out stay as they are. */
  readonly only?: string;
}

export const AGENT_REVIEW_REQUESTS: RequestQueue = {
  table: "agent_review_requests",
  from: throughIndex("idx_agent_review_requests_open_project", "r"),
  ofProject: throughIndex("idx_agent_review_requests_open_project", "r"),
  failureReason: "Agent 審查超過 30 分鐘仍未完成，可重新處理。",
  only: `r.status IN ${openStatusSql("agent_review_requests")}`,
};
export const CANDIDATE_REQUESTS: RequestQueue = {
  table: "knowledge_candidate_requests",
  from: throughIndex("idx_knowledge_candidate_requests_processing", "r"),
  ofProject: throughIndex("idx_knowledge_candidate_requests_project", "r"),
  failureReason: "Knowledge 候選整理超過 30 分鐘仍未完成，可重新處理。",
};
export const BACKFILL_REQUESTS: RequestQueue = {
  table: "metadata_backfill_requests",
  from: throughIndex("idx_metadata_backfill_requests_status", "r"),
  ofProject: throughIndex("idx_metadata_backfill_requests_scope", "r"),
  failureReason: "Metadata 回補超過 30 分鐘仍未完成，已標記為可重試；原有 Session 資料未被清除。",
  only: `(r.project_id IS NULL OR ${TRACKED_PROJECT_SQL("r")})`,
};
export const SYNTHESIS_REQUESTS: RequestQueue = {
  table: "report_synthesis_requests",
  from: throughIndex("idx_report_synthesis_requests_status", "r"),
  ofProject: throughIndex("idx_report_synthesis_requests_list", "r"),
  failureReason: "報告提煉超過 30 分鐘仍未完成，已標記為可重試；原始報告與既有摘要未受影響。",
};

const QUEUES: readonly RequestQueue[] = [
  AGENT_REVIEW_REQUESTS,
  CANDIDATE_REQUESTS,
  BACKFILL_REQUESTS,
  SYNTHESIS_REQUESTS,
];

/** The stalled requests of a queue as `r`, or with `given` of the project bound first; then the cutoff, now − timeout. */
const stalledSql = ({ from, ofProject, only }: RequestQueue, given = false): string =>
  `SELECT r.id FROM ${given ? `${ofProject} WHERE r.project_id = ? AND` : `${from} WHERE`}
     r.status = 'processing' AND r.started_at < ?${only ? ` AND ${only}` : ""}`;

const cutoffAt = (now: number): string => new Date(now - PROCESSING_TIMEOUT_MS).toISOString();

/** Which of a queue's stalled requests, and the instant they are judged at: every project's and now, unless given. */
export interface StalledScope {
  readonly projectId?: string;
  readonly now?: number;
}

/** What is bound to `stalledSql`. */
const stalledValues = ({ projectId, now = Date.now() }: StalledScope): string[] => [
  ...(projectId === undefined ? [] : [projectId]),
  cutoffAt(now),
];

/** What marking leaves in a stalled request's row: the columns the UPDATE below writes, which its ledger reads there. */
const markedFailed = ({ failureReason }: RequestQueue) => ({
  status: "failed" as const,
  failure_reason: failureReason,
  completed_at: null,
});

/**
 *   stalled(r, t) ⟺ processing(r) ∧ t − started_at(r) > timeout
 *   started_at(r) = max(claim, every read of its context and every write into it by the Agent)
 *
 * A stalled request is marked failed, so it can be tried again. Every read of a queue asks for this first, of the
 * project it is about where it is about one. That is upkeep: with none stalled it takes no lock, it never waits for
 * one, and what the read tells comes from `asMarkedAt`, marked or not. A write that decides by a request's status, and
 * the read of a context, ask inside the transaction that writes: there the lock is held, so nothing is passed over.
 */
export function failStalledRequests(db: DatabaseSync, queue: RequestQueue, scope: StalledScope = {}): GaveUp {
  const { table, failureReason } = queue;
  const values = stalledValues(scope);
  const stalled = stalledSql(queue, scope.projectId !== undefined);
  if (!prepared(db, `${stalled} LIMIT 1`).get(...values)) return undefined;
  const fail = `UPDATE ${table} SET status = 'failed', failure_reason = ?, completed_at = NULL WHERE id IN (${stalled})`;
  return runReadUpkeep(() =>
    withoutBusyWait(db, () => runImmediateTransaction(db, () => db.prepare(fail).run(failureReason, ...values))),
  );
}

/** A queue as it is once its stalled requests are marked. */
export interface AsMarked {
  /** Those still to be marked: stored as processing, told as failed. */
  readonly stalled: ReadonlySet<string>;
  /** A row of the queue as marking leaves it. */
  row<Row extends { id?: unknown }>(row: Row): Row;
}

/**
 * The state every read tells, without writing: read(db, t) = read(mark(db, t)). Asked in the snapshot whose rows it is
 * used on, so a request an Agent completed before that snapshot is told as completed. Algorithm: one indexed read of
 * the stalled ids, then O(1) per row.
 */
export function asMarkedAt(db: DatabaseSync, queue: RequestQueue, scope: StalledScope = {}): AsMarked {
  const found = prepared(db, stalledSql(queue, scope.projectId !== undefined)).all(...stalledValues(scope));
  const stalled = new Set(found.map((row) => row.id as string));
  const marked = markedFailed(queue);
  return { stalled, row: (row) => (stalled.has(row.id as string) ? { ...row, ...marked } : row) };
}

/** The status the request `r` is told as, where every stored one is read; bound to `idListJson(stalled)`. */
export const TOLD_STATUS_SQL = "CASE WHEN r.id IN (SELECT value FROM json_each(?)) THEN 'failed' ELSE r.status END";

/** The rows of any table as an export tells them: export(db, now) = export(mark(db, now), now). */
export function rowsAsMarked(db: DatabaseSync, table: string): (row: ProjectDataRow) => ProjectDataRow {
  const queue = QUEUES.find((candidate) => candidate.table === table);
  return queue ? asMarkedAt(db, queue).row : (row) => row;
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
