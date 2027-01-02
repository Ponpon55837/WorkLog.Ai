import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CASES } from "../../packages/storage/bench/equivalence/cases.mjs";
import { classify, judge, type Projection } from "../../packages/storage/bench/equivalence/classify.mjs";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const TASK_CASE = CASES.find((entry) => entry.name === "getContext (task)")!;
const PATHS_CASE = CASES.find((entry) => entry.name === "getContext (paths)")!;
const tempDirs: string[] = [];

/**
 * The trim-order fixture in a file database: twelve Sessions one a minute under a task that names none of them, so only
 * the recent lists fill the response. The pending items belong to an older Session outside the recent list, so the
 * fixed column is the same whichever recent Sessions the budget trims.
 */
function setup(
  summaryRepeat: number,
  task = "unrelated osprey lantern",
  changedFiles: (index: number) => string[] = () => [],
) {
  const dir = makeTemporaryDirectory("work-intelligence-budget-equivalence-");
  tempDirs.push(dir);
  const root = join(dir, "project");
  mkdirSync(root);
  const databasePath = join(dir, "base.sqlite");
  const store = builtBeforeReads(new WorkIntelligenceStore(databasePath));
  const project = store.addProject("Kestrel Weir", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 1, 12), toFake: ["Date"] });
  for (let index = 9; index < 22; index += 1) {
    vi.setSystemTime(Date.now() + 60_000);
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `kestrel-${index}`,
      title: `Kestrel weir step ${index}`,
      summary: "The fictional kestrel weir logs its sluice readings. ".repeat(summaryRepeat),
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps:
          index === 9
            ? Array.from(
                { length: 5 },
                (_, step) => `Kestrel weir follow-up ${step}: ${"recheck the sluice log ".repeat(8)}`,
              )
            : [],
      },
      changedFiles: changedFiles(index),
      verification: { status: "passed" },
    });
  }
  store.close();
  const input = { root, task };
  const read = (path: string, change?: (store: WorkIntelligenceStore) => void): Projection => {
    const reader = builtBeforeReads(new WorkIntelligenceStore(path));
    try {
      change?.(reader);
      return TASK_CASE.base(reader, input);
    } finally {
      reader.close();
    }
  };
  const copyWithLongerTitles = (characters: number): string => {
    const path = join(dir, `titles-${characters}.sqlite`);
    copyFileSync(databasePath, path);
    const db = new DatabaseSync(path);
    db.prepare("UPDATE sessions SET title = title || ?").run("x".repeat(characters));
    db.close();
    return path;
  };
  return { databasePath, read, copyWithLongerTitles };
}

/**
 * Five Knowledge records the task matches, with long titles so a few hundred more characters push the last ones out of
 * relevant.knowledge. The one the base shows last, the first the budget pops, is a confirmed convention.
 */
function conventionSetup() {
  const dir = makeTemporaryDirectory("work-intelligence-budget-conventions-");
  tempDirs.push(dir);
  const root = join(dir, "project");
  mkdirSync(root);
  const databasePath = join(dir, "base.sqlite");
  const store = builtBeforeReads(new WorkIntelligenceStore(databasePath));
  const project = store.addProject("Osprey Lantern", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 1, 12), toFake: ["Date"] });
  for (let index = 0; index < 5; index += 1) {
    vi.setSystemTime(Date.now() + 60_000);
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `osprey-${index}`,
        kind: "decision",
        title: `Osprey lantern beacon rule ${index} ${"o".repeat(900)}`,
        body: "The fictional osprey lantern beacon rule body. ".repeat(20),
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  }
  const input = { root, task: "osprey lantern beacon rule" };
  const tail = (TASK_CASE.base(store, input) as Projection).ids
    .filter((id) => id.startsWith("k:"))
    .at(-1)!
    .slice(2);
  store.setKnowledgeConvention({ projectRoot: root, knowledgeId: tail, confirmed: true });
  store.close();
  const read = (path: string, change?: (store: WorkIntelligenceStore) => void): Projection => {
    const reader = builtBeforeReads(new WorkIntelligenceStore(path));
    try {
      change?.(reader);
      return TASK_CASE.base(reader, input);
    } finally {
      reader.close();
    }
  };
  const copyWithLongerTitles = (characters: number): string => {
    const path = join(dir, `titles-${characters}.sqlite`);
    copyFileSync(databasePath, path);
    const db = new DatabaseSync(path);
    db.prepare("UPDATE knowledge SET title = title || ?").run("x".repeat(characters));
    db.close();
    return path;
  };
  return { databasePath, tail, read, copyWithLongerTitles };
}

function verdict(base: Projection, branch: Projection) {
  const counts = classify({ base, branch, compare: TASK_CASE.compare });
  return { budget_moved: counts.budget_moved, forbidden: judge({ counts, real: true }).forbidden };
}

