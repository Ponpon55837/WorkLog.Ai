import type { DatabaseSync } from "node:sqlite";
import type { AttentionKind } from "../../packages/core/src/index.js";
import { legacyRevisions, type LegacyReaders } from "../../packages/storage/src/attention-legacy-revisions.js";
import { KnowledgePageService } from "../../packages/storage/src/knowledge-page-service.js";
import { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { ProjectRepository } from "../../packages/storage/src/project-repository.js";

/**
 * What a release before 1.8 left: its revision for each hidden or snoozed reminder in place of the present form, and no
 * marks on the pages (migration 78 adds both).
 */
export function putBackLegacyRevisions(db: DatabaseSync): void {
  const unavailable = (): never => {
    throw new Error("Not available to the released revision.");
  };
  const projects = new ProjectRepository(db);
  const readers: LegacyReaders = {
    knowledge: new KnowledgeService(db, {
      checkProjectRoot: unavailable,
      checkProjectById: unavailable,
      getProjectById: (projectId) => projects.getById(projectId),
      searchKnowledge: unavailable,
      searchKnowledgeByCursor: unavailable,
    }),
    pages: new KnowledgePageService(db, { checkProjectRoot: unavailable, checkProjectById: unavailable }),
  };
  const choices = db
    .prepare("SELECT id, kind, project_id, source_id FROM attention_preferences WHERE source_revision LIKE '2:%'")
    .all() as Array<{ id: string; kind: AttentionKind; project_id: string; source_id: string }>;
  for (const { id, kind, project_id: projectId, source_id: sourceId } of choices) {
    const revision = legacyRevisions(db, readers, kind, projectId, [sourceId]).get(sourceId);
    if (revision) db.prepare("UPDATE attention_preferences SET source_revision = ? WHERE id = ?").run(revision, id);
  }
  db.exec("ALTER TABLE knowledge_pages DROP COLUMN source_marks_json");
}
