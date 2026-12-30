// An item that left the list of its Session is closed by that list, which nobody said. Once a person was asked about it
// and kept it closed, somebody did: the next file is a question, or leaves it.
import { afterAll, describe, expect, it } from "vitest";
import { importAnswered } from "./chosen.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

const take = (to: Pc, file: ReturnType<typeof fileOf>) =>
  importAnswered(to, file, "newer-wins", () => "local").rows.map(({ table }) => table);

/** Each computer keeps its own answer to the same question; then A gives the Session another title. */
function answeredApart(close: (b: Pc, session: string, item: string) => void, status: "completed" | "pending") {
  const a = first("A");
  const b = twin(a, "B");
  const session = String(row(a, "sessions", "title = 'Title 0'").id);
  const item = String(row(a, "outstanding_items", "text = 'Measure the valve.'").id);
  close(b, session, item);
  a.store.updateOutstandingItemStatus(item, "completed", "web");
  if (status === "pending") a.store.updateOutstandingItemStatus(item, "pending", "web");
  const [ofA, ofB] = [fileOf(a), fileOf(b)];
  expect([take(b, ofA), take(a, ofB)]).toEqual([["outstanding_items"], ["outstanding_items"]]);
  const says = (pc: Pc) => row(pc, "outstanding_items", `id = '${item}'`).status;
  expect([says(a), says(b)]).toEqual([status, "not_needed"]);
  a.store.updateSessionTitle({ sessionId: session, title: "Title 1" });
  return { asked: take(b, fileOf(a)), says: says(b) };
}

describe.each(["completed", "pending"] as const)("an item kept closed here and %s there", (status) => {
  it("M: is not changed unasked where the list had closed it", () => {
    const leave = (b: Pc, sessionId: string) => {
      const result = b.store.updateSessionWorkSummary(
        {
          sessionId,
          idempotencyKey: "leave",
          mode: "patch",
          workSummary: { nextSteps: [] },
        } as never,
        "web",
      );
      if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
    };
    expect(answeredApart(leave, status)).toEqual({ asked: ["outstanding_items"], says: "not_needed" });
  });

  it("is not changed unasked where a person had closed it", () => {
    const close = (b: Pc, _: string, item: string) =>
      void b.store.updateOutstandingItemStatus(item, "not_needed", "web");
    expect(answeredApart(close, status)).toEqual({ asked: ["outstanding_items"], says: "not_needed" });
  });
});
