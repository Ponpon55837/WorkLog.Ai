// B. How many rows the deletion record holds, how large it is, and what the lookup adds to an import.
//
//   node docs/experiments/p40-deletion-rows/run-size.mjs [M|L] [<an already generated database of that tier>]
//
// The steps are SQLite's own count of virtual-machine steps of every statement the product prepares. Tier L has no
// import: the file of its largest project is over the product's limit of rows.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, copyFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { check, expect, finish, PROJECT_DATA_TABLES, ROOT, scratch } from "../p40-version-trigger/lib.mjs";
import { openStore } from "./product.mjs";
import { rules } from "./rules.mjs";

const LARGEST =
  "SELECT p.id, p.name, count(*) AS sessions FROM sessions s JOIN projects p ON p.id = s.project_id GROUP BY 1 ORDER BY 3 DESC LIMIT 1";
const LOOKUP = "SELECT r.id FROM json_each(?) ids CROSS JOIN deletion_record r ON r.tbl = ? AND r.id = ids.value";
const SCAN = "SELECT r.id FROM json_each(?) ids CROSS JOIN deletion_record r ON r.tbl = ? AND +r.id = ids.value";
const RECORD =
  "CREATE TABLE deletion_record (tbl TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (tbl, id)) WITHOUT ROWID";
const number = (value) => Math.round(value).toLocaleString("en");
const copyOf = (source, name) => {
  const file = join(scratch, name);
  copyFileSync(source, file, constants.COPYFILE_FICLONE);
  return file;
};
const countRows = (db) =>
  Object.fromEntries(
    PROJECT_DATA_TABLES.map((table) => [table, db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n]),
  );
const sum = (counts) => Object.values(counts).reduce((total, n) => total + n, 0);

/** Deletes the largest project; the truth is what each table lost. */
function deletion(source) {
  const store = openStore(copyOf(source, "deletion.sqlite"));
  const { db } = store;
  const project = db.prepare(LARGEST).get();
  const before = countRows(db);
  expect(store.deleteProject(project.id, project.name), "project_deleted");
  const after = countRows(db);
  const gone = Object.fromEntries(
    PROJECT_DATA_TABLES.map((table) => [table, before[table] - after[table]]).filter(([, n]) => n > 0),
  );
  const recorded = Object.fromEntries(
    db
      .prepare("SELECT tbl, count(*) AS n FROM deletion_record GROUP BY 1")
      .all()
      .map(({ tbl, n }) => [tbl, n]),
  );
  store.close();
  return { sessions: project.sessions, all: before, gone, recorded };
}

/** One import of the largest project's file, with every statement's steps. `gone`: that project was deleted here. */
function importing(source, mode, gone) {
  const store = openStore(copyOf(source, `import-${mode}-${gone}.sqlite`), mode);
  const { db } = store;
  const project = db.prepare(LARGEST).get();
  const bundle = store.exportProjectData({ type: "project", projectId: project.id });
  if (gone) expect(store.deleteProject(project.id, project.name), "project_deleted");
  // A record of 100,000 Sessions somebody deleted before, none of them in the file.
  if (mode === "rules") {
    const insert = db.prepare("INSERT INTO deletion_record VALUES ('sessions', ?)");
    db.exec("BEGIN");
    for (let n = 0; n < 100_000; n += 1) insert.run(randomUUID());
    db.exec("COMMIT");
  }
  const rowsBefore = sum(countRows(db));
  // Its statements end with a connection, so a connection the import closes (the search index of the import) is read then.
  const open = new Map();
  let steps = 0;
  let checking = 0;
  const read = (database) => {
    for (const { sql, statement } of open.get(database) ?? []) {
      // The import checks the whole file of the database, the 100,000 records above among it: counted apart.
      if (sql === "PRAGMA quick_check") checking += statement.stat("vmStep");
      else steps += statement.stat("vmStep");
    }
    open.delete(database);
  };
  const { prepare, close } = DatabaseSync.prototype;
  DatabaseSync.prototype.prepare = function (...args) {
    const statement = prepare.apply(this, args);
    open.set(this, [...(open.get(this) ?? []), { sql: args[0], statement }]);
    return statement;
  };
  DatabaseSync.prototype.close = function () {
    read(this);
    return close.call(this);
  };
  rules.steps = 0;
  const started = performance.now();
  expect(store.importProjectData({ bundle, strategy: "newer-wins" }), "project_data_imported");
  const ms = performance.now() - started;
  Object.assign(DatabaseSync.prototype, { prepare, close });
  [...open.keys()].forEach(read);
  const result = {
    file: PROJECT_DATA_TABLES.reduce((n, table) => n + bundle.tables[table].length, 0),
    added: sum(countRows(db)) - rowsBefore,
    steps,
    checking,
    ruleSteps: rules.steps,
    ms,
  };
  store.close();
  return result;
}

/** The record alone, with ids as long as the product's (the synthetic ones are short). */
function sizes(counts) {
  const db = new DatabaseSync(join(scratch, `record-${randomUUID()}.sqlite`));
  db.exec(`PRAGMA synchronous = OFF; ${RECORD}; BEGIN`);
  const insert = db.prepare("INSERT INTO deletion_record VALUES (?, ?)");
  const ids = [];
  for (const [table, n] of Object.entries(counts))
    for (let index = 0; index < n; index += 1) {
      const id = randomUUID();
      insert.run(table, id);
      if (table === "sessions") ids.push(id);
    }
  db.exec("COMMIT");
  const { bytes } = db.prepare("SELECT sum(pgsize) AS bytes FROM dbstat WHERE name = 'deletion_record'").get();
  const steps = (sql, asked) => {
    const statement = db.prepare(sql);
    const started = performance.now();
    const found = statement.all(JSON.stringify(asked), "sessions").length;
    return { found, steps: statement.stat("vmStep") / asked.length, ms: performance.now() - started };
  };
  const asked = ids.filter((_, index) => index % Math.ceil(ids.length / 200) === 0);
  const result = {
    rows: sum(counts),
    bytes,
    all: steps(LOOKUP, ids),
    few: steps(LOOKUP, asked),
    scan: steps(SCAN, asked),
  };
  db.close();
  return result;
}

