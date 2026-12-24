// A. What an import writes after (and before) the row itself.
//   node run-writes.mjs        about a minute: the planting proof, and 15 of the repository's import tests that reach
//                              every follow-up write of the full run
//   node run-writes.mjs all    every storage test that imports (about 20 minutes); writes follow-ups.tsv
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { content, lib, recorder, versions } from "./lab.mjs";

const { ROOT, check, finish, scratch } = lib;
const HERE = "docs/experiments/p40-version-vector";
const LIST = join(ROOT, HERE, "follow-ups.tsv");
const all = process.argv[2] === "all";

/** Tests chosen from a full run: together they reach every row of follow-ups.tsv. */
const FILES = ["import-plan-equals-writes", "import-supersede-plan", "project-data-transfer", "project-data-decision-sets", "project-data-item-sets", "request-merge", "import-tail-and-restore", "import-visibility", "knowledge-page-deletion"];
const NAMES = [
  "stream: a snapshot with a review takes the convention with it, as the preview says",
  ".bundle path..*keeps a predecessor that only the file holds as an addition",
  ".stream path..*counts the convention a restored review takes, and refuses a digest taken before the mark was set",
  "keeps local rows that are newer and never overwrites them with an older imported copy",
  "pairs duplicate texts in order and moves the survivor without a position collision",
  ".stream..*is open again on every machine when both dropped it and one machine then lists it again, both upgraded from a release without leaving times",
  "in a stream import.*a candidate completes the request open here under either strategy, 1 ms before it was written",
  "deletes the attention preference of a replaced unreviewed decision and keeps a retired one's",
  ".bundle..*writes a backup when only the places of local rows are wrong",
  "in a bundle import.*candidates of both machines are counted once and the same file again writes nothing",
  "dates a request cancelled here by the summary .stream.",
  "drops the identity of a record the file finishes, and keeps the other facts",
  "goes stale when a predecessor the file lacks changes after the preview .bundle.",
  "takes the reviewed copy over a pending one and re-points its attention preference",
  "reports the deleted page and its dependants instead of adding them back",
];

/** Runs the tests with the recorder; the tests themselves are the repository's, unchanged. */
function record(name, files, { names, skip = "" } = {}) {
  const log = join(scratch, `${name}.jsonl`);
  const report = join(scratch, `${name}.json`);
  const args = ["vitest", "run", "--config", `${HERE}/vitest.config.mjs`, "--root", ".", "--maxWorkers", "3", "--reporter=json", `--outputFile=${report}`, ...files];
  if (names) args.push("-t", names.join("|"));
  return new Promise((done) => {
    const child = spawn("npx", args, { cwd: ROOT, env: { ...process.env, WI_WRITE_LOG: log, WI_WRITE_SKIP: skip }, stdio: ["ignore", "ignore", "inherit"] });
    child.on("exit", () => {
      const tests = JSON.parse(readFileSync(report, "utf8"));
      const imports = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
      const failed = tests.testResults.flatMap((file) => file.assertionResults.filter(({ status }) => status === "failed").map(({ fullName }) => fullName));
      done({ passed: tests.numPassedTests, failed, imports });
    });
  });
}

/** One line per writer, table, statement and moment: [writes, imports, columns, columns that changed]. */
function followUps(imports) {
  const found = new Map();
  for (const { groups } of imports) {
    const seen = new Set();
    for (const [name, { writes, changed }] of groups) {
      const [writer, table, op, column, moment] = name.split("\t");
      if (moment === "the row" || (op === "INSERT" && /^insertRow$/.test(writer))) continue;
      const key = [moment, writer, table, op].join("\t");
      const line = found.get(key) ?? { imports: 0, writes: 0, columns: new Map() };
      if (!seen.has(key)) line.imports += 1;
      seen.add(key);
      line.columns.set(column, [(line.columns.get(column)?.[0] ?? 0) + writes, (line.columns.get(column)?.[1] ?? 0) + changed]);
      line.writes = Math.max(...[...line.columns.values()].map(([n]) => n));
      found.set(key, line);
    }
  }
  return new Map([...found].sort(([a], [b]) => (a < b ? -1 : 1)));
}
const isContent = (table, column) => content.TABLES.includes(table) && column !== "*" && content.contentColumns(table).includes(column);
function linesOf(found) {
  return [...found].map(([key, { imports, writes, columns }]) => {
    const [moment, writer, table, op] = key.split("\t");
    const names = [...columns].sort(([a], [b]) => (a < b ? -1 : 1));
    const touched = names.filter(([column, [, changed]]) => isContent(table, column) && changed > 0).map(([column]) => column);
    const named = names.filter(([column]) => isContent(table, column) && !touched.includes(column)).map(([column]) => `(${column})`);
    return [moment, writer, table, op, names.map(([column, [n, changed]]) => `${column} ${n}/${changed}`).join(", "), [...touched, ...named].join(", ") || "-", writes, imports].join("\t");
  });
}

