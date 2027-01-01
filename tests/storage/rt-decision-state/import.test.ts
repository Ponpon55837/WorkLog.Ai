// Red team of #747: files told by hand, each with the answer a person would give. `it.fails` are the
// findings of the report that still stand: each has the right answer, and becomes an ordinary test with the fix.
import { afterAll, describe, expect, it, vi } from "vitest";
import type {
  ImportTake,
  ProjectDataExport,
  ProjectDataImportStrategy,
  WorkSummaryDecisionInput,
} from "../../../packages/core/src/index.js";
import { withoutLeft } from "../../helpers/decision-follow-up-world.js";
import { importChoosing } from "../../helpers/import-choices.js";
import { cleanup, fileOf, finalize, first, twin, type Pc } from "../rt-p4-core/world.js";

afterAll(cleanup);
const TOTALS = "Show the true total on every list.";
const OTHER = "Keep every list short.";
const WEB = "Give the web list its total.";
const AGENT = "Give the Agent list its total.";
const SORT = "Sort the exported rows by date.";
const DONE = { places: [{ place: "The report" }] };
const leaves = (...steps: number[]) => ({ places: steps.map((nextStep) => ({ place: `List ${nextStep}`, nextStep })) });
const user = (said: Partial<WorkSummaryDecisionInput> = {}, text = TOTALS): WorkSummaryDecisionInput => ({
  text,
  origin: "user_requested",
  ...said,
});
let sent = 0;
const sessionOf = (pc: Pc) => String(pc.db.prepare("SELECT id FROM sessions WHERE title GLOB 'Title*'").get()!.id);
function save(pc: Pc, workSummary: { decisions?: WorkSummaryDecisionInput[]; nextSteps?: string[] }): void {
  const input = { sessionId: sessionOf(pc), idempotencyKey: `rt-${(sent += 1)}`, mode: "patch" as const };
  expect(pc.store.updateSessionWorkSummary({ ...input, workSummary }, "agent").outcome).toBe("work_summary_updated");
}
function stateOf(pc: Pc, text = TOTALS): string {
  const page = pc.store.listSessionDecisions({ origin: "user_requested", status: "all" });
  if (page.outcome !== "session_decisions") throw new Error(page.outcome);
  return page.items.find((item) => item.text === text)!.followUp!.state;
}
const itemOf = (pc: Pc, text: string) =>
  String(pc.db.prepare("SELECT id FROM outstanding_items WHERE text = ? ORDER BY retired_at").get(text)!.id);
function rows(pc: Pc): string {
  return JSON.stringify(
    ["session_decisions", "outstanding_items", "sessions", "outstanding_item_events"].map((table) =>
      pc.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
    ),
  );
}
/** Imports a file twice; the second time changes no row. */
function take(
  to: Pc,
  bundle: ProjectDataExport,
  side: ImportTake = "undecided",
  strategy: ProjectDataImportStrategy = "newer-wins",
) {
  const bring = () => {
    const { planDigest } = to.store.previewProjectDataImport({ bundle, strategy });
    const result = importChoosing(to.store, { bundle, strategy, expectedPlanDigest: planDigest }, side);
    to.store.updateProject(to.projectId, { status: "tracked" });
    return result;
  };
  const result = bring();
  const once = rows(to);
  bring();
  expect(rows(to)).toBe(once);
  return result;
}
function pair(): [Pc, Pc] {
  const a = first("A");
  return [a, twin(a, "B")];
}

