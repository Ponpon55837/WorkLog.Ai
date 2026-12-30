// The decisions and the items of a Session: a question about one of them, and then another change of the Session.
import { afterAll, describe, expect, it } from "vitest";
import { bring, cleanup, conflicts, fileOf, finalize, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);
const OWN = "title <> 'Other'";
const summary = (decisions: string[], nextSteps: string[]) => ({
  verification: { status: "in_progress" },
  workSummary: {
    outcomes: ["The valve holds."],
    scope: ["src"],
    decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" })),
    verification: ["Checked."],
    nextSteps,
  },
});
const both = summary(["Keep it dry."], ["Measure the valve."]);
const send = (from: Pc, to: Pc) => conflicts(bring(to, fileOf(from)));
const rename = (pc: Pc) =>
  pc.store.updateSessionTitle({ sessionId: String(row(pc, "sessions", OWN).id), title: "By B" });
/** The list without the decision and the item, by a second finalize of the same work. */
const empty = (pc: Pc) =>
  finalize(pc, { ...summary([], []), idempotencyKey: String(row(pc, "sessions", OWN).idempotency_key) });

const SETS = {
  session_decisions: {
    say: (pc: Pc, first: boolean) => {
      const decisionId = String(row(pc, "session_decisions").id);
      const reviewStatus = first ? ("rejected" as const) : ("confirmed" as const);
      const done = pc.store.reviewSessionDecision({ decisionId, projectRoot: pc.root, reviewStatus });
      expect(done.outcome).not.toBe("not_found");
    },
    said: (pc: Pc) => row(pc, "session_decisions")?.review_status,
  },
  outstanding_items: {
    say: (pc: Pc, first: boolean) =>
      void pc.store.updateOutstandingItemStatus(
        String(row(pc, "outstanding_items").id),
        first ? "completed" : "not_needed",
        "web",
      ),
    said: (pc: Pc) => row(pc, "outstanding_items")?.status,
  },
};

describe.each(Object.entries(SETS))("%s", (_table, { say, said }) => {
  it.each([
    ["another title", rename],
    ["a list without it", empty],
  ])("said otherwise on both, then %s on B: what A said stays, or A is told", (_name, change) => {
    const a = first("A", both);
    const b = twin(a, "B");
    say(a, true);
    say(b, false);
    const mine = said(a);
    send(a, b);
    change(b);
    const told = send(b, a);
    expect(said(a) === mine || told.length > 0).toBe(true);
    expect(said(b)).not.toBeUndefined();
  });
  it("said on A alone while B leaves it out: what A said is on both after an exchange, or somebody is told", () => {
    const a = first("A", both);
    const b = twin(a, "B");
    say(a, true);
    const mine = said(a);
    empty(b);
    const told = [...send(b, a), ...send(a, b)];
    expect(told.length > 0 || (said(a) === mine && said(b) === mine)).toBe(true);
  });
});
