// The hand-written list of what counts, held against the triggers, the comparison of an import and the schema.
import type { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_EXPORT_COLUMNS,
  VERSIONED_TABLES,
  type VersionedTable,
} from "../../../packages/core/src/index.js";
import { sameChoices, sameStates, uncomparedColumns } from "../../../packages/storage/src/project-data-row-verdict.js";
import { oneRow } from "../../helpers/one-row.js";
import { COUNTED_COLUMNS, KEPT_BY_DATABASE, type Verdict } from "./counted-columns.js";
import { cleanup, DIAGRAM, finalize, first, row } from "./world.js";

const open: DatabaseSync[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});
afterAll(cleanup);

/** What each write adds: a value where there was another or none, another value, the same again, and none. */
const ADDS: Readonly<Record<Verdict, readonly [number, number, number, number]>> = {
  counts: [1, 1, 0, 1],
  presence: [1, 0, 0, 1],
  choice: [1, 1, 0, 0],
  not: [0, 0, 0, 0],
};
const columnsOf = (db: DatabaseSync, table: VersionedTable) =>
  db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number }>;

describe.each(VERSIONED_TABLES)("what counts as a change of %s", (table) => {
  const judged = COUNTED_COLUMNS[table];

  it("is said of every column the database has, and of no other", () => {
    const db = oneRow(table);
    open.push(db);
    expect(Object.keys(judged).sort()).toEqual(
      columnsOf(db, table)
        .map(({ name }) => name)
        .sort(),
    );
  });

  it("is what the triggers count", () => {
    const db = oneRow(table);
    open.push(db);
    const count = () =>
      Object.values(JSON.parse(String(db.prepare(`SELECT vv FROM ${table}`).get()!.vv)) as Record<string, number>)[0]!;
    const wrong: string[] = [];
    for (const { name, notnull } of columnsOf(db, table).filter(({ name }) => !KEPT_BY_DATABASE.has(name))) {
      const write = db.prepare(`UPDATE ${table} SET ${name} = ?`);
      const added = ["first", "second", "second", ...(notnull ? [] : [null])].map((value) => {
        const before = count();
        write.run(value);
        return count() - before;
      });
      const expected = ADDS[judged[name]![0]].slice(0, added.length);
      if (String(added) !== String(expected)) wrong.push(`${name}: ${added.join()}, not ${expected.join()}`);
    }
    expect(wrong).toEqual([]);
  });

  it("is what an import compares", () => {
    const [none, one, other] = [null, "2030-01-01T00:00:00.000Z", "2031-01-01T00:00:00.000Z"];
    const wrong = Object.entries(judged).flatMap(([column, [verdict]]) => {
      const differs = (left: string | null, right: string | null) =>
        !uncomparedColumns(table).includes(column) ||
        !sameStates(table, { [column]: left }, { [column]: right }) ||
        !sameChoices(table, { [column]: left }, { [column]: right });
      // The import has mapped the project before it compares: another one is a row of somebody else, and never changes.
      // A column that no file carries is compared with nothing.
      if (column === "project_id" || !(PROJECT_DATA_EXPORT_COLUMNS[table] as readonly string[]).includes(column))
        return [];
      const [filled, changed] = [differs(none, one), differs(one, other)];
      const expected = [verdict === "counts" || verdict === "presence", verdict === "counts" || verdict === "choice"];
      return String([filled, changed]) === String(expected) ? [] : [`${column}: ${filled}, ${changed}`];
    });
    expect(wrong).toEqual([]);
  });
});

it("the archive a newer version shows is no change of the Knowledge, a person's archive is one", () => {
  const db = oneRow("knowledge");
  open.push(db);
  const vv = () => String(db.prepare("SELECT vv FROM knowledge").get()!.vv);
  db.exec("UPDATE knowledge SET status = 'active'");
  const before = vv();
  db.exec("UPDATE knowledge SET status = 'archived', status_overridden = 1");
  expect(vv()).toBe(before);
  db.exec("UPDATE knowledge SET status = 'archived', status_overridden = 0");
  expect(vv()).not.toBe(before);
});

// The drawings of a Session are part of what it says, though they are rows of their own. Waits for the core.
describe("the drawings of a Session count as a change of the Session", () => {
  const at = "2026-03-01T00:00:00.000Z";
  const drawn = (...diagrams: Array<[title: string, label: string]>) => ({
    verification: { status: "in_progress" },
    startedAt: at,
    completedAt: at,
    diagrams: diagrams.map(([title, label]) => ({
      kind: "architecture",
      formatVersion: 1,
      title,
      source: DIAGRAM(label),
    })),
  });
  it.fails.each([
    ["one drawn again", [["Valve", "Valve 2"]]],
    [
      "one more",
      [
        ["Valve", "Valve"],
        ["Pump", "Pump"],
      ],
    ],
    ["one left out", []],
  ] as Array<[string, Array<[string, string]>]>)("%s", (_name, next) => {
    const a = first("A", drawn(["Valve", "Valve"]));
    const vv = () => row(a, "sessions", "title <> 'Other'").vv;
    const before = vv();
    finalize(a, drawn(...next));
    expect(vv()).not.toBe(before);
  });
});
