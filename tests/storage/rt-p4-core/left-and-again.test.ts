// Two rows of the same words, one of which had left a list, and then every short history: the Session gets another
// title, the words are dropped, closed, opened or listed again, on either computer. A file that was answered is
// imported again, which asks nothing and writes nothing.
import { afterAll, describe, expect, it, vi } from "vitest";
import { importAnswered } from "./chosen.js";
import { inBothOrders, listing } from "./ids.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

// Two changes make some thousand databases to remove.
afterAll(cleanup, 300_000);
/** How many changes come after the row has left; two take some minutes. */
const LENGTH = Number(process.env.RT_LENGTH ?? 1);
/** The finding of `same-words-rows.test.ts`; empty once the product is mended. */
const KNOWN = process.env.RT_STRICT ? [] : ["B low, A left, B retitle: A writes again"];
type Kind = "item" | "decision";
type Side = "file" | "local";
type Change = (pc: Pc, kind: Kind, k: number) => void;

const session = (pc: Pc) => String(row(pc, "sessions", "title GLOB 'Title*'").id);
function list(pc: Pc, kind: Kind, k: number, listed: boolean): void {
  const decisions = listed ? [{ text: "Oil it.", origin: "agent_autonomous" }] : [];
  const workSummary = kind === "item" ? { nextSteps: listed ? ["Oil it."] : [] } : { decisions };
  const input = { sessionId: session(pc), idempotencyKey: `${pc.name}${k}`, mode: "patch", workSummary };
  const result = listing(pc.name, () => pc.store.updateSessionWorkSummary(input as never));
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}
const listedRow = (pc: Pc, kind: Kind) =>
  row(pc, kind === "item" ? "outstanding_items" : "session_decisions", "text = 'Oil it.' AND retired_at IS NULL")?.id;
const judged =
  (status: "not_needed" | "pending", reviewStatus: "rejected" | "confirmed"): Change =>
  (pc, kind) => {
    const id = listedRow(pc, kind);
    if (!id) return;
    if (kind === "item") pc.store.updateOutstandingItemStatus(id, status);
    else pc.store.reviewSessionDecision({ decisionId: id, projectRoot: pc.root, reviewStatus } as never);
  };
const CHANGES: Record<string, Change> = {
  retitle: (pc, _, k) => void pc.store.updateSessionTitle({ sessionId: session(pc), title: `Title ${pc.name}${k}` }),
  drop: (pc, kind, k) => list(pc, kind, k, false),
  relist: (pc, kind, k) => list(pc, kind, k, true),
  close: judged("not_needed", "rejected"),
  open: judged("pending", "confirmed"),
};
const STEPS = ["A", "B"].flatMap((name) => Object.keys(CHANGES).map((change) => `${name} ${change}`));
const histories = (length: number): string[][] =>
  length === 0 ? [[]] : histories(length - 1).flatMap((head) => STEPS.map((step) => [...head, step]));

const whole = (pc: Pc) => JSON.stringify({ ...fileOf(pc).tables, projects: [] });
const take = (to: Pc, file: ReturnType<typeof fileOf>, side: Side) =>
  importAnswered(to, file, "newer-wins", () => side).rows.map(({ table }) => table);

/** What the second import of an answered file did, on each computer in turn. */
function again(pcs: readonly [Pc, Pc], side: Side): string[] {
  return ([pcs, [...pcs].reverse()] as Array<[Pc, Pc]>).flatMap(([to, from]) => {
    const file = fileOf(from);
    const asked = take(to, file, side);
    const held = whole(to);
    const more = take(to, file, side);
    // An item both hold apart is told by its Session while that is asked, and by itself from then on.
    const known = asked.includes("sessions") && more.every((table) => table === "outstanding_items");
    if (more.length > 0) return known ? [] : [`${to.name} is asked again: ${more.join()}`];
    return whole(to) === held ? [] : [`${to.name} writes again`];
  });
}

describe.each(["item", "decision"] as const)("a row of the same words that had left the list: %s", (kind) => {
  it.each(["file", "local"] as const)(
    "is settled by the first import of a file, answered %s",
    (side) => {
      const faults: string[] = [];
      for (const left of ["nobody", "A", "B"])
        for (const history of [...histories(LENGTH), ...(LENGTH > 1 ? histories(1) : [])]) {
          const ends = inBothOrders(() => {
            const a = first("A");
            const b = twin(a, "B");
            const by = { A: a, B: b } as const;
            for (const pc of [a, b]) list(pc, kind, 0, true);
            take(a, fileOf(b), "file");
            if (left !== "nobody")
              for (const [k, on] of [false, true].entries()) list(by[left as "A"], kind, 1 + k, on);
            for (const [k, step] of history.entries()) {
              const [name, change] = step.split(" ") as ["A" | "B", string];
              CHANGES[change]!(by[name], kind, 3 + k);
            }
            const seen = again([a, b], side);
            for (const pc of [a, b]) pc.store.close();
            return seen;
          });
          for (const [lower, seen] of Object.entries(ends))
            if (seen.length > 0) faults.push(`${lower} low, ${left} left, ${history.join(", ")}: ${seen.join("; ")}`);
        }
      expect(faults.filter((fault) => !KNOWN.includes(fault))).toEqual([]);
    },
    3_000_000,
  );
});
