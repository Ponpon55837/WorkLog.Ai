import type { DatabaseSync } from "node:sqlite";
import type { AgentReviewedKnowledge, Completeness } from "@work-intelligence/core";
import { readDatabaseId, runKeysetMerged, type KeysetPlan, type KeysetSpec } from "./query/keyset.js";

type ReviewedKnowledgeRow = {
  id: string;
  item_id: string;
  verdict: AgentReviewedKnowledge["verdict"];
  reason: string;
  decided_at: string;
  request_id: string;
  knowledge_id: string | null;
};

/**
 * A standing verdict: the newest applied, not overturned Agent verdict on a Knowledge item that still exists in its
 * project. "Newest" compares `(decided_at, id)`, the list's own key, so the row that stands is the row the list shows.
 */
const STANDING_SQL = `i.project_id = ? AND i.item_kind = 'knowledge' AND i.outcome = 'applied' AND i.overturned_at IS NULL
  AND EXISTS (SELECT 1 FROM knowledge k WHERE k.id = i.item_id AND k.project_id = i.project_id)
  AND NOT EXISTS (
    SELECT 1 FROM agent_review_request_items later
    WHERE later.project_id = i.project_id AND later.item_kind = 'knowledge' AND later.item_id = i.item_id
      AND later.outcome = 'applied' AND later.overturned_at IS NULL
      AND (later.decided_at > i.decided_at OR (later.decided_at = i.decided_at AND later.id > i.id)))`;

/**
 * Standing verdicts, latest first. A display key, not a walk key: an overturn removes a row and a later verdict on the
 * same Knowledge replaces it, but `decided_at` and `id` of a row never change.
 */
const REVIEWED_KNOWLEDGE: KeysetSpec<ReviewedKnowledgeRow> = {
  name: "agentReview.reviewedKnowledge",
  version: 1,
  columns: [
    { sql: "i.decided_at", direction: "desc", kind: "timestamp", read: (row) => row.decided_at },
    { sql: "i.id", direction: "desc", kind: "id", read: (row) => row.id },
  ],
  defaultLimit: 50,
  maxLimit: 200,
};

export type ReviewedKnowledgePage =
  | { rows: ReviewedKnowledgeRow[]; completeness: Completeness; total?: number }
  | { outcome: "invalid_cursor"; reason: string };

/**
 * One page of standing verdicts, and on the first page (no cursor) their exact count. Each project is read through
 * `idx_agent_review_items_project_kind_decided (project_id, item_kind, decided_at DESC, id DESC)` in key order and the
 * pages are merged, so a page costs the page size per project.
 */
export function readReviewedKnowledgePage(
  db: DatabaseSync,
  projectId: string | undefined,
  request: { cursor?: string; limit?: number },
): ReviewedKnowledgePage {
  const projects = projectId
    ? [projectId]
    : (db.prepare("SELECT id FROM projects WHERE status = 'tracked' ORDER BY id").all() as Array<{ id: string }>).map(
        (row) => row.id,
      );
  const page = runKeysetMerged(
    db,
    REVIEWED_KNOWLEDGE,
    { ...request, filter: { projectId: projectId ?? "" } },
    projects,
    (plan: KeysetPlan, project) => ({
      sql: `SELECT i.id, i.item_id, i.verdict, i.reason, i.decided_at, i.request_id, i.knowledge_id
            FROM agent_review_request_items i
            WHERE ${STANDING_SQL} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [project, ...plan.whereParameters],
    }),
    { databaseId: readDatabaseId(db) },
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  // A cursor call continues the list alone; the count belongs to the first page.
  if (request.cursor) return { rows: page.items, completeness: page.completeness };
  const count = db.prepare(`SELECT COUNT(*) AS total FROM agent_review_request_items i WHERE ${STANDING_SQL}`);
  let total = 0;
  for (const project of projects) total += (count.get(project) as { total: number }).total;
  return { rows: page.items, completeness: page.completeness, total };
}
