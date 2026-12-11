import type { DatabaseSync } from "node:sqlite";
import { KEYSET_CURSOR_SHAPES } from "@work-intelligence/core";
import { BACKFILL_PREVIEW_PAGE_LIMIT } from "@work-intelligence/schema";
import { throughIndex } from "./database-schema.js";
import {
  runKeysetMerged,
  type KeysetFilter,
  type KeysetPage,
  type KeysetRefusal,
  type KeysetRequest,
  type KeysetSpec,
} from "./query/keyset.js";

/** The key of a previewed Session: its completion and its `walk_seq`. */
export interface PreviewKeyRow {
  readonly completed_at: string;
  readonly walk_seq: number;
}

/**
 * The Agent's preview of the Sessions with gaps: display order, newest completion first, as the Web's preview and the
 * Session list show them (`completed_at` is rewritten when an open record completes in place, so a Session completed
 * during a read is where its new time puts it). The work itself reads a request's frozen list, not this one. The
 * largest page is L (`BACKFILL_PREVIEW_PAGE_LIMIT`).
 */
const BACKFILL_PREVIEW_BY_COMPLETED: KeysetSpec<PreviewKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.backfillPreview,
  class: "display",
  columns: [
    { sql: "s.completed_at", direction: "desc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "s.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: BACKFILL_PREVIEW_PAGE_LIMIT,
  maxLimit: BACKFILL_PREVIEW_PAGE_LIMIT,
};

/**
 * One page of the preview across `projects` (one, or the tracked ones). Known algorithm: keyset paging over a lazy
 * merge (`runKeysetMerged`): each project is one walk of its live Sessions through `(project_id, voided_at,
 * completed_at DESC, walk_seq DESC)` in key order, and `rowsOf(from)` adds the gap test, which no index holds. So a
 * page reads the Sessions from its cursor to its look-ahead row, gaps or not: O(p log N + s) for p projects and s
 * Sessions passed, O(N + pages) for the whole preview, where a read used to test every Session.
 */
export function readBackfillPreviewPage<Row extends PreviewKeyRow>(
  db: DatabaseSync,
  projects: readonly string[],
  rowsOf: (from: string) => string,
  filter: KeysetFilter,
  request: Pick<KeysetRequest<Row>, "cursor" | "limit" | "budget">,
): KeysetPage<Row> | KeysetRefusal {
  const from = `FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
    WHERE s.project_id = ? AND s.voided_at IS NULL`;
  return runKeysetMerged<Row, string>(
    db,
    BACKFILL_PREVIEW_BY_COMPLETED,
    { ...request, filter },
    projects,
    (plan, projectId) => ({
      sql: `${rowsOf(from)} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [projectId, ...plan.whereParameters],
    }),
  );
}
