// What is left of a decision is its Session's to say, so an import takes it whole with the copy of the Session that
// stays, in the IDs of the items that stay.
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ImportTake, ProjectDataExport, WorkSummaryDecisionInput } from "../../packages/core/src/index.js";
import { withoutLeft } from "../helpers/decision-follow-up-world.js";
import { importChoosing, previewWithDifferences } from "../helpers/import-choices.js";
import { both, inBothOrders, listing } from "./rt-p4-core/ids.js";
import { allVectors, cleanup, fileOf, first, twin, type Pc } from "./rt-p4-core/world.js";

vi.mock("node:crypto", async (original) => (await import("./rt-p4-core/ids.js")).ordered(await original()));

afterAll(cleanup);
const TOTALS = "Show the true total on every list.";
const WEB = "Give the web list its total.";
const AGENT = "Give the Agent list its total.";
const DONE = { places: [{ place: "The report" }] };
const leaves = (...steps: number[]) => ({ places: steps.map((nextStep) => ({ place: `List ${nextStep}`, nextStep })) });
const itemOf = (pc: Pc, text: string) =>
  String(pc.db.prepare("SELECT id FROM outstanding_items WHERE text = ?").get(text)!.id);
let sent = 0;

const user = (said: Partial<WorkSummaryDecisionInput> = {}, text = TOTALS): WorkSummaryDecisionInput => ({
  text,
  origin: "user_requested",
  ...said,
});
const sessionOf = (pc: Pc) => String(pc.db.prepare("SELECT id FROM sessions WHERE title GLOB 'Title*'").get()!.id);
function save(pc: Pc, workSummary: { decisions?: WorkSummaryDecisionInput[]; nextSteps?: string[] }): void {
  const input = { sessionId: sessionOf(pc), idempotencyKey: `left-${(sent += 1)}`, mode: "patch" as const };
  const result = listing(pc.name, () => pc.store.updateSessionWorkSummary({ ...input, workSummary }, "agent"));
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}
const retitle = (pc: Pc) => void pc.store.updateSessionTitle({ sessionId: sessionOf(pc), title: `Title ${pc.name}` });
function followUp(pc: Pc) {
  const page = pc.store.listSessionDecisions({ origin: "user_requested", status: "all" });
  if (page.outcome !== "session_decisions") throw new Error(page.outcome);
  return page.items.map((item) => item.followUp!);
}
/** The state of each decision with the words or the reason of what it still leaves. */
const says = (pc: Pc) =>
  followUp(pc).map(({ state, parts }) => [state, ...parts.map(({ text, reason }) => reason ?? text)].join(": "));
const stored = (pc: Pc) =>
  pc.db
    .prepare("SELECT left_json FROM session_decisions WHERE text = ? AND retired_at IS NULL")
    .all(TOTALS)
    .map(({ left_json: left }) => left);
function take(to: Pc, bundle: ProjectDataExport, side: ImportTake = "undecided"): string[] {
  const { planDigest } = to.store.previewProjectDataImport({ bundle, strategy: "newer-wins" });
  const input = { bundle, strategy: "newer-wins" as const, expectedPlanDigest: planDigest };
  const { asked, conflictDetails } = importChoosing(to.store, input, side);
  to.store.updateProject(to.projectId, { status: "tracked" });
  return [...asked, ...conflictDetails].map(({ table }) => table);
}
const changedDecisions = (to: Pc, bundle: ProjectDataExport) =>
  to.store.previewProjectDataImport({ bundle, strategy: "newer-wins" }).updates.session_decisions;
/** Every row the import could write, with its counts. */
const written = (pc: Pc) => [
  allVectors(pc),
  ...["session_decisions", "outstanding_items", "sessions"].map((table) =>
    pc.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
  ),
];
function pair(): [Pc, Pc] {
  const a = first("A");
  return [a, twin(a, "B")];
}

