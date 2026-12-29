import type { KnowledgeRecord } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "./build-projections.js";

/** One record opened by itself: how many later Sessions there are and what they changed is told here, not in a list. */
export function openedKnowledge(store: WorkIntelligenceStore, projectRoot: string, id: string): KnowledgeRecord {
  // The read catches up for a limited time and then says it is behind, which a slow machine reaches.
  buildProjections(store);
  const result = store.getKnowledgeHistory({ projectRoot, knowledgeId: id, view: "current" });
  if (result.outcome !== "knowledge_current") throw new Error(`Expected Knowledge ${id}, got ${result.outcome}`);
  if (result.completeness) throw new Error(`Knowledge ${id} is ${result.completeness.reason}`);
  return result.knowledge;
}