/** A row of any words for a table the seed leaves empty; checks and foreign keys are off while it is there. */
function makeRow(db, table) {
  const columns = db.prepare("SELECT name, type FROM pragma_table_xinfo(?) WHERE hidden = 0 AND name NOT IN ('walk_seq', 'change_seq')").all(table);
  const value = (type) => (/INT/.test(type) ? 1 : /REAL/.test(type) ? 1.5 : /BLOB/.test(type) ? Buffer.from("x") : "2030-01-01T00:00:00.000Z");
  db.prepare(`INSERT INTO "${table}" (${columns.map(({ name }) => `"${name}"`)}) VALUES (${columns.map(() => "?")})`).run(...columns.map(({ type }) => value(type)));
}

/**
 * The planting proof. Inside the transaction of a real import, after all its writes, one extra statement writes one
 * column of one row. The recorder must gain exactly that entry; and with that column's trigger gone (a recorder that
 * leaves the column out) the comparison of the two snapshots must name the cell.
 */
function plant() {
  const [from, to] = [lib.newMachine("plant-from"), lib.newMachine("plant-to")];
  for (const machine of [from, to]) {
    versions.install(machine.store.db, machine.name);
    const session = lib.finalize(machine, `one-${machine.name}`);
    const note = lib.knowledge(machine, `note-${machine.name}`, { sessionId: session.id });
    lib.finalize(machine, `two-${machine.name}`, { appliedKnowledgeIds: [note.id] });
    machine.store.requestKnowledgePageUpdate({ projectRoot: machine.root, slug: "architecture" });
    const sections = [{ heading: "Fictional", content: "Fictional text.", sourceSessionIds: [session.id] }];
    lib.expect(machine.store.saveKnowledgePage({ projectRoot: machine.root, slug: "architecture", idempotencyKey: "page", sections }), "knowledge_page_saved");
  }
  const { db } = to.store;
  const bundle = from.store.exportProjectData({ type: "all" });
  const result = { columns: 0, recorded: 0, caught: 0, five: 0, same: 0, made: 0, wrong: [], appendOnly: new Set() };
  const plantedWrite = (sql, ...values) => db.prepare(sql).run(...values);
  const recording = recorder.record(db);
  const generated = (table) => new Set(db.prepare("SELECT name FROM pragma_table_xinfo(?) WHERE hidden IN (2, 3)").all(table).map(({ name }) => name));
  globalThis.versionHook = {
    order: (_table, _row, order) => order,
    newerTitle: (_row, newer) => newer,
    wrote() {},
    settle() {
      db.exec("PRAGMA defer_foreign_keys = ON; PRAGMA ignore_check_constraints = ON");
      for (const { name: table, columns } of recorder.storedTables(db)) {
        if (/^(row_versions|version_local)$/.test(table)) continue;
        const row = () => db.prepare(`SELECT * FROM "${table}" LIMIT 1`).get();
        db.exec("SAVEPOINT whole");
        if (!row()) {
          result.made += 1;
          makeRow(db, table);
        }
        const first = row();
        const skip = generated(table);
        const where = Object.keys(first).filter((c) => first[c] !== null && typeof first[c] !== "object");
        for (const column of columns) {
          if (skip.has(column)) continue;
          const value = typeof first[column] === "number" ? first[column] + 1 : typeof first[column] === "string" ? `${first[column]} planted` : "planted";
          const sql = (set) => `UPDATE "${table}" SET "${column}" = ${set} WHERE ${where.map((c) => `"${c}" IS ?`).join(" AND ")}`;
          const values = where.map((c) => first[c]);
          const write = () => {
            try {
              plantedWrite(sql("?"), value, ...values);
            } catch {
              // A STRICT type, a trigger of the product or a closed list refuses the value: the same value is a write too.
              plantedWrite(sql(`"${column}"`), ...values);
              return false;
            }
            return true;
          };
          const last = db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM write_log").get().n;
          db.exec("SAVEPOINT planted");
          try {
            write();
          } catch (error) {
            // The product's own trigger refuses every update of the table: an import cannot write it a second time.
            if (!/append-only/.test(error.message)) throw error;
            db.exec("ROLLBACK TO planted; RELEASE planted");
            result.appendOnly.add(table);
            break;
          }
          result.columns += 1;
          if (content.TABLES.includes(table)) result.five += 1;
          const entries = db.prepare("SELECT tbl, col FROM write_log WHERE seq > ? AND writer = 'planted'").all(last);
          if (entries.some(({ tbl, col }) => tbl === table && col === column)) result.recorded += 1;
          else result.wrong.push(`${table}.${column}`);
          db.exec("ROLLBACK TO planted");
          // The same write, and a recorder that leaves this column out.
          db.exec(`DROP TRIGGER temp."wi_log_${table}_${column}"`);
          const before = recorder.snapshot(db);
          if (!write()) result.same += 1;
          else {
            const log = db.prepare("SELECT tbl, key, col FROM write_log WHERE seq > ?").all(last);
            const missing = recorder.unrecorded(before, recorder.snapshot(db), log);
            if (missing.some((cell) => cell.startsWith(`${table} `) && (cell.endsWith(` ${column}`) || cell.endsWith(" *")))) result.caught += 1;
            else result.wrong.push(`${table}.${column} (left out, not seen)`);
          }
          db.exec("ROLLBACK TO planted; RELEASE planted");
        }
        db.exec("ROLLBACK TO whole; RELEASE whole");
      }
      throw new Error("planted: roll the import back");
    },
  };
  try {
    to.store.importProjectData({ bundle, strategy: "newer-wins", remap: [{ from: from.root, to: to.root }] });
    result.wrong.push("the import did not reach the planting");
  } catch (error) {
    if (!/^planted: roll/.test(error.message)) throw error;
  } finally {
    globalThis.versionHook = undefined;
  }
  recording.stop();
  for (const { store } of [from, to]) store.close();
  return result;
}

