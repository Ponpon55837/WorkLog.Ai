import { describe, expect, it } from "vitest";
import {
  isAppliesToGlob,
  isOverComplexAppliesToGlob,
  MAX_APPLIES_TO_GLOB_STARS,
  tokenizeAppliesToGlob,
  tokenizeAppliesToGlobCompact,
} from "../../packages/core/src/index.js";

/** The wildcards of a glob as 1.7 counted them: every `**` eats a slash after it, and a run of one kind is one. */
function releasedStars(pattern: string): number {
  return (pattern.match(/(?:\*\*\/?)+|\*+/g) ?? []).reduce((total, run) => {
    const kinds = run.match(/\*\*\/?|\*/g)!.map((star) => (star === "*" ? "one" : "two"));
    return total + kinds.filter((kind, index) => kind !== kinds[index - 1]).length;
  }, 0);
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

  it("counts stars and bounds them only for globs", () => {
    expect(tokenizeAppliesToGlobCompact("packages/*/src/**/*-service.ts").stars).toBe(3);
    expect(isOverComplexAppliesToGlob("*a".repeat(MAX_APPLIES_TO_GLOB_STARS))).toBe(false);
    expect(isOverComplexAppliesToGlob("*a".repeat(MAX_APPLIES_TO_GLOB_STARS + 1))).toBe(true);
    expect(isOverComplexAppliesToGlob("plain/path".repeat(30))).toBe(false);
  });

  it("counts stars the same way when validating without allocating", () => {
    let state = 31;
    const random = () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state / 2_147_483_648;
    };
    const alphabet = ["*", "**", "**/", "?", "a", "/", "*a"];
    for (let round = 0; round < 3_000; round += 1) {
      const pattern = Array.from(
        { length: 1 + Math.floor(random() * 40) },
        () => alphabet[Math.floor(random() * alphabet.length)],
      ).join("");
      const stars = releasedStars(pattern);
      expect([pattern, tokenizeAppliesToGlobCompact(pattern).stars]).toEqual([pattern, stars]);
      expect([pattern, isOverComplexAppliesToGlob(pattern)]).toEqual([pattern, stars > MAX_APPLIES_TO_GLOB_STARS]);
    }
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
    expect(tokenizeAppliesToGlobCompact(pattern).stars).toBe(1);
  });

  it("accepts sixteen such groups, as its message says", () => {
    expect(isOverComplexAppliesToGlob("a/**/**".repeat(MAX_APPLIES_TO_GLOB_STARS))).toBe(false);
  });

  it("counts 20,000 random globs as 1.7 did, so it refuses none that 1.7 took", () => {
    const patterns = globs(20_000);
    const different = patterns.filter(
      (pattern) => tokenizeAppliesToGlobCompact(pattern).stars !== releasedStars(pattern),
    );
    expect(different.slice(0, 5)).toEqual([]);
    expect(patterns.filter((pattern) => releasedStars(pattern) > MAX_APPLIES_TO_GLOB_STARS).length).toBeGreaterThan(
      100,
    );
  });
});
