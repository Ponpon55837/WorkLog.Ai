// The one check of a path at every place that stores one with a rule or compares one with the records.
import { describe, expect, it } from "vitest";
import {
  contextQuerySchema,
  decideKnowledgeCandidateInputSchema,
  recallQuerySchema,
  recordKnowledgeInputSchema,
  submitAgentReviewVerdictsInputSchema,
  submitKnowledgeCandidatesInputSchema,
  updateKnowledgeInputSchema,
} from "../../packages/schema/src/index.js";
import { flattenInputError } from "../../packages/schema/src/union-errors.js";

const root = "/tmp/fictional-project";
const rule = { kind: "gotcha", title: "Fictional rule", body: "Synthetic." } as const;

/** Each input with a list of paths in it. */
const PLACES = {
  "a new Knowledge": (appliesTo: string[]) =>
    recordKnowledgeInputSchema.safeParse({ projectRoot: root, idempotencyKey: "k", ...rule, appliesTo }),
  "a change of a Knowledge": (appliesTo: string[]) =>
    updateKnowledgeInputSchema.safeParse({ projectRoot: root, knowledgeId: "k-1", appliesTo }),
  "a candidate": (appliesTo: string[]) =>
    submitKnowledgeCandidatesInputSchema.safeParse({
      requestId: "r-1",
      candidates: [{ sourceSessionId: "s-1", ...rule, rationale: "Reusable.", appliesTo }],
    }),
  "an edited candidate a person accepts": (appliesTo: string[]) =>
    decideKnowledgeCandidateInputSchema.safeParse({ candidateId: "c-1", decision: "accept", edits: { appliesTo } }),
  "an edited candidate an Agent accepts": (appliesTo: string[]) =>
    verdict({ itemKind: "candidate", verdict: "accept", edits: { appliesTo } }),
  "the replacement an Agent review writes": (appliesTo: string[]) =>
    verdict({
      itemKind: "knowledge",
      verdict: "supersede",
      knowledge: { title: "New", body: "Synthetic.", appliesTo },
    }),
  "the paths of a context": (paths: string[]) => contextQuerySchema.safeParse({ projectRoot: root, paths }),
};

function verdict(said: object) {
  const verdicts = [{ itemId: "i-1", seen: "seen", reason: "Checked.", ...said }];
  return submitAgentReviewVerdictsInputSchema.safeParse({ requestId: "r-1", idempotencyKey: "k", verdicts });
}

const REFUSED = ["../a", "a/../b", "/a", "a\\..\\b", "", "src/\u0000a.ts", "\\a", "..", "a/..", "  ../a"];
const TAKEN = [
  "src/**",
  "~tmp/a.ts",
  "  src/a.ts ",
  "!src/a.ts",
  "**/*.ts",
  "a..b/c...d",
  ".github/x.yml",
  "./src/a.ts",
  "src/a.ts:12",
  "C:notes/a.ts",
  "{a,b}/[c]?.ts",
  "docs/a b.md",
  "*",
];

describe.each(Object.entries(PLACES))("%s", (_place, parse) => {
  it.each(REFUSED)("refuses %j and names it", (path) => {
    const result = parse(["src/a.ts", path]);
    if (result.success) throw new Error("Taken.");
    expect(new Set(result.error.issues.map((issue) => issue.path.slice(-1)[0]))).toEqual(new Set([1]));
    if (path === "") return;
    const said = JSON.stringify(flattenInputError(result.error));
    const shown = path.trim().replace("\u0000", "\uFFFD");
    expect(said).toContain(
      JSON.stringify(
        `1: “${shown}” is not a path inside the project. Write it relative to the project root: no leading slash, no ".." segment, no U+0000.`,
      ).slice(1, -1),
    );
  });

  it("takes every other way of writing one, and as many as before", () => {
    for (const path of TAKEN) expect(parse([path]).success, path).toBe(true);
    const most = _place.startsWith("the paths") ? 20 : 30;
    const list = (length: number) => Array.from({ length }, (_, index) => `src/${index}.ts`);
    expect([parse(list(most)).success, parse(list(most + 1)).success]).toEqual([true, false]);
  });
});

it("a recall still takes an absolute path, which it cuts at the project root", () => {
  expect(recallQuerySchema.safeParse({ projectRoot: root, paths: [`${root}/src/a.ts`] }).success).toBe(true);
});
