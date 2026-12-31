import type { DatabaseSync } from "node:sqlite";
import type { ReviewSessionDecisionInput, ReviewSessionDecisionResult } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

/**
 * A person's review as every version before #747 stored it: also over a decision that is Knowledge in force, which the
 * product refuses now. Computers of those versions and their files hold such rows, and an import still meets them.
 */
export function reviewAsEarlier(
  { store, db }: { store: WorkIntelligenceStore; db: DatabaseSync },
  input: ReviewSessionDecisionInput,
): ReviewSessionDecisionResult {
  const result = store.reviewSessionDecision(input);
  if (result.outcome !== "decision_promoted") return result;
  db.prepare(
    `UPDATE session_decisions
     SET review_status = ?, reviewed_at = ?, knowledge_id = ?, reviewed_by = 'user',
         review_reason = NULL, review_request_id = NULL
     WHERE id = ?`,
  ).run(
    input.reviewStatus,
    new Date().toISOString(),
    input.reviewStatus === "promoted" ? input.knowledgeId : null,
    input.decisionId,
  );
  return { outcome: "session_decision_reviewed", decision: result.decision, duplicate: false };
}
