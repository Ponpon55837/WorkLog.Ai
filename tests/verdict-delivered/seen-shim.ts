// Evaluation only: gives a verdict without `seen` the one its item has now, so an existing test fails here only when
// something other than the new required field changed.
import type { DatabaseSync } from "node:sqlite";
import { readKnowledgeRevision } from "../../packages/storage/src/agent-decision-order.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/** A resent submission carries what the first one did. */
const sent = new Map<string, string>();
const submit = WorkIntelligenceStore.prototype.submitAgentReviewVerdicts;
WorkIntelligenceStore.prototype.submitAgentReviewVerdicts = function (input) {
  const db = (this as unknown as { db: DatabaseSync }).db;
  const verdicts = input.verdicts.map((verdict) => {
    if ((verdict as { seen?: string }).seen !== undefined) return verdict;
    const item = db
      .prepare(
        "SELECT fingerprint, outcome FROM agent_review_request_items WHERE request_id = ? AND item_kind = ? AND item_id = ?",
      )
      .get(input.requestId, verdict.itemKind, verdict.itemId) as
      { fingerprint: string; outcome: string | null } | undefined;
    const key = `${input.requestId}/${verdict.itemId}`;
    const before = item?.outcome ? sent.get(key) : undefined;
    const seen =
      before ??
      (verdict.itemKind === "knowledge" ? readKnowledgeRevision(db, verdict.itemId) : item?.fingerprint.slice(0, 16));
    sent.set(key, seen ?? "");
    return { ...verdict, seen: seen ?? "" };
  });
  return submit.call(this, { ...input, verdicts } as typeof input);
};
