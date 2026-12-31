import { describe, expect, it } from "vitest";
import { placeDecisions, type SideDecision } from "../../packages/storage/src/project-data-decision-sets.js";

// Every history of two machines to a fixed depth: each rewrites its list, retitles, reviews a decision or imports the
// other's copy. The import is the product's placement; the local rewrite is replaceSessionDecisions's pairing in small.
interface Row {
  id: string;
  text: string;
  pos: number;
  left: number | null;
  reviewed: number;
}

interface Machine {
  version: number;
  list: string;
  rows: Record<string, Row>;
  next: number;
}

const DEPTH = 5;
const LISTS = ["a", "b", "ab", "ba", ""];
const stamp = (time: number) => String(time).padStart(3, "0");
const sorted = (machine: Machine) => Object.values(machine.rows).sort((x, y) => (x.id < y.id ? -1 : 1));

/** `keeps`: an Agent's list leaves out what may be a person's, whose row stays (#747). */
function rewrite(name: number, machine: Machine, list: string, time: number, keeps = false): Machine {
  const old = Object.values(machine.rows);
  const texts = [...list];
  const matched: Array<Row | undefined> = texts.map(() => undefined);
  const used = new Set<string>();
  for (const retired of [false, true]) {
    for (const word of new Set(texts)) {
      const open = texts.flatMap((text, index) => (text === word && !matched[index] ? [index] : []));
      old
        .filter((row) => row.text === word && (row.left !== null) === retired && !used.has(row.id))
        .sort((x, y) => Number(y.reviewed > 0) - Number(x.reviewed > 0) || x.pos - y.pos)
        .slice(0, open.length)
        .sort((x, y) => x.pos - y.pos)
        .forEach((row, k) => {
          matched[open[k]!] = row;
          used.add(row.id);
        });
    }
  }
  const rows: Record<string, Row> = {};
  let next = machine.next;
  matched.forEach((row, pos) => {
    const written = row
      ? { ...row, pos, left: null }
      : { id: `${"pq"[name]}${next++}`, text: texts[pos]!, pos, left: null, reviewed: 0 };
    rows[written.id] = written;
  });
  old
    .filter((row) => !used.has(row.id) && (row.reviewed > 0 || row.left !== null || keeps))
    .sort((x, y) => x.pos - y.pos)
    .forEach((row, k) => {
      rows[row.id] = { ...row, pos: texts.length + k, left: row.left ?? time };
    });
  return { version: time, list, rows, next };
}

function importInto(here: Machine, file: Machine): Machine {
  const fileWins = file.version > here.version;
  const winner = fileWins ? file : here;
  const merged = new Map<string, SideDecision>();
  for (const side of fileWins ? [file, here] : [here, file]) {
    for (const row of Object.values(side.rows)) {
      if (merged.has(row.id)) continue;
      const off = row.left ?? (side === here ? file : here).rows[row.id]?.left ?? null;
      merged.set(row.id, {
        id: row.id,
        text: row.text,
        position: row.pos,
        retiredAt: row.left === null ? null : stamp(row.left),
        verdict: Math.max(here.rows[row.id]?.reviewed ?? 0, file.rows[row.id]?.reviewed ?? 0) > 0,
        left: off === null ? null : stamp(off),
        winner: side === winner,
        local: row.id in here.rows,
      });
    }
  }
  const placed = placeDecisions([...winner.list], [...merged.values()], {
    fileWins,
    decided: true,
    leftAt: stamp(winner.version),
  });
  if (!placed) throw new Error("A consistent history leaves no list place empty.");
  const rows: Record<string, Row> = {};
  for (const row of placed.stays) {
    const next = placed.place.get(row.id)!;
    rows[row.id] = {
      id: row.id,
      text: next.text,
      pos: next.position,
      left: next.retiredAt === null ? null : Number(next.retiredAt),
      reviewed: Math.max(here.rows[row.id]?.reviewed ?? 0, file.rows[row.id]?.reviewed ?? 0),
    };
  }
  return { version: winner.version, list: winner.list, rows, next: here.next };
}

/** What a reader sees: where the listed rows stand, and which rows are off the list. */
const seen = (machine: Machine) =>
  JSON.stringify([
    machine.version,
    machine.list,
    sorted(machine).map((row) => [row.id, row.left === null ? row.pos : "retired", row.reviewed]),
  ]);
const exact = (machine: Machine) =>
  JSON.stringify([
    machine.version,
    machine.list,
    sorted(machine).map((row) => [row.id, row.pos, row.left, row.reviewed]),
  ]);

function check(a: Machine, b: Machine, broken: Set<string>): void {
  for (const machine of [a, b]) {
    const rows = Object.values(machine.rows);
    if (new Set(rows.map((row) => row.pos)).size !== rows.length) broken.add("two rows on one place");
    const listed = rows.filter((row) => row.left === null).sort((x, y) => x.pos - y.pos);
    if (listed.map((row) => row.text).join("") !== machine.list) broken.add("listed rows differ from the summary");
  }
  const intoA = importInto(a, b);
  const intoB = importInto(b, a);
  if (seen(intoA) !== seen(intoB)) broken.add("importing both ways at once differs");
  if (seen(importInto(b, intoA)) !== seen(intoA)) broken.add("importing back differs");
  if (exact(importInto(intoA, b)) !== exact(intoA)) broken.add("importing the same file again writes");
  if (exact(importInto(a, a)) !== exact(a)) broken.add("importing its own file writes");
  for (const id of new Set([...Object.keys(a.rows), ...Object.keys(b.rows)])) {
    if ((a.rows[id]?.reviewed || b.rows[id]?.reviewed) && !intoA.rows[id]) broken.add("a review is lost");
  }
}

describe("where decisions stand after imports between two machines", () => {
  it("is the same on both, whichever imports first, and keeps every review", { timeout: 80_000 }, () => {
    const states = new Set<string>();
    const broken = new Set<string>();
    const visit = (a: Machine, b: Machine, time: number, depth: number): void => {
      const key = `${exact(a)}|${exact(b)}${a.next}${b.next}|${depth}`;
      if (states.has(key)) return;
      states.add(key);
      check(a, b, broken);
      if (depth === 0) return;
      for (const name of [0, 1]) {
        const here = name ? b : a;
        const other = name ? a : b;
        const step = (after: Machine) =>
          name ? visit(a, after, time + 1, depth - 1) : visit(after, b, time + 1, depth - 1);
        for (const list of LISTS) {
          if (list === here.list) continue;
          for (const keeps of [false, true]) step(rewrite(name, here, list, time, keeps));
        }
        step({ ...here, version: time });
        for (const row of Object.values(here.rows)) {
          step({ ...here, rows: { ...here.rows, [row.id]: { ...row, reviewed: time } } });
        }
        step(importInto(here, other));
      }
    };
    const start = rewrite(0, { version: 0, list: "", rows: {}, next: 0 }, "ab", 1);
    visit(start, { ...structuredClone(start), next: 0 }, 2, DEPTH);
    expect(states.size).toBeGreaterThan(100_000);
    expect([...broken]).toEqual([]);
  });
});
