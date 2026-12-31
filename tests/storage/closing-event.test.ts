// Who gave an item the status it has, wherever that is told (#747): the events of that status, not later than the row,
// of the newest instant. An import keeps one side's row and both sides' events.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportTake, ProjectDataExport, ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { importChoosing } from "../helpers/import-choices.js";
import { cleanup, fileOf, finalize, first, twin, type Pc } from "./rt-p4-core/world.js";

const STEP = "Measure the valve.";
let now = 0;

beforeEach(() => {
  now = Date.UTC(2030, 0, 1);
  vi.useFakeTimers({ toFake: ["Date"], now });
});
afterEach(() => void vi.useRealTimers());
afterAll(cleanup);

const later = () => void vi.setSystemTime((now += 60_000));
const itemOf = (pc: Pc) => pc.db.prepare("SELECT id, status FROM outstanding_items WHERE text = ?").get(STEP)!;
const idOf = (pc: Pc) => String(itemOf(pc).id);
const statusOf = (pc: Pc) => itemOf(pc).status;
function byHand(pc: Pc, status: "pending" | "completed" | "not_needed") {
  later();
  expect(pc.store.updateOutstandingItemStatus(idOf(pc), status, "web").outcome).toBe("outstanding_item_updated");
}
function work(pc: Pc, key: string): string {
  later();
  const lists = { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [`After ${key}.`] };
  return finalize(pc, { idempotencyKey: key, title: key, diagrams: [], workSummary: lists });
}
function close(pc: Pc, sessionId: string, list = "resolvedOutstandingItemIds") {
  later();
  const result = pc.store.resolveOutstandingItems({ sessionId, [list]: [idOf(pc)] });
  if (result.outcome !== "outstanding_items_resolved") throw new Error(result.outcome);
  return {
    closed: [...result.resolvedOutstandingItemIds, ...result.supersededOutstandingItemIds].length,
    applied: result.alreadyAppliedIds?.length ?? 0,
    code: result.outstandingItemWarnings?.reasons[0]?.code,
  };
}
/** `merge` changes no row that is here, and brings the events beside it. */
function take(to: Pc, bundle: ProjectDataExport, side: ImportTake, strategy: ProjectDataImportStrategy = "newer-wins") {
  later();
  const { planDigest } = to.store.previewProjectDataImport({ bundle, strategy });
  importChoosing(to.store, { bundle, strategy, expectedPlanDigest: planDigest }, side);
  to.store.updateProject(to.projectId, { status: "tracked" });
}
/** The imports that keep the row of this computer beside the file's later closing. Alike in status, the newer row wins. */
const KEPT_HERE: Array<[string, boolean, ProjectDataImportStrategy]> = [
  ["the file has it open again, and the copy here is chosen", true, "newer-wins"],
  ["the import only adds", false, "merge"],
];
function closedOnBoth(opensAgain: boolean, strategy: ProjectDataImportStrategy) {
  const here = first();
  const closer = work(here, "closer");
  const there = twin(here, "there");
  byHand(here, "completed");
  close(there, closer);
  if (opensAgain) byHand(there, "pending");
  take(here, fileOf(there), "local", strategy);
  return { here, there, closer };
}
const closerOf = (pc: Pc) => {
  const page = pc.store.listOutstandingItems({ projectId: pc.projectId, status: "completed" });
  if (page.outcome !== "outstanding_items") throw new Error(page.outcome);
  return page.items.find(({ text }) => text === STEP)?.closedBy;
};

describe("a Session that closed an item, sending it again", () => {
  it.each(["resolvedOutstandingItemIds", "supersededOutstandingItemIds"])(
    "is not told that it is applied where another Session closed the item since: %s",
    (list) => {
      const pc = first();
      const [one, two] = [work(pc, "one-closer"), work(pc, "two-closer")];
      expect(close(pc, one, list)).toMatchObject({ closed: 1 });
      expect(close(pc, one, list)).toMatchObject({ closed: 0, applied: 1 });
      byHand(pc, "pending");
      expect(close(pc, two, list)).toMatchObject({ closed: 1 });
      const code = list === "resolvedOutstandingItemIds" ? "already_completed" : "already_not_needed";
      expect(close(pc, one, list)).toEqual({ closed: 0, applied: 0, code });
      expect(close(pc, two, list)).toMatchObject({ applied: 1 });
    },
  );

  it.each(KEPT_HERE)("is not told that it is applied where the user closed the item here: %s", (_, opens, strategy) => {
    const { here, closer } = closedOnBoth(opens, strategy);
    expect(closerOf(here)).toBe("user");
    expect(close(here, closer)).toEqual({ closed: 0, applied: 0, code: "already_completed" });
  });

  it("is not told that it is applied where the user gave the item another status here in the same instant", () => {
    const here = first();
    const closer = work(here, "closer");
    const there = twin(here, "there");
    byHand(here, "completed");
    now -= 60_000;
    expect(close(there, closer, "supersededOutstandingItemIds")).toMatchObject({ closed: 1 });
    take(here, fileOf(there), "local");
    expect(statusOf(here)).toBe("completed");
    expect(closerOf(here)).toBe("user");
    expect(close(here, closer)).toEqual({ closed: 0, applied: 0, code: "already_completed" });
  });

  it("does not close what the user opened here, though the file has a later closing by another", () => {
    const here = first();
    const [closer, other] = [work(here, "closer"), work(here, "other-closer")];
    const there = twin(here, "there");
    close(here, closer);
    byHand(here, "pending");
    close(there, other);
    take(here, fileOf(there), "local");
    expect(statusOf(here)).toBe("pending");
    expect(close(here, closer)).toEqual({ closed: 0, applied: 0, code: "reopened" });
    expect(statusOf(here)).toBe("pending");
  });

  it("closes an item the user added and nobody opened again", () => {
    const here = first("A", { workSummary: undefined });
    const session = String(here.db.prepare("SELECT id FROM sessions WHERE title = 'Title 0'").get()!.id);
    later();
    const added = here.store.updateSessionWorkSummary(
      { sessionId: session, idempotencyKey: "add", mode: "patch", workSummary: { nextSteps: [STEP] } },
      "web",
    );
    expect(added.outcome).toBe("work_summary_updated");
    const closer = work(here, "closer");
    const there = twin(here, "there");
    close(there, closer);
    take(here, fileOf(there), "local", "merge");
    expect(statusOf(here)).toBe("pending");
    expect(close(here, closer)).toMatchObject({ closed: 1 });
  });
});

describe("the items a voided Session leaves closed", () => {
  it.each(KEPT_HERE)("are those it gave the status, not one the user closed here: %s", (_, opens, strategy) => {
    const { here, there, closer } = closedOnBoth(opens, strategy);
    expect(there.store.getSessionVoidImpact(closer)).toMatchObject({ outstandingItems: { closed: opens ? 0 : 1 } });
    expect(here.store.getSessionVoidImpact(closer)).toMatchObject({ outstandingItems: { closed: 0 } });
  });
});
