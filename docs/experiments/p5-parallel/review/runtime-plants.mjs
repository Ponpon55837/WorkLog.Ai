// runtime-plants.mjs <built tree> [--checker=<module>]: what a boundary check sees that takes the tables from SQLite's
// authorizer and the file from call-site-observer.mjs, on toy files whose true uses are written next to them.
// Without --checker two plain ways to join the two are judged: `carried` drops what SQLite reports under a trigger's
// name, as scan.mjs does, and `all` keeps it. A checker module exports `observe({ scan, root, db, run })` and returns the
// uses it saw as "<file> read|write <table>.<column>", and "<file> unwatched" for a file with a call that never ran.
// Exit 1 when a row is answered wrongly.
import console from "node:console";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { constants, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const tree = resolve(process.argv[2]);
const given = process.argv[3]?.split("--checker=")[1];
const load = createRequire(join(tree, "package.json"));
const ts = load("typescript");
const lib = join(tree, "packages/storage/bench/lib");
const { scanCallSites } = await import(pathToFileURL(join(lib, "call-sites.mjs")).href);
const { observeCallSites } = await import(pathToFileURL(join(lib, "call-site-observer.mjs")).href);

const SCHEMA = `PRAGMA foreign_keys = ON;
CREATE TABLE sessions (id INTEGER PRIMARY KEY, title TEXT, summary TEXT);
CREATE TABLE knowledge (id INTEGER PRIMARY KEY, body TEXT, session_id REFERENCES sessions(id) ON DELETE CASCADE);
CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);
CREATE VIEW titles AS SELECT id, summary AS line FROM sessions;
CREATE TRIGGER touch AFTER UPDATE OF body ON notes BEGIN UPDATE sessions SET summary = NEW.body WHERE id = NEW.id; END;`;
const IMPORT = 'import { DatabaseSync } from "node:sqlite";\n';
const READER = "knowledge/reader";
const RECORD = "work-record/record";
const BASE = "base/shared";
const say = (body, name = "x") => `export function ${name}(db: DatabaseSync) { return ${body}; }\n`;
const all = (sql, name) => say(`db.prepare(${JSON.stringify(sql)}).all()`, name);
const foreign = `${READER} read sessions.summary`;
const shared = (body, call) => ({
  [BASE]: `export function shared(db: DatabaseSync, part: string) { return ${body}; }\n`,
  [READER]: `import { shared } from "../base/shared.js";\n${say(`shared(db, ${JSON.stringify(call)})`)}`,
});

// name -> [the files, the uses that are true, how it runs: `before` is run unwatched, `run` watched]
const x = (module) => module[READER].x;
const plain = { run: (module, db) => x(module)(db) };
const ROWS = {
  "a read": [{ [READER]: all("SELECT summary FROM sessions") }, [foreign], plain],
  "an update": [{ [READER]: all("UPDATE sessions SET summary = 1") }, [`${READER} write sessions.summary`], plain],
  exec: [{ [READER]: say('db.exec("SELECT summary FROM sessions")') }, [foreign], plain],
  "a statement nothing runs": [
    { [READER]: all("SELECT summary FROM sessions") },
    [`${READER} unwatched`],
    { run() {} },
  ],
  // ---- what SQLite does not tell, or tells in another way
  "the columns of an INSERT": [
    { [READER]: all("INSERT INTO sessions (id, summary) VALUES (9, 'a')") },
    [`${READER} write sessions.id`, `${READER} write sessions.summary`],
    plain,
  ],
  "a read inside a WITH": [
    { [READER]: all("WITH recent AS (SELECT summary FROM sessions) SELECT summary FROM recent") },
    [foreign],
    plain,
  ],
  "a view over a table of another domain": [
    { [READER]: all("SELECT line FROM titles") },
    [`${READER} read titles.line`, "view titles read sessions.summary"],
    plain,
  ],
  "a trigger that writes a table of another domain": [
    { [READER]: all("UPDATE notes SET body = 1") },
    [`${READER} write notes.body`, "trigger touch write sessions.summary"],
    plain,
  ],
  "a cascade into a table of another domain": [
    { [RECORD]: all("DELETE FROM sessions") },
    [`${RECORD} write sessions.`],
    { run: (module, db) => module[RECORD].x(db) },
  ],
  "a foreign key that is checked": [
    { [READER]: all("UPDATE knowledge SET session_id = NULL") },
    [`${READER} write knowledge.session_id`],
    plain,
  ],
  // ---- statements that are compiled at another time than they run
  "a statement kept from before the watch": [
    {
      [READER]:
        'let kept: ReturnType<DatabaseSync["prepare"]> | undefined;\n' +
        say('(kept ??= db.prepare("SELECT summary FROM sessions")).all()'),
    },
    [foreign],
    { before: plain.run, run: plain.run },
  ],
  "one text of two files, compiled once": [
    {
      [BASE]:
        'const kept = new Map<string, ReturnType<DatabaseSync["prepare"]>>();\nexport function shared(db: DatabaseSync, sql: string) {\n  if (!kept.has(sql)) kept.set(sql, db.prepare(sql));\n  return kept.get(sql)!.all();\n}\n',
      [RECORD]: `import { shared } from "../base/shared.js";\n${say('shared(db, "SELECT summary FROM sessions")')}`,
      [READER]: `import { shared } from "../base/shared.js";\n${say('shared(db, "SELECT summary FROM sessions")')}`,
    },
    [`${RECORD} read sessions.summary`, foreign],
    { run: (module, db) => [module[RECORD].x(db), x(module)(db)] },
  ],
  // ---- statements no scenario reaches
  "a part only another argument adds": [
    {
      [READER]:
        'export function x(db: DatabaseSync, more = false) {\n  return db.prepare(`SELECT id FROM knowledge ${more ? "WHERE session_id IN (SELECT id FROM sessions WHERE summary = 1)" : ""}`).all();\n}\n',
    },
    [`${READER} read knowledge.id`, `${READER} read knowledge.session_id`, `${READER} read sessions.id`, foreign],
    plain,
  ],
  "a connection of its own (upgrade, backup, another process)": [
    {
      [READER]:
        'export function x(_db: DatabaseSync) {\n  const own = new DatabaseSync(":memory:");\n  own.exec("CREATE TABLE sessions (summary)");\n  return own.prepare("SELECT summary FROM sessions").all();\n}\n',
    },
    [foreign],
    plain,
  ],
  // ---- whose statement it is
  "a shared function that is given the text": [
    shared("db.prepare(part).all()", "SELECT summary FROM sessions"),
    [foreign],
    plain,
  ],
  "a shared function that is given the table": [
    shared("db.prepare(`SELECT count(*) FROM ${part}`).all()", "sessions"),
    [`${READER} read sessions.`],
    plain,
  ],
  "a shared function that is given the condition": [
    shared(
      "db.prepare(`SELECT id FROM knowledge WHERE ${part}`).all()",
      "EXISTS (SELECT summary FROM sessions WHERE summary = 1)",
    ),
    [`${READER} read knowledge.id`, foreign],
    plain,
  ],
  "a shared function that is given an object with the table": [
    {
      [BASE]:
        "export interface Part { table: string }\nexport function shared(db: DatabaseSync, part: Part) { return db.prepare(`SELECT summary FROM ${part.table}`).all(); }\n",
      [READER]: `import { shared } from "../base/shared.js";\n${say('shared(db, { table: "sessions" })')}`,
    },
    [foreign],
    plain,
  ],
  "a shared class that is given the table when made": [
    {
      [BASE]:
        "export class Shared {\n  constructor(private readonly table: string) {}\n  rows(db: DatabaseSync) { return db.prepare(`SELECT summary FROM ${this.table}`).all(); }\n}\n",
      [READER]: `import { Shared } from "../base/shared.js";\n${say('new Shared("sessions").rows(db)')}`,
    },
    [foreign],
    plain,
  ],
  "a column that its owner publishes": [
    {
      [RECORD]: 'export const SUMMARY = "s.summary";\n',
      [READER]: `import { SUMMARY } from "../work-record/record.js";\n${say("db.prepare(`SELECT ${SUMMARY} FROM sessions s`).all()")}`,
    },
    [`${RECORD} read sessions.summary`],
    plain,
  ],
};

// What the static check of `--checker` says in place of the uses above, and why. Anything else is wrong.
const DESIGN = {
  "a statement nothing runs": [[foreign], "the source shows the text, so nothing has to run"],
  "the columns of an INSERT": [[`${READER} write sessions.`], "a write is judged by table"],
  "a view over a table of another domain": [
    [`${READER} read titles.line`, `${READER} read sessions.id`, `${READER} read sessions.summary`],
    "whoever reads a view answers for all of it, and the product has no view",
  ],
  "a trigger that writes a table of another domain": [
    [
      `${READER} write notes.body`,
      "trigger touch write sessions.summary",
      ...["notes.id", "notes.body", "sessions.id"].map((column) => `trigger touch read ${column}`),
    ],
    "what the trigger reads is said as well",
  ],
  "a part only another argument adds": [
    [
      ...["knowledge.", "knowledge.id", "knowledge.session_id", "sessions.id"].map(
        (column) => `${READER} read ${column}`,
      ),
      foreign,
    ],
    "the text without the part is judged too, and it reads no column of its table by name",
  ],
  "a shared function that is given the condition": [
    [`${BASE} read knowledge.`, `${BASE} read knowledge.id`, foreign],
    "a use belongs to the file that wrote its text",
  ],
};

/** The two plain ways: every use SQLite reports while `run` runs belongs to each file the observer saw in it. */
const plainly = (carried) => ({
  observe({ scan, root, db, run }) {
    const seen = new Set();
    const said = [];
    const observer = observeCallSites({ scan, entries: class {}, root });
    db.setAuthorizer((action, table, column, _database, by) => {
      if (!table || table.startsWith("sqlite_") || (carried && by)) return constants.SQLITE_OK;
      if (action === constants.SQLITE_READ) said.push(`read ${table}.${column}`);
      if (action === constants.SQLITE_UPDATE) said.push(`write ${table}.${column}`);
      if (action === constants.SQLITE_INSERT || action === constants.SQLITE_DELETE) said.push(`write ${table}.`);
      return constants.SQLITE_OK;
    });
    observer.watchNow(db, run);
    db.setAuthorizer(null);
    const fileOf = (key) => key.split("#")[0].replace("packages/app/src/", "").replace(".ts", "");
    const { reached } = observer.observed();
    for (const key of reached) for (const use of said) seen.add(`${fileOf(key)} ${use}`);
    if (reached.length === 0) for (const use of said) seen.add(`(nobody) ${use}`);
    for (const { key } of scan.sites) if (!reached.includes(key)) seen.add(`${fileOf(key)} unwatched`);
    return seen;
  },
});

async function answer(files, { before, run }, { observe }) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "p5-runtime-")));
  const app = join(root, "packages/app");
  try {
    const paths = Object.entries(files).map(([name, body]) => {
      const text = `${body.includes("DatabaseSync") ? IMPORT : ""}${body}`;
      const [source, built] = [join(app, "src", `${name}.ts`), join(app, "dist", `${name}.js`)];
      const { outputText, sourceMapText } = ts.transpileModule(text, {
        fileName: `${name}.ts`,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, sourceMap: true },
      });
      for (const [path, content] of [
        [source, text],
        [built, outputText],
        [`${built}.map`, sourceMapText],
      ]) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      }
      return source;
    });
    writeFileSync(join(app, "dist/package.json"), '{ "type": "module" }');
    const module = {};
    for (const name of Object.keys(files))
      module[name] = await import(pathToFileURL(join(app, "dist", `${name}.js`)).href);
    const db = new DatabaseSync(":memory:");
    db.exec(SCHEMA);
    before?.(module, db);
    return observe({ scan: scanCallSites(paths, root), root, db, run: () => run(module, db) });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const checkers = given
  ? { [given]: await import(pathToFileURL(resolve(given)).href) }
  : { carried: plainly(true), all: plainly(false) };
