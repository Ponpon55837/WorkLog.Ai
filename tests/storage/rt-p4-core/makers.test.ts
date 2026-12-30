// Who made a decision is what its Session says, also of a decision that has left the list: nobody is asked it of the
// decision itself. One that a person reviewed stays when it leaves, so its row can still tell two makers apart.
import { afterAll, describe, expect, it, vi } from "vitest";
import { standingOf } from "../../../packages/core/src/index.js";
import { importAnswered } from "./chosen.js";
import { both, inBothOrders, listing } from "./ids.js";
import { mulberry32 } from "../../helpers/graph-world.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

afterAll(cleanup, 300_000);
const SEEDS = Number(process.env.RT_SEEDS ?? 20);
const FROM = Number(process.env.RT_FROM ?? 1);
type Side = "file" | "local";
type Row = Record<"id" | "origin", string>;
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
  const result = listing(pc.name, () => pc.store.updateSessionWorkSummary(input as never, "web"));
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

const makers = (pc: Pc) =>
  new Map(
    (pc.db.prepare("SELECT id, origin FROM session_decisions WHERE text = 'Oil it.' ORDER BY id").all() as Row[]).map(
      (each) => [each.id, each.origin],
    ),
  );

const reviewOf = (pc: Pc, id: string) => {
  const { reviewed_by: by, review_status: status } = row(pc, "session_decisions", `id = '${id}'`) ?? {};
  return by ? status : null;
};
const versionOf = (pc: Pc) => String(row(pc, "sessions", "title GLOB 'Title*'").vv);

