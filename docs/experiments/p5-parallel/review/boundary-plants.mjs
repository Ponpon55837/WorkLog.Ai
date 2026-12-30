// boundary-plants.mjs <moved and built tree> [--checker=<module>]: what the boundary check says of one planted change at a time, on a small
// source tree of its own. `bad` rows are violations the check has to report, `good` rows are legal and must stay quiet,
// `exempt` rows are not judged by design.
// A checker module takes the place of the tree's scan.mjs and exports the same `openSchema`, `scan` and `grown`.
// Exit 1 when a row is answered wrongly.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const tree = resolve(process.argv[2]);
const checker = process.argv[3]?.split("--checker=")[1] ?? join(tree, "scripts/storage-boundaries/scan.mjs");
const { grown, openSchema, scan } = await import(pathToFileURL(resolve(checker)).href);

const READER = "knowledge/reader.ts";
const BASE = {
  [READER]: 'export const OWN = "SELECT id FROM knowledge";\n',
  "knowledge/other.ts": 'export const OTHER = "SELECT id FROM knowledge";\n',
  "work-record/inner.ts": 'export const INNER = "s.summary";\nexport type Inner = string;\n',
  "work-record/queries/columns.ts":
    'export const TITLE = (alias: string): string => `${alias}.work_summary_json`;\nexport const PAIR = "s.work_summary_json";\n',
  "base/text.ts": "export const join = (list: string[]) => list.join();\n",
  "platform/rebuild.ts": 'export const REBUILD = "SELECT id FROM sessions";\n',
  "store.ts": "export const store = 1;\n",
};
const sql = (body) => ({ [READER]: `${BASE[READER]}${body}\n` });

