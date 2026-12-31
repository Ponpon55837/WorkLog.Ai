// Red team of #747 on one computer: one test a way to write, each with the answer a person would give. `it.fails` are
// the findings of the report that still stand: each has the right answer, and becomes an ordinary test with the fix.
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkSummaryDecisionInput } from "../../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { fixture } from "../../helpers/repro-fixture.js";

const TOTALS = "Show the true total on every list.";
const OTHER = "Keep every list short.";
const WEB = "Give the web list its total";
const AGENT = "Give the Agent list its total";
const SORT = "Sort the exported rows by date";
const START = Date.UTC(2026, 0, 5, 9);
const DAY = 86_400_000;
type Summary = { decisions?: WorkSummaryDecisionInput[]; nextSteps?: string[] };
const open = (...steps: number[]) => ({ places: steps.map((nextStep) => ({ place: `Place ${nextStep}`, nextStep })) });
const FINISHED = { places: [{ place: "The list" }] };
const user = (said: Partial<WorkSummaryDecisionInput> = {}, text = TOTALS): WorkSummaryDecisionInput => ({
  text,
  origin: "user_requested",
  ...said,
});

function world() {
  const { store, db, project } = fixture({ onDisk: true });
  const { root } = project("demo");
  let writes = 0;
  const request = (key: string, workSummary: Summary, more: object = {}) =>
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: "Fictional work.",
      workSummary: { outcomes: [], scope: [], verification: [], decisions: [], nextSteps: [], ...workSummary },
      changedFiles: [],
      verification: { status: "passed" },
      ...more,
    } as never);
  const save = (workSummary: Summary, more: object = {}) => {
    const result = request(`save-${(writes += 1)}`, workSummary, more);
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    return result.session.id;
  };
  const update = (
    sessionId: string,
    idempotencyKey: string,
    workSummary: Summary,
    mode: "patch" | "replace" = "patch",
  ) => store.updateSessionWorkSummary({ sessionId, idempotencyKey, mode, workSummary } as never, "agent");
  const patch = (sessionId: string, workSummary: Summary) => {
    const result = update(sessionId, `patch-${(writes += 1)}`, workSummary);
    expect(result.outcome).toBe("work_summary_updated");
    return result;
  };
  const edit = (sessionId: string, workSummary: Summary, idempotencyKey = `edit-${(writes += 1)}`) => {
    const baseVersion = store.getSessionDetail(sessionId)!.session.writeRevision!;
    return store.saveSessionEdits({ sessionId, idempotencyKey, baseVersion, workSummary } as never, "web").outcome;
  };
  const itemOf = (text: string) => String(db.prepare("SELECT id FROM outstanding_items WHERE text = ?").get(text)!.id);
  const followUpOf = (text = TOTALS) => {
    const list = store.listSessionDecisions({ origin: "user_requested", status: "all" });
    if (list.outcome !== "session_decisions") throw new Error(list.outcome);
    return list.items.find((item) => item.text === text)?.followUp;
  };
  const stateOf = (text = TOTALS) => followUpOf(text)?.state;
  const rows = () =>
    JSON.stringify(
      ["sessions", "session_decisions", "outstanding_items", "outstanding_item_events"].map((table) =>
        db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
      ),
    );
  return { store, db, root, request, save, update, patch, edit, itemOf, followUpOf, stateOf, rows };
}

