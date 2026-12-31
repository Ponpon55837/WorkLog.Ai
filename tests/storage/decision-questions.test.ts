// What a save asks about the decisions it sent: who made one sent as plain text, and whether places that are all files
// this work changed are every place there is. Read off the rows, never stored.
import { describe, expect, it } from "vitest";
import type { WorkSummaryDecisionEntry, WorkSummaryDecisionPlace } from "../../packages/core/src/index.js";
import { fixture } from "../helpers/repro-fixture.js";

const TOTALS = "Show the true total on every list.";
const AGENT = "Give the Agent list its total";
const CHANGED = ["apps/web/src/list.ts", "packages/demo/src/totals.ts"];

const user = (places?: WorkSummaryDecisionPlace[], text = TOTALS): WorkSummaryDecisionEntry => ({
  text,
  origin: "user_requested",
  ...(places ? { places } : {}),
});
const at = (...places: string[]) => user(places.map((place) => ({ place })));

function world() {
  const { store, db, project } = fixture();
  const { root } = project("demo");
  const save = (decisions: WorkSummaryDecisionEntry[], more: object = {}, idempotencyKey = "save") => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey,
      title: "Totals",
      summary: "Fictional work.",
      completedAt: "2026-01-05T09:00:00.000Z",
      workSummary: { outcomes: [], scope: [], decisions, verification: [], nextSteps: [AGENT] },
      changedFiles: CHANGED,
      verification: { status: "passed" },
      ...more,
    });
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    return result;
  };
  const update = (idempotencyKey: string, workSummary: object, sessionId = save([]).session.id) => {
    const input = { sessionId, idempotencyKey, mode: "patch" as const, workSummary };
    const result = store.updateSessionWorkSummary(input, "agent");
    if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
    return result;
  };
  /** Every row of every table. */
  const rows = () =>
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name")
      .all()
      .map(({ name }) => [name, db.prepare(`SELECT * FROM "${String(name)}"`).all()]);
  return { db, save, update, rows };
}
const asked = ({ decisionsUnsaid, originUnsaid, placesAllChanged }: ReturnType<ReturnType<typeof world>["save"]>) => ({
  ...(decisionsUnsaid ? { decisionsUnsaid } : {}),
  ...(originUnsaid ? { originUnsaid } : {}),
  ...(placesAllChanged ? { placesAllChanged } : {}),
});

describe("what a save asks about its decisions", () => {
  it.each<[string, WorkSummaryDecisionEntry[], object]>([
    ["nothing of no decision", [], {}],
    ["who made each one sent as plain text", ["One.", "Two."], { originUnsaid: [0, 1] }],
    [
      "each of a mixed list under one question at most",
      ["One.", user(), { text: "Two.", origin: "agent_autonomous" }, at("list.ts")],
      { originUnsaid: [0], decisionsUnsaid: [1], placesAllChanged: [3] },
    ],
    ["for other places where each is a changed path", [at(...CHANGED)], { placesAllChanged: [0] }],
    ["for other places where a name stands in words", [at("The web list (list.ts)")], { placesAllChanged: [0] }],
    ["for other places where a file of that name is elsewhere", [at("apps/cli/list.ts")], { placesAllChanged: [0] }],
    ["nothing where one place is no changed file", [at("list.ts", "apps/cli/report.ts")], {}],
    ["nothing where a place is named in Chinese", [at("list.ts", "報告的清單")], {}],
    [
      "nothing where one place has a next step",
      [user([{ place: "list.ts" }, { place: "totals.ts", nextStep: 0 }])],
      {},
    ],
    [
      "nothing of a rule for later work alone",
      [{ text: TOTALS, origin: "user_requested", places: [], rule: true }],
      {},
    ],
    [
      "nothing of what the Agent decided",
      [{ text: TOTALS, origin: "agent_autonomous", places: [{ place: "list.ts" }] }],
      {},
    ],
  ])("asks %s", (_what, decisions, questions) => {
    expect(asked(world().save(decisions))).toEqual(questions);
  });

  it("asks for no other place where the work changed no file", () => {
    expect(asked(world().save([at("list.ts")], { changedFiles: [] }))).toEqual({});
  });

  it("asks for no other place where the record holds a folder, which has no file name", () => {
    const { save, update, db } = world();
    const { id } = save([]).session;
    db.prepare("UPDATE sessions SET changed_files_json = '[\"generated/\"]' WHERE id = ?").run(id);
    expect(asked(update("told", { decisions: [at("The report")] }, id) as never)).toEqual({});
  });

  it("asks of the decision at its stored place where a blank one was sent before it", () => {
    expect(asked(world().save([" ", at("list.ts")]))).toEqual({ placesAllChanged: [0] });
  });

  it("asks once in each step of telling, and the request sent again asks what still stands", () => {
    const { save, update } = world();
    const first = save([TOTALS]);
    expect(asked(first)).toEqual({ originUnsaid: [0] });
    const { id } = first.session;
    // Told for the first time, in the files the Session is stored with.
    const told = { decisions: [at("list.ts")] };
    expect(asked(update("told", told, id) as never)).toEqual({ placesAllChanged: [0] });
    expect(asked(save([TOTALS]))).toEqual({});
    // The answer that was lost is asked for again; the question answered is not.
    expect(asked(update("told", told, id) as never)).toEqual({ placesAllChanged: [0] });
    expect(asked(update("searched", told, id) as never)).toEqual({});
    expect(asked(update("left", { decisions: [user([{ place: "list.ts", nextStep: 0 }])] }, id) as never)).toEqual({});
    expect(asked(update("told", told, id) as never)).toEqual({});
  });

  it("asks nobody again who made a decision that is recorded", () => {
    const { save, update } = world();
    const { id } = save([at("The report")]).session;
    expect(asked(update("text", { decisions: [TOTALS] }, id) as never)).toEqual({});
    expect(asked(update("steps", { nextSteps: [] }, id) as never)).toEqual({});
  });

  it("asks nothing of a request sent again that said what was left, once nothing is", () => {
    const { save, update } = world();
    const decisions = [user([{ place: "list.ts", nextStep: 0 }])];
    const { id } = save(decisions).session;
    update("finished", { decisions: [at("list.ts")] }, id);
    expect(asked(save(decisions))).toEqual({});
  });

  it("asks nothing of a request sent again about a decision that has other words by now", () => {
    const { save, update } = world();
    const { id } = save([TOTALS, "Two."]).session;
    update("other", { decisions: ["Another."] }, id);
    expect(asked(save([TOTALS, "Two."]))).toEqual({});
  });

  it("asks of a start record completed with the decision written another way", () => {
    const { save } = world();
    save([TOTALS], { verification: { status: "in_progress" }, completedAt: undefined });
    expect(asked(save(["Show the  true total on every list"]))).toEqual({ originUnsaid: [0] });
  });

  it("asks of a decision with a masked value, and of the same request sent again", () => {
    const { save } = world();
    const secret = [`Use the token sk-${"a1B2".repeat(12)} nowhere.`];
    expect(save(secret).session.workSummary!.decisions[0]).not.toContain("a1B2");
    expect(asked(save(secret))).toEqual({ originUnsaid: [0] });
  });

  it("writes nothing for a request sent again", () => {
    const { save, update, rows } = world();
    const { id } = save([TOTALS, at("list.ts")]).session;
    update("told", { decisions: [at("list.ts")] }, id);
    const before = rows();
    expect(save([TOTALS, at("list.ts")]).duplicate).toBe(true);
    expect(update("told", { decisions: [at("list.ts")] }, id).duplicate).toBe(true);
    expect(rows()).toEqual(before);
  });
});