const [first, second, third, fourth] = process.argv.slice(2);
if (first === "--part") {
  const result = second === "deletion" ? deletion(third) : importing(third, second, fourth === "gone");
  process.stdout.write(`\n${JSON.stringify(result)}`);
} else {
  const tier = first ?? "M";
  let source = second;
  if (!source) {
    const { generateScaleDatabase } = await import(
      pathToFileURL(join(ROOT, "packages/storage/bench/lib/synthetic-scale.mjs")).href
    );
    const { store, databasePath } = await generateScaleDatabase({
      tier,
      directory: join(scratch, tier),
      repositoryRoot: ROOT,
    });
    store.close();
    source = databasePath;
  }
  const part = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [import.meta.filename, "--part", ...args], {
      maxBuffer: 1e8,
    });
    return JSON.parse(stdout.slice(stdout.lastIndexOf("\n") + 1));
  };
  // Two at a time: each holds a file of the project in memory.
  const { sessions, all, gone, recorded } = await part("deletion", source);
  const direct = Object.keys(recorded);
  const inAll = Object.fromEntries(direct.map((table) => [table, all[table]]));
  const measured = {
    "the largest project": [recorded, sizes(recorded), sizes(gone)],
    "every project": [inAll, sizes(inAll), sum(all) > 3e6 ? undefined : sizes(all)],
  };
  console.log(
    `tier ${tier}: ${number(all.sessions)} Sessions, ${number(sum(all))} project-data rows; the largest project has ${number(sessions)} Sessions\n`,
  );
  for (const [what, [counts, own, everything]] of Object.entries(measured)) {
    console.log(
      `${what} deleted: ${Object.entries(counts)
        .map(([table, n]) => `${table} ${number(n)}`)
        .join(", ")}`,
    );
    console.log(
      `  recorded: ${number(own.rows)} rows, ${(own.bytes / 1e6).toFixed(2)} MB, ${(own.bytes / own.rows).toFixed(0)} bytes a row`,
    );
    if (everything)
      console.log(
        `  every deleted row instead: ${number(everything.rows)} rows, ${(everything.bytes / 1e6).toFixed(2)} MB`,
      );
    console.log(
      `  a lookup of ${number(counts.sessions)} Session ids: ${own.all.steps.toFixed(1)} steps an id, ${own.all.ms.toFixed(1)} ms`,
    );
  }
  const small = measured["the largest project"][1];
  const large = measured["every project"][1];
  console.log("");
  check(
    "every row a direct table lost is recorded, and no other",
    Object.entries(recorded).every(([table, n]) => gone[table] === n) && sum(recorded) < sum(gone),
  );
  check("every id asked for is found", large.all.found === inAll.sessions);
  check(
    "the steps an id do not grow with the record",
    Math.abs(large.few.steps - small.few.steps) < 0.5,
    `${small.few.steps} ${large.few.steps}`,
  );
  check(
    `wrong: the key not used: ${number(small.scan.steps)} steps an id, then ${number(large.scan.steps)}`,
    large.scan.steps > 2 * small.scan.steps,
  );
  check(
    `wrong: every deleted row recorded: ${(measured["the largest project"][2].rows / small.rows).toFixed(0)} times the rows`,
    measured["the largest project"][2].rows > 5 * small.rows,
  );
  if (tier === "L") console.log("\nno import at tier L: the file is over the product's limit of 200,000 rows");
  else {
    console.log(
      "\nan import of the largest project's file | rows added | steps | of them the rule's | the check of the whole database, apart | ms",
    );
    const cases = [
      ["now", "here"],
      ["rules", "here"],
      ["now", "gone"],
      ["rules", "gone"],
    ];
    const results = [];
    for (let index = 0; index < cases.length; index += 2)
      results.push(
        ...(await Promise.all(cases.slice(index, index + 2).map(([mode, state]) => part(mode, source, state)))),
      );
    cases.forEach(([mode, state], index) => {
      const r = results[index];
      console.log(
        `${state === "here" ? "the project is here" : "the project was deleted"}, ${mode} (${number(r.file)} rows) | ${number(r.added)} | ${number(r.steps)} | ${number(r.ruleSteps)} | ${number(r.checking)} | ${number(r.ms)}`,
      );
    });
    const [nowHere, ruleHere, nowGone, ruleGone] = results;
    console.log("");
    console.log(
      `the rule's lookups are ${((100 * ruleHere.ruleSteps) / nowHere.steps).toFixed(2)}% of the steps of the import of today`,
    );
    check(
      `the whole import takes no more steps with the two rules (${((100 * ruleHere.steps) / nowHere.steps - 100).toFixed(2)}%)`,
      ruleHere.steps < nowHere.steps * 1.01,
    );
    check("with the project here, both add the same", nowHere.added === ruleHere.added);
    check(
      `with the project deleted, the rule adds nothing, the product ${number(nowGone.added)} rows`,
      ruleGone.added === 0 && nowGone.added > 0,
    );
  }
  finish();
}
