import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { FinalizedSessionResult } from "../../packages/core/src/index.js";
import {
  APPLIES_TO_MATCH_UNIT_LIMIT,
  appliesToStrength,
  setAppliesToBudgetProbe,
  type AppliesToBudget,
} from "../../packages/storage/src/applies-to-match.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import {
  isProjectionCurrent,
  resetProjection,
  runProjectionSlice,
} from "../../packages/storage/src/projector/projector.js";
import { AppliesToCandidates } from "../../packages/storage/src/query/applies-to-candidates.js";
import { runImmediateTransaction, runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { buildProjections } from "../helpers/build-projections.js";
import { whileWriteLocked } from "../helpers/write-lock.js";

// #612: a Knowledge whose appliesTo covers a path is found through every entry of a path read, however many Knowledge
// there are and whatever the others say. The oldest row of every fixture is the one asked for. Synthetic data only.

const PATH = "src/special/widget.ts";
const OLDEST = "ak-oldest";
const COMPLETE = { state: "complete" };

interface Seeded extends Fixture {
  owner: { id: string; root: string };
  add: (id: string, appliesTo: string[], change?: Record<string, unknown>) => void;
}

function seeded(options?: { onDisk: boolean }): Seeded {
  const f = fixture(options);
  buildProjections(f.store);
  const owner = f.project("applies");
  const recorded = f.store.recordKnowledge(
    {
      projectRoot: owner.root,
      idempotencyKey: "template",
      kind: "gotcha",
      title: "Template rule",
      body: "Synthetic.",
      appliesTo: ["other/template.md"],
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Could not seed Knowledge.");
  const template = f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(recorded.knowledge.id) as Record<
    string,
    unknown
  >;
  const copy = copyRows(f.db, "knowledge", template);
  let serial = 0;
  const add: Seeded["add"] = (id, appliesTo, change = {}) => {
    serial += 1;
    const stamp = new Date(Date.UTC(2026, 0, 1) + (id === OLDEST ? 0 : serial * 1000)).toISOString();
    copy({
      id,
      idempotency_key: id,
      title: `Rule ${id}`,
      body: `Body ${id}.`,
      created_at: stamp,
      updated_at: stamp,
      applies_to_json: JSON.stringify(appliesTo),
      ...change,
    });
  };
  return { ...f, owner, add };
}

function filled(f: Seeded, count: number, appliesTo: (index: number) => string[], oldest = [PATH]): void {
  f.db.exec("BEGIN");
  f.add(OLDEST, oldest);
  for (let index = 1; index < count; index += 1) f.add(`ak-${index}`, appliesTo(index));
  f.db.exec("COMMIT");
  buildProjections(f.store);
}

/** What the finalize of a Session that changed `PATH` answers. */
function finalized(f: Seeded, key: string): FinalizedSessionResult {
  const saved = f.store.finalizeSession({
    projectRoot: f.owner.root,
    idempotencyKey: key,
    title: "Hinted",
    summary: "Synthetic.",
    changedFiles: [PATH],
  });
  if (saved.outcome !== "finalized") throw new Error("Expected finalized.");
  return saved;
}

interface EntryAnswer {
  found: boolean;
  completeness: unknown;
}

const has = (items: ReadonlyArray<{ id?: string }> | undefined) => (items ?? []).some((item) => item.id === OLDEST);

function recalled(f: Seeded, path: string, projectRoot?: string): EntryAnswer {
  const answer = f.store.recall({ ...(projectRoot ? { projectRoot } : {}), paths: [path], limit: 8 });
  if (answer.outcome !== "recall") throw new Error("Expected recall to answer.");
  return { found: has(answer.hits), completeness: answer.completeness };
}

/** Every entry, with room for one answer only where others match too: the oldest is found by its strength. */
const READS = {
  history: (f, path) => {
    const answer = f.store.getFileHistory({ projectRoot: f.owner.root, paths: [path] });
    if (answer.outcome !== "file_history") throw new Error("Expected file history.");
    return { found: has(answer.knowledge), completeness: answer.completeness };
  },
  recall: (f, path) => recalled(f, path, f.owner.root),
  everywhere: (f, path) => recalled(f, path),
  context: (f, path) => {
    const answer = f.store.getContext(f.owner.root, { paths: [path] });
    if (answer.outcome !== "context") throw new Error("Expected context.");
    return { found: has(answer.relevant?.knowledge), completeness: answer.completeness };
  },
  relaxed: (f, path) => {
    const answer = f.store.searchKnowledgeForAgent({ projectRoot: f.owner.root, query: `${path} zqxjvkw` });
    if (answer.outcome !== "knowledge") throw new Error("Expected Knowledge.");
    return { found: has(answer.relaxedMatches), completeness: answer.completeness };
  },
} satisfies Record<string, (f: Seeded, path: string) => EntryAnswer>;

const ENTRIES = Object.keys(READS) as Array<keyof typeof READS>;

function entries(f: Seeded, path = PATH): Record<string, EntryAnswer> {
  return Object.fromEntries(ENTRIES.map((entry) => [entry, READS[entry](f, path)]));
}

const FOUND = { found: true, completeness: COMPLETE };
const ALL_FOUND = Object.fromEntries(ENTRIES.map((entry) => [entry, FOUND]));
/** The strict list ahead of the relaxed matches does not search a Knowledge whose list alone is past its size cap. */
const unsearched = (examined: number) => ({
  unresumable: { window: "knowledge.searchRowBytes", examined, limit: 256 * 1024 },
});

describe("every Knowledge that applies to a path is found, however many there are (#612)", () => {
  it.each(ENTRIES)("%s finds the one match that is the 2,001st", (entry) => {
    const f = seeded();
    filled(f, 2_001, (index) => [`docs/part-${index}/**`]);
    expect(entries(f)[entry]).toEqual(FOUND);
  });

  it.each([1, 2, 1_999, 2_000, 2_001, 20_000])("the oldest of %i, among rules for other files", (count) => {
    const f = seeded();
    filled(f, count, (index) => [`src/other/file-${index}.ts`, `docs/part-${index}/**`]);
    expect(entries(f)).toEqual(ALL_FOUND);
  });

  it("the oldest of 20,000 that no key tells apart: every other rule is `**/*.md`-like, with three entries", () => {
    const f = seeded();
    filled(f, 20_000, (index) => ["**/*.md", `**/*-${index}.vue`, "*.json"]);
    expect(entries(f)).toEqual(ALL_FOUND);
  });

  // One entry a case: five reads that try 12,000 globs each come near the time limit under coverage.
  it.each(ENTRIES)("%s finds the oldest behind 400 lists at the write limits, which spent a shared budget", (entry) => {
    const f = seeded();
    filled(f, 400, (index) => Array.from({ length: 30 }, (_, glob) => `**/${index}-${glob}-${"a".repeat(960)}*.md`));
    expect(READS[entry](f, PATH)).toEqual(FOUND);
  });

  it("the oldest behind two lists at the import limits whose globs have no whole segment", () => {
    const f = seeded();
    filled(f, 3, (index) => Array.from({ length: 100 }, (_, entry) => `**/${index}-${entry}${"a".repeat(4_050)}*.md`));
    const relaxed = { found: true, completeness: { state: "partial", reason: "work_budget", ...unsearched(2) } };
    expect(entries(f)).toEqual({ ...ALL_FOUND, relaxed });
  });

  it("a Knowledge scoped to a glob, and each with the project's name or root in front", () => {
    const f = seeded();
    const { name, rootPath } = f.store.getProjectById(f.owner.id)!;
    for (const scope of [
      "src/**",
      "**/*.ts",
      `${name}/**/*.ts`,
      `${rootPath}/*/special/**`,
      `${name}/src/special/widget.ts`,
    ]) {
      f.db.prepare("DELETE FROM knowledge WHERE id LIKE 'ak-%'").run();
      filled(f, 3, () => ["docs/**"], [scope]);
      expect(entries(f), scope).toEqual(ALL_FOUND);
    }
  });
});

describe("the paths inferred from a task", () => {
  it("cover the oldest of 2,001", () => {
    const f = seeded();
    filled(f, 2_001, (index) => [`docs/part-${index}/**`]);
    for (const part of ["one", "two"]) {
      const saved = f.store.finalizeSession({
        projectRoot: f.owner.root,
        idempotencyKey: part,
        title: `Lantern burner valve ${part}`,
        summary: "The lantern burner valve seat was replaced.",
        changedFiles: [PATH],
      });
      if (saved.outcome !== "finalized") throw new Error("Expected finalized.");
    }
    buildProjections(f.store);
    const context = f.store.getContext(f.owner.root, { task: "Lantern burner valve seat" });
    if (context.outcome !== "context") throw new Error("Expected context.");
    expect(context.completeness).toEqual(COMPLETE);
    expect((context.relevant?.supplements ?? []).map((item) => item.id)).toContain(OLDEST);
  });
});

describe("finalize's hint", () => {
  it("tries to catch up itself: no other read comes before it", () => {
    const f = seeded();
    f.add(OLDEST, [PATH]);
    const saved = finalized(f, "first");
    expect(saved.knowledgeToReview).toMatchObject([{ id: OLDEST }]);
    expect(saved.knowledgeToReviewTruncated).toBeUndefined();
  });
});

describe("what a change of the project or the Knowledge does to the keys", () => {
  const change = (db: DatabaseSync) =>
    (db.prepare("SELECT MAX(change_seq) AS n FROM knowledge").get() as { n: number }).n;

  it("a renamed project keeps its keys, and a scope written with the new name is found", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"], ["renamed one/**/*.ts"]);
    expect(entries(f).history!.found).toBe(false);
    const before = change(f.db);
    f.store.updateProject(f.owner.id, { name: "Renamed one" });
    expect(change(f.db)).toBe(before);
    // Only the search index and what each Knowledge waits for have work to do; this read needs none of it.
    expect(entries(f).history).toEqual(ALL_FOUND.history);
    buildProjections(f.store);
    expect(entries(f)).toEqual(ALL_FOUND);
  });

  it("an archived, restored, edited and deleted Knowledge is judged by its live row", () => {
    const f = seeded({ onDisk: true });
    filled(f, 3, () => ["docs/**"]);
    const run = (sql: string) => f.db.prepare(sql).run(OLDEST);
    run("UPDATE knowledge SET status = 'archived' WHERE id = ?");
    // The projection is behind here, and the live row alone says the Knowledge is archived.
    const behind = whileWriteLocked(f.db, () => f.store.getFileHistory({ projectRoot: f.owner.root, paths: [PATH] }));
    if (behind.outcome !== "file_history") throw new Error("Expected file history.");
    expect(behind.knowledge).toEqual([]);
    expect(behind.completeness).toEqual({ state: "pending", projection: "session_paths", reason: "behind" });
    expect(entries(f).history).toEqual({ found: false, completeness: COMPLETE });
    run("UPDATE knowledge SET status = 'active' WHERE id = ?");
    expect(entries(f)).toEqual(ALL_FOUND);
    run("UPDATE knowledge SET applies_to_json = '[\"lib/**\"]' WHERE id = ?");
    expect(entries(f).history).toEqual({ found: false, completeness: COMPLETE });
    expect(entries(f, "lib/x.ts").history).toEqual({ found: true, completeness: COMPLETE });
    run("DELETE FROM knowledge WHERE id = ?");
    expect(entries(f, "lib/x.ts").history).toEqual({ found: false, completeness: COMPLETE });
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM knowledge_applies WHERE knowledge_id = ?").get(OLDEST)).toEqual({
      n: 0,
    });
  });

  it("moves with a permanent deletion of its project", () => {
    const f = seeded({ onDisk: true });
    filled(f, 3, () => ["docs/**"]);
    f.store.updateProject(f.owner.id, { status: "ignored" });
    f.store.deleteProject(f.owner.id, "Repro applies");
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM knowledge_applies").get()).toEqual({ n: 0 });
  });

  it("an import into a new database finds it", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"]);
    const bundle = f.store.exportProjectData({ projectIds: [f.owner.id] });
    const to = fixture();
    buildProjections(to.store);
    to.store.importProjectData({ bundle });
    const project = to.store.listProjects()[0]!;
    to.store.updateProject(project.id, { status: "tracked" });
    const read = to.store.getFileHistory({ projectRoot: f.owner.root, paths: [PATH] });
    if (read.outcome !== "file_history") throw new Error("Expected file history.");
    expect(read.completeness).toEqual(COMPLETE);
    expect(read.knowledge.map((item) => item.id)).toEqual([OLDEST]);
  });
});

