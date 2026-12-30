// Two rows of the same words, and the answers about them, over more than one import: what a person said last on a
// computer stays there unless somebody there is asked, and every computer ends with the same rows.
import { afterAll, describe, expect, it, vi } from "vitest";
import { importAnswered } from "./chosen.js";
import { both, inBothOrders, listing } from "./ids.js";
import { cleanup, fileOf, first, openPc, row, twin, type Pc } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

afterAll(cleanup);
type Bundle = ReturnType<typeof fileOf>;
type Side = "file" | "local";
/** Only what an Agent decided can be reviewed. */
const STEEL = { text: "Use steel.", origin: "agent_autonomous" };
let sent = 0;
function list(pc: Pc, workSummary: { decisions?: object[]; nextSteps?: string[] }): void {
  const result = listing(pc.name, () =>
    pc.store.updateSessionWorkSummary(
      {
        sessionId: String(row(pc, "sessions", "title = 'Title 0'").id),
        idempotencyKey: `rows-${(sent += 1)}`,
        mode: "patch",
        workSummary,
      } as never,
      "web",
    ),
  );
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}
const take = (to: Pc, file: Bundle, side: Side) => importAnswered(to, file, "newer-wins", () => side).rows.length;
const item = (pc: Pc) => row(pc, "outstanding_items", "text = 'Oil it.' AND retired_at IS NULL");
const mark = (pc: Pc, status: "completed" | "pending" | "not_needed") =>
  void pc.store.updateOutstandingItemStatus(item(pc).id!, status, "web");
const decision = (pc: Pc) => row(pc, "session_decisions", "text = 'Use steel.' AND retired_at IS NULL");
function review(pc: Pc, reviewStatus: "confirmed" | "rejected"): void {
  const id = String(decision(pc).id);
  pc.store.reviewSessionDecision({ decisionId: id, projectRoot: pc.root, reviewStatus } as never);
  if (decision(pc).review_status !== reviewStatus) throw new Error(`Decision ${id} is not ${reviewStatus}.`);
}
/** The place a row has in the walk of its pages is of each computer. */
const rowsOf = (pc: Pc) =>
  ["outstanding_items", "session_decisions"].map((table) =>
    pc.db
      .prepare(`SELECT * FROM ${table} ORDER BY id`)
      .all()
      .map((each) => ({ ...each, project_id: "", walk_seq: 0 })),
  );

/** Everybody imports everybody, taking the file, until nobody is asked; how many rounds it took. */
function settle(pcs: Pc[]): number {
  for (let round = 1; round <= 6; round += 1) {
    let asked = 0;
    for (const to of pcs) for (const from of pcs) if (to !== from) asked += take(to, fileOf(from), "file");
    if (asked === 0) return round;
  }
  return Infinity;
}

describe("the same words in two rows, over several imports", () => {
  it("leaves an item opened again after an answer open, whichever file of the other computer comes in", () => {
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      for (const pc of [a, b]) list(pc, { nextSteps: ["Oil it."] });
      mark(a, "completed");
      const file = fileOf(b);
      const answered = [take(a, file, "local"), item(a).status];
      mark(a, "pending");
      return [answered, ...[file, fileOf(b)].map((again) => [take(a, again, "local"), item(a)?.status])];
    });
    expect(seen).toEqual(
      both([
        [1, "completed"],
        [0, "pending"],
        [0, "pending"],
      ]),
    );
  });

  it("keeps the review taken from a second computer when a third one's older file says the same", () => {
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      list(b, { decisions: [STEEL] });
      review(b, "confirmed");
      const older = fileOf(twin(b, "C"));
      review(b, "rejected");
      list(a, { decisions: [STEEL] });
      review(a, "confirmed");
      const answered = [take(b, fileOf(a), "file"), decision(b).review_status];
      take(b, older, "local");
      return [...answered, decision(b)?.review_status];
    });
    expect(seen).toEqual(both([1, "confirmed", "confirmed"]));
  });

  /** One story to its end: two states of one text, an answer, a restart, and what the other computer does after that. */
  it.each(["completed", "pending"] as const)("keeps an item answered as not needed, %s there", (theirs) => {
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      for (const pc of [a, b]) list(pc, { nextSteps: ["Oil it."] });
      mark(a, "not_needed");
      if (theirs === "completed") mark(b, "completed");
      const file = fileOf(b);
      const answered = [take(a, file, "local"), item(a).status];

      a.store.close();
      const again = openPc("A", a.path, a.projectId);
      const held = JSON.stringify(rowsOf(again));
      const { rows, result } = importAnswered(again, file, "newer-wins", () => "file");
      const same = [rows.length, result.conflictDetails.length, JSON.stringify(rowsOf(again)) === held];

      b.store.updateSessionTitle({ sessionId: String(row(b, "sessions", "title = 'Title 0'").id), title: "Title 1" });
      take(again, fileOf(b), "local");
      const kept = item(again).status;

      // Opened by a person on B, which has not seen the answer: said in the row there, so it is asked here.
      if (theirs === "pending") mark(b, "completed");
      mark(b, "pending");
      const opened = [take(again, fileOf(b), "file"), item(again).status];

      // B holds what A answers now and closes and opens the item: a later word of the same row, which needs no question.
      mark(again, "not_needed");
      take(b, fileOf(again), "file");
      const taken = item(b).status;
      mark(b, "pending");
      return { answered, same, kept, opened, taken, later: [take(again, fileOf(b), "local"), item(again).status] };
    });
    const ends = { kept: "not_needed", opened: [1, "pending"], taken: "not_needed", later: [0, "pending"] };
    expect(seen).toEqual(both({ answered: [1, "not_needed"], same: [0, 0, true], ...ends }));
  });
});