describe("H1, mended: a step a file from before the column brings back", () => {
  it("doubts a decision said to be done where a step that left the list is on it again", () => {
    const [a, b] = pair();
    save(a, { decisions: [user()], nextSteps: [WEB] });
    save(a, { nextSteps: [] });
    save(a, { decisions: [user(DONE)] });
    take(b, fileOf(a));
    expect(stateOf(b)).toBe("done");
    save(b, { nextSteps: [WEB] });
    take(a, withoutLeft(fileOf(b)));
    expect(
      a.db.prepare("SELECT 1 FROM outstanding_items WHERE text = ? AND retired_at IS NULL").get(WEB),
    ).toBeDefined();
    expect(stateOf(a)).toBe("unknown");
  });

  it("doubts it where a step of the list is written anew under the ID of another", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE), user(leaves(0), OTHER)], nextSteps: [WEB] });
    take(b, fileOf(a));
    save(b, { nextSteps: [AGENT] });
    take(a, withoutLeft(fileOf(b)));
    expect(stateOf(a)).toBe("unknown");
  });

  it("doubts it where the list of the file has a step with no item row", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE)], nextSteps: [] });
    take(b, fileOf(a));
    save(b, { nextSteps: [SORT] });
    const file = withoutLeft(fileOf(b));
    const { outstanding_items: items, outstanding_item_events: events, ...tables } = file.tables;
    const gone = itemOf(b, SORT);
    const bundle = {
      ...file,
      tables: {
        ...tables,
        outstanding_items: items.filter(({ id }) => id !== gone),
        outstanding_item_events: events.filter(({ item_id: id }) => id !== gone),
      },
    } as ProjectDataExport;
    take(a, bundle);
    const listed = a.db.prepare("SELECT text FROM outstanding_items WHERE retired_at IS NULL AND text = ?").get(SORT);
    expect(listed).toBeDefined();
    expect(stateOf(a)).toBe("unknown");
  });

  it.each<[string, string[], ImportTake, ProjectDataImportStrategy, string]>([
    ["turns the list round", [SORT, WEB], "undecided", "newer-wins", "done"],
    ["lets a step go", [SORT], "undecided", "newer-wins", "done"],
    ["has another step", [WEB, SORT, AGENT], "undecided", "newer-wins", "unknown"],
    ["has another step, where merge keeps the Session here", [WEB, SORT, AGENT], "undecided", "merge", "done"],
    ["has another step in place of one", [WEB, "Tell the readers of the change."], "file", "newer-wins", "unknown"],
  ])("doubts it only for more open work: a file that %s", (_what, nextSteps, side, strategy, state) => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE)], nextSteps: [WEB, SORT] });
    take(b, fileOf(a));
    save(b, { nextSteps });
    take(a, withoutLeft(fileOf(b)), side, strategy);
    expect(stateOf(a)).toBe(state);
  });

  it("does not doubt it for the list of a file that was not taken", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(DONE)], nextSteps: [WEB] });
    take(b, fileOf(a));
    save(b, { nextSteps: [WEB, SORT] });
    save(a, { nextSteps: [] });
    take(a, withoutLeft(fileOf(b)), "local");
    expect(stateOf(a)).toBe("done");
  });
});

describe("two computers that each said what is left", () => {
  const apart = (): [Pc, Pc] => {
    const [a, b] = pair();
    save(a, { decisions: [user()], nextSteps: [WEB, AGENT] });
    take(b, fileOf(a));
    save(a, { decisions: [user(DONE)] });
    save(b, { decisions: [user(leaves(1))] });
    return [a, b];
  };
  it.each([
    ["file", "newer-wins", "open"],
    ["local", "newer-wins", "done"],
    ["undecided", "newer-wins", "done"],
    ["file", "merge", "open"],
    ["local", "merge", "done"],
    ["undecided", "merge", "done"],
  ] as const)("read as the side that was taken: %s, %s", (side, strategy, state) => {
    const [a, b] = apart();
    const { asked } = take(a, fileOf(b), side, strategy);
    expect([asked.length, stateOf(a)]).toEqual([1, state]);
    expect(stateOf(b)).toBe("open");
  });
});

describe("one step two computers wrote by themselves", () => {
  it("is closed on both where one closed it, and open where a third decision still leaves another", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(leaves(0)), user(leaves(1), OTHER)], nextSteps: [WEB, SORT] });
    save(b, { decisions: [user(leaves(1)), user(leaves(0), OTHER)], nextSteps: [SORT, WEB] });
    a.store.updateOutstandingItemStatus(itemOf(a, WEB), "completed", "web");
    for (const side of ["file"] as const) take(b, fileOf(a), side);
    take(a, fileOf(b));
    expect([stateOf(a), stateOf(a, OTHER)]).toEqual([stateOf(b), stateOf(b, OTHER)]);
    // The Session of A stands on both, so what its decisions left does.
    expect([stateOf(b), stateOf(b, OTHER)]).toEqual(["done", "open"]);
  });
});