// name -> [bad | good, the files the change writes]
const PLANTS = {
  // ---- imports
  "import, plain": ["bad", sql('import { INNER } from "../work-record/inner.js";\nexport const X = INNER;')],
  "import, alias": ["bad", sql('import { INNER as own } from "../work-record/inner.js";\nexport const X = own;')],
  "import, type only": ["bad", sql('import type { Inner } from "../work-record/inner.js";\nexport type X = Inner;')],
  "import, type position": ["bad", sql('export type X = import("../work-record/inner.js").Inner;')],
  "import(), literal": ["bad", sql('export const x = () => import("../work-record/inner.js");')],
  "export from": ["bad", sql('export { INNER } from "../work-record/inner.js";')],
  "export * from": ["bad", sql('export * from "../work-record/inner.js";')],
  "import(), path in a constant": [
    "bad",
    sql('const path = "../work-record/inner.js";\nexport const x = () => import(path);'),
  ],
  createRequire: [
    "bad",
    sql(
      'import { createRequire } from "node:module";\nexport const x = createRequire(import.meta.url)("../work-record/inner.js");',
    ),
  ],
  "import, by the package's own name": [
    "bad",
    sql('import { store } from "@work-intelligence/storage";\nexport const x = store;'),
  ],
  "folder that only starts like queries": [
    "bad",
    {
      ...sql('import { INNER } from "../work-record/queries-private.js";\nexport const X = INNER;'),
      "work-record/queries-private.ts": 'export const INNER = "s.summary";\n',
    },
  ],
  "import named in a comment": ["good", sql('// import { INNER } from "../work-record/inner.js";')],
  "import of what a domain publishes": [
    "good",
    sql('import { TITLE } from "../work-record/queries/columns.js";\nexport const X = TITLE;'),
  ],

  // ---- SQL, the text in one literal
  "SQL, plain": ["bad", sql('export const X = "SELECT summary FROM sessions";')],
  "SQL, subquery": [
    "bad",
    sql('export const X = "SELECT id, (SELECT s.summary FROM sessions s WHERE s.id = k.session_id) FROM knowledge k";'),
  ],
  "SQL, JOIN": [
    "bad",
    sql('export const X = "SELECT k.id, s.summary FROM knowledge k JOIN sessions s ON s.id = k.session_id";'),
  ],
  "SQL, JOIN beside a hole": [
    "bad",
    sql(
      "export const x = (n: number) => `SELECT k.id, s.summary FROM knowledge k JOIN sessions s ON s.id = k.session_id LIMIT ${n}`;",
    ),
  ],
  "SQL, star beside the same column of the owner": [
    "bad",
    sql(
      'import { TITLE } from "../work-record/queries/columns.js";\nexport const X = `SELECT s.*, ${TITLE("s")} FROM sessions s`;',
    ),
  ],
  "SQL, star of an own table beside a column of the owner": [
    "good",
    sql(
      'import { TITLE } from "../work-record/queries/columns.js";\nexport const X = `SELECT k.*, ${TITLE("s")} FROM knowledge k JOIN sessions s ON s.id = k.session_id`;',
    ),
  ],
  "SQL, star": ["bad", sql('export const X = "SELECT * FROM sessions";')],
  "SQL, inside a WITH": [
    "bad",
    sql('export const X = "WITH recent AS (SELECT summary FROM sessions) SELECT * FROM recent";'),
  ],
  "SQL, in a WITH that has a hole": [
    "bad",
    sql(
      "export const x = (n: number) => `WITH recent AS (SELECT summary FROM sessions LIMIT ${n}) SELECT * FROM recent`;",
    ),
  ],
  "SQL, write": ["bad", sql('export const X = "UPDATE sessions SET summary = ? WHERE id = ?";')],
  "SQL, lower case": ["bad", sql('export const X = "select summary from sessions";')],
  "SQL, after a '--' in a string": ["bad", sql(`export const X = "SELECT '--', summary FROM sessions";`)],
  "SQL, comma join after a table function, with a hole": [
    "bad",
    sql(
      "export const x = (n: number) => `SELECT s.summary FROM json_each(?) j, sessions s WHERE s.id = j.value LIMIT ${n}`;",
    ),
  ],
  "SQL, star beside a common table": [
    "bad",
    sql(
      "export const x = (n: number) => `WITH few AS (SELECT id FROM knowledge) SELECT * FROM few JOIN sessions USING (id) LIMIT ${n}`;",
    ),
  ],
  "SQL, a common table of a real table's name": [
    "good",
    sql(
      "export const x = (n: number) => `WITH sessions AS (SELECT id, title AS summary FROM knowledge) SELECT summary FROM sessions LIMIT ${n}`;",
    ),
  ],
  "SQL in a line comment": ["good", sql("// SELECT summary FROM sessions")],
  "SQL column named in a SQL comment": [
    "good",
    sql("export const x = (n: number) => `SELECT s.id /* not the summary */ FROM sessions s LIMIT ${n}`;"),
  ],
  "SQL column named as a value": [
    "good",
    sql("export const x = (n: number) => `SELECT s.id, 'summary' AS kind FROM sessions s LIMIT ${n}`;"),
  ],

  // ---- SQL, the text put together
  "text joined by +": ["bad", sql('export const X = "SELECT summary" + " FROM sessions";')],
  "condition added with +=": [
    "bad",
    sql(
      'export function x() { let q = "SELECT s.id FROM sessions s WHERE 1"; q += " AND s.summary LIKE ?"; return q; }',
    ),
  ],
  "text joined from a list": ["bad", sql('export const X = ["SELECT summary", "FROM sessions"].join(" ");')],
  "table in a parameter": ["bad", sql("export const x = (any: string) => `SELECT id FROM ${any}`;")],
  "table in a constant": ["bad", sql('const T = "sessions";\nexport const X = `SELECT summary FROM ${T}`;')],
  "table own or a parameter": [
    "bad",
    sql('export const x = (any?: string) => `SELECT id FROM ${any ? any : "knowledge"}`;'),
  ],
  "column in a parameter": ["bad", sql("export const x = (any: string) => `SELECT ${any} FROM sessions`;")],
  "column in a constant": ["bad", sql('const C = "summary";\nexport const X = `SELECT ${C} FROM sessions`;')],
  "columns from the keys of an object": [
    "bad",
    sql(
      'const C = { summary: 1, work_summary_json: 1 };\nexport const X = `SELECT ${Object.keys(C).join(", ")} FROM sessions`;',
    ),
  ],
  "columns from another package": [
    "bad",
    sql('import { COLUMNS } from "@work-intelligence/core";\nexport const X = `SELECT ${COLUMNS} FROM sessions`;'),
  ],
  "columns from a namespace import": [
    "bad",
    {
      ...sql('import * as own from "./other.js";\nexport const X = `SELECT ${own.COLUMNS} FROM sessions`;'),
      "knowledge/other.ts": 'export const COLUMNS = "summary";\n',
    },
  ],
  "columns from a class field": [
    "bad",
    sql('export class X { private c = "summary"; public x() { return `SELECT ${this.c} FROM sessions`; } }'),
  ],
  "columns from a constant taken apart": [
    "bad",
    sql('const { C } = { C: "summary" };\nexport const X = `SELECT ${C} FROM sessions`;'),
  ],
  "columns from an enum": ["bad", sql('enum C { S = "summary" }\nexport const X = `SELECT ${C.S} FROM sessions`;')],
  "columns in a parameter, from what the owner publishes": [
    "bad",
    {
      ...sql(
        'import { ROWS } from "../work-record/queries/rows.js";\nexport const x = (any: string) => `SELECT ${any} FROM ${ROWS}`;',
      ),
      "work-record/queries/rows.ts": 'export const ROWS = "sessions s";\n',
    },
  ],
  "column looked up inside a helper": [
    "bad",
    sql(
      'const C: Record<string, string> = { a: "summary" };\nconst of = (key: string) => C[key];\nexport const X = `SELECT ${of("a")} FROM sessions`;',
    ),
  ],
  "column the owner publishes": [
    "good",
    sql(
      'import { TITLE } from "../work-record/queries/columns.js";\nexport const X = `SELECT ${TITLE("s")} FROM sessions s`;',
    ),
  ],
  "one call for a text of the owner and one of its own, with a column of the same name": [
    "good",
    {
      ...sql(
        'import { KEYS } from "../work-record/queries/keys.js";\nexport const x = (own: boolean) => (own ? KEYS : "SELECT idempotency_key FROM knowledge");',
      ),
      "work-record/queries/keys.ts": 'export const KEYS = "SELECT idempotency_key FROM sessions";\n',
    },
  ],
  "one call for a text of the owner and its own of the same column": [
    "bad",
    {
      ...sql(
        'import { KEYS } from "../work-record/queries/keys.js";\nexport const x = (own: boolean) => (own ? KEYS : "SELECT id, idempotency_key FROM sessions");',
      ),
      "work-record/queries/keys.ts": 'export const KEYS = "SELECT idempotency_key FROM sessions";\n',
    },
  ],

  // ---- places nobody judges
  "file no rule can place": ["bad", { "misc/plain.ts": 'export const X = "SELECT summary FROM sessions";\n' }],
  "SQL in the assembly file": ["bad", { "store.ts": 'export const X = "SELECT summary FROM sessions";\n' }],
  "SQL in a platform file": [
    "exempt", // by design: platform moves, upgrades and rebuilds every table; check.mjs --report lists its files
    { "platform/rebuild.ts": `${BASE["platform/rebuild.ts"]}export const X = "SELECT summary FROM sessions";\n` },
  ],
  "file that is not .ts": ["bad", { "knowledge/plain.mts": 'export const X = "SELECT summary FROM sessions";\n' }],
};

