import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import {
  appliesToStrength,
  compileAppliesTo,
  createAppliesToBudget,
  matchesAppliesTo,
  setAppliesToBudgetProbe,
  setAppliesToWorkCounter,
} from "../../packages/storage/src/applies-to-match.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { setStalenessUnitLimits } from "../../packages/storage/src/later-change-index.js";
import { buildProjections, builtBeforeReads } from "../helpers/build-projections.js";
import { referenceGlobMatches } from "../helpers/glob-reference.js";

const ORDINARY_PATTERNS = [
  "src/*.ts",
  "src/**",
  "src/**/*.ts",
  "src/**/index.ts",
  "**/*.md",
  "**",
  "*",
  "docs/?.md",
  "apps/web/src/components/*/Ui*.vue",
  "packages/*/src/**/*-service.ts",
  "tests/**/fixtures/**",
  "a**b",
  "src/***",
  "src/*/**/x?.ts",
  "file.name+(1).ts*",
  "[draft]/*.md",
  "$weird^/path|*.ts",
  "ab*ba",
  "a*a",
  "**/x.ts",
  "src/*/x?.ts*",
  "*.ts",
  "?b?",
];
const ORDINARY_PATHS = [
  "",
  "src/a.ts",
  "src/a.tsx",
  "src/nested/a.ts",
  "src/index.ts",
  "src/x/y/index.ts",
  "src/abcindex.ts",
  "README.md",
  "docs/a.md",
  "docs/ab.md",
  "docs/guide/a.md",
  "apps/web/src/components/ui/UiButton.vue",
  "apps/web/src/components/ui/deep/UiButton.vue",
  "packages/storage/src/deep/knowledge-service.ts",
  "packages/storage/src/knowledge-service.ts",
  "tests/storage/fixtures/one.json",
  "tests/fixtures",
  "ab",
  "a/b",
  "a/x/b",
  "src/q/xa.ts",
  "src/q/r/xa.ts",
  "file.name+(1).ts",
  "file.name+(1).tsx",
  "fileXname+(1).ts",
  "[draft]/note.md",
  "$weird^/path|a.ts",
  "src/line\nbreak.ts",
  "aba",
  "a",
  "abba",
  "ababa",
  "x.ts",
  "src/q/x1.tsx",
];
const ADVERSARIAL_PATTERN = "**a**a**a**a**a**a**a**b";
// The second review's input: 500 stars per entry, 30 entries, against 20 paths at the 1,000-character limit.
const STAR_FLOOD_PATTERN = "a*".repeat(500);
const LONG_PATHS = Array.from({ length: 20 }, () => "a".repeat(1_000));
// The costliest shape the star bound still allows: 16 stars between literal runs that a long path contains in order,
// so every exact rejection passes and the simulation reads the whole path (466 tokens x 480 characters per match).
const HEAVY_PATTERN = `${`**${"a".repeat(30)}`.repeat(15)}**`;
const HEAVY_PATH = "a".repeat(480);
// Distinct entries (a stored list keeps one of each); every suffix is a run of "a" the long path ends with.
const HEAVY_PATTERNS = Array.from({ length: 30 }, (_, index) => `${HEAVY_PATTERN}${"a".repeat(index)}`);
// Five records of 30 distinct entries that all match: repeated leading stars fold into one, so each record's entries
// tokenize like HEAVY_PATTERNS but are cached apart. Against one such path they cost about 1.75 times one scan's units,
// so each scan below is cut short.
const HEAVY_RECORDS = Array.from({ length: 5 }, (_, record) =>
  HEAVY_PATTERNS.map((pattern) => `${"**".repeat(record)}${pattern}`),
);

const cleanups: Array<() => void> = [];

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function randomGlobTable(seed: number, rounds: number, maxPattern: number, maxPath: number): Array<[string, string]> {
  const random = seeded(seed);
  const alphabet = ["a", "b", "/", "*", "**", "?", ".", "ab", "ba", "a/"];
  const pathAlphabet = ["a", "b", "/", ".", "ab"];
  const table: Array<[string, string]> = [];
  while (table.length < rounds) {
    const pattern = Array.from(
      { length: 1 + Math.floor(random() * maxPattern) },
      () => alphabet[Math.floor(random() * alphabet.length)],
    ).join("");
    const path = Array.from(
      { length: Math.floor(random() * maxPath) },
      () => pathAlphabet[Math.floor(random() * pathAlphabet.length)],
    ).join("");
    if (/[*?]/.test(pattern)) table.push([pattern, path]);
  }
  return table;
}

