import { describe, expect, it } from "vitest";
import {
  KNOWLEDGE_PAGE_MAX_CONTENT_CHARS,
  KNOWLEDGE_PAGE_MAX_SECTIONS,
  KNOWLEDGE_PAGE_NEAR_CONTENT_CHARS,
  KNOWLEDGE_PAGE_NEAR_SECTIONS,
  KNOWLEDGE_PAGE_SPLIT_GUIDANCE,
  isDefaultKnowledgePageSlug,
  knowledgePageHeadingKey,
  knowledgePageLimits,
} from "../../packages/core/src/index.js";

const sections = (lengths: readonly number[]) =>
  lengths.map((length, index) => ({ heading: `Topic ${index}`, content: "x".repeat(length) }));

describe("knowledgePageLimits", () => {
  it("keeps the limits, and calls a page near them one section slot or 90% of the content before the limit", () => {
    expect(KNOWLEDGE_PAGE_MAX_SECTIONS).toBe(12);
    expect(KNOWLEDGE_PAGE_MAX_CONTENT_CHARS).toBe(8_000);
    expect(KNOWLEDGE_PAGE_NEAR_SECTIONS).toBe(11);
    expect(KNOWLEDGE_PAGE_NEAR_CONTENT_CHARS).toBe(7_200);
  });

  it("returns only the size for a page below both thresholds", () => {
    const limits = knowledgePageLimits(sections([3_000, 4_000, 199]));
    expect(limits).toEqual({
      size: { sectionCount: 3, maxSections: 12, contentChars: 7_199, maxContentChars: 8_000 },
    });
    expect(knowledgePageLimits(sections(Array.from({ length: 10 }, () => 10)))).not.toHaveProperty("splitSuggestion");
  });

  it("suggests the largest sections when the content is near the limit", () => {
    expect(knowledgePageLimits(sections([1_000, 3_000, 200, 3_000])).splitSuggestion).toEqual({
      near: ["content"],
      headings: ["Topic 1", "Topic 3", "Topic 0"],
      splitWith: KNOWLEDGE_PAGE_SPLIT_GUIDANCE,
    });
  });

  it("suggests the largest sections when the section count is near the limit", () => {
    const lengths = Array.from({ length: 11 }, (_, index) => (index === 4 ? 90 : index === 9 ? 80 : 10));
    expect(knowledgePageLimits(sections(lengths)).splitSuggestion).toEqual({
      near: ["sections"],
      headings: ["Topic 4", "Topic 9", "Topic 0"],
      splitWith: KNOWLEDGE_PAGE_SPLIT_GUIDANCE,
    });
  });

  it("names both limits when both are near, and over the limits as well", () => {
    expect(knowledgePageLimits(sections(Array.from({ length: 12 }, () => 640))).splitSuggestion?.near).toEqual([
      "sections",
      "content",
    ]);
    const over = knowledgePageLimits(sections(Array.from({ length: 13 }, () => 700)));
    expect(over.size).toMatchObject({ sectionCount: 13, contentChars: 9_100 });
    expect(over.splitSuggestion?.near).toEqual(["sections", "content"]);
  });

  it("never suggests moving every section, and nothing for a single-section or empty page", () => {
    expect(knowledgePageLimits(sections([4_000, 3_500])).splitSuggestion?.headings).toEqual(["Topic 0"]);
    expect(knowledgePageLimits(sections([7_900]))).toEqual({
      size: { sectionCount: 1, maxSections: 12, contentChars: 7_900, maxContentChars: 8_000 },
    });
    expect(knowledgePageLimits([])).toEqual({
      size: { sectionCount: 0, maxSections: 12, contentChars: 0, maxContentChars: 8_000 },
    });
  });
});

describe("KNOWLEDGE_PAGE_SPLIT_GUIDANCE", () => {
  it("splits only after a refused save, removes outdated text first, and never shortens still-true text", () => {
    const hint = KNOWLEDGE_PAGE_SPLIT_GUIDANCE.indexOf("keep saving");
    const refused = KNOWLEDGE_PAGE_SPLIT_GUIDANCE.indexOf("a save is refused for size");
    const remove = KNOWLEDGE_PAGE_SPLIT_GUIDANCE.indexOf("dropping outdated text");
    const split = KNOWLEDGE_PAGE_SPLIT_GUIDANCE.indexOf("ask the user before a custom page");
    expect(hint).toBeGreaterThanOrEqual(0);
    expect(refused).toBeGreaterThan(hint);
    expect(remove).toBeGreaterThan(refused);
    expect(split).toBeGreaterThan(remove);
    expect(KNOWLEDGE_PAGE_SPLIT_GUIDANCE).toContain("Never trim true text.");
  });
});

describe("isDefaultKnowledgePageSlug", () => {
  it("accepts only the three default pages", () => {
    expect(["architecture", "in-progress", "pitfalls"].map(isDefaultKnowledgePageSlug)).toEqual([true, true, true]);
    expect(isDefaultKnowledgePageSlug("release-process")).toBe(false);
    expect(isDefaultKnowledgePageSlug("Architecture")).toBe(false);
  });
});

describe("knowledgePageHeadingKey", () => {
  it.each([
    ["  Release steps ", "release steps", true],
    ["Release steps", "Release  steps", false],
    ["發布步驟", " 發布步驟", true],
    ["Release steps", "Release step", false],
  ])("compares %j with %j", (one, other, same) => {
    expect(knowledgePageHeadingKey(one) === knowledgePageHeadingKey(other)).toBe(same);
  });
});
