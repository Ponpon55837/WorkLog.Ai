import type {
  AgentReviewVerdictResult,
  LinkSessionsResult,
  OutstandingCleanupRejectedResult,
  SaveKnowledgePageResult,
} from "@work-intelligence/core";
import { describe, expect, it } from "vitest";
import { agentForm, ID_RULE } from "../../apps/mcp/src/agent-form.js";

describe("agentForm ID rule", () => {
  it("adds the ID rule to every result that reports an ID that matched nothing", () => {
    const invalidLink: LinkSessionsResult = {
      outcome: "invalid_link",
      sessionId: "s-1",
      code: "related_not_found",
      reason: "Fictional miss.",
    };
    const invalidSources: SaveKnowledgePageResult = {
      outcome: "invalid_sources",
      reason: "Fictional miss.",
      sessionIds: ["s-2"],
    };
    const invalidEvidence: OutstandingCleanupRejectedResult = {
      outcome: "rejected",
      reason: "invalid_evidence",
      evidenceIssues: [{ itemId: "i-1", sessionId: "s-3", code: "not_found_or_other_project" }],
    };
    const notInRequest: AgentReviewVerdictResult = { itemKind: "decision", itemId: "d-1", outcome: "not_in_request" };
    const verdicts = { outcome: "agent_review_verdicts_submitted", results: [notInRequest] };

    for (const result of [{ outcome: "not_found" }, invalidLink, invalidSources, invalidEvidence, verdicts]) {
      expect(agentForm(result), JSON.stringify(result)).toMatchObject({ idRule: ID_RULE });
    }
  });

  it("leaves results without an ID miss as they were", () => {
    const otherEvidence: OutstandingCleanupRejectedResult = {
      outcome: "rejected",
      reason: "invalid_evidence",
      evidenceIssues: [{ itemId: "i-1", sessionId: "s-3", code: "voided" }],
    };
    const accepted: AgentReviewVerdictResult = { itemKind: "decision", itemId: "d-1", outcome: "applied" };

    for (const result of [
      otherEvidence,
      { outcome: "rejected", reason: "invalid_items", itemIds: ["i-2"] },
      { outcome: "agent_review_verdicts_submitted", results: [accepted] },
      { outcome: "session_detail", results: "not a list" },
    ]) {
      expect(agentForm(result), JSON.stringify(result)).not.toHaveProperty("idRule");
    }
    expect(agentForm("text")).toBe("text");
  });
});
