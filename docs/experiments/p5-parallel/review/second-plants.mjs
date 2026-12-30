// second-plants.mjs <moved and built tree>: a second set of plants for the boundary check, written without looking at how
// the check answers. A row is two small source trees; `bad` rows add a use of another domain's table, `good` rows do not.
// `ran` are the texts a test gave the call, as ran.json would hold them. Exit 1 when a row is answered wrongly.
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const tree = resolve(process.argv[2]);
const { grown, openSchema, scan } = await import(pathToFileURL(join(tree, "scripts/storage-boundaries/scan.mjs")).href);

const DB = 'import type { DatabaseSync } from "node:sqlite";\n';
const READER = "knowledge/reader.ts";
const OWN = "SELECT id FROM knowledge";
const FOREIGN = "SELECT summary FROM sessions";
const BASE = {
  [READER]: `${DB}export const own = (db: DatabaseSync) => db.prepare("${OWN}").all();\n`,
  "work-record/queries/columns.ts": 'export const SUMMARY = "s.summary";\nexport const GOAL = "s.work_summary_json";\n',
  "base/shared.ts": `${DB}export const shared = (db: DatabaseSync, sql: string) => db.prepare(sql).all();\n`,
  "store.ts": "export const store = 1;\n",
};
const reader = (body, more = {}) => ({ [READER]: `${DB}${body}\n`, ...more });
const other = (body, more = {}) => ({ "knowledge/other.ts": `${DB}${body}\n`, ...more });
const run = (sql, name = "x") => `export const ${name} = (db: DatabaseSync) => db.prepare(${sql}).all();`;
const SHARED = 'import { shared } from "../base/shared.js";\n';

const WIRED = (made) => ({
  "insight/a.ts": "export class A { all() { return 1; } }\n",
  "knowledge/b.ts": "export class B { constructor(readonly ask?: () => number) {} }\n",
  "store.ts": `import { A } from "./insight/a.js";\nimport { B } from "./knowledge/b.js";\nexport class Store {\n  private a: A;\n  private b: B;\n  constructor() { this.a = new A(); ${made} }\n}\n`,
});

const TIMES = "base/stored-times.ts";
const PLAIN = "base/plain.ts";
const both = (times, plain) => ({ [TIMES]: `${DB}${run(times, "t")}\n`, [PLAIN]: `${DB}${run(plain, "p")}\n` });
const WRITE = '"DELETE FROM sessions"';
const NONE = '"SELECT 1"';

