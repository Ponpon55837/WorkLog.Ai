import type { DatabaseSync } from "node:sqlite";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/**
 * Puts a record in doubt behind the writers' back, as a database can hold it when its rows come from elsewhere: a
 * contradiction from a stored Session of its project. The record keeps what it had, a convention mark too.
 */
export function contradictDirectly(
  store: WorkIntelligenceStore,
  db: DatabaseSync,
  projectRoot: string,
  knowledgeId: string,
): void {
  const saved = store.finalizeSession({
    projectRoot,
    idempotencyKey: `doubt-${knowledgeId}`,
    title: "A fictional doubt",
    summary: "Fictional.",
  });
  if (!("session" in saved)) throw new Error("Expected a saved Session.");
  db.prepare(
    `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
     SELECT ?, id, project_id, ?, 'contradicted', '2030-01-01T00:00:00.000Z' FROM knowledge WHERE id = ?`,
  ).run(`doubt-${knowledgeId}`, saved.session.id, knowledgeId);
}