describe("what is left of a decision, in a file", () => {
  it("comes with the newer Session, whole, and goes back the same way", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(leaves(0, 1))], nextSteps: [WEB, AGENT] });
    expect(take(b, fileOf(a))).toEqual([]);
    expect([says(b), stored(b)]).toEqual([says(a), stored(a)]);
    expect(says(b)).toEqual([`open: ${WEB}: ${AGENT}`]);

    save(b, { decisions: [user(leaves(1))] });
    // The older copy changes nothing where the newer one is.
    expect(take(b, fileOf(a))).toEqual([]);
    expect(says(b)).toEqual([`open: ${AGENT}`]);
    expect(changedDecisions(a, fileOf(b))).toBe(1);
    expect(take(a, fileOf(b))).toEqual([]);
    expect([says(a), stored(a)]).toEqual([says(b), stored(b)]);
  });

  it("is the same one where the decision left the list and came back", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE)], nextSteps: [] });
    take(b, fileOf(a));
    save(b, { decisions: [user({}, "Another decision.")] });
    save(b, { decisions: [user()] });
    // Its row was kept off the list (#747), so it answers as one that never left.
    expect(says(b)).toEqual(["done"]);
    expect(take(a, fileOf(b))).toEqual([]);
    expect([says(a), stored(a)]).toEqual([says(b), stored(b)]);
  });

  it("brings a kept row whose words are listed under the row of the other computer", () => {
    const [a, b] = pair();
    save(a, { decisions: [user()], nextSteps: [] });
    take(b, fileOf(a));
    // A lists the words under a row of its own, and keeps the one both had, off its list.
    a.db.exec(`UPDATE session_decisions SET position = 1, retired_at = '2031-01-01T00:00:00.000Z';
      INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
      SELECT '00000000-0000-4000-8000-000000000000', session_id, project_id, 0, text, origin, review_status
      FROM session_decisions;`);
    const file = fileOf(a);
    take(b, file);
    const once = written(b);
    expect(b.db.prepare("SELECT id, retired_at FROM session_decisions ORDER BY position").all()).toEqual(
      a.db.prepare("SELECT id, retired_at FROM session_decisions ORDER BY position").all(),
    );
    expect(take(b, file)).toEqual([]);
    expect(written(b)).toEqual(once);
  });

  it("changes no row the second time", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(leaves(0))], nextSteps: [WEB] });
    save(b, { decisions: [user(leaves(0))], nextSteps: [WEB] });
    for (const pc of [a, b]) retitle(pc);
    const file = fileOf(a);
    expect(take(b, file, "file")).toEqual(["sessions"]);
    const once = written(b);
    expect(take(b, file, "file")).toEqual([]);
    expect(written(b)).toEqual(once);
  });

  it.each(["file", "local"] as const)(
    "follows the item that stays where both wrote the same step by themselves: %s",
    (side) => {
      const ends = inBothOrders(() => {
        const [a, b] = pair();
        for (const pc of [a, b]) {
          save(pc, { decisions: [user(leaves(0))], nextSteps: [WEB] });
          retitle(pc);
        }
        const asked = [take(b, fileOf(a), side), take(a, fileOf(b))];
        expect(stored(a)).toEqual(stored(b));
        const [{ parts }] = followUp(a) as [ReturnType<typeof followUp>[number]];
        a.store.updateOutstandingItemStatus(parts[0]!.itemId!, "completed", "web");
        const open = [says(a), says(b)];
        take(b, fileOf(a));
        return { asked, open, end: [followUp(a)[0]!.state, followUp(b)[0]!.state] };
      });
      const open = [[`done: ${WEB}`], [`open: ${WEB}`]];
      expect(ends).toEqual(both({ asked: [["sessions"], []], open, end: ["done", "done"] }));
    },
  );

  it("asks nothing of two copies that name one item by two IDs", () => {
    const ends = inBothOrders(() => {
      const [a, b] = pair();
      for (const pc of [a, b]) save(pc, { decisions: [user(leaves(0))], nextSteps: [WEB] });
      const { rows } = previewWithDifferences(b.store, { bundle: fileOf(a), strategy: "newer-wins" });
      const asked = [rows.length, take(b, fileOf(a)), take(a, fileOf(b))];
      return { asked, alike: stored(a).join() === stored(b).join(), says: [says(a), says(b)] };
    });
    const open = [`open: ${WEB}`];
    expect(ends).toEqual(both({ asked: [0, [], []], alike: true, says: [open, open] }));
  });

  it("asks nothing where one of two items in the same words stands here under the ID of the file", () => {
    const ends = inBothOrders(() => {
      const [a, b] = pair();
      save(a, { decisions: [user(leaves(0))], nextSteps: [WEB] });
      take(b, fileOf(a));
      for (const pc of [a, b]) save(pc, { decisions: [user(leaves(0, 1))], nextSteps: [WEB, AGENT] });
      const asked = [take(b, fileOf(a)), take(a, fileOf(b))];
      return { asked, alike: stored(a).join() === stored(b).join(), says: [says(a), says(b)] };
    });
    const open = [`open: ${WEB}: ${AGENT}`];
    expect(ends).toEqual(both({ asked: [[], []], alike: true, says: [open, open] }));
  });

  it("is told where only that differs, with the words of the items", () => {
    const [a, b] = pair();
    save(a, { decisions: [user()], nextSteps: [WEB, AGENT] });
    take(b, fileOf(a));
    save(a, { decisions: [user({ ...leaves(0), rule: true })] });
    save(b, { decisions: [user(DONE)] });
    const { rows } = previewWithDifferences(b.store, { bundle: fileOf(a), strategy: "newer-wins" });
    expect(rows.map(({ table }) => table)).toEqual(["sessions"]);
    expect(rows[0]!.fields).toContainEqual({
      field: "decisions",
      local: `${TOTALS}\n\tnothing_left`,
      file: `${TOTALS}\n\trule\n  ${WEB}`,
    });
    // Left open, nothing of either copy is taken or counted.
    const before = b.db.prepare("SELECT * FROM session_decisions ORDER BY id").all();
    expect(take(b, fileOf(a))).toEqual(["sessions"]);
    expect(b.db.prepare("SELECT * FROM session_decisions ORDER BY id").all()).toEqual(before);
    expect(says(b)).toEqual(["done"]);
    expect(take(b, fileOf(a), "file")).toEqual(["sessions"]);
    expect(followUp(b)[0]!.state).toBe("open");
    expect(take(a, fileOf(b))).toEqual([]);
    expect(stored(a)).toEqual(stored(b));
  });
});