describe("an answer that may lack a Knowledge says so", () => {
  const without = (completeness: unknown) =>
    Object.fromEntries(ENTRIES.map((entry) => [entry, { found: false, completeness }]));
  const pending = (reason: string) => ({ state: "pending", projection: "session_paths", reason });

  it("while the keys are being built, and reads none of them", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"]);
    runImmediateTransaction(f.db, () => resetProjection(f.db, SESSION_PATHS));
    const seen = entries(f);
    expect(seen).toEqual(without(pending("rebuilding")));
  });

  it("while the keys are those of a newer build, and reads none of the rows that stand", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"]);
    f.db.prepare("UPDATE projection_state SET version = version + 1 WHERE name = 'session_paths'").run();
    expect(entries(f)).toEqual(without(pending("newer_version")));
  });

  it("a list above the load bound: of this project, not of another", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"]);
    const other = f.project("neighbour");
    f.add("ak-huge", [PATH, "x".repeat(2_500_000)], { project_id: other.id, session_id: null });
    const seen = entries(f);
    expect(seen.everywhere).toEqual({ found: true, completeness: pending("skipped") });
    expect({ ...seen, everywhere: ALL_FOUND.everywhere }).toEqual(ALL_FOUND);
    f.db.prepare("UPDATE knowledge SET project_id = ? WHERE id = 'ak-huge'").run(f.owner.id);
    for (const [name, answer] of Object.entries(entries(f))) {
      const cut = name === "relaxed" ? unsearched(1) : {};
      expect(answer, name).toEqual({ found: true, completeness: { ...pending("skipped"), ...cut } });
    }
  });

  it("the match budget (knowledge.appliesTo.match): spent only by entries of an extraordinary cost", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"]);
    setAppliesToBudgetProbe({
      push: (budget: AppliesToBudget) => {
        budget.limit = Number.NEGATIVE_INFINITY;
        return 1;
      },
    } as unknown as AppliesToBudget[]);
    try {
      const read = f.store.getFileHistory({ projectRoot: f.owner.root, paths: [PATH] });
      expect(read).toMatchObject({
        completeness: {
          state: "partial",
          reason: "work_budget",
          unresumable: { window: "knowledge.appliesTo.match", examined: 1, limit: 20_000_000 },
        },
      });
      expect(finalized(f, "costly").knowledgeToReviewTruncated).toBe(true);
    } finally {
      setAppliesToBudgetProbe(undefined);
    }
  });
});

