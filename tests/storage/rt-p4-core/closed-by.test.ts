// Red team of 8f9bb93d: "only new" counts the file's "not needed", which a person gave, for a row that only left its
// list, and keeps the row as it was. The next list that has the item then opens it over that person's status, unasked.
import { afterAll, describe, expect, it } from "vitest";
import { importAnswered } from "./chosen.js";
import { later } from "./seven.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

const VALVE = "Measure the valve.";
let made = 0;
const item = (pc: Pc) => row(pc, "outstanding_items", `text = '${VALVE}'`);
function list(pc: Pc, nextSteps: string[]): void {
  const sessionId = String(row(pc, "sessions", "title <> 'Other'").id);
  const input = { sessionId, idempotencyKey: `closed-${(made += 1)}`, mode: "patch", workSummary: { nextSteps } };
  expect(pc.store.updateSessionWorkSummary(input as never).outcome).toBe("work_summary_updated");
  later();
}
function take(to: Pc, from: Pc, strategy: "merge" | "newer-wins", streamed = false): string[] {
  const { rows } = importAnswered(to, fileOf(from), strategy, () => "undecided", streamed);
  later();
  return rows.map(({ table }) => table);
}

/** A's list leaves the item out, B's person closes it. A takes B's file or not, lists the item again, and B takes that. */
function listedAgain(first_: "merge" | "newer-wins" | "nothing", streamed = false) {
  const a = first("A");
  const b = twin(a, "B");
  list(a, []);
  b.store.updateOutstandingItemStatus(String(item(b).id), "not_needed");
  later();
  if (first_ !== "nothing") expect(take(a, b, first_, streamed)).toEqual([]);
  list(a, [VALVE]);
  return { asked: take(b, a, "newer-wins", streamed), status: item(b).status };
}

describe("an item a list closed on one computer and a person on the other, then listed again", () => {
  it("is asked of where the first computer never took the file", () => {
    expect(listedAgain("nothing")).toEqual({ asked: ["outstanding_items"], status: "not_needed" });
  });
  it.each([false, true])("stays closed where the newer version was taken, streamed %s", (streamed) => {
    expect(listedAgain("newer-wins", streamed)).toEqual({ asked: [], status: "not_needed" });
  });
  // The finding: B ends pending and nothing was asked on either computer. A plain test once it is mended.
  it.fails.each([false, true])("keeps what the person said where only new rows were taken, streamed %s", (streamed) => {
    expect(listedAgain("merge", streamed).status).toBe("not_needed");
  });
});
