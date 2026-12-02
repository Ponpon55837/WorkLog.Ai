import { describe, expect, it } from "vitest";
import { createAppliesToBudget } from "../../packages/storage/src/applies-to-match.js";
import {
  directFlags,
  MAX_MENTIONS,
  mentionSetOf,
  type MentionSet,
} from "../../packages/storage/src/knowledge-mentions.js";

const contexts = [{ name: "Synthetic", rootPath: "/work/synthetic" }];

function mentionsOf(text: { title?: string; body?: string; references?: string[] }, plain: string[] = []): MentionSet {
  const set = mentionSetOf(
    { title: text.title ?? "", body: text.body ?? "", references: text.references ?? [] },
    plain,
    contexts,
    createAppliesToBudget(),
  );
  if (!set) throw new Error("Expected a mention set");
  return set;
}

function direct(set: MentionSet, paths: string[], byName = true): boolean[] {
  const flags = directFlags(set, paths, byName, createAppliesToBudget());
  if (!flags) throw new Error("Expected flags");
  return flags;
}

describe("mention extraction", () => {
  it("cuts words at spaces and quoting, drops trailing punctuation, and keeps only path-like words", () => {
    const { mentions } = mentionsOf({
      body: 'See `src/a.ts`, "lib/b.ts"; (docs/c.md). Also [d.vue](e/f.ts:12) but not plain words or 3 files.',
    });

    expect([...mentions].sort()).toEqual(["d.vue", "docs/c.md", "e/f.ts", "lib/b.ts", "src/a.ts"]);
  });

  it("normalizes mentions the way changed paths are normalized", () => {
    const { mentions } = mentionsOf({
      body: "Edit /work/synthetic/src/A.ts, Synthetic/lib/B.ts#L10, .\\docs\\c.md and ./x/y.ts:7:3",
    });

    expect([...mentions].sort()).toEqual(["docs/c.md", "lib/b.ts", "src/a.ts", "x/y.ts"]);
  });

  it("reads references, then the title, then the body, and stops at the cap", () => {
    const body = Array.from({ length: MAX_MENTIONS + 20 }, (_, index) => `body/${index}.ts`).join(" ");
    const { mentions } = mentionsOf({ references: ["ref/first.ts"], title: "title/second.ts", body });

    expect(mentions.size).toBe(MAX_MENTIONS);
    expect(mentions.has("ref/first.ts")).toBe(true);
    expect(mentions.has("title/second.ts")).toBe(true);
    expect(mentions.has("body/0.ts")).toBe(true);
    expect(mentions.has(`body/${MAX_MENTIONS}.ts`)).toBe(false);
  });

  it("adds the plain appliesTo entries without counting them toward the cap", () => {
    const { mentions } = mentionsOf({ body: "x/y.ts" }, ["src/hive"]);

    expect([...mentions].sort()).toEqual(["src/hive", "x/y.ts"]);
  });

  it("keeps command text that is not a path from matching anything", () => {
    const set = mentionsOf({ body: "Run `git diff --name-only` before." });

    expect(direct(set, ["src/a.ts", "name-only"])).toEqual([false, false]);
  });

  it("ignores a word longer than the path limit", () => {
    const { mentions } = mentionsOf({ body: `${"a/".repeat(600)}b.ts` });

    expect(mentions.size).toBe(0);
  });
});

describe("direct changes", () => {
  it("accepts the full path, the project-relative path of an absolute one, and a URL or absolute path ending in it", () => {
    const set = mentionsOf({
      body: "src/a.ts /work/synthetic/lib/b.ts https://example.test/blob/main/docs/c.md#L4 /opt/other/pkg/d.ts",
    });

    expect(
      direct(set, ["src/a.ts", "lib/b.ts", "docs/c.md", "pkg/d.ts", "d.ts", "main/docs/c.md", "src/other.ts"]),
    ).toEqual([true, true, true, true, true, true, false]);
  });

  it("accepts a path whose tail of at least two segments is mentioned, never a one-segment tail", () => {
    const set = mentionsOf({ body: "hive/queen.ts and drone.ts" });

    expect(direct(set, ["src/hive/queen.ts", "packages/x/hive/queen.ts", "src/hive/other.ts"], false)).toEqual([
      true,
      true,
      false,
    ]);
    expect(direct(set, ["src/drone.ts"], false)).toEqual([false]);
  });

  it("accepts a mentioned bare file name only while it names one of the changed paths", () => {
    const set = mentionsOf({ body: "Check queen.ts." });
    const paths = ["src/hive/queen.ts", "src/hive/drone.ts"];

    expect(direct(set, paths)).toEqual([true, false]);
    expect(direct(set, [...paths, "src/cells/queen.ts"])).toEqual([false, false, false]);
    expect(direct(set, paths, false)).toEqual([false, false]);
  });

  it("does not count a directory entry as naming the files below it", () => {
    const set = mentionsOf({ body: "Nothing here." }, ["src/hive"]);

    expect(direct(set, ["src/hive/queen.ts", "src/hive"])).toEqual([false, true]);
  });

  it("reports an exhausted budget instead of a partial answer", () => {
    const budget = createAppliesToBudget(10);

    expect(mentionSetOf({ title: "", body: "x".repeat(100), references: [] }, [], contexts, budget)).toBeUndefined();
    expect(budget.exhausted).toBe(true);
    expect(directFlags({ mentions: new Set(), tails: new Set() }, ["src/a.ts"], true, budget)).toBeUndefined();
  });
});