/** What a person is asked, and what is wrong with it or with the same file again. */
function take(to: Pc, from: Pc, side: Side): { asked: string[]; faults: string[] } {
  const file = fileOf(from);
  const [here, there] = [to, from].map(versionOf);
  const { rows } = importAnswered(to, file, "newer-wins", () => side);
  const held = whole(to);
  const again = importAnswered(to, file, "newer-wins", () => side).rows;
  // The Session gives the maker where its own order is told, or somebody was asked of it.
  const decided = standingOf(there!, here!) !== "diverged" || rows.some(({ table }) => table === "sessions");
  const onlyMaker = [...rows, ...again].some(
    ({ table, fields }) => table === "session_decisions" && fields.every(({ field }) => field === "kind"),
  );
  return {
    asked: rows.map(({ table }) => table),
    faults: [
      ...(decided && onlyMaker ? [`${to.name} is asked who made a decision`] : []),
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

/** Both Sessions then list the same, and neither has seen the other's. */
function bothDropped(last: string): [Pc, Pc] {
  const a = first("A");
  list(a, "agent_autonomous");
  const b = twin(a, "B");
  for (const pc of [a, b]) review(pc, "rejected");
  if (last === "B") list(a);
  list(b, "user_requested");
  list(b);
  if (last === "A") list(a);
  return [a, b];
}

describe("who made a decision that has left the list", () => {
  it("comes with the newer Session, and nobody is asked", () => {
    const seen = inBothOrders(() => {
      const [a, b] = dropped();
      const taken = take(a, b, "file");
      return [taken, row(a, "session_decisions", "text = 'Oil it.'").origin, take(b, a, "file")];
    });
    const quiet = { asked: [], faults: [] };
    expect(seen).toEqual(both([quiet, "user_requested", quiet]));
  });

  it("comes with the Session that was chosen, and is not asked with the same file again", () => {
    const seen = inBothOrders(() => {
      const [a, b] = dropped();
      retitle(a);
      return [take(a, b, "file"), row(a, "session_decisions", "text = 'Oil it.'").origin];
    });
    expect(seen).toEqual(both([{ asked: ["sessions"], faults: [] }, "user_requested"]));
  });
});

const STEPS: Readonly<Record<string, readonly Maker[]>> = {
  drop: [],
  agent: ["agent_autonomous"],
  user: ["user_requested"],
};
/** How many changes come before the imports; two take a minute, three ten. */
const LENGTH = Number(process.env.RT_LENGTH ?? 1);
const histories = (length: number): string[][] =>
  length === 0
    ? [[]]
    : histories(length - 1).flatMap((head) =>
        ["A", "B"].flatMap((name) => Object.keys(STEPS).map((change) => [...head, `${name} ${change}`])),
      );
const makerOf = (pc: Pc) => [...makers(pc).values()].join();

/** What is wrong where one of the two imports the other after this history, and then the other imports it. */
function afterwards(rows: number, history: readonly string[], importer: "A" | "B", side: Side): string[] {
  const a = first("A");
  if (rows === 1) list(a, "agent_autonomous");
  const pcs = { A: a, B: twin(a, "B") } as const;
  // Of two, each made one by itself, and both then list one of them and hold the other off the list.
  if (rows === 2) for (const pc of Object.values(pcs)) list(pc, "agent_autonomous");
  for (const pc of Object.values(pcs)) review(pc, "rejected");
  if (rows === 2) {
    review(pcs.B, "confirmed");
    take(pcs.A, pcs.B, "file");
    take(pcs.B, pcs.A, "file");
  }
  for (const pc of Object.values(pcs)) expect(makers(pc).size).toBe(rows);
  const said = { A: false, B: false };
  for (const step of history) {
    const [name, change] = step.split(" ") as ["A" | "B", string];
    const was = makerOf(pcs[name]);
    list(pcs[name], ...STEPS[change]!);
    said[name] ||= makerOf(pcs[name]) !== was;
  }
  const other = importer === "A" ? "B" : "A";
  const [to, from] = [pcs[importer], pcs[other]];
  const [was, theirs, order] = [makerOf(to), makerOf(from), standingOf(versionOf(from), versionOf(to))];
  const { asked, faults } = take(to, from, side);
  const now = makerOf(to);
  if (asked.length === 0 && order !== "newer" && said[importer] && now !== was) faults.push("its maker is lost");
  if (asked.length === 0 && order === "diverged" && said[other] && now !== theirs) faults.push("it is not told");
  const back = take(from, to, "file");
  faults.push(...back.faults);
  if (makerOf(from) !== makerOf(to)) faults.push("the two end apart");
  for (const pc of [to, from]) pc.store.close();
  return faults.map((fault) => `${history.join(", ")}, ${importer} imports: ${fault}`);
}

describe.each([1, 2])("a decision both have reviewed, in %i rows, over every short history", (rows) => {
  // The one that both let go after a person was said to have made it takes three.
  const all = [...histories(LENGTH), ...(LENGTH < 3 ? [["B user", "B drop", "A drop"]] : [])];
  it.each(["file", "local"] as const)(
    "keeps who made it unless somebody is asked or the file is newer, answered %s",
    (side) => {
      expect(
        all.flatMap((each) => [...afterwards(rows, each, "A", side), ...afterwards(rows, each, "B", side)]),
      ).toEqual([]);
    },
    3_000_000,
  );
});

describe("a decision that both let go, of which one says that a person made it", () => {
  it.each(["file", "local"] as const)("is asked once by itself, whichever imports first, answered %s", (side) => {
    for (const order of ["A first", "B first"])
      for (const last of ["A", "B"]) {
        const [a, b] = bothDropped(last);
        const [to, from] = order === "A first" ? [a, b] : [b, a];
        const [was, theirs] = [to, from].map((pc) => [...makers(pc).values()].join());
        expect(take(to, from, side), `${order}, ${last} last`).toEqual({ asked: ["session_decisions"], faults: [] });
        expect([...makers(to).values()].join()).toBe(side === "file" ? theirs : was);
        expect(take(from, to, side)).toEqual({ asked: [], faults: [] });
        expect(makers(from)).toEqual(makers(to));
      }
  });
});

/** B says that a person made it and lets it go; A looks at that file without choosing, and then lets it go as well. */
function lookedAt(strategy: "newer-wins" | "merge"): [Pc, Pc] {
  const a = first("A");
  list(a, "agent_autonomous");
  const b = twin(a, "B");
  for (const pc of [a, b]) review(pc, "rejected");
  list(b, "user_requested");
  list(b);
  const titled = (title: string) => a.store.updateSessionTitle({ sessionId: session(a), title });
  if (strategy === "newer-wins") titled("Title 1");
  importAnswered(a, fileOf(b), strategy, () => "undecided");
  if (strategy === "newer-wins") titled("Title 0");
  list(a);
  return [a, b];
}

describe("a decision that both let go, after a file was looked at and no side was chosen", () => {
  it.each([
    ["only what is new was taken", "merge"],
    ["the question was left open", "newer-wins"],
  ] as const)("does not lose unasked that a person made it, where %s", (_, strategy) => {
    const seen = inBothOrders(() => {
      const [a, b] = lookedAt(strategy);
      const { asked } = take(b, a, "local");
      return [asked, makerOf(b)];
    });
    expect(seen).toEqual(both([["session_decisions"], "user_requested"]));
  });
});

describe("a Session and the decisions of it that another maker is told of on each side", () => {
  const counts = (pc: Pc) => [versionOf(pc), row(pc, "session_decisions", "text = 'Oil it.'")];

  // The Sessions are alike, so theirs would be counted, and one title later it would pass for the newer one.
  it("count nothing of the file's while the question of a decision is open", () => {
    const seen = inBothOrders(() => {
      const [a, b] = bothDropped("A");
      const held = counts(a);
      const { rows, result } = importAnswered(a, fileOf(b), "newer-wins", () => "undecided");
      const open = [rows.map(({ table }) => table), result.taken, JSON.stringify(counts(a)) === JSON.stringify(held)];
      retitle(a);
      const asked = importAnswered(b, fileOf(a), "newer-wins", () => "undecided").rows.length > 0;
      return [...open, asked, makerOf(b)];
    });
    const taken = { file: 0, local: 0, undecided: 1 };
    expect(seen).toEqual(both([["session_decisions"], taken, true, true, "user_requested"]));
  });

  // The order of the Sessions says who made it, so an open review holds back its own row and nothing else.
  it("are told of by the newer Session, which is taken and counted while a review is open", () => {
    const seen = inBothOrders(() => {
      const a = first("A");
      list(a, "agent_autonomous");
      const b = twin(a, "B");
      list(b, "user_requested");
      review(a, "confirmed");
      review(b, "rejected");
      const of = (pc: Pc) => row(pc, "session_decisions", "text = 'Oil it.'");
      const open = () => importAnswered(a, fileOf(b), "newer-wins", () => "undecided");
      const { rows, result } = open();
      return {
        asked: rows.map(({ table, fields }) => [table, ...fields.map(({ field }) => field)]),
        taken: result.taken,
        session: standingOf(versionOf(b), versionOf(a)),
        decision: standingOf(String(of(b).vv), String(of(a).vv)),
        says: [of(a).origin, of(a).review_status],
        again: open().rows.map(({ table }) => table),
      };
    });
    expect(seen).toEqual(
      both({
        asked: [["session_decisions", "review"]],
        taken: { file: 0, local: 0, undecided: 1 },
        session: "same",
        decision: "diverged",
        says: ["user_requested", "confirmed"],
        again: ["session_decisions"],
      }),
    );
  });

  // One changed only who made it, the other only its review: a merge that left the maker out has settled neither.
  it.each([false, true])("ask of the review once, also after a merge that took nothing: %s", (looked) => {
    const seen = inBothOrders(() => {
      const a = first("A");
      list(a, "agent_autonomous");
      const b = twin(a, "B");
      list(a, "user_requested");
      if (looked) importAnswered(b, fileOf(a), "merge", () => "undecided");
      review(b, "rejected");
      const asked = take(b, a, "local");
      return [asked, take(a, b, "local"), ...[a, b].map((pc) => [listed(pc).origin, listed(pc).review_status])];
    });
    const end = ["user_requested", "rejected"];
    const quiet = { asked: [], faults: [] };
    expect(seen).toEqual(both([{ asked: ["session_decisions"], faults: [] }, quiet, end, end]));
  });

  // A merge leaves the newer Session out, and with it what the file says of a decision that another maker is told of.
  it.each(["file", "local"] as const)("are left out whole by a merge, and asked of once they are taken: %s", (side) => {
    const seen = inBothOrders(() => {
      const a = first("A");
      list(a, "agent_autonomous");
      const b = twin(a, "B");
      list(a, "user_requested");
      review(b, "rejected");
      const order = standingOf(versionOf(a), versionOf(b));
      const held = JSON.stringify(counts(b));
      const { rows, result } = importAnswered(b, fileOf(a), "merge", () => side);
      const told = result.conflictDetails.map(({ table, category }) => `${table} ${category}`).sort();
      const kept = [order, rows, result.taken, told, JSON.stringify(counts(b)) === held];
      return [...kept, take(b, a, side), listed(b).origin, listed(b).review_status === "rejected"];
    });
    const left = ["session_decisions newer_content", "sessions newer_content"];
    const asked = { asked: ["session_decisions"], faults: [] };
    expect(seen).toEqual(both(["newer", [], undefined, left, true, asked, "user_requested", side === "local"]));
  });

  it.each(["file", "local"] as const)("leave a decision of the same maker to its own answer by a merge: %s", (side) => {
    const seen = inBothOrders(() => {
      const a = first("A");
      list(a, "agent_autonomous");
      const b = twin(a, "B");
      retitle(a);
      review(a, "confirmed");
      review(b, "rejected");
      const { rows, result } = importAnswered(b, fileOf(a), "merge", () => side);
      const told = result.conflictDetails.map(({ table, category }) => `${table} ${category}`);
      return [rows.map(({ table }) => table), result.taken, told, listed(b).review_status];
    });
    const taken = { file: 0, local: 0, undecided: 0, [side]: 1 };
    const end = side === "file" ? "confirmed" : "rejected";
    expect(seen).toEqual(both([["session_decisions"], taken, ["sessions newer_content"], end]));
  });

  describe("of which one has an order of its own, while the Sessions are alike and have none", () => {
    /** B changed the first decision knowing A's row of it; of the second, each has a review the other never saw. */
    function ordered(second: boolean): [Pc, Pc] {
      const a = first("A");
      const all = (origin: Maker) => ["Oil it.", ...(second ? ["Dry it."] : [])].map((text) => ({ text, origin }));
      const say = (pc: Pc, decisions: unknown[]) =>
        listing(pc.name, () =>
          pc.store.updateSessionWorkSummary(
            {
              sessionId: session(pc),
              idempotencyKey: `m${(sent += 1)}`,
              mode: "patch",
              workSummary: { decisions },
            } as never,
            "web",
          ),
        );
      const reject = (pc: Pc, text: string) =>
        pc.store.reviewSessionDecision({
          decisionId: row(pc, "session_decisions", `text = '${text}'`).id!,
          projectRoot: pc.root,
          reviewStatus: "rejected",
        } as never);
      say(a, all("agent_autonomous"));
      reject(a, "Oil it.");
      const b = twin(a, "B");
      if (second) for (const pc of [a, b]) reject(pc, "Dry it.");
      say(b, all("user_requested"));
      for (const pc of [a, b]) say(pc, []);
      return [a, b];
    }
    /** The history of a Session may grow, and the time a row left be the later one; what they say and count stays. */
    const stored = (pc: Pc) =>
      JSON.stringify([
        versionOf(pc),
        pc.db
          .prepare("SELECT id, vv, origin, review_status, retired_at IS NULL FROM session_decisions ORDER BY id")
          .all(),
      ]);
    const madeBy = (pc: Pc) =>
      ["Oil it.", "Dry it."].map((text) => row(pc, "session_decisions", `text = '${text}'`)?.origin);
    const USERS = ["user_requested", "user_requested"];

    it("takes the later maker unasked, whichever imports first", () => {
      for (const importer of ["A", "B"]) {
        const seen = inBothOrders(() => {
          const [a, b] = ordered(false);
          const [to, from] = importer === "A" ? [a, b] : [b, a];
          const order = standingOf(versionOf(from), versionOf(to));
          return [order, take(to, from, "local"), take(from, to, "local"), madeBy(a)[0], madeBy(b)[0]];
        });
        const quiet = { asked: [], faults: [] };
        expect(seen, importer).toEqual(both(["diverged", quiet, quiet, "user_requested", "user_requested"]));
      }
    });

    it.each(["file", "local"] as const)("waits for the other one's answer, and then goes with it: %s", (side) => {
      const seen = inBothOrders(() => {
        const [a, b] = ordered(true);
        const held = stored(a);
        const file = fileOf(b);
        const { rows } = importAnswered(a, file, "newer-wins", () => "undecided");
        const waited = [rows.map(({ table }) => table), stored(a) === held, madeBy(a)];
        const { asked, faults } = take(a, b, side);
        return [...waited, asked, faults, madeBy(a), take(b, a, "local"), madeBy(b)];
      });
      const [agent, one] = ["agent_autonomous", ["session_decisions"]];
      const end = ["user_requested", side === "file" ? "user_requested" : agent];
      expect(seen).toEqual(both([one, true, [agent, agent], one, [], end, { asked: [], faults: [] }, end]));
    });

    it("is not taken by a merge, and the other computer keeps what a person said", () => {
      const seen = inBothOrders(() => {
        const [a, b] = ordered(true);
        const held = stored(a);
        const { rows } = importAnswered(a, fileOf(b), "merge", () => "file");
        const same = stored(a) === held;
        const { asked } = take(b, a, "local");
        return [rows, same, asked, madeBy(b)];
      });
      expect(seen).toEqual(both([[], true, ["session_decisions"], USERS]));
    });
  });

  // Only the review was answered, but its row then counts what the file says of the maker too.
  it.each(["file", "local"] as const)(
    "take no answer that was given to a decision alone while the Session is open, answered %s",
    (side) => {
      const seen = inBothOrders(() => {
        const a = first("A");
        list(a, "agent_autonomous");
        const b = twin(a, "B");
        list(b, "user_requested");
        review(a, "confirmed");
        review(b, "rejected");
        retitle(a);
        const held = counts(a);
        const answer = () =>
          importAnswered(a, fileOf(b), "newer-wins", ({ table }) => (table === "sessions" ? "undecided" : side));
        const { rows, result } = answer();
        const asked = rows.map(({ table }) => table);
        const same = JSON.stringify(counts(a)) === JSON.stringify(held);
        return [asked, result.taken, same, answer().rows.map(({ table }) => table)];
      });
      const tables = ["sessions", "session_decisions"];
      expect(seen).toEqual(both([tables, { file: 0, local: 0, undecided: 2 }, true, tables]));
    },
  );
});

const CHANGES: ReadonlyArray<readonly [string, (pc: Pc) => void]> = [
  ["drop", (pc) => list(pc)],
  ["drop", (pc) => list(pc)],
  ["agent", (pc) => list(pc, "agent_autonomous")],
  ["user", (pc) => list(pc, "user_requested")],
  ["twice", (pc) => list(pc, "agent_autonomous", "user_requested")],
  ["reject", (pc) => review(pc, "rejected")],
  ["confirm", (pc) => review(pc, "confirmed")],
  ["title", retitle],
];
/** With these the Sessions often say the same again, while their counts do not. */
const SAME_AGAIN: typeof CHANGES = [
  ...CHANGES.filter(([name]) => ["drop", "agent", "user"].includes(name)),
  ["title 0", (pc) => void pc.store.updateSessionTitle({ sessionId: session(pc), title: "Title 0" })],
  ["title 1", (pc) => void pc.store.updateSessionTitle({ sessionId: session(pc), title: "Title 1" })],
];
/** Nobody's review is one state, stored as waiting or as confirmed; of what is off the list, the reviewed ones count. */
const rowsOf = (pc: Pc) =>
  JSON.stringify(
    pc.db
      .prepare(
        `SELECT id, iif(retired_at IS NULL, position, 'left') AS place, text, origin,
                iif(reviewed_by IS NULL, 0, review_status) AS review
           FROM session_decisions WHERE retired_at IS NULL OR reviewed_by IS NOT NULL ORDER BY id`,
      )
      .all(),
  );

function play(seed: number, computers: number): string | undefined {
  const random = mulberry32(seed);
  const pick = <T>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!;
  const trail: string[] = [];
  const changes = pick([CHANGES, SAME_AGAIN]);
  const a = first("A");
  list(a, "agent_autonomous");
  const pcs = [a, ...["B", "C", "D"].slice(0, computers - 1).map((name) => twin(a, name))];
  // Half of them begin with a row of its own on each for the same words.
  if (pick([true, false])) {
    for (const pc of pcs) list(pc);
    for (const pc of pcs) list(pc, "agent_autonomous");
    trail.push("own rows");
  }
  // A decision that was reviewed stays when it leaves the list, so most begin with one.
  if (random() < 0.8) {
    for (const pc of pcs) review(pc, "rejected");
    trail.push("reviewed");
  }
  // The clock of each is hours away from the others', so the later time is not the later change.
  const hours = new Map(pcs.map((pc) => [pc, Math.floor(random() * 9) - 4] as const));
  const start = Date.now();
  const clock = (pc: Pc) => vi.setSystemTime(start + hours.get(pc)! * 3_600_000 + trail.length * 1000);
  vi.useFakeTimers({ toFake: ["Date"] });
  trail.push(`clocks ${[...hours.values()].join()}`);
  /** The times somebody said who made a decision, by its ID, here or where a file came from. */
  const told = new Map(pcs.map((pc) => [pc, new Map<string, Set<number>>()] as const));
  const of = (pc: Pc, id: string) => told.get(pc)!.get(id) ?? new Set<number>();
  const lacks = (one: Set<number>, other: Set<number>) => [...one].some((each) => !other.has(each));
  let event = 0;
  const faults: string[] = [];
  const exchange = (to: Pc, from: Pc, side: Side) => {
    clock(to);
    const [before, sent] = [makers(to), makers(from)];
    const { asked, faults: found } = take(to, from, side);
    trail.push(`${from.name}→${to.name}[${asked.join()}=${side}]`);
    faults.push(...found);
    for (const [id, now] of makers(to)) {
      const [was, theirs] = [before.get(id), sent.get(id)];
      if (!theirs) continue;
      const [mine, others] = [of(to, id), of(from, id)];
      if (asked.length === 0 && was && was !== theirs) {
        if (now !== was && lacks(mine, others)) faults.push(`${to.name} loses who made it, and nobody is asked`);
        if (now === was && lacks(others, mine)) faults.push(`${to.name} is not told who made it`);
      }
      told.get(to)!.set(id, new Set([...mine, ...others]));
    }
  };
  /** A person leaves every question open, or takes only what is new. */
  const look = (to: Pc, from: Pc, strategy: "newer-wins" | "merge") => {
    clock(to);
    const [before, sent] = [makers(to), makers(from)];
    const reviewed = new Map([...before.keys()].map((id) => [id, reviewOf(to, id)]));
    const { rows } = importAnswered(to, fileOf(from), strategy, () => "undecided");
    trail.push(`${from.name}→${to.name}[${rows.map(({ table }) => table).join()} open, ${strategy}]`);
    for (const [id, now] of makers(to)) {
      const [was, mine, others] = [before.get(id), of(to, id), of(from, id)];
      if (was && now !== was && lacks(mine, others)) faults.push(`${to.name} loses who made it, and nobody answered`);
      // What was taken is known, and so is what both already said, the review included.
      const same = was === sent.get(id) && reviewed.get(id) === reviewOf(from, id);
      if (sent.has(id) && now === sent.get(id) && (now !== was || same))
        told.get(to)!.set(id, new Set([...mine, ...others]));
    }
  };
  for (let step = 0; step < 4 + 3 * computers && faults.length === 0; step += 1) {
    const pc = pick(pcs);
    if (random() < 0.3) {
      const from = pick(pcs.filter((each) => each !== pc));
      if (random() < 0.3) look(pc, from, pick(["newer-wins", "merge"]));
      else exchange(pc, from, pick(["file", "local"]));
      continue;
    }
    const [name, change] = pick(changes);
    const before = makers(pc);
    clock(pc);
    change(pc);
    trail.push(`${pc.name} ${name}`);
    for (const [id, now] of makers(pc))
      if (before.get(id) !== now) told.get(pc)!.set(id, new Set([...of(pc, id), (event += 1)]));
  }
  let quiet = false;
  for (let round = 0; round < 4 && !quiet && faults.length === 0; round += 1) {
    const [then, steps] = [pcs.map(rowsOf).join(), trail.length];
    for (const to of pcs) for (const from of pcs) if (to !== from && faults.length === 0) exchange(to, from, "file");
    quiet = pcs.map(rowsOf).join() === then && trail.slice(steps).every((each) => each.includes("[="));
  }
  for (const pc of pcs)
    if (faults.length === 0 && rowsOf(a) !== rowsOf(pc)) faults.push(`not one: ${rowsOf(a)} ${rowsOf(pc)}`);
  vi.useRealTimers();
  for (const pc of pcs) pc.store.close();
  return faults.length > 0 ? `seed ${seed}: ${trail.join(" · ")} ⇒ ${faults.join("; ")}` : undefined;
}

describe("who made a decision, over random histories", () => {
  it.each([2, 3, 4])(
    "does not change unasked, and is asked once, on %i computers",
    (computers) => {
      const ends = inBothOrders(() =>
        Array.from({ length: SEEDS }, (_, k) => play(FROM + k, computers)).filter((each) => each !== undefined),
      );
      const shortest = Object.entries(ends).flatMap(([low, faults]) => faults.map((each) => `${low} low, ${each}`));
      expect(shortest.sort((one, other) => one.length - other.length).slice(0, 6)).toEqual([]);
    },
    3_000_000,
  );
});
