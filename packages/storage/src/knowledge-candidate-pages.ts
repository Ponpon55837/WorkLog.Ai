import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { KEYSET_CURSOR_SHAPES, type Completeness, type KnowledgeCandidateStatus } from "@work-intelligence/core";
import {
  readDatabaseId,
  runKeysetMerged,
  type KeysetFilter,
  type KeysetPlan,
  type KeysetSpec,
} from "./query/keyset.js";
import type { CandidateRow } from "./knowledge-candidates.js";
import { TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";

/** A list row carries the tail of its key. */
type CandidatePageRow = CandidateRow & { walk_seq: number };

const CANDIDATE_PAGE_DEFAULT = 50;
/** The candidate row first (CROSS JOIN keeps it the outer loop), so each project's page walks the list's index in order. */
const LIST_SELECT = `SELECT c.id, c.request_id, c.project_id, c.session_id, c.kind, c.title, c.body, c.tags_json,
    c.references_json, c.applies_to_json, c.rationale, c.status, c.knowledge_id, c.created_at, c.decided_at,
    c.overlaps_json, c.reviewed_by, c.review_reason, c.review_request_id, c.walk_seq, p.name AS project_name,
    s.title AS session_title
  FROM knowledge_candidates c
  CROSS JOIN projects p ON p.id = c.project_id
  LEFT JOIN sessions s ON s.id = c.session_id`;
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

/** The rows of one project the list holds. For a status list this is an equality prefix of its index, so the count reads the index only. */
function scopeSql(filter: CandidateListFilter): { sql: string; parameters: SQLInputValue[] } {
  return filter.reviewedBy === "agent"
    ? { sql: "c.project_id = ? AND c.reviewed_by = 'agent' AND c.status <> 'proposed'", parameters: [] }
    : { sql: "c.project_id = ? AND c.status = ?", parameters: [filter.status] };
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
      sql: `${LIST_SELECT} WHERE ${scope.sql} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [projectId, ...scope.parameters, ...plan.whereParameters],
    }),
    { databaseId: readDatabaseId(db) },
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  // A cursor call continues the list alone; the total belongs to the first page.
  if (request.cursor) return { items: page.items, completeness: page.completeness };
  const count = db.prepare(`SELECT COUNT(*) AS total FROM knowledge_candidates c WHERE ${scope.sql}`);
  let total = 0;
  for (const projectId of projects) total += (count.get(projectId, ...scope.parameters) as { total: number }).total;
  return { items: page.items, completeness: page.completeness, total };
}
