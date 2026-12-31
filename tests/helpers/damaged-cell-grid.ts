/*
 * The grid column × damage × entry. An entry is tried only on the columns SQLite says it touches; by default each of
 * those pairs gets one damage of one row, the next pair the next damage. `DAMAGED_CELLS=every` tries all five damages of
 * the first row and of the last, and then every line of the list of known faults has to be met. `DAMAGED_CELLS_OUT`
 * names a file that gets one line for each cell.
 */
import { appendFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  DAMAGES,
  DamagedWorlds,
  MARK,
  damageCell,
  jsonColumns,
  keyOf,
  parts,
  type Column,
  type Damage,
  type Hit,
} from "./damaged-cell.js";
import { DERIVED, type Answer, type Call, type WriteEntry } from "./write-world.js";

/**
 * What one bad text did to a call:
 *   throws       it failed with no name of its own, where the whole database answers
 *   hides        records other than the damaged one are no longer in the answer
 *   overwrites   nothing in the database keeps the bad text any more, though the call keeps a good one
 */
export type Fault = "throws" | "hides" | "overwrites";
interface Found {
  readonly fault: Fault;
  /** The answer that failed, or the records that are missed. */
  readonly what: unknown;
}
/** `column fault` → its finding, and the entries that show it. */
export type Known = Readonly<Record<string, readonly [finding: string, entries: readonly string[]]>>;

type Which = "first" | "last";
const EVERY = process.env.DAMAGED_CELLS === "every";
const CHOICES = (["first", "last"] as const).flatMap((which) => DAMAGES.map((damage) => ({ damage, which })));

/** Texts a write replaces whatever they say: the service makes them again, or the call names new files. */
const REPLACED: ReadonlySet<Column> = new Set([
  "agent_review_requests.completion_pages_json",
  "knowledge_pages.review_basis_json",
  "knowledge_pages.source_marks_json",
  "sessions.changed_file_changes_json",
  "sessions.changed_files_json",
  "sessions.changed_files_provenance_json",
  "sessions.request_fingerprint",
]);
const isReplaced = (column: Column) => REPLACED.has(column) || column.endsWith(".vv") || DERIVED.test(column);

const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gu;
const idsIn = (value: unknown): ReadonlySet<string> => new Set(JSON.stringify(value ?? null).match(UUID));

/** A failure the call does not name: a status of 500, or an Agent's plain text. */
function isUnnamed({ failed, body }: Answer): boolean {
  if (!failed || typeof body !== "object" || body === null) return failed;
  return "status" in body && Number(body.status) >= 500;
}

/** Whether any record holds `text`; a derived row is no place to keep it. */
function keeps(db: DatabaseSync, text: string): boolean {
  const columns = db
    .prepare(
      `SELECT m.name AS "table", p.name AS name FROM sqlite_schema AS m JOIN pragma_table_info(m.name) AS p
        WHERE m.type = 'table' AND m.name NOT GLOB '*_fts*'`,
    )
    .all();
  return columns.some(
    ({ table, name }) =>
      !DERIVED.test(String(table)) &&
      db.prepare(`SELECT 1 FROM "${table}" WHERE instr("${name}", ?) LIMIT 1`).get(text) !== undefined,
  );
}

/** Whether the row still stands while its bad text is nowhere any more. */
function isOverwritten(db: DatabaseSync, column: Column, { rowid, text }: Hit): boolean {
  if (!text.includes(MARK) || isReplaced(column)) return false;
  const [table, name] = parts(column);
  const row = db.prepare(`SELECT ${name} AS text FROM ${table} WHERE ${keyOf(table)} = ?`).get(rowid);
  return row !== undefined && row.text !== text && !keeps(db, MARK);
}

interface Cell {
  readonly column: Column;
  readonly damage: Damage;
  readonly which: Which;
}

class Grid {
  private readonly worlds = new DamagedWorlds();

  public close(): void {
    this.worlds.close();
  }

  /** The JSON columns the call reads or writes. */
  public async columnsOf(entry: WriteEntry, call: Call): Promise<Column[]> {
    const { reads, writes } = await this.worlds.touchedBy(entry, call);
    return jsonColumns(this.worlds.open().user.databaseHandle).filter((name) => reads.has(name) || writes.has(name));
  }

  public async whole(entry: WriteEntry, call: Call): Promise<Answer> {
    return call(this.worlds.open(entry), entry);
  }

  /** What the call does with one bad text, or nothing where no row can hold it. */
  public async faults(whole: Answer, entry: WriteEntry, call: Call, cell: Cell): Promise<Found[] | undefined> {
    const w = this.worlds.open(entry);
    const db = w.user.databaseHandle;
    const [table, name] = parts(cell.column);
    const before = db.prepare(`SELECT ${keyOf(table)} AS damaged_row, * FROM ${table} WHERE ${name} IS NOT NULL`).all();
    const hit = damageCell(db, cell.column, cell.damage, cell.which);
    if (!hit) return undefined;
    const damaged = before.find((row) => row.damaged_row === hit.rowid)!;
    const answer = await call(w, entry);
    const found: Found[] = [];
    if (isUnnamed(answer)) found.push({ fault: "throws", what: answer.body });
    if (!answer.failed) {
      const own = idsIn(damaged);
      const left = idsIn(answer.body);
      const missed = [...idsIn(whole.body)].filter((id) => !left.has(id) && !own.has(id));
      if (missed.length > 0) found.push({ fault: "hides", what: missed });
    }
    if (isOverwritten(db, cell.column, hit) && (await this.isKeptOtherwise(entry, call, String(damaged[name]))))
      found.push({ fault: "overwrites", what: hit.text });
    return found;
  }

  /** Whether the call, on the whole database, leaves `text` where it can be found; one that never does is asked to replace it. */
  private async isKeptOtherwise(entry: WriteEntry, call: Call, text: string): Promise<boolean> {
    const w = this.worlds.open(entry);
    await call(w, entry);
    return keeps(w.user.databaseHandle, text);
  }
}

const log = (line: object) => {
  if (process.env.DAMAGED_CELLS_OUT) appendFileSync(process.env.DAMAGED_CELLS_OUT, `${JSON.stringify(line)}\n`);
};

/** One test for each entry: its faults are the known ones, no more and (when every cell is tried) no fewer. */
export function tryDamagedCells(
  entries: Readonly<Record<string, WriteEntry>>,
  callOf: (name: string) => Call,
  known: Known,
): void {
  let grid: Grid;
  beforeAll(() => {
    grid = new Grid();
  });
  afterAll(() => grid.close());

  const expected = (name: string) => Object.keys(known).filter((fault) => known[fault]![1].includes(name));
  it.for(Object.entries(entries).map(([name, entry], index) => ({ name, entry, index })))(
    "$name with one bad text",
    { timeout: 600_000 },
    async ({ name, entry, index }) => {
      const call = callOf(name);
      const whole = await grid.whole(entry, call);
      expect(isUnnamed(whole), JSON.stringify(whole.body)).toBe(false);
      const met = new Set<string>();
      for (const [at, column] of (await grid.columnsOf(entry, call)).entries()) {
        for (const { damage, which } of EVERY ? CHOICES : [CHOICES[(index + at) % CHOICES.length]!]) {
          const found = await grid.faults(whole, entry, call, { column, damage, which });
          log({ name, column, damage, which, found });
          for (const { fault } of found ?? []) met.add(`${column} ${fault}`);
        }
      }
      if (EVERY) expect([...met].sort()).toEqual(expected(name).sort());
      else expect([...met].filter((fault) => !expected(name).includes(fault))).toEqual([]);
    },
  );
}
