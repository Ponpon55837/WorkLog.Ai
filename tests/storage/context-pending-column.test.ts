// The fixed column of pending items never repeats an item listed under a Session summary of the same answer, and an item
// in neither place ranks after the column's last. The truth here is the test's own model of what it wrote.
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { ContextResult } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { indexSearch } from "../helpers/build-projections.js";
import { sizedRoot } from "../helpers/sized-root.js";
import { everyProject } from "../helpers/every-project.js";

type Context = Extract<ContextResult, { outcome: "context" }>;

interface ModelProject {
  id: string;
  root: string;
  paused: boolean;
}

interface ModelSession {
  id: string;
  project: ModelProject;
  voided: boolean;
  /** The next steps still open, in position order; each text starts with a tag no other has. */
  open: string[];
}

const WORDS = ["kestrel", "sluice", "lantern", "kiln"];
const TASK = "kestrel sluice";
const BUDGET_REASON = "預算限制：較舊的待結項";
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function openStore() {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

/** A store and the model of what was written to it, newest Session last. */
function world() {
  const store = openStore();
  const sessions: ModelSession[] = [];
  let written = 0;
  const addProject = (name: string): ModelProject => {
    const { parent, root } = sizedRoot("wi-pending-column-");
    directories.push(parent);
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root, paused: false };
  };
  const session = (
    project: ModelProject,
    steps: number,
    options: { title?: string; summaryRepeat?: number; stepRepeat?: number } = {},
  ): ModelSession => {
    const { title = "Weir day", summaryRepeat = 1, stepRepeat = 1 } = options;
    written += 1;
    const open = Array.from({ length: steps }, (_, index) =>
      `[${written}.${index}] ${"recheck the gauge ".repeat(stepRepeat)}`.trimEnd(),
    );
    const result = store.finalizeSession({
      projectRoot: project.root,
      idempotencyKey: `column-${written}`,
      title: `${title} ${written}`,
      summary: `${title} ${"The weir logs its readings. ".repeat(summaryRepeat)}`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: open },
      changedFiles: [],
      verification: { status: "passed" },
      completedAt: new Date(Date.UTC(2026, 0, 1) + written * 60_000).toISOString(),
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    const made = { id: result.session.id, project, voided: false, open };
    sessions.push(made);
    return made;
  };
  const complete = (made: ModelSession, tag: string) => {
    const list = store.listOutstandingItems({ sourceSessionId: made.id, pageSize: 100 });
    if (list.outcome !== "outstanding_items") throw new Error(list.outcome);
    const item = list.items.find((candidate) => candidate.text === tag)!;
    store.updateOutstandingItemStatus(item.id, "completed", "web");
    made.open = made.open.filter((text) => text !== tag);
  };
  const setVoided = (made: ModelSession, voided: boolean) => {
    store.setSessionVoid({ sessionId: made.id, voided, ...(voided ? { reason: "Fixture." } : {}) });
    made.voided = voided;
  };
  const pause = (project: ModelProject) => {
    store.updateProject(project.id, { status: "paused" });
    project.paused = true;
  };
  return { store, sessions, addProject, session, complete, setVoided, pause };
}

const tagOf = (text: string): string => /^\[\d+\.\d+\]/.exec(text)![0];

/** Every open item of the scope in list order: newest Session first, then position. */
function openTags(sessions: readonly ModelSession[], project?: ModelProject): string[] {
  return [...sessions]
    .reverse()
    .filter((made) => !made.voided && !made.project.paused && (!project || made.project === project))
    .flatMap((made) => made.open.map(tagOf));
}

function readContext(store: WorkIntelligenceStore, root?: string, task?: string): Context {
  indexSearch(store.databaseHandle);
  const context = store.getContext(root, task ? { task } : {});
  if (context.outcome !== "context") throw new Error(context.outcome);
  return context;
}

const columnOf = (context: Context) => context.pendingOutstandingItems.map((item) => tagOf(item.text));

/** The items listed under a Session summary of the answer. */
function listedOf(context: Context): Set<string> {
  const sessions = [...context.recentSessions, ...(context.relevant?.sessions ?? [])];
  return new Set(sessions.flatMap((summary) => (summary.openItems ?? []).map(tagOf)));
}

const poppedByBudget = (context: Context): boolean =>
  context.omitted
    ?.find((omission) => omission.section === "pendingOutstandingItems")
    ?.reasons?.includes(BUDGET_REASON) ?? false;

function expectColumn(context: Context, open: readonly string[]): void {
  const column = columnOf(context);
  const listed = listedOf(context);
  expect(column.filter((tag) => listed.has(tag))).toEqual([]);
  const unlisted = open.filter((tag) => !listed.has(tag));
  expect(column).toEqual(unlisted.slice(0, column.length));
  if (!poppedByBudget(context)) expect(column).toHaveLength(Math.min(5, unlisted.length));
  expect(context.pendingOutstandingItemsTotal).toBe(open.length);
  expect(context.pendingOutstandingItemsOmitted).toBe(open.length - column.length);
}

/** mulberry32 */
function random(seed: number) {
  let state = seed;
  return (bound: number): number => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % bound;
  };
}