describe("H1, mended: a step a write adds without a new item", () => {
  /** A decision said to be done after the only step left the list. */
  const settled = () => {
    const made = world();
    const id = made.save({ decisions: [user()], nextSteps: [WEB] });
    made.patch(id, { nextSteps: [] });
    made.patch(id, { decisions: [user(FINISHED)] });
    expect(made.stateOf()).toBe("done");
    return { ...made, id };
  };
  it("doubts a decision the write does not speak of where the step comes back", () => {
    const { id, patch, stateOf } = settled();
    const answer = patch(id, { nextSteps: [WEB] });
    expect([stateOf(), "decisionsUnsaid" in answer]).toEqual(["unknown", true]);
  });
  it("doubts it where the editor of the App brings the step back", () => {
    const { id, edit, stateOf } = settled();
    expect(edit(id, { nextSteps: [WEB] })).toBe("session_edits_saved");
    expect(stateOf()).toBe("unknown");
  });
  it("doubts it where the whole summary is written again with the step", () => {
    const { id, update, stateOf } = settled();
    const whole = { outcomes: [], scope: [], verification: [], decisions: [user()], nextSteps: [WEB] };
    expect(update(id, "whole", whole, "replace").outcome).toBe("work_summary_updated");
    expect(stateOf()).toBe("unknown");
  });
  it.each<[string, string[], string[], string]>([
    ["has the same list", [WEB, SORT], [WEB, SORT], "done"],
    ["turns the list round", [WEB, SORT], [SORT, WEB], "done"],
    ["lets every step go", [WEB, SORT], [], "done"],
    ["lists one step once where it was listed twice", [WEB, WEB], [WEB], "done"],
    ["lists one step twice", [WEB], [WEB, WEB], "unknown"],
    ["trades one step for another", [WEB, SORT], [WEB, "Tell the readers of the change"], "unknown"],
  ])("doubts it only for more open work: a write that %s", (_what, before, after, state) => {
    for (const way of ["patch", "edit"] as const) {
      const { save, patch, edit, stateOf } = world();
      const id = save({ decisions: [user(FINISHED)], nextSteps: before });
      if (way === "patch") patch(id, { nextSteps: after });
      else edit(id, { nextSteps: after });
      expect([way, stateOf()]).toEqual([way, state]);
    }
  });
});

describe("M: which event closed an item", () => {
  it.each(["a Session", "a person"] as const)("is the last one where %s closed it before", (who) => {
    const { store, save, itemOf, stateOf } = world();
    const at = (day: number) => ({ completedAt: new Date(START + day * DAY).toISOString() });
    save({ decisions: [user(open(0))], nextSteps: [WEB] }, at(0));
    const item = itemOf(WEB);
    if (who === "a person") store.updateOutstandingItemStatus(item, "completed", "web");
    else save({}, { ...at(5), resolvedOutstandingItemIds: [item] });
    store.updateOutstandingItemStatus(item, "pending", "web");
    // Work of an earlier day is recorded late, and then taken back.
    const last = save({}, { ...at(2), resolvedOutstandingItemIds: [item] });
    expect(stateOf()).toBe("done");
    store.setSessionVoid({ sessionId: last, voided: true, reason: "A mistake." });
    expect(stateOf()).toBe("unknown");
  });
});

describe("the last event of an item", () => {
  afterEach(() => vi.useRealTimers());
  it("is of the change that stands, and of its time, whoever wrote it and with a clock that was set back", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: START + 30 * DAY });
    const { store, db, save, patch, itemOf } = world();
    const late = (day: number) => ({ completedAt: new Date(START + day * DAY).toISOString() });
    const id = save({ nextSteps: [WEB, SORT] }, late(0));
    const [item, other] = [itemOf(WEB), itemOf(SORT)];
    const evidence = save({}, late(1));
    const projectId = String(db.prepare("SELECT project_id FROM outstanding_items").get()!.project_id);
    const reopen = () => store.updateOutstandingItemStatus(item, "pending", "web");
    const agree = (what: string) => {
      const read = db.prepare(`SELECT i.status, i.updated_at AS changed, e.to_status AS told, e.created_at AS at
        FROM outstanding_items i JOIN outstanding_item_events e ON e.item_id = i.id
        WHERE i.id = ? ORDER BY e.created_at DESC, e.id DESC LIMIT 1`);
      for (const each of [item, other]) {
        const { status, changed, told, at } = read.get(each)!;
        expect([what, told, at]).toEqual([what, status, changed]);
      }
    };
    const cleanup = () => {
      const made = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: "ask" });
      if (made.outcome !== "outstanding_cleanup_request_created") throw new Error(made.outcome);
      const sent = {
        requestId: made.request.id,
        idempotencyKey: "review",
        examinedItemIds: [item],
        proposals: [{ itemId: item, status: "completed", reason: "Checked.", evidenceSessionIds: [evidence] }],
      };
      store.submitOutstandingCleanupProposals(sent as never);
    };
    const ways: Array<[string, () => unknown]> = [
      ["a late Session", () => save({}, { ...late(2), resolvedOutstandingItemIds: [item] })],
      [
        "one that takes its place",
        () => save({ nextSteps: [AGENT] }, { ...late(3), supersededOutstandingItemIds: [item] }),
      ],
      ["a batch", () => store.batchUpdateOutstandingItemStatus({ itemIds: [item, other], status: "completed" })],
      ["leaving the list", () => patch(id, { nextSteps: [SORT] })],
      ["coming back", () => patch(id, { nextSteps: [WEB, SORT] })],
      [
        "its own Session",
        () => store.resolveOutstandingItems({ sessionId: id, resolvedOutstandingItemIds: [item] } as never),
      ],
      ["a cleanup", cleanup],
    ];
    for (const [what, write] of ways) {
      // Every write finds a row of a later day than its own.
      vi.setSystemTime(Date.now() - DAY);
      if (what !== "coming back") reopen();
      const before = String(db.prepare("SELECT status FROM outstanding_items WHERE id = ?").get(item)!.status);
      agree(`before ${what}`);
      write();
      expect([what, db.prepare("SELECT status FROM outstanding_items WHERE id = ?").get(item)!.status]).not.toEqual([
        what,
        before,
      ]);
      agree(what);
    }
  });
});

