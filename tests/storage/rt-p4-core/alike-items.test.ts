import { afterAll, describe, expect, it } from "vitest";
import { cleanup, playAlike } from "./alike-items.js";
import { importAnswered } from "./chosen.js";
import { later } from "./seven.js";
import { fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);
const seeds = Number(process.env.RT_SEEDS ?? 40);
const from = Number(process.env.RT_FROM ?? 1);
const steps = Number(process.env.RT_STEPS ?? 6);

const VALVE = "Measure the valve.";
const item = (pc: Pc) => row(pc, "outstanding_items", `text = '${VALVE}'`);
let made = 0;
function list(pc: Pc, nextSteps: string[]): void {
  const sessionId = String(row(pc, "sessions", "title = 'Title 0'").id);
  const input = { sessionId, idempotencyKey: `alike-${(made += 1)}`, mode: "patch", workSummary: { nextSteps } };
  pc.store.updateSessionWorkSummary(input as never, "web");
  later();
}

// A's list closes the item, which counts, and C takes that. B's list has it and is chosen on A: that opens the item and
// counts nothing, so A and C count it alike, open on A and closed on C. No order is told, so C is asked and keeps its own.
describe("an item two copies count alike, closed here and open in the file", () => {
  it.each([
    ["merge", false],
    ["merge", true],
    ["newer-wins", false],
    ["newer-wins", true],
  ] as const)("is asked of and stays until it is answered, by %s, streamed %s", (strategy, streamed) => {
    const a = first("A");
    const [b, c] = [twin(a, "B"), twin(a, "C")];
    const take = (to: Pc, from: Pc, side: "file" | "undecided", by: "merge" | "newer-wins" = "newer-wins") => {
      const { rows } = importAnswered(to, fileOf(from), by, () => side, by === strategy && streamed);
      later();
      return rows.map(({ table }) => table);
    };
    list(a, []);
    expect(take(c, a, "undecided")).toEqual([]);
    list(b, [VALVE, "Oil it."]);
    expect(take(a, b, "file")).toContain("sessions");
    // A newer list would settle the item by itself, so by "newer wins" C has a change of its own.
    if (strategy === "newer-wins") {
      c.store.updateSessionTitle({ sessionId: String(row(c, "sessions", "title = 'Title 0'").id), title: "By C" });
      later();
    }
    const [open, closed] = [item(a), item(c)];
    expect([open.status, closed.status, open.vv]).toEqual(["pending", "not_needed", closed.vv]);
    expect(take(c, a, "undecided", strategy)).toContain("outstanding_items");
    expect(item(c)).toEqual(closed);
  });
});

describe("an item two computers count alike and give another status", () => {
  it.each([2, 3])(
    "is not lost or changed unasked, on %i computers",
    (computers) => {
      const kinds = new Map<string, { n: number; shortest: string }>();
      const tally = new Map<string, number>();
      for (let seed = from; seed < from + seeds; seed += 1) {
        for (const [kind, text] of playAlike(seed, computers, steps, tally)) {
          const had = kinds.get(kind);
          kinds.set(kind, {
            n: (had?.n ?? 0) + 1,
            shortest: !had || text.length < had.shortest.length ? text : had.shortest,
          });
        }
      }
      if (process.env.RT_LOG) {
        const told = [...kinds].map(([kind, { n, shortest }]) => `${kind} ×${n}\n    ${shortest}`);
        console.log(`ALIKE ${computers} ${JSON.stringify(Object.fromEntries(tally))}\n${told.join("\n")}`);
      }
      expect([...kinds]).toEqual([]);
      expect(tally.size).toBeGreaterThan(0);
    },
    3_000_000,
  );
});