function syntheticStore(): { store: WorkIntelligenceStore; root: string; otherRoot: string } {
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  const roots = ["wi-glob-a-", "wi-glob-b-"].map((prefix) => mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(
    () => roots.forEach((root) => rmSync(root, { recursive: true, force: true })),
    () => store.close(),
  );
  for (const [index, root] of roots.entries()) {
    const project = store.addProject(`Synthetic Glob ${index}`, root);
    store.updateProject(project.id, { status: "tracked" });
  }
  return { store, root: roots[0]!, otherRoot: roots[1]! };
}

function recordScoped(store: WorkIntelligenceStore, projectRoot: string, key: string, appliesTo: string[]): string {
  const result = store.recordKnowledge({
    projectRoot,
    idempotencyKey: `glob-${key}`,
    kind: "gotcha",
    title: `Fictional ${key} scope`,
    body: `Synthetic Knowledge scoped by ${key} globs.`,
    appliesTo,
  });
  if (result.outcome !== "knowledge_recorded") throw new Error(`Expected Knowledge ${key}.`);
  return result.knowledge.id;
}

afterEach(() => {
  vi.useRealTimers();
  setStalenessUnitLimits(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

describe("appliesTo glob matching", () => {
  it("matches ordinary patterns exactly as the reference RegExp does", () => {
    for (const pattern of ORDINARY_PATTERNS)
      for (const path of ORDINARY_PATHS)
        expect([pattern, path, matchesAppliesTo(path, pattern)]).toEqual([
          pattern,
          path,
          referenceGlobMatches(pattern, path),
        ]);
  });

  it("pins the supported glob rules", () => {
    expect(matchesAppliesTo("src/a.ts", "src/*.ts")).toBe(true);
    expect(matchesAppliesTo("src/nested/a.ts", "src/*.ts")).toBe(false);
    expect(matchesAppliesTo("src/nested/a.ts", "src/**/*.ts")).toBe(true);
    expect(matchesAppliesTo("src/a.ts", "src/**/*.ts")).toBe(true);
    expect(matchesAppliesTo("docs/a.md", "docs/?.md")).toBe(true);
    expect(matchesAppliesTo("docs/ab.md", "docs/?.md")).toBe(false);
    expect(matchesAppliesTo("src/a.ts", "src")).toBe(true);
    expect(matchesAppliesTo("src/a.ts", "src/a.ts")).toBe(true);
    expect(matchesAppliesTo("lib/src/a.ts", "src/a.ts")).toBe(true);
    expect(matchesAppliesTo("src/b.ts", "src/a.ts")).toBe(false);
    expect(matchesAppliesTo("", "**")).toBe(false);
    expect(appliesToStrength("src/**", "src/a.ts")).toBe(0.8);
    expect(appliesToStrength("src", "src/a.ts")).toBe(0.6);
  });

  it("reads `**/` as whole folders only", () => {
    const rows: Array<[string, string, boolean]> = [
      ["src/**/index.ts", "src/index.ts", true],
      ["src/**/index.ts", "src/a/b/index.ts", true],
      ["src/**/index.ts", "src/myindex.ts", false],
      ["src/**/index.ts", "src/a/myindex.ts", false],
      ["**/auth.ts", "auth.ts", true],
      ["**/auth.ts", "src/auth.ts", true],
      ["**/auth.ts", "oauth.ts", false],
      ["**/auth.ts", "src/oauth.ts", false],
      ["a/**/**/b", "a/b", true],
      ["a/**/**/b", "a/xb", false],
      ["a**/b", "a/b", true],
      ["a**/b", "ab", false],
      ["a**/b", "ax/y/b", false],
    ];
    for (const [pattern, path, expected] of rows) {
      expect([pattern, path, matchesAppliesTo(path, pattern)]).toEqual([pattern, path, expected]);
    }
  });

  it("agrees with the reference RegExp on a fixed random table with `**/` segments", () => {
    for (const [pattern, path] of randomGlobTable(20_261_225, 2_000, 8, 10)) {
      expect([pattern, path, matchesAppliesTo(path, pattern)]).toEqual([
        pattern,
        path,
        referenceGlobMatches(pattern, path),
      ]);
    }
  });

  it("agrees with the reference RegExp on a fixed random table of star-heavy patterns", () => {
    const random = seeded(20_261_112);
    const alphabet = ["a", "b", "/", "*", "**", "?", "."];
    const pathAlphabet = ["a", "b", "/", "."];
    for (let round = 0; round < 2_000; round += 1) {
      const pattern = Array.from(
        { length: 1 + Math.floor(random() * 8) },
        () => alphabet[Math.floor(random() * 7)],
      ).join("");
      const path = Array.from(
        { length: 1 + Math.floor(random() * 10) },
        () => pathAlphabet[Math.floor(random() * 4)],
      ).join("");
      if (!/[*?]/.test(pattern)) continue;
      expect([pattern, path, compileAppliesTo(pattern)(path)]).toEqual([
        pattern,
        path,
        referenceGlobMatches(pattern, path),
      ]);
    }
  });

  // #678: work, not milliseconds. The previous RegExp needed seconds at 60 characters and hung at 500; the matcher's
  // units are charged before each step, so an exact closed form at two lengths shows the work is linear in the path.
  it("stays linear on star-heavy stored patterns against long caller paths", () => {
    const paths = ["a".repeat(500), `${"a/".repeat(249)}a`, "ba".repeat(250)];
    compileAppliesTo(ADVERSARIAL_PATTERN);
    const measure = (run: (budget: ReturnType<typeof createAppliesToBudget>) => unknown) => {
      const budget = createAppliesToBudget();
      const counter = { examined: 0 };
      setAppliesToWorkCounter(counter);
      try {
        return { value: run(budget), units: budget.units, examined: counter.examined };
      } finally {
        setAppliesToWorkCounter(undefined);
      }
    };
    // `**a**a**a**a**a**a**a**b`: no literal prefix, suffix "b"; between them 15 tokens and seven "a" runs.
    for (const path of paths) {
      // 12 per pair and 1 for the suffix check, which rejects every one of these paths before any scan.
      expect(measure((budget) => compileAppliesTo(ADVERSARIAL_PATTERN)(path, budget))).toMatchObject({
        value: false,
        units: 12 + 1,
      });
      // The same, plus 1 for the cached compiled glob.
      expect(measure((budget) => appliesToStrength(ADVERSARIAL_PATTERN, path, budget))).toMatchObject({
        value: 0,
        units: 1 + 12 + 1,
      });
    }
    for (const length of [500, 1_000]) {
      const end = length - 1;
      // Each "a" run searches the rest of the path (2 per character, the k-th starting k characters in), then the
      // simulation pays 16 (tokens + 1) to set up and per middle character: O(tokens x characters), never exponential.
      const literals = Array.from({ length: 7 }, (_, k) => 2 * (end - k)).reduce((sum, units) => sum + units, 0);
      const work = measure((budget) => compileAppliesTo(ADVERSARIAL_PATTERN)(`${"a".repeat(end)}b`, budget));
      expect(work).toMatchObject({ value: true, units: 12 + 1 + literals + 16 * (end + 1) });
      // What the loops really did stays within what they were charged.
      expect(work.examined).toBeGreaterThan(0);
      expect(work.examined).toBeLessThanOrEqual(work.units);
    }
  });

  it("keeps file history and relaxed Knowledge search linear in the path when stored appliesTo is star-heavy", () => {
    const root = mkdtempSync(join(tmpdir(), "wi-glob-"));
    const store = new WorkIntelligenceStore(":memory:");
    buildProjections(store);
    cleanups.push(
      () => rmSync(root, { recursive: true, force: true }),
      () => store.close(),
    );
    const project = store.addProject("Synthetic Glob", root);
    store.updateProject(project.id, { status: "tracked" });
    expect(
      store.recordKnowledge({
        projectRoot: root,
        idempotencyKey: "star-heavy-applies-to",
        kind: "gotcha",
        title: "Fictional star-heavy scope",
        body: "Synthetic Knowledge whose appliesTo is all stars.",
        appliesTo: [ADVERSARIAL_PATTERN],
      }).outcome,
    ).toBe("knowledge_recorded");
    const db = (store as unknown as { db: DatabaseSync }).db;
    const read = (path: string) => {
      const budgets: ReturnType<typeof createAppliesToBudget>[] = [];
      const counter = { examined: 0 };
      setAppliesToBudgetProbe(budgets);
      setAppliesToWorkCounter(counter);
      try {
        const { value, totals } = withReadProbe(db, () => {
          const history = store.getFileHistory({ projectRoot: root, paths: [path] });
          store.searchKnowledgeForAgent({ projectRoot: root, q: `${path} zzyzx` });
          return history;
        });
        return {
          knowledge: value.outcome === "file_history" ? value.knowledge.length : -1,
          units: budgets.reduce((sum, budget) => sum + budget.units, 0),
          exhausted: budgets.some((budget) => budget.exhausted),
          examined: counter.examined,
          sql: { statements: totals.statements, rows: totals.rows },
        };
      } finally {
        setAppliesToBudgetProbe(undefined);
        setAppliesToWorkCounter(undefined);
      }
    };
    // #680: work, not milliseconds. The first read compiles and caches what the pair needs; after it, units do not depend on test order.
    read(`src/${"a".repeat(16)}b`);
    // Rejected by the suffix check before any scan: the cost does not grow with the path. Its value holds the charges for
    // the stored pattern under the project root, so it differs by platform with the temp directory's length.
    const rejected = [240, 480].map((length) => read(`src/${"a".repeat(length)}.ts`));
    const base = rejected[0]!.units;
    for (const result of rejected) {
      expect(result).toMatchObject({ knowledge: 0, units: base, exhausted: false });
    }
    expect(rejected[1]!.sql).toEqual(rejected[0]!.sql);
    // Matches, so the simulation runs to the end: 30 units per path character in each of the two reads.
    const matched = [240, 480].map((length) => ({ length, ...read(`src/${"a".repeat(length)}b`) }));
    for (const result of matched) {
      expect(result).toMatchObject({ knowledge: 1, units: base + 60 * result.length + 92, exhausted: false });
      expect(result.examined).toBeGreaterThan(0);
      expect(result.examined).toBeLessThanOrEqual(result.units);
    }
    expect(matched[1]!.sql).toEqual(matched[0]!.sql);
  });
});

describe("appliesTo exact rejections", () => {
  it("leave every result of a larger random table of literal-rich globs unchanged", () => {
    for (const [pattern, path] of randomGlobTable(20_261_113, 6_000, 14, 14))
      expect([pattern, path, compileAppliesTo(pattern)(path)]).toEqual([
        pattern,
        path,
        referenceGlobMatches(pattern, path),
      ]);
  });

  it("reject before the simulation, so a rejected pair costs only the checks it ran", () => {
    // [pattern, path, units]: 12 per pair, then each check's characters (prefix, suffix, 2 x literal search window).
    const cases: Array<[string, string, number]> = [
      ["src/**/*.ts", "docs/a.ts", 12 + 4], // literal prefix
      ["src/**/*.ts", "src/a.md", 12 + 4 + 3], // literal suffix
      ["ab*ba", "aba", 12], // shorter than the pattern's literals
      ["src/*needle*/x.ts", "src/haystack/x.ts", 12 + 4 + 5 + 2 * 8], // a literal run absent between prefix and suffix
      ["src/*b*a*/x.ts", "src/ab/x.ts", 12 + 4 + 5 + 2 * 2], // literal runs present, but not in pattern order
    ];
    for (const [pattern, path, units] of cases) {
      const matcher = compileAppliesTo(pattern);
      const budget = createAppliesToBudget();
      expect([pattern, matcher(path, budget), budget.units]).toEqual([pattern, false, units]);
      expect(referenceGlobMatches(pattern, path)).toBe(false);
    }
    // A pair that reaches the simulation pays (tokens + 1) to set up and per middle character: `**`, `*` and "a/b".
    const budget = createAppliesToBudget();
    expect(compileAppliesTo("src/**/*.ts")("src/a/b.ts", budget)).toBe(true);
    expect(budget.units).toBe(12 + 4 + 3 + 3 + 3 * 3);
  });
});

describe("appliesTo complexity bound", () => {
  it("matches globs above the star bound like the RegExp it replaced: the bound is a write limit only", () => {
    const allowed = "*a".repeat(16);
    expect(matchesAppliesTo("a".repeat(16), allowed)).toBe(referenceGlobMatches(allowed, "a".repeat(16)));
    expect(matchesAppliesTo("a".repeat(16), allowed)).toBe(true);
    // Adjacent stars of one kind fold into one, so they do not count twice.
    expect(matchesAppliesTo("src/a.ts", `src/${"*".repeat(40)}.ts`)).toBe(true);
    const overComplex = "*a".repeat(17);
    expect(referenceGlobMatches(overComplex, "a".repeat(17))).toBe(true);
    expect(matchesAppliesTo("a".repeat(17), overComplex)).toBe(true);
    expect(appliesToStrength(overComplex, "a".repeat(17))).toBe(0.8);
    expect(matchesAppliesTo("a".repeat(16), overComplex)).toBe(false);
  });

  it("stops the second review's 600 pattern-path pairs at the match budget, every step charged first", () => {
    const counter = { examined: 0 };
    setAppliesToWorkCounter(counter);
    const budget = createAppliesToBudget();
    for (const pattern of Array.from({ length: 30 }, () => STAR_FLOOD_PATTERN))
      for (const path of LONG_PATHS) appliesToStrength(pattern, path, budget);
    setAppliesToWorkCounter(undefined);
    expect(budget.exhausted).toBe(true);
    expect(budget.units).toBeLessThanOrEqual(budget.limit);
    expect(counter.examined).toBeLessThanOrEqual(budget.units);
  });
});

describe("appliesTo match budget", () => {
  it("stops a scan of allowed but costly globs at its unit limit, deterministically", () => {
    const matcher = compileAppliesTo(HEAVY_PATTERN);
    const one = createAppliesToBudget();
    expect(matcher(HEAVY_PATH, one)).toBe(true);
    const pairUnits = one.units;
    const budget = createAppliesToBudget();
    let matched = 0;
    for (let pair = 0; pair < 2 * Math.ceil(budget.limit / pairUnits); pair += 1)
      if (matcher(HEAVY_PATH, budget)) matched += 1;
    expect(budget.exhausted).toBe(true);
    expect(budget.units).toBeLessThanOrEqual(budget.limit);
    expect(matched).toBe(Math.floor(budget.limit / pairUnits));
    expect(budget.limit - budget.units).toBeLessThan(pairUnits);
    const counter = { examined: 0 };
    setAppliesToWorkCounter(counter);
    expect(compileAppliesTo("src/**", budget)("src/a.ts", budget)).toBe(false);
    expect(appliesToStrength("src", "src/a.ts", budget)).toBe(0);
    expect(appliesToStrength("src/*.ts", "src/a.ts", budget)).toBe(0);
    setAppliesToWorkCounter(undefined);
    expect(counter.examined).toBe(0);
  });

  it("reports the cut in file history, the relaxed Knowledge search, finalize, and staleness", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T08:00:00.000Z"));
    const { store, root } = syntheticStore();
    for (const [index, patterns] of HEAVY_RECORDS.entries()) recordScoped(store, root, `heavy-${index}`, patterns);
    vi.setSystemTime(new Date("2026-06-01T09:00:00.000Z"));
    const history = store.getFileHistory({ projectRoot: root, paths: [HEAVY_PATH] });
    expect(history).toMatchObject({ outcome: "file_history", completeness: { state: "partial" } });
    expect(history.outcome === "file_history" ? history.knowledge.length : -1).toBeLessThan(HEAVY_RECORDS.length);
    expect(store.searchKnowledgeForAgent({ projectRoot: root, q: `a/${HEAVY_PATH} zzyzx` })).toMatchObject({
      completeness: { state: "partial" },
    });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "glob-heavy-finalize",
      title: "Synthetic long-file change",
      summary: "Changed fictional files with long names.",
      changedFiles: Array.from({ length: 10 }, (_, index) => "a".repeat(HEAVY_PATH.length - index)),
      verification: { status: "passed" },
    });
    expect(finalized).toMatchObject({ outcome: "finalized", knowledgeToReviewTruncated: true });
    expect(finalized).not.toHaveProperty("knowledgeToReview");
    // A ceiling this small data can reach: the shipped one sits far above it so that ordinary pages always finish.
    setStalenessUnitLimits({ match: 50_000_000 });
    const listed = store.searchKnowledge({ projectRoot: root, limit: 10 });
    if (listed.outcome !== "knowledge") throw new Error("Expected a Knowledge list.");
    expect(listed.items[0]).toMatchObject({ stalenessUnchecked: true });
    expect(listed.items[0]).not.toHaveProperty("possiblyStale");
    // Four scans each run until their whole budget is spent (seconds by design, more under coverage), hence the timeout.
  }, 120_000);

  it("keeps ordinary scans of another project whole and unflagged", () => {
    const { store, root, otherRoot } = syntheticStore();
    recordScoped(store, root, "heavy", HEAVY_PATTERNS);
    const ordinary = recordScoped(store, otherRoot, "ordinary", ["src/**/*.ts"]);
    const history = store.getFileHistory({ projectRoot: otherRoot, paths: ["src/a.ts"] });
    expect(history).toMatchObject({ knowledge: [{ id: ordinary }] });
    expect(history).toMatchObject({ completeness: { state: "complete" } });
    const search = store.searchKnowledgeForAgent({ projectRoot: otherRoot, q: "src/a.ts zzyzx" });
    expect(search).toMatchObject({ completeness: { state: "complete" } });
  });
});

describe("stored appliesTo above the star bound", () => {
  it("loads, survives export and import, and matches", () => {
    const { store, root } = syntheticStore();
    const overComplex = "*a".repeat(17);
    const id = recordScoped(store, root, "over-complex", [overComplex]);
    const listed = store.searchKnowledge({ projectRoot: root, limit: 10 });
    expect(listed).toMatchObject({ items: [{ id, appliesTo: [overComplex] }] });
    expect(store.getFileHistory({ projectRoot: root, paths: ["a".repeat(17)] })).toMatchObject({
      knowledge: [{ id }],
      completeness: { state: "complete" },
    });

    // Look the project up by name: storage canonicalizes the root (lowercase on Windows), so the temp path differs.
    const project = store.listProjects().find((candidate) => candidate.name === "Synthetic Glob 0");
    if (!project) throw new Error("Expected the synthetic project.");
    const bundle = store.exportProjectData({ type: "project", projectId: project.id });
    const destination = new WorkIntelligenceStore(":memory:");
    buildProjections(destination);
    cleanups.push(() => destination.close());
    expect(destination.importProjectData({ bundle, remap: [] }).additions.knowledge).toBe(1);
    const imported = destination.listProjects().find((candidate) => candidate.id === project.id);
    if (!imported) throw new Error("Expected the imported project.");
    destination.updateProject(imported.id, { status: "tracked" });
    expect(destination.searchKnowledge({ projectRoot: imported.rootPath, limit: 10 })).toMatchObject({
      items: [{ id, appliesTo: [overComplex] }],
    });
  });

  it("can be archived or edited, keeping the entry without a warning since it matches", () => {
    const { store, root } = syntheticStore();
    const overComplex = "*a".repeat(17);
    const id = recordScoped(store, root, "over-complex-update", ["src/a.ts", overComplex]);
    const renamed = store.updateKnowledge({ projectRoot: root, knowledgeId: id, title: "Renamed fictional scope" });
    expect(renamed).toMatchObject({
      outcome: "knowledge_updated",
      knowledge: { appliesTo: ["src/a.ts", overComplex] },
    });
    expect(renamed).not.toHaveProperty("warnings");
    const resent = store.updateKnowledge({
      projectRoot: root,
      knowledgeId: id,
      body: "Edited synthetic body.",
      appliesTo: ["src/a.ts", overComplex],
    });
    expect(resent).toMatchObject({ outcome: "knowledge_updated" });
    expect(resent).not.toHaveProperty("warnings");
    expect(store.updateKnowledge({ projectRoot: root, knowledgeId: id, status: "archived" })).toMatchObject({
      outcome: "knowledge_updated",
      knowledge: { status: "archived" },
    });
    const fixed = store.updateKnowledge({ projectRoot: root, knowledgeId: id, appliesTo: ["src/a.ts"] });
    expect(fixed).not.toHaveProperty("warnings");
  });
});