describe("context pending column", () => {
  it.each([1, 11, 21, 31])(
    "holds over ten random histories from %i on, with and without a project and a task",
    (first) => {
      const seen = { trimmedSessions: 0, popped: 0 };
      for (let seed = first; seed < first + 10; seed += 1) {
        const next = random(seed);
        const made = world();
        const projects = [made.addProject("first"), made.addProject("second")];
        const long = next(2) === 0;
        for (let index = next(24); index >= 0; index -= 1) {
          const session = made.session(projects[next(3) === 0 ? 1 : 0]!, next(7), {
            title: `${WORDS[next(WORDS.length)]} ${WORDS[next(WORDS.length)]}`,
            summaryRepeat: long ? 40 : 1,
            stepRepeat: long ? 30 : 1,
          });
          if (session.open.length > 0 && next(5) === 0)
            made.complete(session, session.open[next(session.open.length)]!);
          if (next(9) === 0) made.setVoided(session, true);
        }
        if (next(5) === 0) made.pause(projects[1]!);
        for (const project of [projects[0]!, undefined]) {
          for (const task of [undefined, TASK]) {
            const context = readContext(made.store, project?.root, task);
            expectColumn(context, openTags(made.sessions, project));
            if (context.omitted?.some((omission) => omission.section === "recentSessions")) seen.trimmedSessions += 1;
            if (poppedByBudget(context)) seen.popped += 1;
          }
        }
      }
      expect(seen.trimmedSessions).toBeGreaterThan(0);
      expect(seen.popped).toBeGreaterThan(0);
    },
  );

  it("repeats nothing after 300 Sessions of which none is closed", () => {
    const made = world();
    const project = made.addProject("neglected");
    for (let index = 0; index < 300; index += 1) made.session(project, 1 + (index % 3));
    const context = readContext(made.store, project.root);

    expectColumn(context, openTags(made.sessions));
    expect(columnOf(context)).toHaveLength(5);
  });

  it("gives the column the items of the Sessions the budget took out of the answer", () => {
    const made = world();
    const project = made.addProject("trimmed");
    for (let index = 0; index < 12; index += 1) made.session(project, 1, { summaryRepeat: 30, stepRepeat: 12 });
    const context = readContext(made.store, project.root, "unrelated osprey");

    expect(context.recentSessions.length).toBeLessThan(12);
    expectColumn(context, openTags(made.sessions));
    expect(columnOf(context).length).toBeGreaterThan(0);
  });

  it("leaves out an item listed under a relevant Session that is too old to be recent", () => {
    const made = world();
    const project = made.addProject("relevant");
    const old = made.session(project, 1, { title: TASK });
    for (let index = 0; index < 13; index += 1) made.session(project, 0);
    const context = readContext(made.store, project.root, TASK);

    expect(context.relevant!.sessions.map((session) => session.id)).toEqual([old.id]);
    expect(columnOf(context)).toEqual([]);
    expectColumn(context, openTags(made.sessions));
  });

  it.each([
    ["no items", [0, 0], []],
    ["a single item", [1], []],
    ["every item listed", [3, 3, 2], []],
    ["every item in one Session", [10], ["[1.3]", "[1.4]", "[1.5]", "[1.6]", "[1.7]"]],
  ])("handles %s", (_, steps, column) => {
    const made = world();
    const project = made.addProject("edge");
    for (const count of steps) made.session(project, count);
    const context = readContext(made.store, project.root);

    expect(columnOf(context)).toEqual(column);
    expectColumn(context, openTags(made.sessions));
  });

  it("follows voiding, restoring and pausing, writes nothing, and reads the same after export and import", () => {
    const made = world();
    const first = made.addProject("first");
    const second = made.addProject("second");
    const source = made.session(first, 8);
    made.session(second, 5);
    made.session(first, 4);
    const check = (store: WorkIntelligenceStore) => {
      for (const project of [first, second, undefined]) {
        if (project?.paused) continue;
        expectColumn(readContext(store, project?.root), openTags(made.sessions, project));
      }
    };

    check(made.store);
    made.setVoided(source, true);
    check(made.store);
    made.setVoided(source, false);
    check(made.store);

    const changes = () => made.store.databaseHandle.prepare("SELECT total_changes() AS n").get()!.n;
    const before = changes();
    check(made.store);
    expect(changes()).toBe(before);

    const copy = openStore();
    copy.importProjectData({ bundle: made.store.exportProjectData(everyProject(made.store)), remap: [] });
    for (const project of [first, second]) copy.updateProject(project.id, { status: "tracked" });
    check(copy);

    made.pause(second);
    check(made.store);
  });
});
