// An item a person closed on one computer and the list of its Session closed on another says the same on both. The
// person's word is the one that stays, so a third computer that says something else is a question.
import { afterAll, expect, it } from "vitest";
import { importAnswered } from "./chosen.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

const take = (to: Pc, file: ReturnType<typeof fileOf>) =>
  importAnswered(to, file, "newer-wins", () => "local").rows.map(({ table }) => table);

it.each(["the list's copy arrives", "the person's copy arrives"])("keeps what a person closed: %s", (order) => {
  const a = first("A");
  const [b, c] = [twin(a, "B"), twin(a, "C")];
  const session = String(row(a, "sessions", "title = 'Title 0'").id);
  const item = String(row(a, "outstanding_items", "text = 'Measure the valve.'").id);
  a.store.updateOutstandingItemStatus(item, "not_needed", "web");
  const left = b.store.updateSessionWorkSummary(
    {
      sessionId: session,
      idempotencyKey: "leave",
      mode: "patch",
      workSummary: { nextSteps: [] },
    } as never,
    "web",
  );
  expect(left.outcome).toBe("work_summary_updated");

  // C saw the list that closed the item, not the person who did, and says something else.
  c.store.updateOutstandingItemStatus(item, "completed", "web");
  expect(take(c, fileOf(b))).toEqual(["outstanding_items"]);
  c.store.updateSessionTitle({ sessionId: session, title: "Title 1" });

  const [from, to] = order.startsWith("the list") ? [b, a] : [a, b];
  expect(take(to, fileOf(from))).toEqual([]);
  const asked = take(to, fileOf(c));
  expect({ asked, says: row(to, "outstanding_items", `id = '${item}'`).status }).toEqual({
    asked: ["outstanding_items"],
    says: "not_needed",
  });
});
