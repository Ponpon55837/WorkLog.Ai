// The one table of stored JSON shapes: complete against the schema, and read alike by TypeScript and SQL.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { decode, type Cell } from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { indexedCaseSql, storedCaseSql } from "../../packages/storage/src/stored-cell-sql.js";
import { CELLS, cellOf } from "../../packages/storage/src/stored-cells.js";
import { buildProjections } from "../helpers/build-projections.js";
import { DAMAGED_TEXTS } from "../helpers/damaged-texts.js";
import { drawCell, oneOffAtRandom, textOf } from "../helpers/random-cells.js";
import { mulberry32 } from "../helpers/graph-world.js";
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

/** Cells with a condition that only TypeScript asks (`storedCaseSql`): a statement takes more for a value. */
const ASKED_BY_TYPESCRIPT: readonly string[] = [
  "agent_review_requests.completion_pages_json",
  "knowledge.convention_withdrawal_json",
  "report_synthesis_requests.calendar_json",
  ...EVERY_CELL.filter(({ column }) => column === "vv").map(({ table }) => `${table}.vv`),
];
const isList = (value: unknown): value is unknown[] => Array.isArray(value);
const ODD: readonly unknown[] = [null, true, false, 7, "", "text", [], ["text"], [7], [null], {}, { odd: 1 }];

/** A value `cell` takes, with every part it may have. */
function sample({ types, values, inside, accepts }: Cell<unknown>): unknown {
  if (inside && "entry" in inside) return [sample(inside.entry)];
  if (inside) {
    const parts = { ...inside.required, ...inside.optional };
    return Object.fromEntries(Object.entries(parts).map(([key, part]) => [key, sample(part)]));
  }
  if (values) return values[0];
  return types.includes("text") ? "2030-01-01T00:00:00.000Z" : ODD.find((value) => value !== null && accepts(value));
}

/** `value`, each time with one of its parts, at any depth, of another type or gone. */
function* oneOff(value: unknown): Generator<unknown> {
  yield* ODD;
  if (isList(value)) {
    for (const item of oneOff(value[0])) yield [value[0], item];
  } else if (typeof value === "object" && value !== null) {
    for (const [key, part] of Object.entries(value)) {
      const { [key]: _gone, ...rest } = value as Record<string, unknown>;
      yield rest;
      for (const item of oneOff(part)) yield { ...value, [key]: item };
    }
  }
}

const RANDOM_SEED = 20270101;
const RANDOM_CELLS = 1_500;
const TEXTS_PER_CELL = 12;
const MUST_BE_DRAWN = [
  ...["text", "integer", "true", "any", "enum", "nullable"].flatMap((name) => [
    `required > ${name}`,
    `optional > ${name}`,
  ]),
  ...["list > enum", "list > list > enum", "list > required > enum", "list > optional > enum", "record > enum"],
  ...["optional > list > nullable", "required > optional > enum", "optional > record > integer"],
];

const describeCell = ({ types, values, inside }: Cell<unknown>): string =>
  JSON.stringify({ types, values, inside }, (key, value: unknown) => (key === "names" ? undefined : value));

describe("SQL and TypeScript", () => {
  const ask = (cell: Cell<unknown>, text: string | null) => {
    const answer = storedCaseSql("t.value", cell, {
      value: "'value'",
      absent: "'absent'",
      unreadable: "'unreadable'",
    });
    return (db.prepare(`SELECT ${answer} AS answer FROM (SELECT ? AS value) t`).get(text) as { answer: string }).answer;
  };
  /** What an index can hold of `ask`: null where only the row tells. */
  const known = (cell: Cell<unknown>, text: string | null) => {
    const answer = indexedCaseSql("t.value", cell, {
      value: "'value'",
      absent: "'absent'",
      unreadable: "'unreadable'",
    });
    return (db.prepare(`SELECT ${answer} AS answer FROM (SELECT ? AS value) t`).get(text) as { answer: string | null })
      .answer;
  };
  const BY_BOTH = EVERY_CELL.map(({ table, column, cell }) => ({ name: `${table}.${column}`, cell })).filter(
    ({ name }) => !ASKED_BY_TYPESCRIPT.includes(name),
  );

  it.each(BY_BOTH)("give every text of $name the same answer, whatever part is off", ({ cell }) => {
    const texts = [...DAMAGED_TEXTS, ...Array.from(oneOff(sample(cell)), (value) => JSON.stringify(value))];
    const answers = { absent: 0, value: 0, unreadable: 0 };
    for (const text of texts) {
      const { kind } = decode(cell, text);
      answers[kind] += 1;
      expect(ask(cell, text), JSON.stringify(text)).toBe(kind);
    }
    expect(answers.value).toBeGreaterThan(0);
  });

  it("tell a verification with up to eight gaps without its row", () => {
    const cell = CELLS.sessions.verification_json;
    const withGaps = (count: number, last: unknown = "gap") =>
      JSON.stringify({ status: "passed", summary: "", gaps: [...Array<string>(count).fill("gap"), last] });
    for (let before = 0; before < 8; before += 1) {
      expect(known(cell, withGaps(before))).toBe("value");
      expect(known(cell, withGaps(before, 7))).toBe("unreadable");
    }
    for (const last of ["gap", 7]) expect(known(cell, withGaps(8, last))).toBeNull();
    for (const text of [null, "", "null"]) expect(known(cell, text)).toBe("absent");
    for (const text of ["BROKEN", '{"status":"failed","gaps":7}']) expect(known(cell, text)).toBe("unreadable");
  });

  it("give random cells the same answer for random texts, with the part of it an index can hold", () => {
    const random = mulberry32(RANDOM_SEED);
    const wrong: string[] = [];
    const answers = { absent: 0, value: 0, unreadable: 0 };
    const byIndex = { absent: 0, value: 0, unreadable: 0 };
    const seen = new Set<string>();
    for (let drawn = 0; drawn < RANDOM_CELLS; drawn += 1) {
      const { cell, drawn: names, sample } = drawCell(random);
      for (const name of names) seen.add(name);
      for (let asked = 0; asked < TEXTS_PER_CELL; asked += 1) {
        const value = sample();
        const text = textOf(asked % 3 === 0 ? value : oneOffAtRandom(random, value));
        const { kind } = decode(cell, text);
        answers[kind] += 1;
        const inSql = ask(cell, text);
        if (inSql !== kind) wrong.push(`${describeCell(cell)} ${text}: TypeScript ${kind}, SQL ${inSql}`);
        const indexed = known(cell, text);
        if (indexed === kind) byIndex[kind] += 1;
        else if (indexed !== null) wrong.push(`${describeCell(cell)} ${text}: the index says ${indexed} of ${kind}`);
      }
    }
    expect(wrong.slice(0, 5), `${wrong.length} differ`).toEqual([]);
    expect(answers.absent + answers.value + answers.unreadable).toBeGreaterThanOrEqual(10_000);
    expect(byIndex.absent).toBe(answers.absent);
    for (const count of Object.values(byIndex)) expect(count).toBeGreaterThan(200);
    for (const count of Object.values(answers)) expect(count).toBeGreaterThan(200);
    expect(MUST_BE_DRAWN.filter((name) => !seen.has(name))).toEqual([]);
  });
});
