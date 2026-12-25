import type { DatabaseSync } from "node:sqlite";
import type { AttentionKind } from "../../packages/core/src/index.js";
import { legacyRevisions } from "../../packages/storage/src/attention-legacy-revisions.js";

/**
 * What a release before 1.8 left: its revision for each hidden or snoozed reminder in place of the present form, and no
 * marks on the pages (migration 78 adds both).
 */
export function putBackLegacyRevisions(db: DatabaseSync): void {
  const choices = db
    .prepare("SELECT id, kind, project_id, source_id FROM attention_preferences WHERE source_revision LIKE '2:%'")
    .all() as Array<{ id: string; kind: AttentionKind; project_id: string; source_id: string }>;
  for (const { id, kind, project_id: projectId, source_id: sourceId } of choices) {
    const revision = legacyRevisions(db, kind, projectId, [sourceId]).get(sourceId);
    if (revision) db.prepare("UPDATE attention_preferences SET source_revision = ? WHERE id = ?").run(revision, id);
  }
  db.exec("ALTER TABLE knowledge_pages DROP COLUMN source_marks_json");
}
