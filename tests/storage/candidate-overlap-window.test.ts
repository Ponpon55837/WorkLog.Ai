import { describe, expect, it } from "vitest";
import { fixture, seedKnowledge } from "../helpers/repro-fixture.js";

const CUT = {
  state: "partial",
  reason: "scan_window",
  unresumable: { window: "candidates.overlap", examined: 1000, limit: 1000 },
};

// The seed adds one template record next to `total`, so 999 seeds 1,000 Knowledge and 1,099 seeds 1,100.
function submitDuplicateOfOldest(knowledgeCount: number) {
  const f = fixture();
  const { owner, oldest } = seedKnowledge(f, knowledgeCount - 1, true);
  const request = f.store.requestKnowledgeCandidates(owner.root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error("No candidate request.");
  const input = {
    requestId: request.request.id,
    candidates: [
      {
        sourceSessionId: request.request.sourceSessionIds![0]!,
        kind: oldest.kind as never,
        title: oldest.title,
        body: oldest.body,
        rationale: "Duplicate probe.",
      },
    ],
  };
  const submitted = f.store.submitKnowledgeCandidates(input);
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Candidates were not accepted.");
  return { f, owner, oldest, input, submitted };
}

describe("candidates.overlap window (#551)", () => {
  it("finds the oldest duplicate among 1,000 Knowledge and says the scan is complete", () => {
    const { oldest, submitted } = submitDuplicateOfOldest(1000);
    expect(submitted.candidates[0]?.overlaps?.map((overlap) => overlap.id)).toContain(oldest.id);
    expect(submitted.completeness).toEqual({ state: "complete" });
  });

  it("says partial when 1,100 Knowledge leave the oldest duplicate unread, on submit, replay and review", () => {
    const { f, owner, oldest, input, submitted } = submitDuplicateOfOldest(1100);
    expect(submitted.candidates[0]?.overlaps?.map((overlap) => overlap.id) ?? []).not.toContain(oldest.id);
    expect(submitted.completeness).toEqual(CUT);

    const replayed = f.store.submitKnowledgeCandidates(input);
    if (replayed.outcome !== "knowledge_candidates_submitted") throw new Error("The replay was not accepted.");
    expect(replayed.duplicate).toBe(true);
    expect(replayed.completeness).toEqual(CUT);

    const review = f.store.requestAgentReview({ projectRoot: owner.root, idempotencyKey: "overlap-review" });
    if (review.outcome !== "agent_review_request") throw new Error(`No review request: ${review.outcome}`);
    const context = f.store.getAgentReviewContext({ requestId: review.request.id });
    if (context.outcome !== "agent_review_context") throw new Error(`No review context: ${context.outcome}`);
    expect(context.items.some((item) => item.itemKind === "candidate")).toBe(true);
    expect(context.completeness).toEqual(CUT);
  });
});

describe("candidates.overlap replay against current records (#551)", () => {
  it("reports the scan of today's records, so a replay after records left the scope can say complete", () => {
    const { f, input, submitted } = submitDuplicateOfOldest(1100);
    expect(submitted.completeness).toEqual(CUT);
    // 101 of the counted Knowledge leave the scope; the probe now counts 999 + the template = 1,000.
    f.db.exec(
      "DELETE FROM knowledge WHERE id IN (" + Array.from({ length: 101 }, (_, i) => `'rk-${i + 1}'`).join(",") + ")",
    );
    const replayed = f.store.submitKnowledgeCandidates(input);
    if (replayed.outcome !== "knowledge_candidates_submitted") throw new Error("The replay was not accepted.");
    expect(replayed.duplicate).toBe(true);
    expect(replayed.completeness).toEqual({ state: "complete" });
  });
});
