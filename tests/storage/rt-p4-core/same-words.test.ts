// A decision listed anew has a row of its own: whose row stands for the same words says who made it.
import { afterAll, describe, expect, it } from "vitest";
import { importAnswered } from "./chosen.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);
type Origin = "agent_autonomous" | "user_requested";
let sent = 0;
function list(pc: Pc, ...decisions: Array<[string, Origin]>): void {
  const result = pc.store.updateSessionWorkSummary({
    sessionId: String(row(pc, "sessions", "title = 'Title 0'").id),
    idempotencyKey: `list-${(sent += 1)}`,
    mode: "patch",
    workSummary: { decisions: decisions.map(([text, origin]) => ({ text, origin })) },
  } as never);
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

/** Of two rows of the same words the lower ID stays, whichever side it is of, so each history is played some times. */
const TIMES = 8;
const played = (history: () => string): string[] => [...new Set(Array.from({ length: TIMES }, history))];

describe("who made a decision both list in the same words", () => {
  it.fails("M: goes to the computer that changed nothing, though the words were gone in between", () => {
    const seen = played(() => {
      const a = first("A");
      const b = twin(a, "B");
      list(a, ["Ask first.", "agent_autonomous"]);
      list(a, ["Keep it dry.", "user_requested"]);
      return [take(b, a, "file"), makers(b), take(a, b, "file"), makers(a)].map((each) => each.join()).join(" | ");
    });
    expect(seen).toEqual([" | Keep it dry. user_requested |  | Keep it dry. user_requested"]);
  });

  it.fails.each(["file", "local"] as const)("M: is what a person chose: %s", (side) => {
    const seen = played(() => {
      const a = first("A");
      const b = twin(a, "B");
      list(a, ["Use steel.", "agent_autonomous"]);
      list(b, ["Use steel.", "user_requested"]);
      return [take(a, b, side), makers(a), take(b, a, side), makers(b)].map((each) => each.join()).join(" | ");
    });
    const chosen = `Use steel. ${side === "file" ? "user_requested" : "agent_autonomous"}`;
    expect(seen).toEqual([`sessions decisions | ${chosen} |  | ${chosen}`]);
  });
});
