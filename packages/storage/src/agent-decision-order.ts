import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PROJECT_DATA_EXPORT_COLUMNS, type AgentReviewItemKind } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { hashDatabase } from "./query/cursor-codec.js";
import { readConnectionDatabaseId } from "./data-revision-cache.js";
import { compareSqlText } from "./sql-text-order.js";
import {
  DERIVED_KNOWLEDGE_COLUMN_SQL,
  DERIVED_KNOWLEDGE_COLUMNS,
  type DerivedKnowledgeColumn,
} from "./knowledge-feedback.js";

/**
 * The one definition of "the Agent decision that stands" on an item, used by the Agent-reviewed list, its count, the
 * reversal read and the reversal write.
 *
 * The decisions of one item `(project_id, item_kind, item_id)` are ordered by `(decided_at, decision_sequence, id)`:
 * time first, because an import merges two computers' decisions; `decision_sequence` orders one computer's decisions
 * inside one millisecond (written in the verdict's transaction as the item's greatest plus one); `id` is the last tie,
 * arbitrary but the same on every computer. All three are compared inside SQLite only, never in a cursor.
 *
 * The effective decision is the greatest applied, not overturned decision: the first entry of the item's prefix in
 * `idx_agent_review_items_effective`, one seek.
 *
 * `effectiveDecisionIdSql` is that seek for the item named by three SQL expressions (columns of an outer row, or `?`
 * parameters). The seek names its index: `idx_agent_review_items_item` shares the item prefix but not the order, and
 * after an upgrade of an analyzed file the new partial index has no statistics while that one has, so the planner took
 * it and sorted every item's decisions, a cost that grew with history.
 */
export function effectiveDecisionIdSql(projectId: string, itemKind: string, itemId: string): string {
  return `(SELECT e.id FROM ${throughIndex("idx_agent_review_items_effective", "e")}
    WHERE e.project_id = ${projectId} AND e.item_kind = ${itemKind} AND e.item_id = ${itemId}
      AND e.outcome = 'applied' AND e.overturned_at IS NULL
    ORDER BY e.decided_at DESC, e.decision_sequence DESC, e.id DESC LIMIT 1)`;
}

/** @internal test-only */
export type DecisionOrderKey = { decided_at: string | null; decision_sequence: number; id: string };

/**
 * @internal test-only
 * The same order in Node, for tests that compare it with the SQL form. SQLite compares TEXT with BINARY (UTF-8 bytes),
 * so the ID tie compares bytes, not UTF-16 code units.
 */
export function compareDecisions(left: DecisionOrderKey, right: DecisionOrderKey): number {
  const time = compareSqlText(left.decided_at ?? "", right.decided_at ?? "");
  if (time !== 0) return time;
  if (left.decision_sequence !== right.decision_sequence) return left.decision_sequence - right.decision_sequence;
  return compareSqlText(left.id, right.id);
}

/** The effective decision row of one item, or undefined when none stands. */
export function readEffectiveDecision<Row>(
  db: DatabaseSync,
  projectId: string,
  itemKind: AgentReviewItemKind,
  itemId: string,
): Row | undefined {
  return db
    .prepare(
      `SELECT ${PROJECT_DATA_EXPORT_COLUMNS.agent_review_request_items.join(", ")} FROM agent_review_request_items
       WHERE id = ${effectiveDecisionIdSql("?", "?", "?")}`,
    )
    .get(projectId, itemKind, itemId) as Row | undefined;
}

/** The sequence for a new decision on an item: one more than its greatest, in the verdict's own transaction. */
export function nextDecisionSequence(
  db: DatabaseSync,
  projectId: string,
  itemKind: AgentReviewItemKind,
  itemId: string,
): number {
  const row = db
    .prepare(
      `SELECT COALESCE(MAX(decision_sequence), 0) + 1 AS next FROM agent_review_request_items
       WHERE project_id = ? AND item_kind = ? AND item_id = ?`,
    )
    .get(projectId, itemKind, itemId) as { next: number };
  return row.next;
}

type KnowledgeRevisionRow = { change_seq: number } & Partial<Record<DerivedKnowledgeColumn, string | null>>;

/**
 * The revision a person saw of a Knowledge record, as the API carries it: the database identity (its hash, as cursors
 * carry it), the row's `change_seq`, which the row's own trigger moves on every write (migration 53), and a hash of the
 * answers computed from the reports. The counter
 * never goes back within one database history, but a restore can bring back a row with a value already handed out
 * (rows from before 1.8 all start at 0, and another computer's backup has its own counter); a restore writes a new
 * identity, so a revision listed before it never matches after it. Phase 4 replaces it with the record version.
 */
export function knowledgeRevision(databaseId: string, record: KnowledgeRevisionRow): string {
  // What a report, a void or a withdrawal changes moves no row of the record, so the answers name the revision too.
  const answers = createHash("sha256")
    .update(JSON.stringify(DERIVED_KNOWLEDGE_COLUMNS.map((column) => record[column] ?? null)))
    .digest("hex")
    .slice(0, 16);
  return `${hashDatabase(databaseId)}.${record.change_seq}.${answers}`;
}

/** The current revision of one Knowledge record (a primary-key seek), or undefined when the record is gone. */
export function readKnowledgeRevision(db: DatabaseSync, knowledgeId: string): string | undefined {
  const answers = DERIVED_KNOWLEDGE_COLUMNS.map(
    (column) => `${DERIVED_KNOWLEDGE_COLUMN_SQL("k", column)} AS ${column}`,
  );
  const row = db
    .prepare(`SELECT k.change_seq, ${answers.join(", ")} FROM knowledge k WHERE k.id = ?`)
    .get(knowledgeId) as KnowledgeRevisionRow | undefined;
  return row ? knowledgeRevision(readConnectionDatabaseId(db), row) : undefined;
}