describe("M4, mended: a decision that is listed twice", () => {
  const SAME = `  ${TOTALS.replace(" the ", "  the ")} `;
  it.each(["patch", "replace", "edit"] as const)("keeps its open part where one stays, by %s", (way) => {
    for (const [first, second] of [
      [FINISHED, open(0)],
      [open(0), FINISHED],
      [open(0), {}],
    ]) {
      const { save, update, edit, stateOf } = world();
      const id = save({ decisions: [user(first), user(second)], nextSteps: [WEB] });
      const decisions = [user({}, SAME.trim())];
      if (way === "edit") expect(edit(id, { decisions })).toBe("session_edits_saved");
      else update(id, "less", { outcomes: [], scope: [], verification: [], decisions, nextSteps: [WEB] } as never, way);
      expect(stateOf(SAME.trim()) ?? stateOf()).toBe("open");
    }
  });
  it("is asked no more once the one that stays is said anew, and closes with the item", () => {
    const { store, save, patch, itemOf, stateOf } = world();
    const id = save({ decisions: [user(FINISHED), user(open(0))], nextSteps: [WEB] });
    patch(id, { decisions: [user()] });
    store.updateOutstandingItemStatus(itemOf(WEB), "completed", "web");
    expect(stateOf()).toBe("done");
    store.updateOutstandingItemStatus(itemOf(WEB), "pending", "web");
    patch(id, { decisions: [user(FINISHED)] });
    expect(stateOf()).toBe("done");
  });
});

describe("M: an answer that is not of the step it was given for", () => {
  it("doubts it where another step is written over the one that was there", () => {
    const { save, patch, stateOf } = world();
    const id = save({ decisions: [user(FINISHED), user(open(0), OTHER)], nextSteps: [WEB] });
    patch(id, { nextSteps: [AGENT] });
    expect(stateOf()).toBe("unknown");
  });
  it("does not read as done once the step it left is written over by another", () => {
    const { store, save, patch, itemOf, stateOf } = world();
    const id = save({ decisions: [user(open(0))], nextSteps: [WEB] });
    patch(id, { nextSteps: [AGENT] });
    store.updateOutstandingItemStatus(itemOf(AGENT), "completed", "web");
    expect(stateOf()).toBe("unknown");
  });
  it("does not lose the open part of a decision that was listed twice", () => {
    const { save, patch, stateOf } = world();
    const id = save({ decisions: [user(FINISHED), user(open(0))], nextSteps: [WEB] });
    patch(id, { decisions: [user()] });
    expect(["open", "unknown"]).toContain(stateOf());
  });
  it.fails("L: does not read as done where a write says it still leaves a step that was once done", () => {
    const { store, save, patch, itemOf, stateOf } = world();
    const id = save({ decisions: [user(open(0))], nextSteps: [WEB] });
    store.updateOutstandingItemStatus(itemOf(WEB), "completed", "web");
    patch(id, { nextSteps: [] });
    patch(id, { decisions: [user(open(0))], nextSteps: [WEB] });
    expect(["open", "unknown"]).toContain(stateOf());
  });
});

