import type { DatabaseSync } from "node:sqlite";
import { KEYSET_CURSOR_SHAPES, type AgentReviewedKnowledge, type Completeness } from "@work-intelligence/core";
import { effectiveDecisionIdSql } from "./agent-decision-order.js";
import { throughIndex } from "./database-schema.js";
import { TRACKED_PROJECT_IDS_SQL } from "./query/single-candidate.js";
import { keysetScope, runKeysetMerged, type KeysetPlan, type KeysetSpec } from "./query/keyset.js";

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
  AND (SELECT k.project_id FROM knowledge k WHERE k.id = i.item_id) = i.project_id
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
      /** The database identity the page was read from (Knowledge revisions carry it), read when first asked. */
      databaseId: string;
    }
  | { outcome: "invalid_cursor"; reason: string };

/**
 * One page of standing verdicts, and on the first page (no cursor) their exact count. Every statement names its index
 * (`throughIndex`): with planner statistics of different ages on this table (an upgraded analyzed 1.7 file, or a file
 * analyzed while small) the planner took `idx_agent_review_items_item` for the page and sorted every decision of the
 * project, and the same index for the per-item seek; both grew with the history. Each project is read through
 * `idx_agent_review_items_project_kind_decided (project_id, item_kind, decided_at DESC, walk_seq DESC)` in key order and the
 * pages are merged.
 *
 * Cost (a known limit, removed in Phase 3, where the list and the total read one source keyed by item): the walk
 * visits every decision in the page's time range and keeps the effective ones, so a page costs its size plus the
 * superseded decisions inside its range, per project (about 40 VM steps each, 44 on a cursor page). The count reads
 * every applied, not overturned decision, superseded ones included, and drops those the effective seek rejects (about
 * 37 steps per applied decision). Both are linear in that history; `read-budgets.test.ts` pins the constants. A
 * counter alone would fix the total and leave the page's skipping.
 */
export function readReviewedKnowledgePage(
  db: DatabaseSync,
  projectId: string | undefined,
  request: { cursor?: string; limit?: number },
): ReviewedKnowledgePage {
  const projects = projectId
    ? [projectId]
    : (db.prepare(`${TRACKED_PROJECT_IDS_SQL} ORDER BY p.id`).all() as Array<{ id: string }>).map((row) => row.id);
  const scope = keysetScope(db);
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
  if (request.cursor)
    return {
      rows: page.items,
      completeness: page.completeness,
      get databaseId() {
        return scope.databaseId;
      },
    };
  // The partial index holds the applied, not overturned decisions, superseded ones included: the count reads each of
  // them once and keeps those that are their item's effective decision; it never reads skipped or overturned ones.
  const count = db.prepare(
    `SELECT COUNT(*) AS total FROM ${throughIndex("idx_agent_review_items_effective", "i")} WHERE ${STANDING_SQL}`,
  );
  let total = 0;
  for (const project of projects) total += (count.get(project) as { total: number }).total;
  return {
    rows: page.items,
    completeness: page.completeness,
    total,
    get databaseId() {
      return scope.databaseId;
    },
  };
}