let wrong = 0;
for (const [name, checker] of Object.entries(checkers)) {
  let failed = 0;
  console.log(`== ${name}`);
  for (const [row, [files, truth, how]] of Object.entries(ROWS)) {
    const seen = await answer(files, how, checker);
    const missing = truth.filter((use) => !seen.has(use));
    const extra = [...seen].filter((use) => !truth.includes(use));
    // An unwatched file and a use nobody owns are said aloud, so they are owed and not lost.
    const owed = missing.filter((use) => !seen.has(`${use.split(" ")[0]} unwatched`));
    const [said, why] = (given && DESIGN[row]) || [];
    const right = said
      ? said.length === seen.size && said.every((use) => seen.has(use))
      : owed.length + extra.filter((use) => !/^\(nobody\)| unwatched$/.test(use)).length === 0;
    failed += !right;
    console.log(`${right ? "ok   " : "WRONG"} ${row}${said ? ` (by design: ${why})` : ""}`);
    if (!right || (missing.length && !said))
      console.log(`        not said: ${missing.join("; ") || "-"}\n        said too: ${extra.join("; ") || "-"}`);
  }
  console.log(`${Object.keys(ROWS).length} rows, ${failed} answered wrongly`);
  wrong += failed;
}
process.exitCode = wrong ? 1 : 0;
