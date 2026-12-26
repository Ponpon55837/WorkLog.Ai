import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";

/**
 * One Agent verdict is one `agent_review_request_items` row, and the Knowledge audit row (and confirmation report) its
 * write leaves carries that row's ID: `audit(d) = the knowledge_audit row whose id is d.id`. It is the link an overturn
 * compares by, needs no column, and travels with an export.
 */
export type VerdictId = string;

interface Change {
  id: string;
  action: string;
  occurred_at: string;
  from_version: string | null;
  from_status: string | null;
  to_version: string;
  to_status: string;
}

/**
 * The status changes behind the row a Knowledge record has now, newest first. Each audit row names the row version it
 * was written over and the one it wrote (`updatedAt`, which every write advances, on every computer), so the walk goes
 * from the row back through them. What an import brought beside a row it did not replace is not on that path. Two
 * computers can write one version each over the same row: the status tells them apart, and where it does not, the write
 * of `verdictId` comes second, so nothing is claimed for it.
 */
function statusChanges(db: DatabaseSync, knowledgeId: string, verdictId: VerdictId): Change[] {
  const changes = db
    .prepare(
      `SELECT a.id, a.action, a.occurred_at, json_extract(a.before_json, '$.updatedAt') AS from_version,
              json_extract(a.before_json, '$.status') AS from_status,
              json_extract(a.after_json, '$.updatedAt') AS to_version,
              json_extract(a.after_json, '$.status') AS to_status
       FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")}
       WHERE a.knowledge_id = ? ORDER BY to_version DESC, a.id = ?, a.sequence DESC`,
    )
    .all(knowledgeId, verdictId) as unknown as Change[];
  const row = db.prepare("SELECT updated_at, status FROM knowledge WHERE id = ?").get(knowledgeId) as
    { updated_at: string; status: string } | undefined;
  const behind: Change[] = [];
  let version = row?.updated_at ?? null;
  let status = row?.status ?? null;
  for (const change of changes) {
    if (version === null) break;
    // A write without an audit row (reported feedback) leaves a gap: the next one down is the latest not after it.
    if (change.to_version > version || change.to_status !== status) continue;
    behind.push(change);
    version = change.from_version;
    status = change.from_status;
  }
  return behind.filter((change) => change.action === "archived" || change.action === "restored");
}

/**
 * Whether the archived state of a Knowledge record is the one verdict `d` made: `audit(d)` is the record's last status
 * change. A verdict from before the link existed has no such row: its own archive is one of
 * those dated at or after the verdict, so when the first of them is also the last change, that is it; otherwise nothing
 * is claimed.
 */
export function standsAsArchivedBy(
  db: DatabaseSync,
  knowledgeId: string,
  verdict: { id: VerdictId; decided_at: string | null },
): boolean {
  const changes = statusChanges(db, knowledgeId, verdict.id);
  const last = changes[0];
  if (last?.action !== "archived") return false;
  if (db.prepare("SELECT 1 FROM knowledge_audit WHERE id = ?").get(verdict.id)) return last.id === verdict.id;
  const since = changes.filter(
    (change) => change.action === "archived" && change.occurred_at >= (verdict.decided_at ?? ""),
  );
  return last === since.at(-1);
}
