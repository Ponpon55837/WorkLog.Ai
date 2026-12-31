import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { KEYSET_CURSOR_SHAPES, type Completeness, type KnowledgeCandidateStatus } from "@work-intelligence/core";
import { keysetScope, runKeysetMerged, type KeysetFilter, type KeysetPlan, type KeysetSpec } from "./query/keyset.js";
import type { CandidateRow } from "./knowledge-candidates.js";
import { PROJECT_NAME_SQL, SESSION_TITLE_SQL, TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";
import { SOURCE_ADMITS_SQL } from "./query/validity.js";
import { throughIndex, type NamedReadIndex } from "./database-schema.js";

/** A list row carries the tail of its key. */
type CandidatePageRow = CandidateRow & { walk_seq: number };

const CANDIDATE_PAGE_DEFAULT = 50;
/**
 * One project's candidates through the list's index, so its page walks that index in key order; the project's name and
 * the Session's title are lookups by their keys, not joins the statistics ordered.
 */
function listSelect(index: NamedReadIndex): string {
  return `SELECT c.id, c.request_id, c.project_id, c.session_id, c.kind, c.title, c.body, c.tags_json,
    c.references_json, c.applies_to_json, c.rationale, c.status, c.knowledge_id, c.created_at, c.decided_at,
    c.overlaps_json, c.reviewed_by, c.review_reason, c.review_request_id, c.walk_seq,
    ${PROJECT_NAME_SQL("c")} AS project_name, ${SESSION_TITLE_SQL("c")} AS session_title
  FROM ${throughIndex(index, "c")}`;
}
const CANDIDATE_PAGE_MAX = 200;

/** Candidates of one status, newest first: a display list (people see pending candidates newest first). */
const CANDIDATES_BY_CREATED: KeysetSpec<CandidatePageRow> = {
  ...KEYSET_CURSOR_SHAPES.candidatesByCreated,
  class: "display",
  columns: [
    { sql: "c.created_at", direction: "desc", kind: "timestamp", read: (row) => row.created_at },
    { sql: "c.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: CANDIDATE_PAGE_DEFAULT,
  maxLimit: CANDIDATE_PAGE_MAX,
};

/**
 * Decided candidates, latest decision first. A display key, not a walk key: an overturn sends a row back to pending and
 * a later decision gives it a new time. Every decided row has a decision time (migration 47 and import fill old ones).
 */
const CANDIDATES_BY_DECIDED: KeysetSpec<CandidatePageRow> = {
  ...KEYSET_CURSOR_SHAPES.candidatesByDecided,
  class: "display",
  columns: [
    { sql: "c.decided_at", direction: "desc", kind: "timestamp", read: (row) => row.decided_at ?? row.created_at },
    { sql: "c.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: CANDIDATE_PAGE_DEFAULT,
  maxLimit: CANDIDATE_PAGE_MAX,
};

export interface CandidateListFilter {
  /** The one project asked for; without it, every tracked project. */
  projectId?: string;
  status: KnowledgeCandidateStatus;
  reviewedBy?: "agent";
}

export type CandidatePage =
  { items: CandidateRow[]; completeness: Completeness; total?: number } | { outcome: "invalid_cursor"; reason: string };

function listedProjects(db: DatabaseSync, projectId: string | undefined): string[] {
  if (projectId) return [projectId];
  return (db.prepare(`${TRACKED_PROJECT_IDS_SQL} ORDER BY p.id`).all() as Array<{ id: string }>).map((row) => row.id);
}

/**
 * The rows of one project the list holds, and the index whose key order is the list's. For a status list the scope is
 * an equality prefix of that index. The count of a decided status reads the index only; a proposed one is listed while
 * its source admits it, which costs it a row and a Session seek each.
 */
function scopeSql(filter: CandidateListFilter): { sql: string; parameters: SQLInputValue[]; index: NamedReadIndex } {
  if (filter.reviewedBy === "agent")
    return {
      sql: "c.project_id = ? AND c.reviewed_by = 'agent' AND c.status <> 'proposed'",
      parameters: [],
      index: "idx_knowledge_candidates_reviewed_by",
    };
  const ofStatus = "c.project_id = ? AND c.status = ?";
  return filter.status === "proposed"
    ? {
        sql: `${ofStatus} AND ${SOURCE_ADMITS_SQL("c")}`,
        parameters: [filter.status],
        index: "idx_knowledge_candidates_project_status",
      }
    : { sql: ofStatus, parameters: [filter.status], index: "idx_knowledge_candidates_project_status_decided" };
}

/**
 * One page of a candidate list, and on the first page (no cursor) its exact total. Each project is read through its own index in key order (pending:
 * `(project_id, status, created_at, walk_seq)`; decided: `(project_id, status, decided_at, walk_seq)`; Agent-reviewed:
 * `(project_id, reviewed_by, decided_at, walk_seq)`), and the pages are merged, so a page costs the page size per project.
 */
export function readCandidatePage(
  db: DatabaseSync,
  filter: CandidateListFilter,
  request: { cursor?: string; limit?: number },
): CandidatePage {
  const spec =
    filter.reviewedBy !== "agent" && filter.status === "proposed" ? CANDIDATES_BY_CREATED : CANDIDATES_BY_DECIDED;
  const projects = listedProjects(db, filter.projectId);
  const scope = scopeSql(filter);
  const keysetFilter: KeysetFilter =
    filter.reviewedBy === "agent"
      ? { projectId: filter.projectId ?? "", reviewedBy: "agent" }
      : { projectId: filter.projectId ?? "", status: filter.status };
  const page = runKeysetMerged(
    db,
    spec,
    { ...request, filter: keysetFilter },
    projects,
    (plan: KeysetPlan, projectId) => ({
      sql: `${listSelect(scope.index)} WHERE ${scope.sql} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [projectId, ...scope.parameters, ...plan.whereParameters],
    }),
    keysetScope(db),
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  // A cursor call continues the list alone; the total belongs to the first page.
  if (request.cursor) return { items: page.items, completeness: page.completeness };
  return { items: page.items, completeness: page.completeness, total: countCandidates(db, filter) };
}

/** How many the list of `filter` has. */
export function countCandidates(db: DatabaseSync, filter: CandidateListFilter): number {
  const { index, sql, parameters } = scopeSql(filter);
  const count = db.prepare(`SELECT COUNT(*) AS total FROM ${throughIndex(index, "c")} WHERE ${sql}`);
  return listedProjects(db, filter.projectId).reduce(
    (total, projectId) => total + (count.get(projectId, ...parameters) as { total: number }).total,
    0,
  );
}

/** How many of the proposed candidates the lists hold came from the Session: they leave the lists while it is voided. */
export function countProposedFrom(db: DatabaseSync, sessionId: string): number {
  const { total } = db
    .prepare(
      `SELECT COUNT(*) AS total FROM ${throughIndex("idx_knowledge_candidates_session", "c")}
       WHERE c.session_id = ? AND c.status = 'proposed' AND ${SOURCE_ADMITS_SQL("c")}`,
    )
    .get(sessionId) as { total: number };
  return total;
}
