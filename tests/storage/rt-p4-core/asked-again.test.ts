// The shortest histories of what the random ones of `chosen.test.ts` stopped at, seeds 221 and 249.
import { afterAll, describe, expect, it, vi } from "vitest";
import { importAnswered } from "./chosen.js";
import { both, inBothOrders, listing } from "./ids.js";
import { later } from "./seven.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

afterAll(cleanup);
const [DRY, STEEL, VALVE] = ["Keep it dry.", "Use steel.", "Measure the valve."];
const AGENT = "agent_autonomous";
let sent = 0;
function list(pc: Pc, decisions: Array<{ text: string; origin: string }>, nextSteps: string[]): void {
  const result = listing(pc.name, () =>
    pc.store.updateSessionWorkSummary(
      {
        sessionId: String(row(pc, "sessions", "title = 'Title 0'").id),
        idempotencyKey: `again-${(sent += 1)}`,
        mode: "patch",
        workSummary: { decisions, nextSteps },
      } as never,
      "web",
    ),
  );
  expect(result.outcome).toBe("work_summary_updated");
  later();
}
function confirm(pc: Pc, text: string): void {
  const { id } = row(pc, "session_decisions", `text = '${text}' AND retired_at IS NULL`);
  const input = { decisionId: String(id), projectRoot: pc.root, reviewStatus: "confirmed" };
  expect(pc.store.reviewSessionDecision(input as never).outcome).toBe("session_decision_reviewed");
  later();
}
const take = (to: Pc, from: Pc, side: "file" | "local" | "undecided") =>
  importAnswered(to, fileOf(from), "newer-wins", () => side).rows.map(({ table }) => table);

describe("an answer that chose between two rows of the same words", () => {
  /** A and C list the same new decision, each as a row of its own, and only A keeps the item off its list. */
  const answered = (judged: boolean) => {
    const a = first("A");
    const [b, c] = [twin(a, "B"), twin(a, "C")];
    const decisions = [DRY, STEEL].map((text) => ({ text, origin: AGENT }));
    list(a, decisions, []);
    if (judged) confirm(a, STEEL);
    list(c, decisions, [VALVE]);
    return [take(b, a, "undecided"), take(a, c, "file"), take(b, a, "file"), take(b, a, "file")];
  };

  it("is not asked for again where nobody judged either row", () => {
    expect(inBothOrders(() => answered(false))).toEqual(both([[], ["sessions"], [], []]));
  });

  // Known: B holds nothing A had not seen, as the counts of the Session and of the row A judged say. The Session is
  // asked about all the same, and so is the item, whose status the list taken on A changed without a count. To ask
  // nothing there leaves two computers with different lists in other histories (seeds 6 and 8 to 10 of
  // `same-words-random.test.ts`), so both rules are to be decided together, in an issue of their own.
  it.fails("is not asked for again on a computer that holds only what was answered", () => {
    expect(inBothOrders(() => answered(true))).toEqual(both([[], ["sessions"], [], []]));
  });
});

it.each(["file", "local"] as const)("brings a review of another maker's decision with the Session, by %s", (side) => {
  const a = first("A");
  const [b, c] = [twin(a, "B"), twin(a, "C")];
  confirm(b, DRY);
  list(b, [{ text: DRY, origin: "user_requested" }], [VALVE]);
  c.store.updateSessionTitle({ sessionId: String(row(c, "sessions", "title = 'Title 0'").id), title: "Title C" });
  later();
  const review = () => Boolean(row(c, "session_decisions").reviewed_at);
  expect([take(c, b, "undecided"), review()]).toEqual([["sessions"], false]);
  expect([take(c, b, side), review()]).toEqual([["sessions"], true]);
  expect(take(c, b, "undecided")).toEqual([]);
});
