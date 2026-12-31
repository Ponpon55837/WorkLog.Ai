// The one table of stored JSON shapes: complete against the schema, and read alike by TypeScript and SQL.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { decode, type Cell } from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { storedCellSql } from "../../packages/storage/src/stored-cell-sql.js";
import { CELLS, cellOf } from "../../packages/storage/src/stored-cells.js";
import { buildProjections } from "../helpers/build-projections.js";
import { DAMAGED_TEXTS } from "../helpers/damaged-texts.js";
import { seedProjectDataWorld } from "./project-data-world.js";

const EVERY_CELL = Object.entries(CELLS).flatMap(([table, columns]) =>
  Object.entries(columns as Record<string, Cell<unknown>>).map(([column, cell]) => ({ table, column, cell })),
);
/** Columns whose name does not say that they hold JSON. */
const NAMED_OTHERWISE = [
  "projection_state.owed_segments",
  "schema_migrations.report",
  "session_diagrams.source",
  "session_paths.stored_as",
  "sessions.request_fingerprint",
];
/** An id made of the parts it stands for: compared whole, never read as JSON. */
const OPAQUE = ["report_summary_replacements.id"];
const db = new DatabaseSync(":memory:");
initializeWorkIntelligenceDatabase(db, ":memory:");
afterAll(() => db.close());

function schemaColumns() {
  return db
    .prepare(
      `SELECT t.name AS "table", c.name AS "column", c.type AS type, c.dflt_value AS fallback
       FROM sqlite_master t JOIN pragma_table_info(t.name) c
       WHERE t.type = 'table' AND t.name NOT LIKE 'sqlite_%' AND t.name NOT GLOB 'search_fts_*'`,
    )
    .all() as Array<{ table: string; column: string; type: string; fallback: string | null }>;
}

function storedJsonKind(text: string): string | undefined {
  try {
    return typeof JSON.parse(text);
  } catch {
    return undefined;
  }
}

describe("the table of stored cells", () => {
  it("has exactly the JSON columns of the database's own schema", () => {
    const json = schemaColumns()
      .filter(({ column, fallback }) => /_json$|^vv$/.test(column) || /^'[[{]/.test(fallback ?? ""))
      .map(({ table, column }) => `${table}.${column}`);
    expect(EVERY_CELL.map(({ table, column }) => `${table}.${column}`).sort()).toEqual(
      [...json, ...NAMED_OTHERWISE].sort(),
    );
    const columns = new Set(schemaColumns().map(({ table, column }) => `${table}.${column}`));
    expect(NAMED_OTHERWISE.filter((name) => !columns.has(name))).toEqual([]);
  });

  it("reads every column's own default as a value or as absent", () => {
    for (const { table, column, fallback } of schemaColumns()) {
      const cell = cellOf(table, column);
      if (!cell || fallback === null) continue;
      const text = fallback.replace(/^'|'$/g, "");
      // An empty version vector is what a row has before its insert trigger counts it.
      if (column === "vv") continue;
      expect(decode(cell, text).kind, `${table}.${column} ${text}`).not.toBe("unreadable");
    }
  });
});

describe("a database the product wrote", () => {
  const folder = mkdtempSync(join(tmpdir(), "wi-stored-cells-"));
  const { store } = seedProjectDataWorld(folder);
  buildProjections(store);
  const world = store.databaseHandle;
  const texts = (table: string, column: string) =>
    world
      .prepare(`SELECT DISTINCT "${column}" AS text FROM "${table}" WHERE typeof("${column}") = 'text'`)
      .all()
      .map(({ text }) => text as string);
  afterAll(() => {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it("holds no unreadable cell, and each value reads the same once written again", () => {
    let read = 0;
    for (const { table, column, cell } of EVERY_CELL)
      for (const text of texts(table, column)) {
        const answer = decode(cell, text);
        expect(answer.kind, `${table}.${column} ${text}`).not.toBe("unreadable");
        if (answer.kind !== "value") continue;
        expect(decode(cell, JSON.stringify(answer.value)), `${table}.${column}`).toEqual(answer);
        read += 1;
      }
    expect(read).toBeGreaterThan(50);
  });

  it("holds JSON lists and objects in no other column", () => {
    const others = schemaColumns()
      .filter(({ table, column, type }) => type === "TEXT" && !cellOf(table, column))
      .filter(({ table, column }) =>
        texts(table, column).some((text) => /^[[{]/.test(text) && storedJsonKind(text) === "object"),
      )
      .map(({ table, column }) => `${table}.${column}`);
    expect(others).toEqual(OPAQUE);
  });
});

describe("SQL and TypeScript", () => {
  const ask = (cell: Cell<unknown>, text: string | null, entries: boolean) => {
    const { certain, unreadable } = storedCellSql("t.value", cell, { entries });
    return db.prepare(`SELECT ${certain} AS certain, ${unreadable} AS unreadable FROM (SELECT ? AS value) t`).get(text);
  };
  /** The value with its inner parts left out: what the outermost type alone says. */
  const outermost = (cell: Cell<unknown>): Cell<unknown> => ({
    ...cell,
    accepts: (value): value is unknown => {
      const type =
        value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "string" ? "text" : typeof value;
      return cell.types.some((one) => (one === "integer" || one === "real" ? "number" : one) === type);
    },
  });

  it("give every text the same answer, for every cell, on its outermost type", () => {
    for (const { table, column, cell } of EVERY_CELL)
      for (const text of DAMAGED_TEXTS) {
        const read = decode(outermost(cell), text).kind;
        expect(ask(cell, text, false), `${table}.${column} ${JSON.stringify(text)}`).toEqual({
          certain: read === "value" ? 1 : 0,
          unreadable: read === "unreadable" ? 1 : 0,
        });
      }
  });

  it("give every text the same answer on the entries of a list of single values", () => {
    for (const { table, column, cell } of EVERY_CELL) {
      if (!cell.entries?.includes("text")) continue;
      for (const text of DAMAGED_TEXTS) {
        const read = decode(cell, text).kind;
        expect(ask(cell, text, true), `${table}.${column} ${JSON.stringify(text)}`).toEqual({
          certain: read === "value" ? 1 : 0,
          unreadable: read === "unreadable" ? 1 : 0,
        });
      }
    }
  });
});
