// Every place that reads a stored cell, in TypeScript or in SQL, by column: what a text nobody can read comes to there, and
// the test that holds it to that. The program finds the places; `stored-reads.jsonl` says the rest. A new one is red.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CELLS, cellOf } from "../../packages/storage/src/stored-cells.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { STORED_READS as ROWS, sharedApart, textOf, type Guard, type StoredRead } from "../helpers/stored-reads.js";
import { readingSources, scanReadPlaces, scanSilentReads } from "../helpers/stored-read-scan.js";
import { DatabaseSync } from "node:sqlite";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const COLUMNS = new Set(Object.values(CELLS).flatMap((cells) => Object.keys(cells)));
const SOURCES = readingSources(ROOT);
const keyOf = ({ place, how }: Pick<StoredRead, "place" | "how">) => `${how} ${place}`;
/** The triggers and indexes that read JSON, as the database itself holds them. */
function definitions(): Array<[string, number]> {
  const db = new DatabaseSync(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");
  const found = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('trigger', 'index') AND sql IS NOT NULL")
    .all() as Array<{ name: string; sql: string }>;
  db.close();
  return found.flatMap(({ name, sql }) => {
    const reads = sql.match(/\bjsonb?_(?:each|tree|extract|type|array_length|valid)\s*\(|->/gu)?.length ?? 0;
    return reads > 0 ? [[`sql sqlite_master ${name}`, reads] as [string, number]] : [];
  });
}

describe("every read of a stored cell", () => {
  const found = scanReadPlaces(SOURCES, COLUMNS);

  it("is listed, as often as it reads, and nothing else is", () => {
    const read = [...found.map((place): [string, number] => [keyOf(place), place.reads]), ...definitions()];
    // One that only takes what another has read for none, where nobody can read it.
    const isRead = new Set(read.map(([key]) => key));
    for (const place of scanSilentReads(SOURCES).keys()) if (!isRead.has(`ts ${place}`)) read.push([`ts ${place}`, 0]);
    const listed = ROWS.map((row): [string, number] => [keyOf(row), row.reads]);
    expect(read.length).toBeGreaterThan(500);
    expect(Object.fromEntries(listed.sort())).toEqual(Object.fromEntries(read.sort()));
  });

  it("is found behind a function that only hands the text on, by its callers", () => {
    const at = (file: string, text: string) => ({ file: `packages/storage/src/${file}`, text });
    const sources = [
      at(
        "one.ts",
        "export function open(label: string, text: string) { return inner(text); }\nconst inner = (t: string) => JSON.parse(t);",
      ),
      at("two.ts", 'import { open } from "./one.js";\nfunction uses(row: Row) { return open("tags", row.tags_json); }'),
      at(
        "three.ts",
        "function open(text: string) { return text; }\nfunction other(row: Row) { return open(row.tags_json); }",
      ),
    ];
    const places = scanReadPlaces(sources, new Set(["tags_json"])).map(({ place, names }) => [place, names]);
    expect(places).toEqual([
      ["one.ts inner", []],
      ["one.ts open", []],
      ["two.ts uses", ["tags_json"]],
    ]);
  });

  it("is listed with each column it names", () => {
    const listed = new Map(ROWS.map((row) => [keyOf(row), Object.keys(row.columns ?? {})]));
    const besides = new Map(ROWS.map((row) => [keyOf(row), row.besides ?? []]));
    const missing = found.flatMap((place) =>
      place.names
        .filter((name) => !besides.get(keyOf(place))?.includes(name))
        .filter((name) => !listed.get(keyOf(place))?.some((column) => column.endsWith(`.${name}`)))
        .map((name) => `${keyOf(place)} ${name}`),
    );
    expect(missing).toEqual([]);
    const columns = [...new Set([...listed.values()].flat())];
    expect(columns.filter((column) => !cellOf(...(column.split(".") as [string, string])))).toEqual([]);
  });

  it("says what a text nobody can read comes to there, or why none can come", () => {
    const bare = ROWS.filter(({ columns, why }) =>
      columns ? why !== undefined || Object.values(columns).some(([, said]) => !said) : !why,
    );
    expect(bare).toEqual([]);
  });

  it("gives one answer for none and for unreadable only where that is listed", () => {
    const silent = ROWS.flatMap((row) => (row.silent ? [[row.place, row.silent] as const] : []));
    expect(Object.fromEntries(silent.sort())).toEqual(Object.fromEntries([...scanSilentReads(SOURCES)].sort()));
  });

  it("names no column it does not read as shown alone or elsewhere", () => {
    const strangers = ROWS.filter(({ columns = {}, elsewhere = [], alone = [] }) =>
      [...elsewhere, ...alone].some((column) => !(column in columns)),
    );
    expect(strangers).toEqual([]);
  });

  it("is red where two places that never meet name the same evidence", () => {
    const columns = { "knowledge.tags_json": ["work_recall", "unreadable"] } as const;
    const rows = ["a.ts one", "b.ts two", "c.ts three"].map((place) => ({ place, columns }));
    const uses = new Map([["a.ts one", new Set(["b.ts two"])]]);
    expect(sharedApart(rows, uses)).toEqual(['["knowledge.tags_json","work_recall"]: a.ts one, c.ts three']);
    expect(sharedApart(rows, new Map([...uses, ["c.ts three", new Set(["b.ts two"])]]))).toEqual([]);
    const [one, two, three] = rows;
    expect(sharedApart([one!, two!, { ...three!, elsewhere: ["knowledge.tags_json"] }], uses)).toEqual([]);
    expect(sharedApart([one!, two!, { ...three!, alone: ["knowledge.tags_json"] }], uses)).toEqual([]);
  });

  // An entry of the matrix is looked up where it runs: `stored-read-guards.test.ts` of the server and of the MCP.
  it("names only tests that stand and are not left out", () => {
    const isUnknown = (guard: Guard): boolean => {
      if (typeof guard === "string") return false;
      const [file, title] = guard;
      if (!existsSync(`${ROOT}${file}`)) return true;
      const text = textOf(file);
      const at = text.indexOf(title);
      return at < 0 || /\.(?:fails|skip|todo)\b[^\n]*$/u.test(text.slice(0, at));
    };
    const guards = ROWS.flatMap(({ columns }) => Object.values(columns ?? {}).map(([guard]) => guard));
    const unknown = [...new Set(guards.filter(isUnknown).map((guard) => JSON.stringify(guard)))];
    expect(unknown).toEqual([]);
  });
});

it("no fault of the matrix is known and left", () => {
  expect(textOf("tests/fixtures/damaged-cell-known.jsonl")).toBe("");
});
