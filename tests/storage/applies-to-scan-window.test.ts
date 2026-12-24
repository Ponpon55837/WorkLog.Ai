import { describe, expect, it } from "vitest";
import { fixture, seedKnowledge } from "../helpers/repro-fixture.js";
import { buildProjections } from "../helpers/build-projections.js";

const WIDGET = "src/special/widget.ts";
const CUT = {
  state: "partial",
  reason: "scan_window",
  unresumable: { window: "knowledge.appliesTo.scan", examined: 2000, limit: 2000 },
};

// The seed adds one template record next to `total`, so 1,999 seeds 2,000 Knowledge with appliesTo and 2,000 seeds 2,001.
function seeded(withAppliesTo: number) {
  const f = fixture();
  const { owner } = seedKnowledge(f, withAppliesTo - 1, true);
  buildProjections(f.store);
  return { store: f.store, root: owner.root };
}

describe("knowledge.appliesTo.scan window (#612)", () => {
  it.each([
    [2000, false],
    [2001, true],
  ])("recall over %i Knowledge with appliesTo says whether the oldest was compared", (count, cut) => {
    const { store, root } = seeded(count);
    const result = store.recall({ projectRoot: root, paths: [WIDGET], limit: 8 });
    if (result.outcome !== "recall") throw new Error("Expected recall");
    const found = result.hits.some((hit) => hit.id === "rk-0");
    if (cut) {
      expect(result.completeness).toEqual(CUT);
      expect(result).not.toHaveProperty("appliesToScanTruncated");
      // The completeness says it once; recall repeats it in no other field.
      expect(result).not.toHaveProperty("warnings");
      expect(found).toBe(false);
    } else {
      expect(result.completeness).toEqual({ state: "complete" });
      expect(result).not.toHaveProperty("appliesToScanTruncated");
      expect(found).toBe(true);
    }
    // A "none" answer over a cut scan always carries the marker.
    if (result.knowledgeConfidence === "none") expect(result.completeness.state).toBe(cut ? "partial" : "complete");
  });

  it.each([
    [2000, false],
    [2001, true],
  ])("work_get_context path Knowledge over %i records carries the marker when cut", (count, cut) => {
    const { store, root } = seeded(count);
    const context = store.getContext(root, { paths: [WIDGET] });
    if (context.outcome !== "context") throw new Error("Expected context");
    if (cut) {
      expect(context.completeness).toEqual(CUT);
      expect(context.relevant).not.toHaveProperty("appliesToScanTruncated");
    } else {
      // Storage always says; MCP leaves a complete one out (D3).
      expect(context.completeness).toEqual({ state: "complete" });
      expect(context.relevant).not.toHaveProperty("appliesToScanTruncated");
      expect(JSON.stringify(context)).toContain("rk-0");
    }
  });

  it.each([
    [2000, false],
    [2001, true],
  ])("a relaxed work_search_knowledge over %i records carries the marker when cut", (count, cut) => {
    const { store, root } = seeded(count);
    const result = store.searchKnowledgeForAgent({ projectRoot: root, query: `${WIDGET} zqxjvkw` });
    if (result.outcome !== "knowledge") throw new Error("Expected knowledge");
    expect(result.match).not.toBe("strict");
    if (cut) {
      expect(result.completeness).toEqual(CUT);
      expect(result).not.toHaveProperty("appliesToScanTruncated");
    } else {
      expect(result.completeness).toEqual({ state: "complete" });
      expect(result).not.toHaveProperty("appliesToScanTruncated");
      expect(result.relaxedMatches?.some((match) => match.id === "rk-0")).toBe(true);
    }
  });

  it.each([
    [2000, false],
    [2001, true],
  ])("file history over %i records carries the marker when cut", (count, cut) => {
    const { store, root } = seeded(count);
    const result = store.getFileHistory({ projectRoot: root, paths: [WIDGET] });
    if (result.outcome !== "file_history") throw new Error("Expected file history");
    const found = result.knowledge.some((item) => item.id === "rk-0");
    if (cut) {
      expect(result.completeness).toEqual(CUT);
      expect(result).not.toHaveProperty("appliesToScanTruncated");
      expect(found).toBe(false);
    } else {
      expect(result.completeness).toEqual({ state: "complete" });
      expect(result).not.toHaveProperty("appliesToScanTruncated");
      expect(found).toBe(true);
    }
  });
});
