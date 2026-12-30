// Who made a decision is part of what its Session says and is shown with a question about it: a person who chose a side
// has that side's, whichever of two rows of the same words stays.
import { afterAll, describe, expect, it, vi } from "vitest";
import { importAnswered } from "./chosen.js";
import { both, inBothOrders, listing } from "./ids.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

afterAll(cleanup);
type Origin = "agent_autonomous" | "user_requested";
let sent = 0;
function list(pc: Pc, ...decisions: Array<[string, Origin]>): void {
  const result = listing(pc.name, () =>
    pc.store.updateSessionWorkSummary(
      {
        sessionId: String(row(pc, "sessions", "title = 'Title 0'").id),
        idempotencyKey: `list-${(sent += 1)}`,
        mode: "patch",
        workSummary: { decisions: decisions.map(([text, origin]) => ({ text, origin })) },
      } as never,
      "web",
    ),
  );
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}
const makers = (pc: Pc) =>
  pc.db
    .prepare("SELECT text, origin FROM session_decisions WHERE retired_at IS NULL ORDER BY position")
    .all()
    .map(({ text, origin }) => `${String(text)} ${String(origin)}`);
const take = (to: Pc, from: Pc, side: "file" | "local") => {
  const { rows } = importAnswered(to, fileOf(from), "newer-wins", () => side);
  return rows.map(({ table, fields }) => `${table} ${fields.map(({ field }) => field).join()}`);
};

describe("who made a decision both list in the same words", () => {
  it("M: goes to the computer that changed nothing, though the words were gone in between", () => {
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      list(a, ["Ask first.", "agent_autonomous"]);
      list(a, ["Keep it dry.", "user_requested"]);
      return [take(b, a, "file"), makers(b), take(a, b, "file"), makers(a)].map((each) => each.join()).join(" | ");
    });
    expect(seen).toEqual(both(" | Keep it dry. user_requested |  | Keep it dry. user_requested"));
  });

  it.each(["file", "local"] as const)("M: is what a person chose: %s", (side) => {
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      list(a, ["Use steel.", "agent_autonomous"]);
      list(b, ["Use steel.", "user_requested"]);
      return [take(a, b, side), makers(a), take(b, a, side), makers(b)].map((each) => each.join()).join(" | ");
    });
    const chosen = `Use steel. ${side === "file" ? "user_requested" : "agent_autonomous"}`;
    expect(seen).toEqual(both(`sessions decisions | ${chosen} |  | ${chosen}`));
  });

  /** One row on both computers: A corrected who made it, B gave the Session another title. Nothing here is by chance. */
  it("M: is that of the file where a person was shown both and chose the file's Session", () => {
    const a = first("A");
    const b = twin(a, "B");
    list(a, ["Keep it dry.", "user_requested"]);
    b.store.updateSessionTitle({ sessionId: String(row(b, "sessions", "title = 'Title 0'").id), title: "Title 1" });
    const { rows } = importAnswered(a, fileOf(b), "newer-wins", () => "file");
    expect(rows.flatMap(({ fields }) => fields)).toContainEqual({
      field: "decisions",
      local: "Keep it dry.\tuser_requested",
      file: "Keep it dry.\tagent_autonomous",
    });
    expect(row(a, "sessions", "title = 'Title 1'").title).toBe("Title 1");
    expect(makers(a)).toEqual(["Keep it dry. agent_autonomous"]);
  });
});

const decided = (pc: Pc) => row(pc, "session_decisions", "retired_at IS NULL AND text = 'Use steel.'");
const review = (pc: Pc, reviewStatus: "confirmed" | "rejected") =>
  void pc.store.reviewSessionDecision({ decisionId: decided(pc).id!, projectRoot: pc.root, reviewStatus } as never);

describe("a decision both list in the same words, reviewed", () => {
  it.each([
    { reviewed: "local", side: "file" },
    { reviewed: "file", side: "local" },
  ] as const)("M: has the maker that was chosen where the other row was reviewed: $side", ({ reviewed, side }) => {
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      list(a, ["Use steel.", reviewed === "local" ? "agent_autonomous" : "user_requested"]);
      list(b, ["Use steel.", reviewed === "local" ? "user_requested" : "agent_autonomous"]);
      review(reviewed === "local" ? a : b, "confirmed");
      const asked = take(a, b, side);
      return { asked: asked.length, makers: makers(a), review: decided(a).reviewed_by ?? "unreviewed" };
    });
    // The whole side that was chosen, which is the one nobody had reviewed.
    expect(seen).toEqual(both({ asked: 1, makers: ["Use steel. user_requested"], review: "unreviewed" }));
  });

  it("M: loses neither of two reviews that say the opposite unasked", () => {
    const lost = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      for (const pc of [a, b]) list(pc, ["Use steel.", "agent_autonomous"]);
      review(a, "confirmed");
      review(b, "rejected");
      const asked = take(a, b, "local").length > 0;
      return asked || decided(a).review_status === "confirmed" ? "" : `now ${decided(a).review_status}`;
    });
    expect(lost).toEqual(both(""));
  });
});

describe("an open item both list in the same words", () => {
  const next = (pc: Pc) => {
    const result = listing(pc.name, () =>
      pc.store.updateSessionWorkSummary(
        {
          sessionId: String(row(pc, "sessions", "title = 'Title 0'").id),
          idempotencyKey: `items-${(sent += 1)}`,
          mode: "patch",
          workSummary: { nextSteps: ["Oil it."] },
        } as never,
        "web",
      ),
    );
    if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
  };
  const open = (pc: Pc) => row(pc, "outstanding_items", "text = 'Oil it.' AND retired_at IS NULL");

  it("M: is not open again unasked where it was completed here", () => {
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      for (const pc of [a, b]) next(pc);
      a.store.updateOutstandingItemStatus(open(a).id!, "completed", "web");
      return { asked: take(a, b, "local").length, status: open(a).status };
    });
    expect(seen).toEqual(both({ asked: 1, status: "completed" }));
  });
});

describe("the status of an open item that is one row", () => {
  it.each(["file", "local"] as const)("is the one chosen, with the Session or without: %s", (side) => {
    for (const both of [false, true]) {
      const a = first("A");
      const b = twin(a, "B");
      const id = row(a, "outstanding_items", "text = 'Measure the valve.'").id!;
      a.store.updateOutstandingItemStatus(id, "completed", "web");
      b.store.updateOutstandingItemStatus(id, "not_needed", "web");
      if (both)
        for (const pc of [a, b])
          pc.store.updateSessionTitle({
            sessionId: String(row(pc, "sessions", "title = 'Title 0'").id),
            title: pc.name,
          });
      expect(take(a, b, side)).toEqual([...(both ? ["sessions title"] : []), "outstanding_items status"]);
      const chosen = side === "file" ? "not_needed" : "completed";
      expect(row(a, "outstanding_items", `id = '${id}'`).status).toBe(chosen);
      expect(take(b, a, side)).toEqual([]);
      expect(row(b, "outstanding_items", `id = '${id}'`).status).toBe(chosen);
    }
  });
});