describe("a file from before a decision could say what is left", () => {
  it("keeps what is said here, and doubts it only where it brings a step nobody has here", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE)], nextSteps: [] });
    take(b, fileOf(a));
    retitle(b);
    expect(take(a, withoutLeft(fileOf(b)))).toEqual([]);
    expect(a.db.prepare("SELECT 1 FROM sessions WHERE title = 'Title B'").get()).toBeDefined();
    expect(says(a)).toEqual(["done"]);

    save(b, { nextSteps: [WEB] });
    const file = withoutLeft(fileOf(b));
    expect(take(a, file)).toEqual([]);
    expect(says(a)).toEqual(["unknown: unsaid"]);
    const once = written(a);
    expect(take(a, file)).toEqual([]);
    expect(written(a)).toEqual(once);
  });

  it.each<[string, string[][]]>([
    ["words a step as another one", [[AGENT]]],
    ["puts a step back that it had let go", [[], [WEB]]],
  ])("doubts it too where its Session %s", (_what, lists) => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE)], nextSteps: [WEB] });
    if (lists.length > 1) save(a, { nextSteps: lists[0]! });
    take(b, fileOf(a));
    save(b, { nextSteps: lists.at(-1)! });
    expect(says(a)).toEqual(["done"]);
    expect(take(a, withoutLeft(fileOf(b)))).toEqual([]);
    expect(says(a)).toEqual(["unknown: unsaid"]);
  });

  /** The file with the steps in its Sessions alone, for those that `lost` names. */
  const withoutItems = (bundle: ProjectDataExport, lost: (text: unknown) => boolean): ProjectDataExport => {
    const { outstanding_items: items, outstanding_item_events: events } = bundle.tables;
    const kept = items.filter(({ text }) => !lost(text));
    const ids = new Set(kept.map(({ id }) => id));
    const tables = { outstanding_items: kept, outstanding_item_events: events.filter((row) => ids.has(row.item_id)) };
    return { ...bundle, tables: { ...bundle.tables, ...tables } };
  };

  it.each<[string, string[], (text: unknown) => boolean, string]>([
    ["a step", [WEB, AGENT], (text) => text === AGENT, "unknown: unsaid"],
    ["a step and every other", [WEB, AGENT], () => true, "unknown: unsaid"],
    ["only the steps that are here", [WEB], () => true, "done"],
  ])("reads the list of its Session where it brings %s without an item", (_what, nextSteps, lost, state) => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE)], nextSteps: [WEB] });
    take(b, fileOf(a));
    save(b, { nextSteps });
    retitle(b);
    const file = withoutItems(withoutLeft(fileOf(b)), lost);
    expect(take(a, file)).toEqual([]);
    const open = a.db.prepare("SELECT text FROM outstanding_items WHERE status = 'pending' AND retired_at IS NULL");
    expect(open.all().map(({ text }) => text)).toEqual(expect.arrayContaining(nextSteps));
    expect(says(a)).toEqual([state]);
    const once = written(a);
    expect(take(a, file)).toEqual([]);
    expect(written(a)).toEqual(once);
  });

  it("keeps what is said here where it only has a step open that was closed here", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE)], nextSteps: [WEB] });
    take(b, fileOf(a));
    retitle(b);
    a.store.updateOutstandingItemStatus(itemOf(a, WEB), "completed", "web");
    expect(take(a, withoutLeft(fileOf(b)))).toEqual([]);
    expect(says(a)).toEqual(["done"]);
  });

  it.each<[string, WorkSummaryDecisionInput[], string[]]>([
    ["once where it stands twice here", [user()], [`open: ${WEB}`]],
    ["as often as here", [user(), user()], ["done", `open: ${WEB}`]],
    [
      "as often as here, after another one",
      [user({}, "Another decision."), user(), user()],
      ["unknown: unsaid", "done", `open: ${WEB}`],
    ],
    ["not at all", [user({}, "Another decision.")], ["unknown: unsaid"]],
  ])("keeps what every place of a decision left where it lists it %s", (_what, decisions, state) => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE), user(leaves(0))], nextSteps: [WEB] });
    take(b, fileOf(a));
    save(b, { decisions });
    const file = withoutLeft(fileOf(b));
    expect(take(a, file)).toEqual([]);
    expect(says(a)).toEqual(state);
    const once = written(a);
    expect(take(a, file)).toEqual([]);
    expect(written(a)).toEqual(once);
  });

  it("doubts it where a step that was closed here is open work again", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE)], nextSteps: [WEB] });
    take(b, fileOf(a));
    a.store.updateOutstandingItemStatus(itemOf(a, WEB), "completed", "web");
    save(b, { nextSteps: [] });
    save(b, { nextSteps: [WEB] });
    take(a, withoutLeft(fileOf(b)), "file");
    expect(a.db.prepare("SELECT status FROM outstanding_items WHERE text = ? AND retired_at IS NULL").get(WEB)).toEqual(
      {
        status: "pending",
      },
    );
    expect(says(a)).toEqual(["unknown: unsaid"]);
  });

  it("says nothing of a decision that is new here", () => {
    const [a, b] = pair();
    save(b, { decisions: [user(DONE)], nextSteps: [] });
    expect(take(a, withoutLeft(fileOf(b)))).toEqual([]);
    expect(says(a)).toEqual(["unknown: unsaid"]);
  });
});

