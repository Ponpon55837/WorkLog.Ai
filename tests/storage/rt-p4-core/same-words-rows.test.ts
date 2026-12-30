// Two rows of the same words, and the answers about them, over more than one import: what a person said last on a
// computer stays there unless somebody there is asked, and every computer ends with the same rows.
import { afterAll, describe, expect, it } from "vitest";
import { importAnswered } from "./chosen.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);
type Bundle = ReturnType<typeof fileOf>;
type Side = "file" | "local";
/** Which of two rows has the lower ID is by chance, so each history is played with both. */
const TIMES = 12;
let sent = 0;
function list(pc: Pc, workSummary: { decisions?: string[]; nextSteps?: string[] }): void {
  const result = pc.store.updateSessionWorkSummary({
    sessionId: String(row(pc, "sessions", "title = 'Title 0'").id),
    idempotencyKey: `rows-${(sent += 1)}`,
    mode: "patch",
    workSummary,
  } as never);
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}
const take = (to: Pc, file: Bundle, side: Side) => importAnswered(to, file, "newer-wins", () => side).rows.length;
const item = (pc: Pc) => row(pc, "outstanding_items", "text = 'Oil it.' AND retired_at IS NULL");
const mark = (pc: Pc, status: "completed" | "pending" | "not_needed") =>
  void pc.store.updateOutstandingItemStatus(item(pc).id!, status);
const decision = (pc: Pc) => row(pc, "session_decisions", "text = 'Use steel.' AND retired_at IS NULL");
const review = (pc: Pc, reviewStatus: "confirmed" | "rejected") =>
  void pc.store.reviewSessionDecision({ decisionId: decision(pc).id!, projectRoot: pc.root, reviewStatus } as never);
const lowest = (pc: Pc, other: Pc, of: (pc: Pc) => Record<string, string | null>) =>
  of(pc).id! < of(other).id! ? "lower" : "higher";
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
  it.fails("leaves an item opened again after an answer open, whichever file of the other computer comes in", () => {
    const seen = new Map<string, string>();
    for (let time = 0; time < TIMES; time += 1) {
      const a = first("A");
      const b = twin(a, "B");
      for (const pc of [a, b]) list(pc, { nextSteps: ["Oil it."] });
      const order = lowest(a, b, item);
      mark(a, "completed");
      const file = fileOf(b);
      expect(take(a, file, "local")).toBeGreaterThan(0);
      expect(item(a).status).toBe("completed");
      mark(a, "pending");
      for (const again of [file, fileOf(b)]) {
        const asked = take(a, again, "local");
        seen.set(`${order} ${item(a)?.status}`, String(asked));
      }
      if (seen.size > 1) break;
    }
    expect([...seen.keys()].every((each) => each.endsWith(" pending"))).toBe(true);
    expect(seen.size).toBe(2);
  });

  it.fails("keeps the review taken from a second computer when a third one's older file says the same", () => {
    const seen = new Set<string>();
    for (let time = 0; time < TIMES && seen.size < 2; time += 1) {
      const a = first("A");
      const b = twin(a, "B");
      list(b, { decisions: ["Use steel."] });
      review(b, "confirmed");
      const older = fileOf(twin(b, "C"));
      review(b, "rejected");
      list(a, { decisions: ["Use steel."] });
      review(a, "confirmed");
      const order = lowest(a, b, decision);
      expect(take(b, fileOf(a), "file")).toBeGreaterThan(0);
      expect(decision(b).review_status).toBe("confirmed");
      take(b, older, "local");
      seen.add(`${order} ${decision(b)?.review_status}`);
    }
    expect([...seen].sort()).toEqual(["higher confirmed", "lower confirmed"]);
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
          pc.store.updateOutstandingItemStatus(id, "completed");
          if (other === "pending") pc.store.updateOutstandingItemStatus(id, "pending");
          list(pc, { nextSteps: ["Measure the valve.", "Oil it."], decisions: ["Use steel."] });
        } else list(pc, { nextSteps: ["Oil it."], decisions: ["Use steel."] });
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