/**
 * B's row came here, left the list, and the words were listed again as the row A had first. An import of B's file then
 * reads B's row as closed when it says which row stays, and as open when it writes that row.
 */
describe("a row of the file that had left the list here", () => {
  it("is of the same words as the listed one, and the same file again writes nothing", () => {
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      for (const pc of [a, b]) list(pc, { nextSteps: ["Oil it."] });
      const own = item(a).id;
      take(a, fileOf(b), "file");
      list(a, { nextSteps: [] });
      list(a, { nextSteps: ["Oil it."] });
      const relisted = item(a).id === own;
      b.store.updateSessionTitle({ sessionId: String(row(b, "sessions", "title = 'Title 0'").id), title: "Title 1" });
      const file = fileOf(b);
      const asked = take(a, file, "file");
      const held = rowsOf(a);
      const again = take(a, file, "file");
      return {
        relisted,
        asked,
        again,
        status: item(a).status,
        same: JSON.stringify(rowsOf(a)) === JSON.stringify(held),
      };
    });
    for (const each of Object.values(seen))
      expect(each).toMatchObject({ asked: 1, again: 0, status: "pending", same: true });
  });
});

describe("a row that had left the list here, and was said again there", () => {
  it.each(["local", "file"] as const)("does not close the listed one of the same state, answered %s", (side) => {
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      for (const pc of [a, b]) list(pc, { nextSteps: ["Oil it."] });
      take(a, fileOf(b), "file");
      for (const nextSteps of [[], ["Oil it."]]) list(a, { nextSteps });
      for (const status of ["completed", "pending"] as const) mark(b, status);
      const file = fileOf(b);
      take(a, file, side);
      const held = item(a).status;
      const again = take(a, file, side);
      take(b, fileOf(a), side);
      return [held, again, item(a).status, item(b).status];
    });
    expect(seen).toEqual(both(["pending", 0, "pending", "pending"]));
  });
});

describe.each([2, 3])("answers on %i computers", (count) => {
  it.each(["local", "file"] as const)("end in the same rows everywhere, times included: %s first", (side) => {
    for (const other of ["completed", "pending"] as const) {
      const a = first("A");
      const pcs = [a, ...["B", "C"].slice(0, count - 1).map((name) => twin(a, name))];
      const id = row(a, "outstanding_items", "text = 'Measure the valve.'").id!;
      // The last one's list drops the item; the others say something of it, and all list the same words apart.
      pcs.forEach((pc, i) => {
        if (i < count - 1) {
          pc.store.updateOutstandingItemStatus(id, "completed", "web");
          if (other === "pending") pc.store.updateOutstandingItemStatus(id, "pending", "web");
          list(pc, { nextSteps: ["Measure the valve.", "Oil it."], decisions: [STEEL] });
        } else list(pc, { nextSteps: ["Oil it."], decisions: [STEEL] });
        review(pc, i % 2 ? "rejected" : "confirmed");
        mark(pc, i % 2 ? "not_needed" : "completed");
      });
      for (let round = 0; round < 3; round += 1)
        for (const to of pcs) for (const from of pcs) if (to !== from) take(to, fileOf(from), side);
      expect(settle(pcs)).toBeLessThan(6);
      for (const pc of pcs.slice(1)) expect(rowsOf(pc)).toEqual(rowsOf(a));
    }
  });
});
