import type { DatabaseSync } from "node:sqlite";
import { KEYSET_CURSOR_SHAPES, type AgentReviewedKnowledge, type Completeness } from "@work-intelligence/core";
import { effectiveDecisionIdSql } from "./agent-decision-order.js";
import { throughIndex } from "./database-schema.js";
import { readDatabaseId, runKeysetMerged, type KeysetPlan, type KeysetSpec } from "./query/keyset.js";

type ReviewedKnowledgeRow = {
  id: string;
  item_id: string;
  verdict: AgentReviewedKnowledge["verdict"];
  reason: string;
  decided_at: string;
  request_id: string;
  knowledge_id: string | null;
  walk_seq: number;
};

/**
 * A standing verdict: the effective Agent decision (`agent-decision-order.ts`) on a Knowledge item that still exists in
 * its project. The list, its count and the reversal all name the same row.
 */
const STANDING_SQL = `i.project_id = ? AND i.item_kind = 'knowledge' AND i.outcome = 'applied' AND i.overturned_at IS NULL
  AND EXISTS (SELECT 1 FROM knowledge k WHERE k.id = i.item_id AND k.project_id = i.project_id)
  AND i.id = ${effectiveDecisionIdSql("i.project_id", "i.item_kind", "i.item_id")}`;

/**
 * Standing verdicts, latest first. A display list: an overturn removes a row and a later verdict on the same Knowledge
 * replaces it.
 */
const REVIEWED_KNOWLEDGE: KeysetSpec<ReviewedKnowledgeRow> = {
  ...KEYSET_CURSOR_SHAPES.reviewedKnowledge,
  class: "display",
  columns: [
    { sql: "i.decided_at", direction: "desc", kind: "timestamp", read: (row) => row.decided_at },
    { sql: "i.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: 50,
  maxLimit: 200,
};

export type ReviewedKnowledgePage =
  | {
      rows: ReviewedKnowledgeRow[];
      completeness: Completeness;
      total?: number;
      /** The database identity the page was read from (Knowledge revisions carry it). */
      databaseId: string;
    }
  | { outcome: "invalid_cursor"; reason: string };

/**
 * One page of standing verdicts, and on the first page (no cursor) their exact count. Every statement names its index
 * (`throughIndex`): with planner statistics of different ages on this table (an upgraded analyzed 1.7 file, or a file
 * analyzed while small) the planner took `idx_agent_review_items_item` for the page and sorted every decision of the
 * project, and the same index for the per-item seek; both grew with the history. Each project is read through
 * `idx_agent_review_items_project_kind_decided (project_id, item_kind, decided_at DESC, walk_seq DESC)` in key order and the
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
  const scope = { databaseId: readDatabaseId(db) };
  const page = runKeysetMerged(
    db,
    REVIEWED_KNOWLEDGE,
    { ...request, filter: { projectId: projectId ?? "" } },
    projects,
    (plan: KeysetPlan, project) => ({
      sql: `SELECT i.id, i.item_id, i.verdict, i.reason, i.decided_at, i.request_id, i.knowledge_id, i.walk_seq
            FROM ${throughIndex("idx_agent_review_items_project_kind_decided", "i")}
            WHERE ${STANDING_SQL} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [project, ...plan.whereParameters],
    }),
    scope,
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  // A cursor call continues the list alone; the count belongs to the first page.
  if (request.cursor) return { rows: page.items, completeness: page.completeness, databaseId: scope.databaseId };
  // The partial index holds exactly the applied, standing rows: the count reads those, not every decision.
  const count = db.prepare(
    `SELECT COUNT(*) AS total FROM ${throughIndex("idx_agent_review_items_effective", "i")} WHERE ${STANDING_SQL}`,
  );
  let total = 0;
  for (const project of projects) total += (count.get(project) as { total: number }).total;
  return { rows: page.items, completeness: page.completeness, total, databaseId: scope.databaseId };
}
