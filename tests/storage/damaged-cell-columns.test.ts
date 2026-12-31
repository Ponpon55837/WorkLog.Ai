import { afterAll, beforeAll, expect, it } from "vitest";
import { STORED_JSON_SHAPES } from "../../packages/storage/src/stored-json-shapes.js";
import { DAMAGES, DamagedWorlds, columnsHoldingJson, damageCell, jsonColumns, parts } from "../helpers/damaged-cell.js";

let worlds: DamagedWorlds;
beforeAll(() => {
  worlds = new DamagedWorlds();
});
afterAll(() => worlds.close());
const open = () => worlds.open().user.databaseHandle;

/** Holds a text only between a permanent deletion and the purge after it; `damaged-cell-rebuild` writes one. */
const EMPTY = ["projection_state.owed_segments"];

/** The columns nobody listed, and those listed without a value to damage. */
function gaps(db = open()) {
  const listed = jsonColumns(db);
  const isEmpty = (column: string) => {
    const [table, name] = parts(column);
    return db.prepare(`SELECT 1 FROM ${table} WHERE ${name} IS NOT NULL`).get() === undefined;
  };
  return {
    unlisted: columnsHoldingJson(db).filter((column) => !listed.includes(column)),
    empty: listed.filter(isEmpty),
  };
}

it("lists every column that holds JSON, each with a value to damage", () => {
  const listed = jsonColumns(open());
  expect(listed).toHaveLength(69);
  expect(new Set(listed).size).toBe(69);
  const shaped = Object.entries(STORED_JSON_SHAPES).flatMap(([table, columns]) =>
    Object.keys(columns).map((name) => `${table}.${name}`),
  );
  expect(shaped.filter((column) => !listed.includes(column))).toEqual([]);
  expect(gaps()).toEqual({ unlisted: [], empty: EMPTY });
});

it("misses a column that is added under either kind of name", () => {
  const db = open();
  db.exec("ALTER TABLE evidence ADD COLUMN extra_json TEXT; ALTER TABLE evidence ADD COLUMN extra TEXT");
  db.exec(`UPDATE evidence SET extra = '["one"]'`);
  expect(jsonColumns(db)).toHaveLength(70);
  expect(gaps(db)).toEqual({ unlisted: ["evidence.extra"], empty: ["evidence.extra_json", ...EMPTY] });
});

it("is refused a damage by three CHECK constraints alone", () => {
  const db = open();
  const refused = jsonColumns(db)
    .filter((column) => !EMPTY.includes(column))
    .flatMap((column) =>
      DAMAGES.filter((damage) => !damageCell(db, column, damage, "first")).map((damage) => `${column}: ${damage}`),
    );
  expect(refused).toEqual([
    "knowledge_feedback.seen_json: not JSON",
    "session_decisions.left_json: not JSON",
    ...DAMAGES.map((damage) => `report_summary_replacements.id: ${damage}`),
  ]);
});
