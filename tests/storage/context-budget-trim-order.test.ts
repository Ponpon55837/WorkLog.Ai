import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextResult } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

type Context = Extract<ContextResult, { outcome: "context" }>;

const TASK_BUDGET = 9_800;
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

/** What every caller receives at most: the compact JSON REST serves (the measure getContext fits). */
function servedLength(context: Context): number {
  return JSON.stringify(context).length;
}

/**
 * Twelve Sessions of the same shape, one a minute (`summaryRepeat` sets their size), each with one next step, so twelve
 * pending outstanding items. The task names nothing in them, so no Session is relevant and only the recent lists fill
 * the response. Returns the Session ids newest first, the order getContext lists recent Sessions in.
 */
function setup(summaryRepeat: number, stepRepeat = 12) {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-trim-order-"));
  tempDirs.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Kestrel Weir", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 1, 12), toFake: ["Date"] });
  const sessionIds: string[] = [];
  for (let index = 10; index < 22; index += 1) {
    vi.setSystemTime(Date.now() + 60_000);
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `kestrel-${index}`,
      title: `Kestrel weir step ${index}`,
      summary: "The fictional kestrel weir logs its sluice readings. ".repeat(summaryRepeat),
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [`Kestrel weir follow-up ${index}: ${"recheck the sluice log ".repeat(stepRepeat)}`],
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized fixture Session.");
    sessionIds.unshift(result.session.id);
  }
  const read = (): Context => {
    const context = store.getContext(root, { task: "unrelated osprey lantern" });
    if (context.outcome !== "context") throw new Error("Expected context.");
    return context;
  };
  return { read, sessionIds };
}

/** The pending items listed, newest Session first: the five newest Sessions' follow-ups. */
const NEWEST_FIVE_FOLLOW_UPS = [21, 20, 19, 18, 17];

function followUpNumber(item: { text: string }): number {
  return Number(/^Kestrel weir follow-up (\d+):/.exec(item.text)?.[1]);
}

/**
 * `context` with the last Session it trimmed put back: a copy of its last kept Session (all fixture Sessions have the
 * same shape and id length) under the trimmed id, the id out of the omission and its count one lower. Built from the
 * response alone.
 */
function withSessionRestored(context: Context, id: string): Context {
  const restored = structuredClone(context);
  restored.recentSessions.push({ ...restored.recentSessions.at(-1)!, id });
  const omission = restored.omitted!.find((candidate) => candidate.section === "recentSessions")!;
  if (omission.ids?.includes(id)) omission.ids = omission.ids.filter((candidate) => candidate !== id);
  else omission.moreIds! -= 1;
  omission.count -= 1;
  if (omission.ids?.length === 0) delete omission.ids;
  if (omission.moreIds === 0) delete omission.moreIds;
  restored.omitted = restored.omitted!.filter((candidate) => candidate.count > 0);
  if (restored.omitted.length === 0) delete restored.omitted;
  return restored;
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("context budget trim order", () => {
  it("trims nothing when the task response fits", () => {
    const { read, sessionIds } = setup(1, 1);
    const context = read();

    expect(servedLength(context)).toBeLessThanOrEqual(TASK_BUDGET);
    expect(context.recentSessions.map((session) => session.id)).toEqual(sessionIds);
    expect(context.pendingOutstandingItems.map(followUpNumber)).toEqual(NEWEST_FIVE_FOLLOW_UPS);
    expect(context.omitted?.map((omission) => omission.section)).toEqual(["pendingOutstandingItems"]);
    expect(context.pendingOutstandingItemsOmitted).toBe(7);
  });

  it("trims the oldest recent Sessions first and stops at the first response that fits", () => {
    const { read, sessionIds } = setup(12);
    const context = read();
    const kept = context.recentSessions.map((session) => session.id);
    const trimmed = sessionIds.slice(kept.length);

    // The defined order: recent Sessions go first, the oldest first; the pending items, trimmed only after every recent
    // Session, all stay. The omission names the first three trimmed and counts the rest.
    expect(context.pendingOutstandingItems.map(followUpNumber)).toEqual(NEWEST_FIVE_FOLLOW_UPS);
    expect(context.pendingOutstandingItemsOmitted).toBe(7);
    expect(kept.length).toBeGreaterThanOrEqual(2);
    expect(kept.length).toBeLessThanOrEqual(sessionIds.length - 4);
    expect(kept).toEqual(sessionIds.slice(0, kept.length));
    const omission = context.omitted?.find((candidate) => candidate.section === "recentSessions");
    expect(omission).toMatchObject({ count: trimmed.length, ids: [...trimmed].reverse().slice(0, 3) });

    // The response fits, and with one Session fewer trimmed it would not.
    expect(servedLength(context)).toBeLessThanOrEqual(TASK_BUDGET);
    expect(servedLength(withSessionRestored(context, trimmed[0]!))).toBeGreaterThan(TASK_BUDGET);
  });
});
