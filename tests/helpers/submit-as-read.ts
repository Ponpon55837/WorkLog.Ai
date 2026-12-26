// Verdicts written without `seen`, completed with the one a read of the item sends now (#698). For tests about something
// else than what the Agent read; the refusals themselves are in agent-verdict-read.test.ts.
import type { DatabaseSync } from "node:sqlite";
import type { AgentReviewVerdict, SubmitAgentReviewVerdictsInput } from "../../packages/core/src/index.js";
import { readKnowledgeRevision } from "../../packages/storage/src/agent-decision-order.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

export type UnreadVerdict = AgentReviewVerdict extends infer V ? (V extends unknown ? Omit<V, "seen"> : never) : never;

/** A resent submission carries what the first one did. */
const sent = new WeakMap<WorkIntelligenceStore, Map<string, string>>();

export function asRead(
  store: WorkIntelligenceStore,
  input: Omit<SubmitAgentReviewVerdictsInput, "verdicts"> & { verdicts: UnreadVerdict[] },
): SubmitAgentReviewVerdictsInput {
  const db = (store as unknown as { db: DatabaseSync }).db;
  const earlier = sent.get(store) ?? new Map<string, string>();
  sent.set(store, earlier);
  const verdicts = input.verdicts.map((verdict) => {
    const item = db
      .prepare(
        "SELECT fingerprint, outcome FROM agent_review_request_items WHERE request_id = ? AND item_kind = ? AND item_id = ?",
      )
      .get(input.requestId, verdict.itemKind, verdict.itemId) as
      { fingerprint: string; outcome: string | null } | undefined;
    const key = `${input.requestId}/${verdict.itemId}`;
    const seen =
      (item?.outcome ? earlier.get(key) : undefined) ??
      (verdict.itemKind === "knowledge" ? readKnowledgeRevision(db, verdict.itemId) : item?.fingerprint.slice(0, 16)) ??
      "not-in-request";
    earlier.set(key, seen);
    return { ...verdict, seen } as AgentReviewVerdict;
  });
  return { ...input, verdicts };
}
