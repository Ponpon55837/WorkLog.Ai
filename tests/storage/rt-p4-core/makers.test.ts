// Who made a decision is what its Session says, also of a decision that has left the list: nobody is asked it of the
// decision itself. One that a person reviewed stays when it leaves, so its row can still tell two makers apart.
import { afterAll, describe, expect, it, vi } from "vitest";
import { importAnswered } from "./chosen.js";
import { both, inBothOrders, listing } from "./ids.js";
import { mulberry32 } from "../../helpers/graph-world.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

afterAll(cleanup, 300_000);
const SEEDS = Number(process.env.RT_SEEDS ?? 20);
const FROM = Number(process.env.RT_FROM ?? 1);
type Side = "file" | "local";
type Maker = "agent_autonomous" | "user_requested";
const LISTED = "text = 'Oil it.' AND retired_at IS NULL";
let sent = 0;
const session = (pc: Pc) => String(row(pc, "sessions", "title GLOB 'Title*'").id);
const listed = (pc: Pc) => row(pc, "session_decisions", LISTED);
function list(pc: Pc, ...makers: Maker[]): void {
  const decisions = makers.map((origin) => ({ text: "Oil it.", origin }));
  const input = {
    sessionId: session(pc),
    idempotencyKey: `m${(sent += 1)}`,
    mode: "patch",
    workSummary: { decisions },
  };
  const result = listing(pc.name, () => pc.store.updateSessionWorkSummary(input as never));
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}
function review(pc: Pc, reviewStatus: "confirmed" | "rejected"): void {
  const id = listed(pc)?.id;
  if (id) pc.store.reviewSessionDecision({ decisionId: id, projectRoot: pc.root, reviewStatus } as never);
}
const retitle = (pc: Pc) =>
  void pc.store.updateSessionTitle({ sessionId: session(pc), title: `Title ${pc.name}${(sent += 1)}` });
/** Marking the project tracked, which `importAnswered` does each time, is a write of its own. */
const whole = (pc: Pc) => JSON.stringify({ ...fileOf(pc).tables, projects: [] });

/** What a person is asked, and what is wrong with it or with the same file again. */
function take(to: Pc, from: Pc, side: Side): { asked: string[]; faults: string[] } {
  const file = fileOf(from);
  const { rows } = importAnswered(to, file, "newer-wins", () => side);
  const held = whole(to);
  const again = importAnswered(to, file, "newer-wins", () => side).rows;
  const onlyMaker = [...rows, ...again].some(
    ({ table, fields }) => table === "session_decisions" && fields.every(({ field }) => field === "kind"),
  );
  return {
    asked: rows.map(({ table }) => table),
    faults: [
      ...(onlyMaker ? [`${to.name} is asked who made a decision`] : []),
      ...(again.length > 0 ? [`${to.name} is asked again`] : whole(to) === held ? [] : [`${to.name} writes again`]),
    ],
  };
}

/** One decision on both, that each has rejected; B says that a person made it, and takes it off its list. */
function dropped(): [Pc, Pc] {
  const a = first("A");
  list(a, "agent_autonomous");
  const b = twin(a, "B");
  for (const pc of [a, b]) review(pc, "rejected");
  list(b, "user_requested");
  list(b);
  return [a, b];
}

describe("who made a decision that has left the list", () => {
  it.fails("M: comes with the newer Session, and nobody is asked", () => {
    const seen = inBothOrders(() => {
      const [a, b] = dropped();
      const taken = take(a, b, "file");
      return [taken, row(a, "session_decisions", "text = 'Oil it.'").origin, take(b, a, "file")];
    });
    const quiet = { asked: [], faults: [] };
    expect(seen).toEqual(both([quiet, "user_requested", quiet]));
  });

  it.fails("M: comes with the Session that was chosen, and is not asked with the same file again", () => {
    const seen = inBothOrders(() => {
      const [a, b] = dropped();
      retitle(a);
      return [take(a, b, "file"), row(a, "session_decisions", "text = 'Oil it.'").origin];
    });
    expect(seen).toEqual(both([{ asked: ["sessions"], faults: [] }, "user_requested"]));
  });
});

const CHANGES: ReadonlyArray<readonly [string, (pc: Pc) => void]> = [
  ["drop", (pc) => list(pc)],
  ["agent", (pc) => list(pc, "agent_autonomous")],
  ["user", (pc) => list(pc, "user_requested")],
  ["twice", (pc) => list(pc, "agent_autonomous", "user_requested")],
  ["reject", (pc) => review(pc, "rejected")],
  ["confirm", (pc) => review(pc, "confirmed")],
  ["title", retitle],
];
function play(seed: number): string | undefined {
  const random = mulberry32(seed);
  const pick = <T>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!;
  const trail: string[] = [];
  const a = first("A");
  list(a, "agent_autonomous");
  const b = twin(a, "B");
  // Half of them begin with a row of its own on each for the same words.
  if (pick([true, false])) {
    for (const pc of [a, b]) list(pc);
    for (const pc of [a, b]) list(pc, "agent_autonomous");
    trail.push("own rows");
  }
  const pcs = [a, b] as const;
  const faults: string[] = [];
  const exchange = (to: Pc, side: Side) => {
    const { asked, faults: found } = take(to, to === a ? b : a, side);
    trail.push(`→${to.name}[${asked.join()}=${side}]`);
    faults.push(...found);
  };
  for (let step = 0; step < 8 && faults.length === 0; step += 1) {
    const pc = pick(pcs);
    if (random() < 0.25) exchange(pc, pick(["file", "local"]));
    else {
      const [name, change] = pick(CHANGES);
      change(pc);
      trail.push(`${pc.name} ${name}`);
    }
  }
  for (let round = 0; round < 3 && faults.length === 0; round += 1) for (const pc of pcs) exchange(pc, "file");
  // Nobody's review is one state, stored as waiting or as confirmed.
  const rows = (pc: Pc) =>
    JSON.stringify(
      pc.db
        .prepare(
          "SELECT id, position, text, origin, iif(reviewed_by IS NULL, 0, review_status) AS review, retired_at IS NULL AS listed FROM session_decisions ORDER BY id",
        )
        .all(),
    );
  if (faults.length === 0 && rows(a) !== rows(b)) faults.push(`not one: ${rows(a)} ${rows(b)}`);
  for (const pc of pcs) pc.store.close();
  return faults.length > 0 ? `seed ${seed}: ${trail.join(" · ")} ⇒ ${faults.join("; ")}` : undefined;
}

describe("who made a decision, over random histories", () => {
  it.fails(
    "M: is asked of the Session alone, once, and both computers end with one",
    () => {
      const ends = inBothOrders(() => Array.from({ length: SEEDS }, (_, k) => play(FROM + k)).filter(Boolean));
      const shortest = Object.entries(ends).flatMap(([low, faults]) => faults.map((each) => `${low} low, ${each}`));
      expect(shortest.sort((one, other) => one.length - other.length).slice(0, 6)).toEqual([]);
    },
    3_000_000,
  );
});
