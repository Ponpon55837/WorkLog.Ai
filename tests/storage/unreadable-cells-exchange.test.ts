// Two or three computers that change, damage and exchange one row, against the rule for cells nobody can read (#659):
// what each of them stores after every import is what the rule says, its counts and its history included. Fictional data.
import { afterAll, describe, expect, it } from "vitest";
import { importChoosing } from "../helpers/import-choices.js";
import { randomFrom } from "../helpers/random-text.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./rt-p4-core/world.js";

afterAll(cleanup);

const HISTORIES = Number(process.env.EXCHANGE_HISTORIES ?? 20);
const FIRST_SEED = Number(process.env.EXCHANGE_FIRST_SEED ?? 1);
const ROUNDS = 4;

type Counts = Readonly<Record<string, number>>;
type Side = "file" | "local";
interface Copy {
  cells: readonly string[];
  vv: Counts;
}
interface Subject {
  table: "knowledge" | "sessions";
  title: string;
  columns: readonly [string, string];
  /** A text of each column that says `n`. */
  says: readonly [(n: number) => string, (n: number) => string];
  /** Damaged JSON, or JSON of another shape. */
  damaged: readonly ((n: number) => string)[];
}

const SUBJECTS: readonly Subject[] = [
  {
    table: "knowledge",
    title: "K 0",
    columns: ["tags_json", "applies_to_json"],
    says: [(n) => JSON.stringify([`tag-${n}`]), (n) => JSON.stringify([`src/part-${n}.ts`])],
    damaged: [(n) => `["lost-${n}`, (n) => `{"lost":"lost-${n}"}`],
  },
  {
    table: "sessions",
    title: "Title 0",
    columns: ["work_summary_json", "verification_json"],
    says: [
      // The decision and the next step of `first`, whose rows stay: a summary without them is none the product leaves.
      (n) =>
        JSON.stringify({ outcomes: [`Outcome ${n}.`], decisions: ["Keep it dry."], nextSteps: ["Measure the valve."] }),
      (n) => JSON.stringify({ status: "passed", summary: `Run ${n}.` }),
    ],
    damaged: [(n) => `{"outcomes":["lost-${n}`, (n) => `["lost-${n}"]`],
  },
];

const joined = (left: Counts, right: Counts): Counts => {
  const all = { ...left };
  for (const [author, count] of Object.entries(right)) all[author] = Math.max(all[author] ?? 0, count);
  return all;
};
const covers = (left: Counts, right: Counts) =>
  Object.entries(right).every(([author, count]) => (left[author] ?? 0) >= count);
const counted = (vv: Counts, author: string): Counts => ({ ...vv, [author]: (vv[author] ?? 0) + 1 });
const isDamaged = (text: string) => text.includes("lost-");

type Outcome = Copy & { blocked?: true; asked?: true };

/** R5: what the computer holds after it takes `file`, where `side` is what a person answers if asked. */
function expected(here: Copy, file: Copy, author: string, side: Side): Outcome {
  const pairs = here.cells.map((mine, at) => [mine, file.cells[at]!] as const);
  const vv = joined(here.vv, file.vv);
  if (pairs.every(([mine, theirs]) => mine === theirs)) return { cells: here.cells, vv };
  const [known, newer] = [covers(here.vv, file.vv), covers(file.vv, here.vv)];
  if (known && !newer) return here;
  if (newer && !known) {
    if (pairs.some(([mine, theirs]) => mine !== theirs && isDamaged(theirs))) return { ...here, blocked: true };
    return { cells: file.cells, vv };
  }
  if (known && pairs.every(([mine, theirs]) => mine === theirs || isDamaged(mine) || isDamaged(theirs)))
    return { cells: pairs.map(([mine, theirs]) => (isDamaged(mine) && !isDamaged(theirs) ? theirs : mine)), vv };
  const chosen = pairs.map(([mine, theirs]) => {
    if (isDamaged(mine) !== isDamaged(theirs)) return isDamaged(mine) ? theirs : mine;
    return side === "file" && !isDamaged(theirs) ? theirs : mine;
  });
  return { cells: chosen, vv: counted(vv, author), asked: true };
}

const sorted = (vv: Counts) => Object.entries(vv).sort(([left], [right]) => (left < right ? -1 : 1));

