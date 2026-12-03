import type { DatabaseSync } from "node:sqlite";
import type { AgentReviewItemKind, OverturnAgentReviewInput } from "../../packages/core/src/index.js";
import { readEffectiveDecision, readKnowledgeRevision } from "../../packages/storage/src/agent-decision-order.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

/**
 * The compare-and-set tokens a person's list shows for an item right now: the request of the decision that stands
 * (a decision or candidate carries it as `reviewRequestId`) and, for Knowledge, its current revision. An item nothing
 * stands on gets a request ID that names no decision.
 */
export function expectedTokens(
  db: DatabaseSync,
  projectId: string | undefined,
  itemKind: AgentReviewItemKind,
  itemId: string,
): Pick<OverturnAgentReviewInput, "expectedRequestId" | "expectedKnowledgeRevision"> {
  if (itemKind === "knowledge") {
    const project =
      projectId ??
      (db.prepare("SELECT project_id FROM knowledge WHERE id = ?").get(itemId) as { project_id: string } | undefined)
        ?.project_id ??
      "";
    const standing = readEffectiveDecision<{ request_id: string }>(db, project, itemKind, itemId);
    return {
      expectedRequestId: standing?.request_id ?? "no-standing-decision",
      expectedKnowledgeRevision: readKnowledgeRevision(db, itemId) ?? "",
    };
  }
  const table = itemKind === "decision" ? "session_decisions" : "knowledge_candidates";
  const row = db.prepare(`SELECT review_request_id FROM ${table} WHERE id = ?`).get(itemId) as
    { review_request_id: string | null } | undefined;
  return { expectedRequestId: row?.review_request_id ?? "no-standing-decision" };
}

/** Overturns what the list shows now, as the Web does after reading it. */
export function overturnAsListed(
  store: WorkIntelligenceStore,
  db: DatabaseSync,
  input: Pick<OverturnAgentReviewInput, "projectRoot" | "itemKind" | "itemId">,
) {
  return store.overturnAgentReview({ ...input, ...expectedTokens(db, undefined, input.itemKind, input.itemId) });
}
