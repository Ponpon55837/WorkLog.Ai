/**
 * Whether the finalize answer reminds of the project's Knowledge pages (#659): some page has an update request, or its
 * position is before T, the project's third-newest readable Session. Then at least three Sessions are after it. From the
 * facts, so it holds in the transaction that wrote them, and never by page: with s = 3 it reads at most s + 3 rows.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { NOT_IN_PROGRESS } from "./knowledge-page-progress.js";
import { NEW_WORK_THRESHOLD } from "./projector/knowledge-page-state.js";

// Two seeks for the position: as one `OR` the pages at T's very instant would be read one by one. A position without a
// Session covers its whole instant, so at T's instant it is not before T, which `<` on its null id gives.
const PAGE_WAITS_SQL = `
  WITH third AS MATERIALIZED (
    SELECT completed_at, id FROM ${throughIndex("idx_sessions_readable", "sessions")}
    WHERE project_id = ?1 AND voided_at IS NULL AND ${NOT_IN_PROGRESS}
    ORDER BY completed_at DESC, id DESC LIMIT 1 OFFSET ${NEW_WORK_THRESHOLD - 1})
  SELECT EXISTS (
      SELECT 1 FROM ${throughIndex("idx_knowledge_pages_update_requested", "r")}
      WHERE r.project_id = ?1 AND r.update_requested_at IS NOT NULL)
    OR EXISTS (
      SELECT 1 FROM ${throughIndex("idx_knowledge_pages_position", "p")}
      WHERE p.project_id = ?1 AND p.covered_through_completed_at < (SELECT completed_at FROM third))
    OR EXISTS (
      SELECT 1 FROM ${throughIndex("idx_knowledge_pages_position", "p")}
      WHERE p.project_id = ?1 AND p.covered_through_completed_at = (SELECT completed_at FROM third)
        AND p.covered_through_session_id < (SELECT id FROM third)) AS waits`;

export const PAGE_WAITS_HINT =
  "知識頁維護提示：這個專案有知識頁需要更新，請用 work_get_context 的 pendingRequests.knowledgePages 查看。";

export function somePageWaits(db: DatabaseSync, projectId: string): boolean {
  return (db.prepare(PAGE_WAITS_SQL).get(projectId) as { waits: number }).waits === 1;
}