describe("M: an item that only left its list, on two computers", () => {
  it.each(["before", "after"])(
    "does not read as one nobody needs, done by hand %s it left, once written again",
    (when) => {
      const [a, b] = pair();
      save(a, { decisions: [user(leaves(0))], nextSteps: [WEB, SORT] });
      take(b, fileOf(a));
      const byHand = () => a.store.updateOutstandingItemStatus(itemOf(a, WEB), "completed", "web");
      if (when === "before") byHand();
      const input = { sessionId: sessionOf(b), idempotencyKey: "app", mode: "patch" as const };
      b.store.updateSessionWorkSummary({ ...input, workSummary: { nextSteps: [SORT] } }, "web");
      if (when === "after") byHand();
      expect(stateOf(b)).toBe("unknown");
      take(a, fileOf(b), "file");
      expect(stateOf(a)).toBe("unknown");
    },
  );
});

describe("L, as before #747: one import after another", () => {
  it.fails("changes nothing the second time where the first was told to take the file", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(leaves(0, 1))], nextSteps: [WEB, SORT] });
    take(b, fileOf(a));
    a.store.resolveOutstandingItems({
      sessionId: sessionOf(a),
      resolvedOutstandingItemIds: [itemOf(a, SORT)],
    } as never);
    a.store.updateSessionTitle({ sessionId: sessionOf(a), title: "Title A" });
    save(b, { nextSteps: [WEB] });
    take(a, fileOf(b), "file");
  });
});

describe("L, as before #747: a step put back after an import settled a chosen copy of it", () => {
  it.fails("is open work again, as on the computer that let it go", () => {
    const [a, b] = pair();
    save(a, { nextSteps: [WEB] });
    take(b, fileOf(a));
    a.store.updateOutstandingItemStatus(itemOf(a, WEB), "completed", "web");
    save(b, { nextSteps: [] });
    take(a, fileOf(b), "file");
    for (const pc of [a, b]) save(pc, { nextSteps: [WEB] });
    const status = (pc: Pc) => pc.db.prepare("SELECT status FROM outstanding_items WHERE text = ?").get(WEB)!.status;
    expect(status(b)).toBe("pending");
    expect(status(a)).toBe("pending");
  });
});