describe("the place of a step", () => {
  it.each(["save", "patch"] as const)("is the one it has in the request, also after one listed twice: %s", (way) => {
    const { save, patch, stateOf, followUpOf } = world();
    const nextSteps = [WEB, WEB, ` ${SORT} `, AGENT];
    const summary = { decisions: [user(open(3)), user(open(1), OTHER)], nextSteps };
    if (way === "save") save(summary);
    else patch(save({ decisions: [user()], nextSteps: [AGENT] }), summary);
    expect(followUpOf()!.parts).toMatchObject([{ state: "open", text: AGENT }]);
    expect(followUpOf(OTHER)!.parts).toMatchObject([{ state: "open", text: WEB }]);
    expect(stateOf()).toBe("open");
  });
  it("is that of the save that completes a start record with another list", () => {
    const { request, stateOf, followUpOf } = world();
    const began = { verification: { status: "in_progress" } };
    request("one", { decisions: [user(open(0)), user(FINISHED, OTHER)], nextSteps: [WEB] }, began);
    expect(request("one", { decisions: [user(open(1)), user({}, OTHER)], nextSteps: [SORT, AGENT] }).outcome).toBe(
      "finalized",
    );
    expect(followUpOf()!.parts).toMatchObject([{ state: "open", text: AGENT }]);
    expect(stateOf(OTHER)).toBe("unknown");
  });
});

describe("a decision that leaves its list and comes back", () => {
  it("says nothing until it is said again, whatever was added meanwhile", () => {
    const { save, patch, stateOf } = world();
    const id = save({ decisions: [user(FINISHED), user(FINISHED, OTHER)], nextSteps: [] });
    patch(id, { decisions: [user({}, OTHER)] });
    patch(id, { nextSteps: [WEB] });
    patch(id, { decisions: [user(), user({}, OTHER)] });
    expect([stateOf(), stateOf(OTHER)]).toEqual(["unknown", "unknown"]);
  });
});

describe("the same request again", () => {
  it("is known to be the same, and changes nothing a later write said", () => {
    const { request, patch, rows, stateOf } = world();
    const summary = { decisions: [user(open(0))], nextSteps: [WEB] };
    const first = request("one", summary);
    if (first.outcome !== "finalized") throw new Error(first.outcome);
    patch(first.session.id, { decisions: [user(FINISHED)] });
    const once = rows();
    expect(request("one", summary)).toMatchObject({ outcome: "finalized", duplicate: true });
    expect([rows(), stateOf()]).toEqual([once, "done"]);
  });
  it("is not the same with another answer, whichever way it is written", () => {
    const { request, save, update, edit, rows } = world();
    request("one", { decisions: [user(FINISHED)], nextSteps: [WEB] });
    const id = save({ decisions: [user()], nextSteps: [WEB] });
    update(id, "two", { decisions: [user(FINISHED)] });
    edit(id, { decisions: [user(FINISHED)] }, "three");
    const once = rows();
    for (const said of [open(0), {}, { ...FINISHED, rule: true as const }]) {
      expect(request("one", { decisions: [user(said)], nextSteps: [WEB] }).outcome).toMatch(/conflict/);
      expect(update(id, "two", { decisions: [user(said)] }).outcome).toMatch(/conflict/);
      expect(edit(id, { decisions: [user(said)] }, "three")).not.toBe("session_edits_saved");
    }
    expect(rows()).toBe(once);
  });
  it("is known where it was sent before a decision could say what is left", () => {
    const { request, patch, rows } = world();
    const summary = { decisions: [user()], nextSteps: [WEB] };
    const first = request("one", summary);
    if (first.outcome !== "finalized") throw new Error(first.outcome);
    patch(first.session.id, { nextSteps: [WEB, SORT] });
    const once = rows();
    expect(request("one", summary)).toMatchObject({ outcome: "finalized", duplicate: true });
    expect(rows()).toBe(once);
  });
});