describe("what one list may spend of the match budget", () => {
  const LONG = `src/special/${"a".repeat(900)}`;
  // Walked once per character of LONG for each of its 1,000 wildcards and letters: about 900,000 units an entry.
  const STARS = `src/special/${"a*".repeat(500)}`;

  /** Reads every candidate for `path` until the budget ends, and what each list was granted and spent. */
  function scan(f: Seeded, path: string) {
    const contexts = [{ name: "none", rootPath: "/none" }];
    return runReadTransaction(f.db, () => {
      const covering = new AppliesToCandidates(f.db, f.owner.id, contexts, [path.toLowerCase()], ["active"]);
      const { budget } = covering;
      const lists: Array<{ granted: number; spent: number }> = [];
      let matched = 0;
      for (const row of covering.rows("k.id", "k.project_id = ?", [f.owner.id])) {
        const { limit, units } = budget;
        const strengths = covering
          .entries(row, contexts)
          .map(({ pattern }) => appliesToStrength(pattern, path.toLowerCase(), budget));
        if (strengths.some((strength) => strength > 0)) matched += 1;
        lists.push({ granted: budget.limit - limit, spent: budget.units - units });
        if (budget.exhausted) break;
      }
      return { budget, lists, matched };
    });
  }
  const ownSpending = (lists: ReadonlyArray<{ granted: number; spent: number }>) =>
    lists.reduce((total, { granted, spent }) => total + Math.min(granted, spent), 0);

  it("reads 5,000 lists that all match to the end, and leaves the fixed allowance whole", () => {
    const f = seeded();
    const scopes = [[PATH], ["src/special"], ["src/**"], ["**/*.ts", "docs/**"], ["src/*/widget.ts"]];
    filled(f, 5_000, (index) => scopes[index % scopes.length]!);
    const { budget, lists, matched } = scan(f, PATH);
    expect(matched).toBe(5_000);
    expect(lists.every(({ granted, spent }) => spent > 0 && spent <= granted)).toBe(true);
    expect(budget).toMatchObject({ exhausted: false, limit: APPLIES_TO_MATCH_UNIT_LIMIT + budget.units });
    expect(entries(f)).toEqual(
      Object.fromEntries(
        Object.entries(ALL_FOUND).map(([name, answer]) => [name, { ...answer, found: expect.any(Boolean) }]),
      ),
    );
  });

  it("is its own grant and the fixed allowance: a list of 2 MB lends nothing to the ones after it", () => {
    const f = seeded();
    // Read newest first: the large list, then the ones that cost far more than their length.
    filled(f, 4, (index) => (index === 3 ? [LONG, "x".repeat(2_000_000)] : Array.from({ length: 30 }, () => STARS)));
    const { budget, lists } = scan(f, LONG);
    expect(lists[0]!.granted).toBeGreaterThan(5 * APPLIES_TO_MATCH_UNIT_LIMIT);
    expect(lists[0]!.spent).toBeLessThan(lists[0]!.granted / 2);
    expect(budget.exhausted).toBe(true);
    expect(budget.limit).toBe(APPLIES_TO_MATCH_UNIT_LIMIT + ownSpending(lists));
    expect(budget.units - lists[0]!.spent).toBeLessThan(1.2 * APPLIES_TO_MATCH_UNIT_LIMIT);
  });

  it("takes only what a list costs above its grant from the fixed allowance", () => {
    const f = seeded();
    filled(f, 40, (index) => (index % 4 === 0 ? [STARS] : ["src/**", LONG]));
    const { budget, lists } = scan(f, LONG);
    const above = lists.reduce((total, { granted, spent }) => total + Math.max(spent - granted, 0), 0);
    expect(above).toBeGreaterThan(APPLIES_TO_MATCH_UNIT_LIMIT / 4);
    expect(budget).toMatchObject({ exhausted: false, limit: APPLIES_TO_MATCH_UNIT_LIMIT + ownSpending(lists) });
    expect(budget.limit - budget.units).toBe(APPLIES_TO_MATCH_UNIT_LIMIT - above);
  });
});