describe("one item two computers closed", () => {
  it("is closed by whom the side that stays says, whatever the file's later event says", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(leaves(0))], nextSteps: [WEB] });
    take(b, fileOf(a));
    a.store.updateOutstandingItemStatus(itemOf(a, WEB), "completed", "web");
    const closer = finalize(b, {
      idempotencyKey: "closer",
      title: "Closer",
      diagrams: [],
      workSummary: undefined,
      resolvedOutstandingItemIds: [itemOf(b, WEB)],
    });
    b.store.updateOutstandingItemStatus(itemOf(b, WEB), "pending", "web");
    take(a, fileOf(b), "local");
    expect(stateOf(a)).toBe("done");
    a.store.setSessionVoid({ sessionId: closer, voided: true, reason: "A mistake." });
    expect(stateOf(a)).toBe("done");
  });

  // Two computers that close it in one instant: the events are alike but for their ids, which no computer chose.
  it.each([
    ["the user and a Session since voided", "user", "unknown"],
    ["two Sessions, one since voided", "session", "unknown"],
  ])("answers alike whichever event has the larger id: %s", (_, other, state) => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) });
    try {
      const answers = ["as they are", "swapped"].map((order) => {
        const [a, b] = pair();
        save(a, { decisions: [user(leaves(0))], nextSteps: [WEB] });
        const work = (key: string) =>
          finalize(a, { idempotencyKey: key, title: key, diagrams: [], workSummary: undefined });
        const [voided, stands] = [work("voided"), work("stands")];
        take(b, fileOf(a));
        const c = twin(a, "C");
        const id = itemOf(a, WEB);
        const by = (pc: Pc, sessionId: string) =>
          pc.store.resolveOutstandingItems({ sessionId, resolvedOutstandingItemIds: [id] });
        vi.setSystemTime(Date.now() + 60_000);
        by(a, voided);
        if (other === "user") b.store.updateOutstandingItemStatus(id, "completed", "web");
        else by(b, stands);
        const closings = [a, b].map((pc) =>
          String(
            pc.db
              .prepare("SELECT id FROM outstanding_item_events WHERE item_id = ? AND to_status = 'completed'")
              .get(id)!.id,
          ),
        );
        // The ids by which the files name the two events: the smaller for A's, or for B's.
        const named = [...closings].sort();
        if (order === "swapped") named.reverse();
        const file = (pc: Pc, at: number) =>
          JSON.parse(JSON.stringify(fileOf(pc)).replaceAll(closings[at]!, named[at]!)) as ProjectDataExport;
        take(c, file(a, 0), "file");
        take(c, file(b, 1), "local");
        const events = c.db
          .prepare("SELECT id FROM outstanding_item_events WHERE item_id = ? AND to_status = 'completed'")
          .all(id);
        expect(events).toHaveLength(2);
        c.store.setSessionVoid({ sessionId: voided, voided: true, reason: "A mistake." });
        const total = (state: "done" | "unknown") => {
          const page = c.store.listSessionDecisions({
            origin: "user_requested",
            status: "all",
            followUp: state,
          } as never);
          if (page.outcome !== "session_decisions") throw new Error(page.outcome);
          return page.items.length;
        };
        const closed = c.store.listOutstandingItems({ projectId: c.projectId, status: "completed" });
        if (closed.outcome !== "outstanding_items") throw new Error(closed.outcome);
        const page = c.store.listSessionDecisions({ origin: "user_requested", status: "all" });
        if (page.outcome !== "session_decisions") throw new Error(page.outcome);
        return {
          state: stateOf(c),
          parts: page.items
            .find(({ text }) => text === TOTALS)!
            .followUp!.parts.map(({ state: of, reason, text, closedBySession }) => ({
              state: of,
              reason,
              text,
              closedBySession,
            })),
          totals: [total("done"), total("unknown")],
          closedBy: closed.items.map((item) => item.closedBy ?? null),
        };
      });
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[0]).toMatchObject({
        state,
        parts: [{ state, reason: "voided", text: WEB, closedBySession: undefined }],
        closedBy: [other === "user" ? "unknown" : "later_session"],
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a file nobody should trust", () => {
  const forged = (left: string | null) => {
    const [a, b] = pair();
    save(a, { decisions: [user(leaves(0))], nextSteps: [WEB] });
    const file = fileOf(a);
    const session = sessionOf(a);
    const decisions = file.tables.session_decisions.map((row) =>
      row.session_id === session && row.text === TOTALS ? { ...row, left_json: left } : row,
    );
    return { b, bundle: { ...file, tables: { ...file.tables, session_decisions: decisions } } as ProjectDataExport };
  };
  it.each([
    ["the text null", "null", "unknown"],
    ["no value", null, "unknown"],
    ["an item of no Session here", '{"items":["11111111-1111-4111-8111-111111111111"]}', "unknown"],
  ])("reads %s as not known", (_, left, state) => {
    const { b, bundle } = forged(left);
    take(b, bundle);
    expect(stateOf(b)).toBe(state);
  });
  it.each([
    ["{}"],
    ["[]"],
    ['{"items":"x"}'],
    ['{"items":[1]}'],
    ['{"items":[],"rule":false}'],
    // The column takes JSON alone: the text is held as a JSON text.
    ["x", '"x"'],
  ])("keeps the text %s, which nobody can read, as not known", (left, stored = left) => {
    const { b, bundle } = forged(left);
    take(b, bundle);
    expect(stateOf(b)).toBe("unknown");
    expect(b.db.prepare("SELECT left_json FROM session_decisions WHERE text = ?").get(TOTALS)).toEqual({
      left_json: stored,
    });
  });
  it("does not read an item of another Session as its own", () => {
    const [a, b] = pair();
    save(a, { decisions: [user(leaves(0))], nextSteps: [WEB] });
    const other = String(a.db.prepare("SELECT id FROM sessions WHERE title = 'Other'").get()!.id);
    const file = fileOf(a);
    const session_decisions = file.tables.session_decisions.map((row) =>
      row.text === TOTALS ? { ...row, session_id: other, position: 0 } : row,
    );
    let state = "refused";
    try {
      take(b, { ...file, tables: { ...file.tables, session_decisions } } as ProjectDataExport);
      state = stateOf(b);
    } catch (error) {
      console.info("other Session:", (error as Error).message.slice(0, 200));
    }
    expect(["refused", "unknown"]).toContain(state);
  });
});