// name -> { is: bad | good, before, after, ran }
const ROWS = {
  // ---- a shared function
  "one shared function, a text of each of two domains": {
    is: "good",
    before: {},
    after: {
      ...reader(`${SHARED}export const x = (db: DatabaseSync) => shared(db, "SELECT body FROM knowledge");`),
      "work-record/record.ts": `${DB}${SHARED}export const y = (db: DatabaseSync) => shared(db, "${FOREIGN}");\n`,
    },
  },
  "one shared function, the second domain's text is foreign to it": {
    is: "bad",
    before: { "work-record/record.ts": `${DB}${SHARED}export const y = (db: DatabaseSync) => shared(db, "${FOREIGN}");\n` },
    after: {
      ...reader(`${SHARED}export const x = (db: DatabaseSync) => shared(db, "${FOREIGN}");`),
      "work-record/record.ts": `${DB}${SHARED}export const y = (db: DatabaseSync) => shared(db, "${FOREIGN}");\n`,
    },
  },
  "a shared function is given a list of tables": {
    is: "bad",
    before: {},
    after: {
      "base/count.ts": `${DB}export const all = (db: DatabaseSync, tables: readonly string[]) => tables.map((table) => db.prepare(\`SELECT * FROM \${table}\`).all());\n`,
      ...reader('import { all } from "../base/count.js";\nexport const x = (db: DatabaseSync) => all(db, ["knowledge", "sessions"]);'),
    },
  },
  // ---- a part that is there only sometimes
  "an optional part the source shows": {
    is: "bad",
    before: {},
    after: reader(
      `export const x = (db: DatabaseSync, more: boolean) => db.prepare(\`${OWN} \${more ? "WHERE session_id IN (SELECT id FROM sessions WHERE summary = 1)" : ""}\`).all();`,
    ),
  },
  "an optional part beside a hole, no test runs it": {
    is: "bad",
    before: {},
    ran: ["SELECT id FROM knowledge WHERE id = ?"],
    after: reader(
      `export function x(db: DatabaseSync, words: string[], more: boolean) {\n  const where = words.map(() => "id = ?");\n  if (more) where.push("session_id IN (SELECT id FROM sessions WHERE summary = 1)");\n  return db.prepare(\`${OWN} WHERE \${where.join(" AND ")}\`).all();\n}`,
    ),
  },
  "an optional part that a builder adds from the second item on": {
    is: "bad",
    before: {},
    after: reader(
      `import { part } from "./part.js";\nexport const x = (db: DatabaseSync, ids: string[]) => db.prepare(\`${OWN} WHERE \${part(ids.length)}\`).all();`,
      {
        "knowledge/part.ts":
          'export const part = (n: number) => (n > 1 ? "session_id IN (SELECT id FROM sessions WHERE summary = 1)" : "id = 1");\n',
      },
    ),
  },
  "an optional part that a builder adds by a setting": {
    is: "bad",
    before: {},
    after: reader(
      `import { part } from "./part.js";\nexport const x = (db: DatabaseSync) => db.prepare(\`${OWN} WHERE \${part("id")}\`).all();`,
      {
        "knowledge/part.ts":
          'let wide = false;\nexport const widen = () => (wide = true);\nexport const part = (id: string) => (wide ? "session_id IN (SELECT id FROM sessions WHERE summary = 1)" : `${id} = 1`);\n',
      },
    ),
  },
  "a text in a property that is replaced later": {
    is: "bad",
    before: {},
    after: reader(
      `const config = { sql: "${OWN}" };\nexport const widen = () => { config.sql = "${FOREIGN}"; };\nexport const x = (db: DatabaseSync) => db.prepare(config.sql).all();`,
    ),
  },
  "a text in a field that the constructor replaces": {
    is: "bad",
    before: {},
    after: reader(
      `export class X {\n  private sql = "${OWN}";\n  constructor(more: boolean) { if (more) this.sql = "${FOREIGN}"; }\n  all(db: DatabaseSync) { return db.prepare(this.sql).all(); }\n}`,
    ),
  },
  // ---- behind something that could not be read before
  "a read added behind a call that was unread already": {
    is: "bad",
    before: reader(
      `const TAIL = "";\nconst outer = JSON.parse(process.env.X ?? "{}") as { sql: string };\nexport const x = (db: DatabaseSync, f: (s: string) => string) => db.prepare(f(outer.sql) + TAIL).all();`,
    ),
    after: reader(
      `const TAIL = " UNION SELECT summary FROM sessions";\nconst outer = JSON.parse(process.env.X ?? "{}") as { sql: string };\nexport const x = (db: DatabaseSync, f: (s: string) => string) => db.prepare(f(outer.sql) + TAIL).all();`,
    ),
  },
  "a second call that is as unread as the first": {
    is: "bad",
    before: reader(
      `export const make = (parts: { sql: string }[]) => (db: DatabaseSync) => db.prepare(parts[0]!.sql).all();`,
    ),
    after: reader(
      `export const make = (parts: { sql: string }[]) => (db: DatabaseSync) => db.prepare(parts[0]!.sql).all();`,
      other(`export const make = (parts: { sql: string }[]) => (db: DatabaseSync) => db.prepare(parts[0]!.sql).all();`),
    ),
  },
  // ---- how the text reaches SQLite
  "through a connection of an unknown type": {
    is: "bad",
    before: {},
    after: reader(`export const x = (db: any) => db.prepare("${FOREIGN}").all();`),
  },
  "through a function taken off the connection": {
    is: "bad",
    before: {},
    after: reader(`export const x = (db: DatabaseSync) => {\n  const prepare = db.prepare.bind(db);\n  return prepare("${FOREIGN}").all();\n};`),
  },
  "in lower case, through a connection of an unknown type": {
    is: "bad",
    before: {},
    after: reader(`export const x = (db: any) => db.prepare("select summary from sessions").all();`),
  },
  "a statement nothing calls": { is: "bad", before: {}, after: reader(`export const NEVER = "${FOREIGN}";`) },
  "exec of two statements": {
    is: "bad",
    before: {},
    after: reader(`export const x = (db: DatabaseSync) => db.exec("DELETE FROM knowledge; DELETE FROM sessions");`),
  },
  // ---- triggers and views
  "a trigger made by a domain that writes another's table": {
    is: "bad",
    before: {},
    after: reader(
      `export const x = (db: DatabaseSync) => db.exec("CREATE TRIGGER mine AFTER INSERT ON knowledge BEGIN UPDATE sessions SET summary = 1; END");`,
    ),
  },
  "a view made by a domain over another's table": {
    is: "bad",
    before: {},
    after: reader(`export const x = (db: DatabaseSync) => db.exec("CREATE TEMP VIEW mine AS ${FOREIGN}");`),
  },
  "a copy of another's table, kept in a temporary one": {
    is: "bad",
    before: {},
    after: reader(`export const x = (db: DatabaseSync) => db.exec("CREATE TEMP TABLE mine AS ${FOREIGN}");`),
  },
  // ---- whose text
  "an own column of the same name beside the owner's": {
    is: "good",
    before: {},
    after: reader(
      `import { SUMMARY } from "../work-record/queries/columns.js";\nexport const x = (db: DatabaseSync) => db.prepare(\`SELECT r.summary, \${SUMMARY} FROM (SELECT 'a' AS summary, 1 AS id) r JOIN sessions s ON s.id = r.id\`).all();`,
    ),
  },
  "a condition on a column whose owner publishes it for lists": {
    is: "bad",
    before: {},
    after: reader(
      `import { GOAL } from "../work-record/queries/columns.js";\nexport const x = (db: DatabaseSync) => db.prepare(\`SELECT \${GOAL} FROM sessions s WHERE s.summary LIKE ?\`).all();`,
    ),
  },
  // ---- the same after a change that adds nothing
  "the same statement in a file of another name": {
    is: "good",
    before: other(run(`"${FOREIGN}"`)),
    after: { "knowledge/renamed.ts": `${DB}${run(`"${FOREIGN}"`)}\n` },
  },
  "the same statement in a file of another domain": {
    is: "bad",
    before: other(run(`"${FOREIGN}"`)),
    after: { "reporting/report-new.ts": `${DB}${run(`"${FOREIGN}"`)}\n` },
  },
  "the same statement, its text now in a constant of the file": {
    is: "good",
    before: other(run(`"${FOREIGN}"`)),
    after: other(`const TEXT = "${FOREIGN}";\n${run("TEXT")}`),
  },
  "the same statement, its column now from the owner": {
    is: "good",
    before: other(run(`"SELECT s.summary FROM sessions s"`)),
    after: other(`import { SUMMARY } from "../work-record/queries/columns.js";\n${run("`SELECT ${SUMMARY} FROM sessions s`")}`),
  },
  "two of one kind, one now of an own table": {
    is: "good",
    before: other(`${run(`"${FOREIGN}"`)}\n${run(`"${FOREIGN} LIMIT 1"`, "y")}`),
    after: other(`${run(`"${FOREIGN}"`)}\n${run(`"${OWN}"`, "y")}`),
  },
  "a foreign text in a new file of platform": {
    is: "bad",
    before: {},
    after: { "platform/knowledge-helper.ts": `${DB}${run(`"${FOREIGN}"`)}\n` },
  },
  "a foreign write that moves from a domain into a file of platform": {
    is: "bad",
    before: { ...other(run('"DELETE FROM sessions"')), "platform/upkeep.ts": `${DB}${run('"SELECT 1"', "y")}\n` },
    after: { "platform/upkeep.ts": `${DB}${run('"SELECT 1"', "y")}\n${run('"DELETE FROM sessions"')}\n` },
  },
  // ---- what the owner publishes with a function of base
  "the owner's text, whose column a function of base writes": {
    is: "good",
    before: {},
    after: reader(
      `import { DONE } from "../work-record/queries/done.js";\nexport const x = (db: DatabaseSync) => db.prepare(\`SELECT s.id FROM sessions s WHERE \${DONE}\`).all();`,
      {
        "base/done-sql.ts": "export const doneSql = (row: string) => `${row}verification_json <> ''`;\n",
        "work-record/queries/done.ts": 'import { doneSql } from "../../base/done-sql.js";\nexport const DONE = doneSql("s.");\n',
      },
    ),
  },
  "one more column in a list that an unread call uses": {
    is: "bad",
    before: reader(
      `const COLUMNS = "s.id";\nexport const x = (db: DatabaseSync, f: (s: string) => { sql: string }) => [0].map((n) => db.prepare(f(COLUMNS).sql).all());`,
    ),
    after: reader(
      `const COLUMNS = "s.id, s.summary";\nexport const x = (db: DatabaseSync, f: (s: string) => { sql: string }) => [0].map((n) => db.prepare(f(COLUMNS).sql).all());`,
    ),
  },
  // ---- the same number of uses
  "a read of a column nobody there read, in place of another": {
    is: "bad",
    before: other(run(`"${FOREIGN}"`)),
    after: other(run('"SELECT work_summary_json FROM sessions"')),
  },
  "a service that the assembly hands one of another domain": {
    is: "bad",
    before: WIRED("this.b = new B();"),
    after: WIRED("this.b = new B(() => this.a.all());"),
  },
  "a condition with every column of another's table": {
    is: "bad",
    before: {},
    after: reader(
      "export const x = (db: DatabaseSync) => db.prepare(`${OWN} WHERE EXISTS (SELECT s.* FROM sessions s)`).all();".replace("${OWN}", OWN),
    ),
  },
  // ---- the files of base whose job is every table
  "a read fewer in a shared file, one more in another file of base": {
    is: "bad",
    before: both(`"${FOREIGN}"`, NONE),
    after: both(NONE, `"${FOREIGN}"`),
  },
  "a read fewer in another file of base, one more in a shared file": {
    is: "bad",
    before: both(NONE, `"${FOREIGN}"`),
    after: both(`"${FOREIGN}"`, NONE),
  },
  "a write fewer in a shared file, one more in another file of base": {
    is: "bad",
    before: both(WRITE, NONE),
    after: both(NONE, WRITE),
  },
  "a write fewer in another file of base, one more in a shared file": {
    is: "bad",
    before: both(NONE, WRITE),
    after: both(WRITE, NONE),
  },
  "an import fewer in a shared file, one more in another file of base": {
    is: "bad",
    before: { [TIMES]: `import "../insight/a.js";\n`, [PLAIN]: "export const p = 1;\n", "insight/a.ts": "export const a = 1;\n" },
    after: { [TIMES]: "export const t = 1;\n", [PLAIN]: `import "../insight/a.js";\n`, "insight/a.ts": "export const a = 1;\n" },
  },
  "a file of a domain with the name of a shared one": {
    is: "bad",
    before: {},
    after: { "knowledge/stored-times.ts": `${DB}${run(`"${FOREIGN}"`)}\n` },
  },
  "a domain's text that a shared file runs": {
    is: "bad",
    before: { [TIMES]: `${DB}export const each = (db: DatabaseSync, sql: string) => db.prepare(sql).all();\n` },
    after: {
      [TIMES]: `${DB}export const each = (db: DatabaseSync, sql: string) => db.prepare(sql).all();\n`,
      ...reader(`import { each } from "../base/stored-times.js";\nexport const x = (db: DatabaseSync) => each(db, "${FOREIGN}");`),
    },
  },
  "a shared file that does the same as before": {
    is: "good",
    before: both(`"${FOREIGN}"`, WRITE),
    after: both(`"${FOREIGN} LIMIT 1"`, WRITE),
  },
};

const schema = await openSchema();
function judge(change, ran) {
  const root = mkdtempSync(join(tmpdir(), "p5-second-"));
  try {
    for (const [path, text] of Object.entries({ ...BASE, ...change })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const first = scan(root, schema, new Map(), new Map());
    return ran ? scan(root, schema, new Map(), new Map(first.unread.map(({ hash }) => [hash, ran]))) : first;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const count = { MISSED: 0, FALSE: 0 };
for (const [name, { is, before, after, ran }] of Object.entries(ROWS)) {
  const now = judge(after, ran);
  const said = [...grown(judge(before, ran), now), ...now.refused];
  const wrong = said.length > 0 === (is === "bad") ? undefined : is === "bad" ? "MISSED" : "FALSE";
  if (wrong) count[wrong] += 1;
  console.log(`${(wrong ?? "ok").padEnd(6)} ${is.padEnd(4)} ${name}${said.length ? `: ${said.join("; ")}` : ""}`);
}
schema.close();
console.log(`${Object.keys(ROWS).length} rows, ${count.MISSED} missed, ${count.FALSE} false alarms`);
process.exitCode = count.MISSED + count.FALSE ? 1 : 0;
