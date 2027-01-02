// Statements kept compiled between calls (#659): what they answer is what a statement compiled anew would.
import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetStatements, keepStatements, prepared, rowsOf } from "../../packages/storage/src/prepared-statements.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const NUMBERS = "SELECT value FROM numbers ORDER BY value";
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
});

function database(): { db: DatabaseSync; path: string } {
  const directory = makeTemporaryDirectory("work-intelligence-statements-");
  const path = join(directory, "n.sqlite");
  const db = new DatabaseSync(path);
  cleanups.push(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.exec("CREATE TABLE numbers (value INTEGER); INSERT INTO numbers VALUES (1), (2), (3)");
  return { db, path };
}

const values = (rows: Iterable<{ value: number }>): number[] => Array.from(rows, ({ value }) => value);

describe("statements kept between calls", () => {
  it("compiles a text once while they are kept, and each time before and after", () => {
    const { db } = database();
    expect(prepared(db, NUMBERS)).not.toBe(prepared(db, NUMBERS));
    keepStatements(db);
    const kept = prepared(db, NUMBERS);
    expect(prepared(db, NUMBERS)).toBe(kept);
    expect(values(rowsOf(db, NUMBERS, []))).toEqual([1, 2, 3]);
    expect(prepared(db, NUMBERS)).toBe(kept);
    forgetStatements(db);
    expect(prepared(db, NUMBERS)).not.toBe(kept);
  });

  it("reads what another connection wrote, and a table that was changed, with the statement it kept", () => {
    const { db, path } = database();
    keepStatements(db);
    const kept = prepared(db, "SELECT * FROM numbers ORDER BY value");
    expect(kept.all()).toEqual([{ value: 1 }, { value: 2 }, { value: 3 }]);
    const other = new DatabaseSync(path);
    other.exec("INSERT INTO numbers VALUES (4); CREATE INDEX by_value ON numbers (value)");
    expect(prepared(db, NUMBERS).all()).toHaveLength(4);
    other.exec("ALTER TABLE numbers ADD COLUMN name TEXT DEFAULT 'n'; DELETE FROM numbers WHERE value < 4; VACUUM");
    other.close();
    expect(prepared(db, "SELECT * FROM numbers ORDER BY value")).toBe(kept);
    expect(kept.all()).toEqual([{ value: 4, name: "n" }]);
  });

  it("reads the same text inside its own rows, and after a read that was left early", () => {
    const { db } = database();
    keepStatements(db);
    const pairs: string[] = [];
    // Kept before the first read, so that the outer rows hold the statement the inner ones would share.
    prepared(db, NUMBERS);
    for (const outer of rowsOf<{ value: number }>(db, NUMBERS, [])) {
      expect(prepared(db, NUMBERS).all()).toHaveLength(3);
      for (const inner of rowsOf<{ value: number }>(db, NUMBERS, [])) pairs.push(`${outer.value}${inner.value}`);
    }
    expect(pairs).toEqual(["11", "12", "13", "21", "22", "23", "31", "32", "33"]);
    for (const { value } of rowsOf<{ value: number }>(db, NUMBERS, [])) if (value === 2) break;
    expect(values(rowsOf(db, NUMBERS, []))).toEqual([1, 2, 3]);
    // A read left early holds no lock on the table.
    db.exec("DROP TABLE numbers");
  });

  it("tells a failed read once, and reads whole the next time", () => {
    const { db } = database();
    keepStatements(db);
    let failing = true;
    db.function("checked", (value) => {
      if (failing && value === 2) throw new Error("synthetic");
      return value;
    });
    const read = () => values(rowsOf(db, "SELECT checked(value) AS value FROM numbers ORDER BY value", []));
    expect(read).toThrow("synthetic");
    failing = false;
    expect(read()).toEqual([1, 2, 3]);
  });

  it("compiles a text read row by row where it is asked for, not where its first row is read", () => {
    const { db } = database();
    keepStatements(db);
    const spy = vi.spyOn(db, "prepare");
    const rows = rowsOf<{ value: number }>(db, NUMBERS, []);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(values(rows)).toEqual([1, 2, 3]);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("gives up the text used longest ago when there are too many", () => {
    const { db } = database();
    keepStatements(db);
    const text = (i: number) => `SELECT ${i} AS value`;
    const first = prepared(db, text(0));
    const second = prepared(db, text(1));
    for (let i = 2; i < 500; i += 1) prepared(db, text(i));
    expect(prepared(db, text(0))).toBe(first);
    prepared(db, text(500));
    expect(prepared(db, text(0))).toBe(first);
    expect(prepared(db, text(1))).not.toBe(second);
  });

  it("starts empty for a read probe, and again after it, so a probe sees every read", () => {
    const { db } = database();
    keepStatements(db);
    const before = prepared(db, NUMBERS);
    const { totals } = withReadProbe(db, () => {
      expect(prepared(db, NUMBERS)).not.toBe(before);
      expect(values(rowsOf(db, NUMBERS, []))).toEqual([1, 2, 3]);
    });
    expect(totals).toMatchObject({ executions: 1, rows: 3, uncounted: [] });
    expect(prepared(db, NUMBERS).all()).toHaveLength(3);
    const spy = vi.spyOn(db, "prepare");
    prepared(db, NUMBERS);
    expect(spy).toHaveBeenCalledWith(NUMBERS);
    spy.mockRestore();
  });

  it("are given up when their store closes", () => {
    const directory = makeTemporaryDirectory("work-intelligence-statements-");
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const store = new WorkIntelligenceStore(join(directory, "s.sqlite"));
    const { db } = store as unknown as { db: DatabaseSync };
    const kept = prepared(db, "SELECT COUNT(*) AS value FROM sessions");
    expect(prepared(db, "SELECT COUNT(*) AS value FROM sessions")).toBe(kept);
    store.close();
    expect(() => prepared(db, "SELECT COUNT(*) AS value FROM sessions")).toThrow("database is not open");
  });
});