describe.each(SUBJECTS)("the cells of $table nobody can read", ({ table, title, columns, says, damaged }) => {
  const where = `title = '${title}'`;
  const authorOf = (pc: Pc) => String(row(pc, "change_revisions").author);
  const copyOf = (pc: Pc): Copy => {
    const stored = row(pc, table, where);
    return { cells: columns.map((column) => String(stored[column])), vv: JSON.parse(String(stored.vv)) as Counts };
  };
  /** Writes a cell and the counts as they are given: what a change or a failing disk leaves, whoever counts. */
  const store = (pc: Pc, { cells, vv }: Copy) => {
    pc.db
      .prepare(`UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE ${where}`)
      .run(...cells);
    pc.db.prepare(`UPDATE ${table} SET vv = ? WHERE ${where}`).run(JSON.stringify(Object.fromEntries(sorted(vv))));
  };
  const isKept = (pc: Pc, text: string) => {
    const word = /lost-\d+/u.exec(text)![0];
    const found = pc.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM work_events WHERE instr(details_json, ?)) +
                (SELECT COUNT(*) FROM project_data_import_audits WHERE instr(remapped_paths_json, ?)) AS n`,
      )
      .get(word, word) as { n: number };
    return found.n > 0;
  };

  it("end on every computer as the rule says, step by step", { timeout: 2_000 * HISTORIES + 30_000 }, () => {
    const a = first("A");
    const every = [a, twin(a, "B"), twin(a, "C")];
    const start: Copy = { cells: says.map((say) => say(0)), vv: { [authorOf(a)]: 1 } };
    const seen = { filled: 0, blocked: 0, asked: 0, taken: 0, kept: 0 };
    let words = 0;

    for (let history = 0; history < HISTORIES; history += 1) {
      const upTo = randomFrom(FIRST_SEED + history);
      const computers = every.slice(0, 2 + upTo(2));
      for (const pc of computers) store(pc, start);
      const held = new Map<Pc, Copy>(computers.map((pc) => [pc, start]));
      const steps: string[] = [];

      const change = (pc: Pc, text: string, at: number, counts: boolean) => {
        const { cells, vv } = held.get(pc)!;
        const copy = {
          cells: cells.map((cell, place) => (place === at ? text : cell)),
          vv: counts ? counted(vv, authorOf(pc)) : vv,
        };
        store(pc, copy);
        held.set(pc, copy);
        steps.push(`${pc.name}: ${columns[at]!} = ${text}`);
      };
      const take = (to: Pc, from: Pc, side: Side, strategy: "newer-wins" | "merge") => {
        const [here, file] = [held.get(to)!, held.get(from)!];
        const wanted = expected(here, file, authorOf(to), side);
        const result = importChoosing(to.store, { bundle: fileOf(from), strategy }, side);
        steps.push(`${to.name} <- ${from.name} (${strategy}, ${side}) ${JSON.stringify([here, file])}`);
        const story = `seed ${FIRST_SEED + history}\n${steps.join("\n")}`;
        const now = copyOf(to);
        // An import that only adds writes nothing but what a person answers.
        if (strategy === "merge" && !wanted.asked) {
          expect(now.cells, story).toEqual(here.cells);
          held.set(to, now);
          return;
        }
        expect([now.cells, sorted(now.vv)], story).toEqual([wanted.cells, sorted(wanted.vv)]);
        expect(result.asked.filter((asked) => asked.table === table).length, story).toBe(wanted.asked ? 1 : 0);
        const blocked = result.conflictDetails.filter((told) => told.table === table && told.category === "blocked");
        expect(blocked.length, story).toBe(wanted.blocked ? 1 : 0);
        for (const [at, text] of here.cells.entries()) {
          if (!isDamaged(text) || now.cells[at] === text) continue;
          expect(isKept(to, text), story).toBe(true);
          seen.kept += 1;
          if (!wanted.asked) seen.filled += 1;
        }
        seen.blocked += Number(wanted.blocked ?? false);
        seen.asked += Number(wanted.asked ?? false);
        seen.taken += Number(now.cells.join() === file.cells.join());
        held.set(to, now);
      };

      for (let step = 6 + upTo(8); step > 0; step -= 1) {
        const [pc, kind, at] = [computers[upTo(computers.length)]!, upTo(10), upTo(2)];
        if (kind < 3) change(pc, says[at]!((words += 1)), at, true);
        else if (kind < 5) change(pc, damaged[upTo(2)]!((words += 1)), at, false);
        else {
          const others = computers.filter((other) => other !== pc);
          const strategy = upTo(6) === 0 ? "merge" : "newer-wins";
          take(pc, others[upTo(others.length)]!, upTo(2) === 0 ? "file" : "local", strategy);
        }
      }
      // Nobody changes anything any more: the exchanges come to an end.
      const look = () => JSON.stringify(computers.map(copyOf));
      let rounds = 0;
      for (let last = ""; last !== look(); rounds += 1) {
        last = look();
        for (const to of computers)
          for (const from of computers) if (to !== from) take(to, from, "local", "newer-wins");
        expect(rounds, steps.join("\n")).toBeLessThan(ROUNDS);
      }
    }
    for (const [what, times] of Object.entries(seen)) expect(times, what).toBeGreaterThan(0);
  });
});
