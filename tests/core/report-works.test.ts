import { describe, expect, it } from "vitest";
import {
  continuationKeys,
  isWorkReport,
  workReportProblems,
  type ReportSummaryBlock,
} from "../../packages/core/src/index.js";

const block = (...sourceSessionIds: string[]): ReportSummaryBlock => ({ title: "T", detail: "D", sourceSessionIds });
const summary = (highlights: ReportSummaryBlock[], promptVersion = "report-synthesis-v5") => ({
  promptVersion,
  highlights,
  themes: [] as ReportSummaryBlock[],
  verification: [] as ReportSummaryBlock[],
  comparison: [] as ReportSummaryBlock[],
  nextSteps: [] as ReportSummaryBlock[],
});

describe("work report shape", () => {
  it("is a v5 summary whose works each cite their own records and whose replaced sections are empty", () => {
    expect(isWorkReport(summary([block("a", "a"), block("b")]))).toBe(true);
    expect(isWorkReport(summary([]))).toBe(true);
    expect(isWorkReport(summary([block("a")], "report-synthesis-v4"))).toBe(false);
  });
  it("names the block without a source, the later block that shares one, and each filled section", () => {
    const value = { ...summary([block("a"), block(), block("b", "a")]), nextSteps: [block("a")] };
    expect(workReportProblems(value)).toEqual([
      { code: "section_not_empty", section: "nextSteps" },
      { code: "no_source", blockIndex: 1 },
      { code: "shared_source", blockIndex: 2 },
    ]);
    expect(isWorkReport(value)).toBe(false);
  });
});

describe("continuation keys", () => {
  const link = (sessionId: string, relatedSessionId: string) => ({ sessionId, relatedSessionId });
  it("numbers each joined group by the order of the list and leaves unlinked Sessions out", () => {
    const keys = continuationKeys(
      ["a", "b", "c", "d", "e", "f"],
      [link("e", "b"), link("d", "a"), link("f", "d"), link("c", "outside"), link("c", "c")],
    );
    expect([...keys]).toEqual([
      ["a", 1],
      ["b", 2],
      ["d", 1],
      ["e", 2],
      ["f", 1],
    ]);
  });
  it("joins two groups that a later link connects, and ends on a cycle", () => {
    const keys = continuationKeys(
      ["a", "b", "c", "d"],
      [link("b", "a"), link("d", "c"), link("a", "d"), link("c", "b")],
    );
    expect(new Set(keys.values())).toEqual(new Set([1]));
    expect(keys.size).toBe(4);
  });
});