console.log("planting: one extra write of one column, in the transaction of an import");
const planted = plant();
console.log(`  ${planted.columns} columns (${planted.five} of the five tables); ${planted.columns - planted.same} could take another value; ${planted.made} tables had no row and got a made-up one\n  tables that refuse every update: ${[...planted.appendOnly].join(", ") || "none"}`);
check("the recorder names every planted column", planted.recorded === planted.columns, planted.wrong.slice(0, 8).join(", "));
check(`wrong recorder, one column left out: the snapshots name the cell, ${planted.caught} of ${planted.columns - planted.same}`, planted.caught === planted.columns - planted.same, planted.wrong.slice(0, 8).join(", "));

const tests = join(ROOT, "tests");
// By words, and widely: some tests import through a helper of another name. A file that makes no import costs its run only.
const mayImport = (text) => /import(ed|Through|Into|From|Bundle|File|All|Stream|Project|Data)?\w*\s*\(|project-data|ProjectData|transfer/i.test(text.replace(/^import .*$/gm, "").replace(/await import\(|importOriginal\(/g, ""));
const importing = ["storage", "redesign/fixed"].flatMap((folder) =>
  readdirSync(join(tests, folder)).filter((name) => name.endsWith(".test.ts") && mayImport(readFileSync(join(tests, folder, name), "utf8"))).map((name) => `tests/${folder}/${name}`),
);
const chosen = { names: NAMES };
const some = FILES.map((name) => `tests/storage/${name}.test.ts`);
const [run, wrong] = await Promise.all([
  all ? record("all", importing) : record("some", some, chosen),
  record("wrong", ["tests/storage/import-supersede-plan.test.ts"], { names: [NAMES[1]], skip: "knowledge.status" }),
]);
const shapes = {};
for (const each of run.imports) for (const [shape, held] of Object.entries(each.shapes)) if (held) shapes[shape] = (shapes[shape] ?? 0) + 1;
console.log(`\n${all ? importing.length : some.length} test files, ${run.passed} tests passed, ${run.failed.length} failed; ${run.imports.length} imports recorded`);
for (const name of run.failed) console.log(`  failed: ${name}`);
console.log(`  imports per shape: ${Object.entries(shapes).map(([shape, count]) => `${shape} ${count}`).join(", ")}`);
console.log(`  imports during which another connection wrote (snapshots not compared): ${run.imports.filter(({ alone }) => !alone).length}`);

const lines = linesOf(followUps(run.imports));
const header = ["moment", "writer", "table", "statement", "columns (writes/changed)", "content columns changed, (named only)", "writes", "imports"].join("\t");
if (all) writeFileSync(LIST, `${[header, ...lines].join("\n")}\n`);
console.log(`\n${header}\n${lines.join("\n")}\n`);

const missing = run.imports.flatMap((each) => each.missing);
check("no cell differs that the recorder does not name", missing.length === 0, missing.slice(0, 5).join(", "));
check("every shape of the brief occurs", Object.keys(shapes).length === 8, Object.keys(shapes).join(", "));
if (!all) {
  check("the chosen tests pass with the recorder on", run.failed.length === 0 && run.passed >= NAMES.length);
  const keys = (list) => new Set(list.map((line) => line.split("\t").slice(0, 4).join(" | ")));
  const [here, full] = [keys(lines), keys(readFileSync(LIST, "utf8").trim().split("\n").slice(1))];
  check("the chosen tests reach every line of follow-ups.tsv, and no other", here.size === full.size && [...full].every((key) => here.has(key)), [...full].filter((key) => !here.has(key)).concat([...here].filter((key) => !full.has(key)).map((key) => `new: ${key}`)).join("; "));
}
const lost = wrong.imports.flatMap((each) => each.missing);
check(`wrong recorder, no trigger on knowledge.status: ${lost.length} cells unnamed`, lost.some((cell) => cell.endsWith(" status")));
finish();
