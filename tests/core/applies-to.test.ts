import { describe, expect, it } from "vitest";
import {
  countAppliesToWildcards,
  isAppliesToGlob,
  isOverComplexAppliesToGlob,
  MAX_APPLIES_TO_GLOB_WILDCARDS,
  tokenizeAppliesToGlob,
} from "../../packages/core/src/index.js";

/** The stars of a glob as 1.7 counted them: every `**` eats a slash after it, and a run of one kind is one. */
function releasedStars(pattern: string): number {
  return (pattern.match(/(?:\*\*\/?)+|\*+/g) ?? []).reduce((total, run) => {
    const kinds = run.match(/\*\*\/?|\*/g)!.map((star) => (star === "*" ? "one" : "two"));
    return total + kinds.filter((kind, index) => kind !== kinds[index - 1]).length;
  }, 0);
}

/** The stars as 1.7 counted them, and the runs of `?`, which it did not count. */
function wildcards(pattern: string): number {
  return releasedStars(pattern) + (pattern.match(/\?+/g) ?? []).length;
}

describe("appliesTo glob syntax", () => {
  it("tells globs from plain paths", () => {
    expect(isAppliesToGlob("src/a.ts")).toBe(false);
    expect(isAppliesToGlob("src/*.ts")).toBe(true);
    expect(isAppliesToGlob("docs/?.md")).toBe(true);
  });

  it("tokenizes literals, ?, *, and ** with its slash, folding adjacent stars of one kind", () => {
    expect(tokenizeAppliesToGlob("a?*/**/b")).toEqual([
      { kind: "literal", char: "a" },
      { kind: "one" },
      { kind: "segment" },
      { kind: "literal", char: "/" },
      { kind: "folders" },
      { kind: "literal", char: "b" },
    ]);
    expect(tokenizeAppliesToGlob("a****b")).toEqual([
      { kind: "literal", char: "a" },
      { kind: "any" },
      { kind: "literal", char: "b" },
    ]);
    expect(tokenizeAppliesToGlob("***")).toEqual([{ kind: "any" }, { kind: "segment" }]);
  });

  it("reads `**/` glued to other text as one `*` and the slash", () => {
    expect(tokenizeAppliesToGlob("a**/b")).toEqual(tokenizeAppliesToGlob("a*/b"));
  });

  it("counts wildcards and bounds them only for globs", () => {
    expect(countAppliesToWildcards("packages/*/src/**/*-service.ts")).toBe(3);
    expect(countAppliesToWildcards("???/a?b*?")).toBe(4);
    expect(isOverComplexAppliesToGlob("?a".repeat(MAX_APPLIES_TO_GLOB_WILDCARDS))).toBe(false);
    expect(isOverComplexAppliesToGlob("?a".repeat(MAX_APPLIES_TO_GLOB_WILDCARDS + 1))).toBe(true);
    expect(isOverComplexAppliesToGlob("?".repeat(300))).toBe(false);
    expect(isOverComplexAppliesToGlob("*a".repeat(MAX_APPLIES_TO_GLOB_WILDCARDS))).toBe(false);
    expect(isOverComplexAppliesToGlob("*a".repeat(MAX_APPLIES_TO_GLOB_WILDCARDS + 1))).toBe(true);
    expect(isOverComplexAppliesToGlob("plain/path".repeat(30))).toBe(false);
  });
});

/** Random globs from a fixed seed, heavy in stars and slashes. */
function globs(count: number): string[] {
  let seed = 732;
  const next = (bound: number) => (seed = (seed * 48_271) % 2_147_483_647) % bound;
  const pieces = ["*", "**", "**/", "/", "a", "?", "***", "**/**"];
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + next(40) }, () => pieces[next(pieces.length)]).join(""),
  );
}

describe("counting the wildcards of an appliesTo glob", () => {
  it.each(["**/**", "**/**/**", "src/**/**"])("counts `**/` right before `**` once: %s", (pattern) => {
    expect(countAppliesToWildcards(pattern)).toBe(1);
  });

  it("accepts sixteen such groups, as its message says", () => {
    expect(isOverComplexAppliesToGlob("a/**/**".repeat(MAX_APPLIES_TO_GLOB_WILDCARDS))).toBe(false);
  });

  it("counts 20,000 random globs as 1.7 did, plus their runs of `?`, and refuses exactly those above the bound", () => {
    const patterns = globs(20_000);
    const different = patterns.filter(
      (pattern) =>
        countAppliesToWildcards(pattern) !== wildcards(pattern) ||
        isOverComplexAppliesToGlob(pattern) !== wildcards(pattern) > MAX_APPLIES_TO_GLOB_WILDCARDS,
    );
    expect(different.slice(0, 5)).toEqual([]);
    expect(patterns.filter(isOverComplexAppliesToGlob).length).toBeGreaterThan(100);
  });
});
