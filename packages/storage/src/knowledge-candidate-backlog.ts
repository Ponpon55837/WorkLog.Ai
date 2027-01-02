import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { rowVerificationSql } from "./query/session-index-sql.js";
import { LIVE_DECISION_SQL, SESSION_VERIFICATION_SQL } from "./query/validity.js";
import { CONTINUES_FAILED_LINK_SQL, INBOUND_LINK_COUNT_SQL } from "./query/link-candidates.js";
import { perTrackedProject } from "./query/single-candidate.js";
import { uncoveringStatusSql } from "./request-statuses.js";
import { statesSql } from "./session-verification.js";
import { CELLS, SUMMARY_DECISIONS } from "./stored-cells.js";
import { type KnowledgeCandidateBacklog, type KnowledgeCandidateBacklogCounts } from "@work-intelligence/core";
import { storedCaseSql, storedEntriesSql } from "./stored-cell-sql.js";

/** @internal test-only */
export const BACKLOG_SCORE_WEIGHTS = {
  decision: 2,
  decisionCap: 3,
  verificationRecovered: 3,
  inboundLink: 1.5,
  inboundLinkCap: 3,
  reread: 0.5,
  rereadCap: 5,
  citedByKnowledge: -1,
} as const;

/** Context and recall also log every Session they return, which would make recent Sessions look re-read. */
const DELIBERATE_READ_TOOL = "work_get_session";

export const HIGH_VALUE_MIN_SCORE = 1;
export const CONTEXT_BACKLOG_MIN_HIGH_VALUE = 5;
export const CONTEXT_BACKLOG_MIN_DAYS_SINCE_REQUEST = 7;

export interface BacklogSignals {
  confirmedDecisions: number;
  verificationRecovered: boolean;
  inboundLinks: number;
  rereads: number;
  citedByKnowledge: boolean;
}

export interface BacklogSession {
  id: string;
  projectId: string;
  completedAt: string;
  score: number;
}

type BacklogRow = {
  id: string;
  project_id: string;
  completed_at: string;
  confirmed_decisions: number;
  verification_recovered: number;
  inbound_links: number;
  rereads: number;
  cited_by_knowledge: number;
};

const WEIGHTS = BACKLOG_SCORE_WEIGHTS;
const SOURCE_CELL = CELLS.knowledge_candidate_requests.source_session_ids_json;
const SOURCES = storedEntriesSql("r.source_session_ids_json", SOURCE_CELL);

// Decisions that predate session_decisions were never subject to review, so they count as confirmed.
const LEGACY_DECISION_COUNT = storedCaseSql("s.work_summary_json", SUMMARY_DECISIONS, {
  value: "IFNULL(json_array_length(s.work_summary_json, '$.decisions'), 0)",
  absent: "0",
  unreadable: "0",
});

function compareBacklogSessions(left: BacklogSession, right: BacklogSession): number {
  return (
    right.score - left.score ||
    right.completedAt.localeCompare(left.completedAt) ||
    (right.id < left.id ? -1 : right.id > left.id ? 1 : 0)
  );
}

/** @internal test-only */
export function scoreBacklogSession(signals: BacklogSignals): number {
  return (
    Math.min(signals.confirmedDecisions, WEIGHTS.decisionCap) * WEIGHTS.decision +
    (signals.verificationRecovered ? WEIGHTS.verificationRecovered : 0) +
    Math.min(signals.inboundLinks, WEIGHTS.inboundLinkCap) * WEIGHTS.inboundLink +
    Math.min(signals.rereads, WEIGHTS.rereadCap) * WEIGHTS.reread +
    (signals.citedByKnowledge ? WEIGHTS.citedByKnowledge : 0)
  );
}

/**
 * Each live Session of the tracked projects (or of one project) without a candidate request, with its signals. The
 * Sessions are walked through the project's live-Session index, the tracked project ids driving (`perTrackedProject`),
 * and every signal is a seek of the Session's own index in a subquery of its own, a related Session read by its key:
 * cost one seek per signal per Session walked.
 */