describe("three computers that take each other's files in turn", () => {
  it.each([
    [0, 1, 2],
    [2, 1, 0],
    [1, 2, 0],
  ])("end with one answer, whoever comes first: %i %i %i", (...order) => {
    const a = first("A");
    save(a, { decisions: [user(leaves(0, 1))], nextSteps: [WEB, AGENT] });
    const pcs = [a, twin(a, "B"), twin(a, "C")];
    const itemOf = (pc: Pc, text: string) =>
      String(pc.db.prepare("SELECT id FROM outstanding_items WHERE text = ?").get(text)!.id);
    pcs[1]!.store.updateOutstandingItemStatus(itemOf(a, WEB), "completed", "web");
    pcs[2]!.store.updateOutstandingItemStatus(itemOf(a, AGENT), "completed", "web");
    save(a, { decisions: [user({ ...leaves(0, 1), rule: true })] });
    for (const _round of [1, 2]) {
      for (const to of order) for (const from of order) if (from !== to) take(pcs[to]!, fileOf(pcs[from]!));
    }
    expect(pcs.map(says)).toEqual(Array(3).fill([`rule: ${WEB}: ${AGENT}`]));
    expect(new Set(pcs.map((pc) => JSON.stringify(written(pc).slice(1, 2)))).size).toBe(1);
  });
});
