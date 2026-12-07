import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CASES } from "../../packages/storage/bench/equivalence/cases.mjs";
import { classify, judge, type Projection } from "../../packages/storage/bench/equivalence/classify.mjs";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const TASK_CASE = CASES.find((entry) => entry.name === "getContext (task)")!;
const tempDirs: string[] = [];

/**
 * The trim-order fixture in a file database: twelve Sessions one a minute, each with one next step, under a task that
 * names none of them, so only the recent lists fill the response.
 */
function setup(summaryRepeat: number) {
  const dir = mkdtempSync(join(tmpdir(), "work-intelligence-budget-equivalence-"));
  tempDirs.push(dir);
  const root = join(dir, "project");
  mkdirSync(root);
  const databasePath = join(dir, "base.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const project = store.addProject("Kestrel Weir", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 1, 12), toFake: ["Date"] });
  for (let index = 10; index < 22; index += 1) {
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
        nextSteps: [`Kestrel weir follow-up ${index}: recheck the sluice log`],
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
  }
  store.close();
  const input = { root, task: "unrelated osprey lantern" };
  const read = (path: string, change?: (store: WorkIntelligenceStore) => void): Projection => {
    const reader = new WorkIntelligenceStore(path);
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

  it("forbids a pending page of 4 instead of 5 when no budget trims anything", () => {
    const { databasePath, read } = setup(1);
    const base = read(databasePath);
    const branch = read(databasePath, (store) => {
      const service = (store as unknown as { outstandingItems: { list: (input: { pageSize: number }) => unknown } })
        .outstandingItems;
      const list = service.list.bind(service);
      vi.spyOn(service, "list").mockImplementation((input) =>
        list({ ...input, pageSize: input.pageSize === 5 ? 4 : input.pageSize }),
      );
    });
    expect([shownIn(base, "o"), shownIn(branch, "o")]).toEqual([5, 4]);
    expect(base.popped).toEqual({ s: 0, r: 0, o: 0 });
    const counts = classify({ base, branch, compare: TASK_CASE.compare });
    expect(counts).toMatchObject({ budget_moved: 0, new_dropped: 1, fact_wrong: 1 });
  });
});