function shownIn(projection: Projection, section: string): number {
  return projection.sections!.filter((name) => name === section).length;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("getContext (task) projection under a byte budget", () => {
  it("counts every recent Session longer titles push out as budget_moved, past the 3 named ids too", () => {
    const { databasePath, read, copyWithLongerTitles } = setup(12);
    const base = read(databasePath);
    expect(base.popped!.r).toBeGreaterThanOrEqual(3);
    // The response holds the project's temp path, so how many Sessions the shorter suffixes push out varies by OS.
    const pushedOut = [30, 60, 120, 200, 320].map((characters) => {
      const branch = read(copyWithLongerTitles(characters));
      const count = shownIn(base, "r") - shownIn(branch, "r");
      expect(verdict(base, branch)).toEqual({ budget_moved: count, forbidden: 0 });
      return count;
    });
    expect(pushedOut.at(-1)).toBeGreaterThan(1);
  });

  it("forbids a recent list of 11 instead of 12 when the budget already pops recent Sessions below it", () => {
    const { databasePath, read } = setup(12);
    const base = read(databasePath);
    const branch = read(databasePath, (store) => {
      const listSessions = store.listSessions.bind(store);
      vi.spyOn(store, "listSessions").mockImplementation((options) =>
        listSessions(options?.limit === 12 ? { ...options, limit: 11 } : options),
      );
    });
    expect(base.popped!.r).toBeGreaterThan(0);
    // The shorter list names fewer pops in its omission, so whether the response fits one more Session depends on the
    // temp path's length (on Windows it does, and the branch then also shows a record the base popped); either way
    // every record the base shows is still shown, and the fact fails.
    expect(base.ids.filter((id) => !branch.ids.includes(id))).toEqual([]);
    const counts = classify({ base, branch, compare: TASK_CASE.compare });
    expect(counts).toMatchObject({ new_dropped: 0, fact_wrong: 1 });
  });

  it("forbids one more recent Session deduplicated when the budget already pops recent Sessions below it", () => {
    const { databasePath, read } = setup(12);
    const base = read(databasePath);
    // The response of a build that wrongly deduplicates the oldest recent Session, which the budget popped first: the
    // same records shown, one pop fewer, one duplicate more.
    const branch = read(databasePath, (store) => {
      const getContext = store.getContext.bind(store);
      vi.spyOn(store, "getContext").mockImplementation((root, focus) => {
        const result = getContext(root, focus);
        if (result.outcome !== "context") return result;
        const omission = result.omitted!.find((candidate) => candidate.section === "recentSessions")!;
        omission.ids = omission.ids!.slice(1);
        omission.duplicates = (omission.duplicates ?? 0) + 1;
        return result;
      });
    });
    expect(base.popped!.r).toBeGreaterThan(0);
    expect(branch.ids).toEqual(base.ids);
    const counts = classify({ base, branch, compare: TASK_CASE.compare });
    expect(counts).toMatchObject({ budget_moved: 0, new_dropped: 0, fact_wrong: 1 });
  });

  it("forbids one relevant Session fewer when the budget already pops relevant Sessions below it", () => {
    // The task names every Session, and 2,000-character titles leave room for only some of the five relevant ones.
    const { read, copyWithLongerTitles } = setup(1, "kestrel weir sluice");
    const longTitles = copyWithLongerTitles(2000);
    const base = read(longTitles);
    // The response of a build that lists one relevant Session fewer, which the budget would have popped first.
    const branch = read(longTitles, (store) => {
      const getContext = store.getContext.bind(store);
      vi.spyOn(store, "getContext").mockImplementation((root, focus) => {
        const result = getContext(root, focus);
        if (result.outcome !== "context") return result;
        const omission = result.omitted!.find((candidate) => candidate.section === "relevant.sessions")!;
        omission.ids = omission.ids!.slice(1);
        omission.count -= 1;
        return result;
      });
    });
    expect(base.popped!.s).toBeGreaterThan(0);
    expect(branch.ids).toEqual(base.ids);
    const counts = classify({ base, branch, compare: TASK_CASE.compare });
    expect(counts).toMatchObject({ budget_moved: 0, new_dropped: 0, fact_wrong: 1 });
  });

  it("counts a confirmed convention the budget pops from relevant.knowledge as budget_moved", () => {
    const { databasePath, tail, read, copyWithLongerTitles } = conventionSetup();
    const base = read(databasePath);
    expect(base.ids).toContain(`k:${tail}`);
    for (const characters of [600, 1200]) {
      const branch = read(copyWithLongerTitles(characters));
      expect(branch.ids).not.toContain(`k:${tail}`);
      const count = shownIn(base, "k") - shownIn(branch, "k");
      expect(verdict(base, branch)).toEqual({ budget_moved: count, forbidden: 0 });
    }
  });

  it("forbids a convention that leaves relevant.knowledge without being listed in the conventions block", () => {
    const { databasePath, tail, read } = conventionSetup();
    const base = read(databasePath);
    const branch = read(databasePath, (store) => {
      const getContext = store.getContext.bind(store);
      vi.spyOn(store, "getContext").mockImplementation((root, focus) => {
        const result = getContext(root, focus);
        if (result.outcome !== "context") return result;
        result.relevant!.knowledge = result.relevant!.knowledge.filter((knowledge) => knowledge.id !== tail);
        result.conventions!.items = result.conventions!.items.filter((item) => item.id !== tail);
        return result;
      });
    });
    const counts = classify({ base, branch, compare: TASK_CASE.compare });
    expect(counts).toMatchObject({ budget_moved: 0, new_dropped: 1 });
  });

  it("forbids a pending page of 4 instead of 5 when no budget trims anything", () => {
    const { databasePath, read } = setup(1);
    const base = read(databasePath);
    const branch = read(databasePath, (store) => {
      const service = (
        store as unknown as { outstandingItems: { contextPending: (input: { pageSize: number }) => unknown } }
      ).outstandingItems;
      const contextPending = service.contextPending.bind(service);
      vi.spyOn(service, "contextPending").mockImplementation((input) =>
        contextPending({ ...input, pageSize: input.pageSize - 1 }),
      );
    });
    expect([shownIn(base, "o"), shownIn(branch, "o")]).toEqual([5, 4]);
    expect(Object.values(base.popped!).every((count) => count === 0)).toBe(true);
    const counts = classify({ base, branch, compare: TASK_CASE.compare });
    expect(counts).toMatchObject({ budget_moved: 0, new_dropped: 1, fact_wrong: 1 });
  });
});

describe("getContext (paths) projection under a byte budget", () => {
  /** What a build answers whose count of what it left out of a section is `off` from the one of this build. */
  function pathWorld() {
    const { databasePath, copyWithLongerTitles } = setup(1, undefined, (index) => [
      "app/weir/gate/main.ts",
      `app/sluice/log/${index}.ts`,
    ]);
    const read = (path: string, off = 0, section = "relevant.sessions"): Projection => {
      const reader = builtBeforeReads(new WorkIntelligenceStore(path));
      try {
        const getContext = reader.getContext.bind(reader);
        vi.spyOn(reader, "getContext").mockImplementation((root, focus) => {
          const result = getContext(root, focus);
          if (result.outcome !== "context") return result;
          const omission = result.omitted?.find((candidate) => candidate.section === section);
          if (omission) omission.count += off;
          return result;
        });
        const input = PATHS_CASE.select(reader.databaseHandle) as { matching: number };
        expect(input.matching).toBe(13);
        return PATHS_CASE.branch(reader, input) as Projection;
      } finally {
        reader.close();
      }
    };
    return { base: read(databasePath), longTitles: copyWithLongerTitles(2_000), read };
  }

  const pushedOf = (section: string, base: Projection, branch: Projection) =>
    shownIn(base, section) - shownIn(branch, section);
  /** Rows of every section but one that only the answer without the longer titles shows. */
  const pushedBeside = (section: string, base: Projection, branch: Projection) =>
    [...new Set(base.sections)]
      .filter((name) => name !== section)
      .reduce((sum, name) => sum + pushedOf(name, base, branch), 0);

  it("counts the relevant Sessions longer titles push out as budget_moved when the answer counts them", () => {
    const { base, longTitles, read } = pathWorld();
    const branch = read(longTitles);
    const pushed = pushedOf("sessions", base, branch);
    expect(pushed).toBeGreaterThan(0);
    expect([base.popped!.sessions, branch.popped!.sessions]).toEqual([0, pushed]);
    expect(verdict(base, branch)).toEqual({
      budget_moved: pushed + pushedBeside("sessions", base, branch),
      forbidden: 0,
    });
  });

  it.each([-1, 1])("forbids them when its count of the Sessions left out is off by %i", (off) => {
    const { base, longTitles, read } = pathWorld();
    const branch = read(longTitles, off);
    const pushed = pushedOf("sessions", base, branch);
    expect(classify({ base, branch, compare: PATHS_CASE.compare })).toMatchObject({
      budget_moved: pushedBeside("sessions", base, branch),
      new_dropped: pushed,
    });
  });

  it.each([-1, 1])("forbids a recent Session pushed out when the count of those left out is off by %i", (off) => {
    const { base, longTitles, read } = pathWorld();
    const branch = read(longTitles, off, "recentSessions");
    const pushed = pushedOf("recentSessions", base, branch);
    expect(pushed).toBeGreaterThan(0);
    expect(classify({ base, branch, compare: PATHS_CASE.compare })).toMatchObject({
      budget_moved: pushedBeside("recentSessions", base, branch),
      new_dropped: pushed,
    });
  });
});