describe("a write that is cut short", () => {
  it.each(["finalize", "patch", "edit"] as const)("leaves no row behind, and the next try has all of it: %s", (way) => {
    const { db, request, save, update, edit, rows, stateOf } = world();
    const id = save({ decisions: [user(FINISHED)], nextSteps: [WEB] });
    const summary = { decisions: [user(open(0))], nextSteps: [SORT] };
    const write = () => {
      if (way === "finalize") return request("again", { ...summary, decisions: [user(open(0), OTHER)] }).outcome;
      return way === "patch" ? update(id, "again", summary).outcome : edit(id, summary, "again");
    };
    const before = rows();
    db.exec(
      "CREATE TEMP TRIGGER cut BEFORE UPDATE OF left_json ON main.session_decisions BEGIN SELECT RAISE(ABORT, 'cut'); END",
    );
    expect(write).toThrow("cut");
    expect(rows()).toBe(before);
    db.exec("DROP TRIGGER cut");
    expect(["finalized", "work_summary_updated", "session_edits_saved"]).toContain(write());
    expect(stateOf(way === "finalize" ? OTHER : TOTALS)).toBe("open");
  });
  it("is refused where another program wrote the Session in between", () => {
    const { store, db, save, stateOf } = world();
    const id = save({ decisions: [user()], nextSteps: [WEB] });
    const baseVersion = store.getSessionDetail(id)!.session.writeRevision!;
    const other = new WorkIntelligenceStore(String(db.location()));
    try {
      const write = (by: WorkIntelligenceStore, key: string, said: object) =>
        by.saveSessionEdits(
          {
            sessionId: id,
            idempotencyKey: key,
            baseVersion,
            workSummary: { decisions: [user(said)] },
          } as never,
          "web",
        );
      expect(write(other, "theirs", open(0)).outcome).toBe("session_edits_saved");
      expect(write(store, "mine", FINISHED).outcome).not.toBe("session_edits_saved");
      expect(stateOf()).toBe("open");
    } finally {
      other.close();
    }
  });
});

describe("other ways to touch a Session", () => {
  it("keep what was said: metadata, title, evidence, void and back, a backup", () => {
    const { store, db, root, save, stateOf } = world();
    const id = save({ decisions: [user(open(0)), user(FINISHED, OTHER)], nextSteps: [WEB] });
    const left = () => JSON.stringify(db.prepare("SELECT left_json FROM session_decisions ORDER BY id").all());
    const once = left();
    store.updateSessionTitle({ sessionId: id, title: "Another title" });
    store.applyMetadataBackfill({ updates: [{ sessionId: id, changedFiles: ["src/list.ts"] }] });
    store.attachEvidence({ sessionId: id, kind: "test", reference: "run", summary: "Passed." });
    store.setSessionVoid({ sessionId: id, voided: true, reason: "A mistake." });
    expect(stateOf()).toBeUndefined();
    store.setSessionVoid({ sessionId: id, voided: false });
    expect([left(), stateOf(), stateOf(OTHER)]).toEqual([once, "open", "done"]);
    const path = join(root, "copy.sqlite");
    store.exportTo(path);
    const copy = new WorkIntelligenceStore(path);
    try {
      expect(copy.listSessionDecisions({ followUp: "open" })).toMatchObject({ total: 1 });
    } finally {
      copy.close();
    }
  });
  it("take what was said along with a Session that is deleted for good", () => {
    const { store, db, save } = world();
    const id = save({ decisions: [user(open(0))], nextSteps: [WEB] });
    store.setSessionVoid({ sessionId: id, voided: true, reason: "A mistake." });
    expect(store.deleteSession(id).outcome).toBe("session_deleted");
    expect(db.prepare("SELECT COUNT(*) AS n FROM session_decisions").get()!.n).toBe(0);
    expect(store.listSessionDecisions({ origin: "user_requested", status: "all" })).toMatchObject({ total: 0 });
  });
});