describe("what stands beside the keys in the path projection", () => {
  const unreadable = (id: string, f: Seeded) =>
    f.db.prepare("UPDATE sessions SET changed_files_json = '{' WHERE id = ?").run(id);

  it("a Session it could not read is told wherever Knowledge is, and a Knowledge it could not is not for hotspots", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"]);
    const saved = f.store.finalizeSession({
      projectRoot: f.owner.root,
      idempotencyKey: "unreadable",
      title: "Unreadable",
      summary: "Synthetic.",
    });
    if (saved.outcome !== "finalized") throw new Error("Expected finalized.");
    unreadable(saved.session.id, f);
    buildProjections(f.store);
    const skipped = { state: "pending", projection: "session_paths", reason: "skipped" };
    // The keys find the Knowledge all the same; that Session may be a later change of it that no flag shows.
    // A search by words misses what is in its file list too.
    const { state, ...also } = skipped;
    const byWords = { state, projection: "search", reason: "skipped", skippedRecords: 1, alsoPending: [also] };
    for (const [name, answer] of Object.entries(entries(f))) {
      const completeness = name === "history" ? skipped : byWords;
      expect(answer, name).toEqual({ found: true, completeness });
    }
    f.db.prepare("UPDATE sessions SET changed_files_json = '[]' WHERE id = ?").run(saved.session.id);
    f.db.prepare("UPDATE knowledge SET applies_to_json = '{' WHERE id = 'ak-1'").run();
    buildProjections(f.store);
    const hotspots = f.store.getHotspots({ projectRoot: f.owner.root });
    expect(hotspots).toMatchObject({ completeness: COMPLETE });
    expect(entries(f).history).toEqual({ found: true, completeness: skipped });
  });

  it("seeks the keys of the states asked about, so archived Knowledge is not read for the others", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"]);
    f.db.prepare("UPDATE knowledge SET status = 'archived' WHERE id = ?").run(OLDEST);
    buildProjections(f.store);
    const read = (status: "active" | "archived") => {
      const answer = f.store.searchKnowledgeForAgent({ projectRoot: f.owner.root, query: `${PATH} zqxjvkw`, status });
      if (answer.outcome !== "knowledge") throw new Error("Expected answers.");
      return (answer.relaxedMatches ?? []).map((item) => item.id);
    };
    expect(read("archived")).toContain(OLDEST);
    expect(read("active")).not.toContain(OLDEST);
    expect(f.db.prepare("SELECT status FROM knowledge_applies WHERE knowledge_id = ? LIMIT 1").get(OLDEST)).toEqual({
      status: "archived",
    });
  });

  it("builds over every Session and Knowledge one owner at a time", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"]);
    f.store.finalizeSession({
      projectRoot: f.owner.root,
      idempotencyKey: "walked",
      title: "Walked",
      summary: "Synthetic.",
      changedFiles: [PATH],
    });
    const rows = () =>
      ["session_paths", "knowledge_applies"].map((table) =>
        f.db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3, 4`).all(),
      );
    buildProjections(f.store);
    const whole = rows();
    runImmediateTransaction(f.db, () => resetProjection(f.db, SESSION_PATHS));
    for (let step = 0; step < 100 && !isProjectionCurrent(f.db, SESSION_PATHS); step += 1) {
      for (const work of ["changes", "walk"] as const) {
        runProjectionSlice(f.db, SESSION_PATHS, work, { maxEntities: 1 });
      }
    }
    expect(rows()).toEqual(whole);
    expect(whole.map((table) => table.length > 0)).toEqual([true, true]);
  });
});

describe("finalize when the projection cannot catch up", () => {
  it("still saves the Session, and says the hint may lack a Knowledge", () => {
    const f = seeded();
    filled(f, 3, () => ["docs/**"]);
    f.add("ak-late", [PATH]);
    f.db.exec(
      "CREATE TRIGGER fail_applies BEFORE INSERT ON knowledge_applies BEGIN SELECT RAISE(FAIL, 'injected'); END",
    );
    const saved = finalized(f, "blocked");
    expect(f.db.prepare("SELECT title FROM sessions WHERE id = ?").get(saved.session.id)).toEqual({ title: "Hinted" });
    expect(saved.knowledgeToReviewTruncated).toBe(true);
  });
});
