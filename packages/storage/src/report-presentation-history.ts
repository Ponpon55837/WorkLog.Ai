import type { DatabaseSync } from "node:sqlite";
import {
  KEYSET_CURSOR_SHAPES,
  type ReportPresentationHistoryEntry,
  type ReportPresentationHistoryPage,
} from "@work-intelligence/core";
import { firstPageTotal, keysetScope, runKeyset, type KeysetScope, type KeysetSpec } from "./query/keyset.js";

interface RevisionRow {
  revision: number;
  created_at: string;
  actor: "web";
}

/**
 * Saved presentations of one report, newest revision first. A revision is written once and never renumbered (an
 * import that collides is a conflict, not a renumber), and `UNIQUE(summary_id, revision)` makes it unique per report,
 * so it alone is the key.
 */
const PRESENTATION_HISTORY_BY_REVISION: KeysetSpec<RevisionRow> = {
  ...KEYSET_CURSOR_SHAPES.presentationHistory,
  class: "display",
  columns: [{ sql: "revision", direction: "desc", kind: "integer", read: (row) => row.revision }],
  defaultLimit: 20,
  maxLimit: 100,
};

/** One page and, on the first, the number of all revisions; in the caller's read transaction. */
export function readPresentationHistoryPage(
  db: DatabaseSync,
  summaryId: string,
  request: { cursor?: string; limit?: number },
  scope: KeysetScope = keysetScope(db),
): ReportPresentationHistoryPage | { outcome: "invalid_cursor"; reason: string } {
  const page = runKeyset(
    db,
    PRESENTATION_HISTORY_BY_REVISION,
    { ...request, filter: { summaryId } },
    (plan) => ({
      sql: `SELECT revision, created_at, actor FROM report_presentations
            WHERE summary_id = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [summaryId, ...plan.whereParameters],
    }),
    scope,
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return {
    items: page.items.map((row): ReportPresentationHistoryEntry => ({
      revision: row.revision,
      createdAt: row.created_at,
      actor: row.actor,
    })),
    completeness: page.completeness,
    ...firstPageTotal(request.cursor, page, () => {
      const counted = db.prepare("SELECT COUNT(*) AS total FROM report_presentations WHERE summary_id = ?");
      return (counted.get(summaryId) as { total: number }).total;
    }),
  };
}
