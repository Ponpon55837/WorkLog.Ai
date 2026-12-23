import { describe, expect, it } from "vitest";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import {
  REPORT_ANSWER_MAX_CHARACTERS,
  REPORT_SOURCES_PAGE_LIMIT,
  SESSION_DIGESTS_PAGE_LIMIT,
  mcpReportQuerySchema,
  mcpReportSynthesisContextQuerySchema,
  reportSynthesisContextQuerySchema,
} from "../../packages/schema/src/index.js";

describe("report reads page by cursor (#699 card 3b)", () => {
  it("pages view=agent by cursor and limit, and keeps view=full one answer", () => {
    expect(mcpReportQuerySchema.parse({ period: "week", cursor: "c", limit: 5 })).toMatchObject({
      view: "agent",
      cursor: "c",
      limit: 5,
    });
    for (const extra of [{ cursor: "c" }, { limit: 5 }]) {
      const result = mcpReportQuerySchema.safeParse({ period: "week", view: "full", ...extra });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(Object.keys(extra));
    }
    expect(mcpReportQuerySchema.safeParse({ period: "week", view: "full" }).success).toBe(true);
    expect(mcpReportQuerySchema.safeParse({ period: "week", limit: SESSION_DIGESTS_PAGE_LIMIT + 1 }).success).toBe(
      false,
    );
  });

  it("no longer reads page numbers (the MCP names cursor or limit for them; see apps/mcp/src/input.ts)", () => {
    const report = mcpReportQuerySchema.parse({ period: "week", evidencePage: 2, evidencePageSize: 5 });
    expect(report).not.toHaveProperty("evidencePage");
    expect(report).not.toHaveProperty("evidencePageSize");
    const context = reportSynthesisContextQuerySchema.parse({ requestId: "r", sessionPage: 2, maxSessions: 5 });
    expect(context).toEqual({ requestId: "r", maxHandoffCharacters: 40_000 });
  });

  it("bounds the context page by the source page limit and the answer by its largest size", () => {
    expect(reportSynthesisContextQuerySchema.parse({ requestId: "r", limit: REPORT_SOURCES_PAGE_LIMIT })).toMatchObject(
      {
        limit: REPORT_SOURCES_PAGE_LIMIT,
      },
    );
    expect(
      reportSynthesisContextQuerySchema.safeParse({ requestId: "r", limit: REPORT_SOURCES_PAGE_LIMIT + 1 }).success,
    ).toBe(false);
    const answer = (maxCharacters?: number) =>
      mcpReportSynthesisContextQuerySchema.safeParse({ requestId: "r", maxCharacters });
    expect(answer().data).toEqual({ requestId: "r", maxCharacters: AGENT_ANSWER_CHARACTERS });
    expect(answer(AGENT_ANSWER_CHARACTERS).success).toBe(true);
    expect(answer(AGENT_ANSWER_CHARACTERS + 1).success).toBe(false);
    // The report itself keeps its larger answer.
    const report = (maxCharacters: number) => mcpReportQuerySchema.safeParse({ period: "week", maxCharacters }).success;
    expect([report(REPORT_ANSWER_MAX_CHARACTERS), report(REPORT_ANSWER_MAX_CHARACTERS + 1)]).toEqual([true, false]);
  });
});