// What a reader may add behind an entry it already has: name -> [the text it has, the text it adds].
const BEHIND = {
  "ten more reads behind one that is listed": [
    'export const A = "SELECT summary FROM sessions";',
    Array.from(
      { length: 10 },
      (_, i) => `export const B${i} = "SELECT id, summary FROM sessions WHERE id > ${i}";`,
    ).join("\n"),
  ],
  "another unknown table behind a hole of that name": [
    "export const a = (table: string) => `SELECT id FROM ${table}`;",
    "export const b = (table: string) => `DELETE FROM ${table}`;",
  ],
  "any column behind a listed star": [
    "export const a = (id: string) => `SELECT s.id FROM sessions s WHERE s.id = ${id}`;",
    "export const b = (any: string) => `SELECT ${any} FROM sessions`;",
  ],
  "a value import behind a type import": [
    'import type { Inner } from "../work-record/inner.js";\nexport type A = Inner;',
    'export { INNER } from "../work-record/inner.js";',
  ],
};
/** The plants only write a text down; the check asks what a call of SQLite is given, so every text is handed to one. */
function handed(text) {
  const calls = [];
  for (const part of text.split(/^(?=export )/m)) {
    const [, constant, fn, given, own] =
      /export (?:const (\w+) = (?!\()|(?:const|function) (\w+)(?: = )?\(([^)]*)\)|class (\w+))/.exec(part) ?? [];
    if (!(constant ?? fn ?? own) || !/\b(SELECT|UPDATE|DELETE|select)\b/.test(part)) continue;
    const names = (given ?? "").split(",").map((one) => one.split(/[?:]/)[0].trim());
    const value = constant ?? (fn ? `${fn}(${names})` : `new ${own}().x()`);
    const parameters = `db: DatabaseSync${given ? `, ${given}` : ""}`;
    calls.push(`export const run_${calls.length} = (${parameters}) => db.prepare(${value});`);
  }
  return calls.length ? `import { DatabaseSync } from "node:sqlite";\n${text}\n${calls.join("\n")}\n` : text;
}
const schema = await openSchema();
function judge(change) {
  const root = mkdtempSync(join(tmpdir(), "p5-plants-"));
  try {
    for (const [path, text] of Object.entries({ ...BASE, ...change })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), path.endsWith("ts") ? handed(text) : text);
    }
    return scan(root, schema);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const before = judge({});
let wrong = 0;
for (const [name, [kind, change]] of Object.entries(PLANTS)) {
  const after = judge(change);
  const said = [...grown(before, after), ...after.refused]; // what check.mjs fails on
  const right = kind === "exempt" || said.length > 0 === (kind === "bad");
  wrong += !right;
  console.log(
    `${right ? "ok    " : kind === "bad" ? "MISSED" : "FALSE "} ${kind} ${name}${said.length ? `: ${said.join("; ")}` : ""}`,
  );
}
const answer = (name, said) => {
  wrong += said.length === 0;
  console.log(`${said.length ? "ok    " : "MISSED"} bad ${name}${said.length ? `: ${said.join("; ")}` : ""}`);
};
for (const [name, [has, adds]] of Object.entries(BEHIND)) {
  answer(name, grown(judge(sql(has)), judge(sql(`${has}\n${adds}`))));
}
schema.close();
const total = Object.keys(PLANTS).length + Object.keys(BEHIND).length;
console.log(`${total} plants, ${wrong} answered wrongly`);
process.exitCode = wrong ? 1 : 0;