export function loadUncoveredBacklogSessions(db: DatabaseSync, projectId?: string): BacklogSession[] {
  const requests = projectId
    ? `${throughIndex("idx_knowledge_candidate_requests_project", "r")} CROSS JOIN json_each(${SOURCES}) j
      WHERE r.project_id = ? AND`
    : `knowledge_candidate_requests r NOT INDEXED CROSS JOIN json_each(${SOURCES}) j WHERE`;
  const parameters = projectId ? [projectId, projectId] : [];
  const rows = db
    .prepare(
      `SELECT s.id, s.project_id, s.completed_at,
         COALESCE(
           (SELECT SUM(d.review_status = 'confirmed' OR (d.review_status = 'pending' AND d.origin <> 'agent_autonomous'))
            FROM ${throughIndex("idx_session_decisions_session_position", "d")}
            WHERE d.session_id = s.id AND ${LIVE_DECISION_SQL("d")}),
           ${LEGACY_DECISION_COUNT}
         ) AS confirmed_decisions,
         (
           EXISTS (
             SELECT 1 FROM ${throughIndex("idx_session_verification_updates_session", "u")}
             WHERE u.session_id = s.id
               AND ${rowVerificationSql("u.previous_json")} = 'failed'
               AND ${rowVerificationSql("u.resulting_json")} IN ${statesSql("passes")}
           )
           OR (
             ${SESSION_VERIFICATION_SQL("s")} IN ${statesSql("passes")}
             AND EXISTS (
               ${CONTINUES_FAILED_LINK_SQL}
             )
           )
         ) AS verification_recovered,
         (
           ${INBOUND_LINK_COUNT_SQL}
         ) AS inbound_links,
         (
           SELECT COUNT(*) FROM (
             SELECT 1 FROM ${throughIndex("idx_agent_read_audit_records_record", "a")}
             WHERE a.record_type = 'session' AND a.record_id = s.id
               AND (SELECT au.tool FROM ${throughIndex("sqlite_autoindex_agent_read_audit_1", "au")} WHERE au.id = a.audit_id)
                 = '${DELIBERATE_READ_TOOL}'
             LIMIT ${WEIGHTS.rereadCap}
           )
         ) AS rereads,
         EXISTS (SELECT 1 FROM ${throughIndex("idx_knowledge_session_updated", "k")} WHERE k.session_id = s.id) AS cited_by_knowledge
       FROM ${projectId ? throughIndex("idx_sessions_project_voided_completed", "s") : perTrackedProject("idx_sessions_project_voided_completed", "s")}
       WHERE ${projectId ? "s.project_id = ? AND" : ""} s.voided_at IS NULL
         AND s.id NOT IN (
           SELECT j.value FROM ${requests} r.status NOT IN ${uncoveringStatusSql("knowledge_candidate_requests")}
             AND j.value IS NOT NULL
         )`,
    )
    .all(...parameters) as BacklogRow[];
  return rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    completedAt: row.completed_at,
    score: scoreBacklogSession({
      confirmedDecisions: row.confirmed_decisions,
      verificationRecovered: row.verification_recovered === 1,
      inboundLinks: row.inbound_links,
      rereads: row.rereads,
      citedByKnowledge: row.cited_by_knowledge === 1,
    }),
  }));
}

/** Per project, its requests that cover Sessions nobody can name: their source list cannot be read. O(requests). */
export function countUnreadableRequests(db: DatabaseSync, projectId?: string): ReadonlyMap<string, number> {
  const rows = db
    .prepare(
      `SELECT r.project_id AS projectId, COUNT(*) AS count
       FROM ${projectId ? throughIndex("idx_knowledge_candidate_requests_project", "r") : "knowledge_candidate_requests r NOT INDEXED"}
       WHERE ${projectId ? "r.project_id = ? AND" : ""} r.status NOT IN ${uncoveringStatusSql("knowledge_candidate_requests")}
         AND ${storedCaseSql("r.source_session_ids_json", SOURCE_CELL, { value: "0", absent: "0", unreadable: "1" })}
       GROUP BY r.project_id`,
    )
    .all(...(projectId ? [projectId] : [])) as Array<{ projectId: string; count: number }>;
  return new Map(rows.map((row) => [row.projectId, row.count]));
}

/** @internal test-only */
export function selectTopBacklogSessions(sessions: readonly BacklogSession[], limit: number): BacklogSession[] {
  const top: BacklogSession[] = [];
  for (const session of sessions) {
    if (top.length === limit && compareBacklogSessions(session, top[limit - 1]!) >= 0) {
      continue;
    }
    let low = 0;
    let high = top.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (compareBacklogSessions(top[middle]!, session) <= 0) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    top.splice(low, 0, session);
    if (top.length > limit) {
      top.pop();
    }
  }
  return top;
}

export function selectRequestSessions(
  sessions: readonly BacklogSession[],
  limit: number,
  highValueOnly: boolean,
): BacklogSession[] {
  const highValue = sessions.filter((session) => session.score >= HIGH_VALUE_MIN_SCORE);
  if (highValue.length > 0) return selectTopBacklogSessions(highValue, limit);
  return highValueOnly ? [] : selectTopBacklogSessions(sessions, limit);
}

export function summarizeBacklog(
  sessions: readonly BacklogSession[],
  unreadableRequests: number | undefined,
  excluded: ReadonlySet<string> = new Set(),
): KnowledgeCandidateBacklogCounts {
  let uncoveredSessions = 0;
  let highValueSessions = 0;
  for (const session of sessions) {
    if (excluded.has(session.id)) continue;
    uncoveredSessions += 1;
    if (session.score >= HIGH_VALUE_MIN_SCORE) highValueSessions += 1;
  }
  return { uncoveredSessions, highValueSessions, ...(unreadableRequests ? { unreadableRequests } : {}) };
}

export function summarizeBacklogByProject(
  sessions: readonly BacklogSession[],
  unreadable: ReadonlyMap<string, number>,
): KnowledgeCandidateBacklog[] {
  const byProject = new Map<string, BacklogSession[]>();
  for (const session of sessions) {
    const group = byProject.get(session.projectId);
    if (group) group.push(session);
    else byProject.set(session.projectId, [session]);
  }
  return [...byProject].map(([projectId, group]) => ({
    projectId,
    ...summarizeBacklog(group, unreadable.get(projectId)),
  }));
}
