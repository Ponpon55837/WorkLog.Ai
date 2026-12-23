import type { LinkSessionsResult, SaveKnowledgePageResult } from "@work-intelligence/core";
import { describe, expect, it } from "vitest";
import { agentForm, ID_RULE, isIdMiss } from "../../apps/mcp/src/agent-form.js";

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

    for (const result of [{ outcome: "not_found" }, invalidLink, invalidSources]) {
      expect(agentForm(result), JSON.stringify(result)).toMatchObject({ idRule: ID_RULE });
    }
    // One entry's code: the batch receipts ask by it (batch-receipt-bound.test.ts holds the rule in their answers).
    for (const code of ["not_found_or_other_project", "not_in_request", "source_not_in_request"]) {
      expect(isIdMiss(code), code).toBe(true);
    }
  });

  it("leaves results without an ID miss as they were", () => {
    for (const code of ["voided", "applied", "invalid_items"]) expect(isIdMiss(code), code).toBe(false);
    for (const result of [
      { outcome: "rejected", reason: "invalid_items", itemIds: ["i-2"] },
      { outcome: "session_detail", results: "not a list" },
    ]) {
      expect(agentForm(result), JSON.stringify(result)).not.toHaveProperty("idRule");
    }
    expect(agentForm("text")).toBe("text");
  });
});
