import { describe, expect, it } from "vitest";
import { toAgentReviewVerdictsReceipt, toKnowledgeCandidatesReceipt } from "../../apps/mcp/src/batch-receipt.js";

type CandidatesResult = Parameters<typeof toKnowledgeCandidatesReceipt>[0];
type VerdictsResult = Parameters<typeof toAgentReviewVerdictsReceipt>[1];

describe("receipts of writes refused for a voided source (#605)", () => {
  it("keys stored and skipped candidates by their position in the request", () => {
    const result = {
      outcome: "knowledge_candidates_submitted",
      request: { status: "completed", candidateCount: 2 },
      candidates: ["second", "fourth"].map((id) => ({ id, status: "proposed" })),
      skippedCandidates: [0, 2].map((candidateIndex) => ({
        candidateIndex,
        sourceSessionId: "s",
        outcome: "skipped_source_voided",
      })),
      completeness: { state: "complete" },
    } as unknown as CandidatesResult;
    expect(toKnowledgeCandidatesReceipt(result, {})).toMatchObject({
      candidates: { 1: { id: "second" }, 3: { id: "fourth" } },
      skippedCandidates: { skipped_source_voided: [0, 2] },
    });
  });

  it("names a voided source as the reason an Agent review wrote no Knowledge", () => {
    const result = {
      outcome: "agent_review_verdicts_submitted",
      request: { status: "processing" },
      results: [
        {
          itemKind: "candidate",
          itemId: "c",
          outcome: "knowledge_rejected",
          knowledgeOutcome: "rejected",
          knowledgeReason: "source_voided",
        },
      ],
      duplicate: false,
    } as unknown as VerdictsResult;
    const verdicts = [
      { itemKind: "candidate" as const, itemId: "c", seen: "s", verdict: "accept" as const, reason: "r" },
    ];
    expect(toAgentReviewVerdictsReceipt({ verdicts }, result, {})).toMatchObject({
      knowledgeReason: { source_voided: [0] },
    });
  });
});
