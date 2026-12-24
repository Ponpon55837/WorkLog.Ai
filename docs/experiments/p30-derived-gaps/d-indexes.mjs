// D: what two new indexes on `sessions` cost one whole finalizeSession at the L tier, and what they answer.
// `node d-indexes.mjs` builds L first (about 1.5 minutes); P30_L_DB=<file> measures a copy of one already built.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, URL } from "node:url";
import console from "node:console";
import process from "node:process";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { withReadProbe } from "../../../packages/storage/dist/query/read-probe.js";
import { finalizeInput, prepareFinalizeReferences } from "../../../packages/storage/bench/lib/finalize-call.mjs";
import { generateScaleDatabase } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { check, Computer, day, directory, finish, mutant } from "./lib.mjs";

const COMPLETED = "idx_sessions_project_voided_completed";
const LENGTH = "idx_sessions_project_voided_length";
const STATUS =
  "CASE WHEN json_valid(verification_json) THEN json_extract(verification_json,'$.status') ELSE 'not_supplied' END";
const UNKNOWN = 9007199254740991;
const D = "[0-9]";
const SHAPE = `'${D}${D}${D}${D}-${D}${D}-${D}${D}T${D}${D}:${D}${D}:${D}${D}.${D}${D}${D}Z'`;
const bad = (column) => `${column} NOT GLOB ${SHAPE} OR julianday(${column}) IS NULL`;
const DIFFERENCE = "CAST(ROUND((julianday(completed_at) - julianday(started_at)) * 86400000) AS INTEGER)";
/** Milliseconds; 0 without a start before the completion; the largest value when a time cannot be read. */
const LENGTH_SQL = `CASE WHEN ${bad("completed_at")} THEN ${UNKNOWN} WHEN started_at IS NULL THEN 0
  WHEN ${bad("started_at")} THEN ${UNKNOWN} WHEN started_at >= completed_at THEN 0 ELSE ${DIFFERENCE} END`;
const BASE = `CREATE INDEX ${COMPLETED} ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC)`;
const wideSql = (status = STATUS) =>
  `CREATE INDEX ${COMPLETED} ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC, started_at, ${status})`;
const lengthSql = (length = LENGTH_SQL) => `CREATE INDEX ${LENGTH} ON sessions(project_id, voided_at, ${length} DESC)`;
const VARIANTS = {
  base: [BASE],
  "wide completion": [wideSql()],
  length: [BASE, lengthSql()],
  both: [wideSql(), lengthSql()],
};
function install(db, statements) {
  db.exec(`DROP INDEX IF EXISTS ${COMPLETED}; DROP INDEX IF EXISTS ${LENGTH}`);
  for (const sql of statements) db.exec(sql);
}
const plan = (db, sql, ...values) =>
  db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...values)
    .map((row) => row.detail)
    .join(" / ");

// --- What they answer, on a small file of the product ----------------------------------------------------------------
const LONGEST = (length = LENGTH_SQL) => `SELECT ${length} AS ms FROM sessions INDEXED BY ${LENGTH}
  WHERE project_id = ? AND voided_at IS NULL ORDER BY ${length} DESC LIMIT 1`;
const PERIOD = (
  status = STATUS,
) => `SELECT completed_at, started_at, ${status} AS status FROM sessions INDEXED BY ${COMPLETED}
  WHERE project_id = ? AND voided_at IS NULL AND completed_at >= ? AND completed_at < ? ORDER BY completed_at DESC`;
const hours = (n) => n * 3_600_000;
const c = new Computer().track();
install(c.db, VARIANTS.both);
const at = (n, back) => ({ startedAt: new Date(Date.parse(day(n)) - back).toISOString() });
const longest = c.session(day(5), at(5, hours(9)));
c.session(day(6), at(6, hours(2) + 123));
c.session(day(7));
const max = () => c.db.prepare(LONGEST()).get(c.projectId).ms;
{
  const [lengthPlan, periodPlan] = [plan(c.db, LONGEST(), "p"), plan(c.db, PERIOD(), "p", "a", "b")];
  check(
    "length index: a covering read",
    /COVERING INDEX/.test(lengthPlan) && !/TEMP B-TREE/.test(lengthPlan),
    lengthPlan,
  );
  check(
    "wide completion index: a covering read",
    /COVERING INDEX/.test(periodPlan) && !/TEMP B-TREE/.test(periodPlan),
    periodPlan,
  );
  const other = plan(
    c.db,
    PERIOD("COALESCE(json_extract(verification_json,'$.status'),'not_supplied')"),
    "p",
    "a",
    "b",
  );
  mutant("a query with the status written another way still covers", /COVERING/.test(other) ? [] : [other]);
  install(c.db, VARIANTS.length);
  const narrow = plan(c.db, PERIOD(), "p", "a", "b");
  mutant("the index of today covers", /COVERING/.test(narrow) ? [] : [narrow]);
  install(c.db, VARIANTS.both);
}
check("the longest is 9 h", max() === hours(9), `${max()} ms`);
c.void(longest);
check("voided: the longest is at once the next, 2 h and 123 ms", max() === hours(2) + 123, `${max()} ms`);
c.void(longest, false);
check("restored: 9 h again", max() === hours(9));
{
  // Without `voided_at` in the key's prefix the voided one stays the largest.
  c.void(longest);
  const all = c.db.prepare(`SELECT MAX(${LENGTH_SQL}) AS ms FROM sessions WHERE project_id = ?`).get(c.projectId).ms;
  mutant("the longest over every Session, voided ones too", all === max() ? [] : [`${all} ms, not ${max()}`]);
  c.void(longest, false);
}

// Times and statuses the product refuses today, as an old or damaged file can hold them: the triggers go first.
const good = "2026-09-10T12:00:00.000Z";
const TIMES = [
  ["no start", null, good, 0],
  ["start after completion", "2026-09-10T13:00:00.000Z", good, 0],
  ["start equals completion", good, good, 0],
  ["one millisecond", "2026-09-10T11:59:59.999Z", good, 1],
  ["over a year change", "2025-12-31T23:59:59.999Z", "2026-01-01T00:00:00.000Z", 1],
  ["start is text", "yesterday", good, UNKNOWN],
  ["start is empty", "", good, UNKNOWN],
  ["start is 'now'", "now", good, UNKNOWN],
  ["start has month 13", "2026-13-01T00:00:00.000Z", good, UNKNOWN],
  ["completion is 'now'", "2026-09-10T11:00:00.000Z", "now", UNKNOWN],
  ["no start, completion is text", null, "someday", UNKNOWN],
];
const STATUSES = [
  ['{"status":"failed"}', "failed"],
  ["{broken", "not_supplied"],
  [null, "not_supplied"],
  ["{}", null],
];
for (const { name } of c.db
  .prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'sessions' AND name LIKE 'trg_instant_%'",
  )
  .all())
  c.db.exec(`DROP TRIGGER ${name}`);
const target = c.session(day(9));
/** What goes wrong when each value is written under these two expressions; judged by the hand-written answers. */
function valueProblems(length, status) {
  const problems = [];
  c.db
    .prepare("UPDATE sessions SET started_at = NULL, completed_at = ?, verification_json = NULL WHERE id = ?")
    .run(good, target);
  install(c.db, [wideSql(status), lengthSql(length)]);
  const attempt = (name, set, values, column, want) => {
    try {
      c.db.prepare(`UPDATE sessions SET ${set} WHERE id = ?`).run(...values, target);
      const got = c.db.prepare(`SELECT ${column} AS v FROM sessions WHERE id = ?`).get(target).v;
      if (got !== want) problems.push(`${name}: ${got}, not ${want}`);
    } catch (error) {
      problems.push(`${name}: ${error.message}`);
    }
  };
  for (const [name, start, end, want] of TIMES)
    attempt(name, "started_at = ?, completed_at = ?", [start, end], length, want);
  for (const [json, want] of STATUSES) attempt(`status ${json}`, "verification_json = ?", [json], status, want);
  return problems;
}
const problems = valueProblems(LENGTH_SQL, STATUS);
check(
  `${TIMES.length} pairs of times and ${STATUSES.length} statuses: no error, the expected value`,
  problems.length === 0,
  problems.join("; "),
);
mutant(
  "no shape test before the difference",
  valueProblems(
    `CASE WHEN started_at IS NULL OR started_at >= completed_at THEN 0 ELSE COALESCE(${DIFFERENCE}, ${UNKNOWN}) END`,
    STATUS,
  ),
);
mutant("the status without json_valid", valueProblems(LENGTH_SQL, "json_extract(verification_json,'$.status')"));
{
  // The rounded difference of two julianday values against JavaScript's own milliseconds.
  const read = c.db.prepare(`SELECT ${LENGTH_SQL} AS ms FROM (SELECT ? AS started_at, ? AS completed_at)`);
  let wrong = 0;
  for (let i = 0; i < 100_000; i += 1) {
    const start = Date.UTC(2000, 0, 1) + ((i * 7_919_000_123) % (50 * 365 * 86_400_000));
    const length = 1 + ((i * 104_729_177) % (400 * 86_400_000));
    const got = read.get(new Date(start).toISOString(), new Date(start + length).toISOString()).ms;
    if (got !== length) wrong += 1;
  }
  check("100,000 differences equal JavaScript's milliseconds", wrong === 0, `${wrong} differ`);
}

// --- What they cost a whole finalizeSession at L ---------------------------------------------------------------------
let file = join(directory, "copy.sqlite");
if (process.env.P30_L_DB) copyFileSync(process.env.P30_L_DB, file);
else {
  const built = await generateScaleDatabase({
    tier: "L",
    directory,
    repositoryRoot: fileURLToPath(new URL("../../..", import.meta.url)),
    log: () => {},
  });
  built.store.close();
  file = built.databasePath;
}
const store = new WorkIntelligenceStore(file);
const db = store.databaseHandle;
{
  // The generated Sessions have no start: give each one, or the new columns would be all NULL and too small.
  const triggers = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'sessions'")
    .all();
  for (const { name } of triggers) db.exec(`DROP TRIGGER ${name}`);
  db.exec(
    `UPDATE sessions SET started_at = strftime('%Y-%m-%dT%H:%M:%fZ', completed_at, '-' || (1 + (walk_seq * 7919) % 28800) || ' seconds')`,
  );
  for (const { sql } of triggers) db.exec(sql);
}
const project = db
  .prepare(
    `SELECT p.id, p.root_path AS root, COUNT(*) AS n FROM sessions s JOIN projects p ON p.id = s.project_id
  GROUP BY p.id ORDER BY n DESC LIMIT 1`,
  )
  .get();
const total = db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n;
console.log(`     L: ${total} Sessions, ${project.n} in the project written to`);

const pageSize = db.prepare("PRAGMA page_size").get().page_size;
const sizes = {};
const samples = Object.fromEntries(Object.keys(VARIANTS).map((name) => [name, []]));
const originalExec = db.exec;
let marks;
db.exec = function (sql) {
  const word = sql.trim().toUpperCase();
  if (!marks || (word !== "BEGIN IMMEDIATE" && word !== "COMMIT")) return originalExec.call(db, sql);
  if (word === "COMMIT") marks.stepsAtCommit = marks.work.vmSteps;
  const before = performance.now();
  const result = originalExec.call(db, sql);
  if (word === "COMMIT") marks.committed = performance.now();
  else
    Object.assign(marks, {
      began: performance.now(),
      stepsAtBegin: marks.work.vmSteps,
      waited: performance.now() - before,
    });
  return result;
};
/** Empties the write-ahead log, so its frames after a finalize are what that finalize appended. */
const emptyLog = () => originalExec.call(db, "PRAGMA wal_checkpoint(TRUNCATE)");
let index = 0;
let aside = false;
const elsewhere = db.prepare("SELECT id FROM projects WHERE id <> ? ORDER BY id LIMIT 1").get(project.id).id;
db.exec("CREATE TEMP TABLE pages_moved AS SELECT id, project_id, slug FROM knowledge_pages");
/** Moves the project's pages to another project, or back. */
function pagesAside(wanted) {
  if (wanted === aside) return;
  aside = wanted;
  const ids = "id IN (SELECT id FROM temp.pages_moved WHERE project_id = ?)";
  if (wanted)
    db.prepare(`UPDATE knowledge_pages SET project_id = ?, slug = slug || '-aside' WHERE ${ids}`).run(
      elsewhere,
      project.id,
    );
  else
    db.prepare(
      `UPDATE knowledge_pages SET (project_id, slug) = (SELECT m.project_id, m.slug FROM temp.pages_moved m
      WHERE m.id = knowledge_pages.id) WHERE ${ids}`,
    ).run(project.id);
}
/**
 * After its commit the product looks up new Sessions once per page of the project (docs/testing.md, "late Sessions": 401
 * statements, 103 million steps at L), 13 of 14 seconds and none of it on these indexes. The timed samples move the pages
 * to another project; `whole` leaves them for the measured call.
 */
function finalizeOnce(whole = false) {
  pagesAside(true);
  const references = prepareFinalizeReferences(store, project.root, index);
  const input = {
    ...finalizeInput(project.root, index, references),
    startedAt: new Date(Date.now() - hours(1)).toISOString(),
  };
  index += 1;
  if (whole) pagesAside(false);
  emptyLog();
  marks = {};
  const start = performance.now();
  const { value, totals } = withReadProbe(db, (work) => {
    marks.work = work;
    return store.finalizeSession(input);
  });
  const callMs = performance.now() - start;
  const sample = {
    steps: marks.stepsAtCommit - marks.stepsAtBegin,
    callSteps: totals.vmSteps,
    changes: totals.changes,
    transactionMs: marks.committed - marks.began,
    callMs,
  };
  marks = undefined;
  sample.frames = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get().log;
  if (value.outcome !== "finalized") throw new Error(JSON.stringify(value).slice(0, 300));
  return sample;
}
const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const names = Object.keys(VARIANTS);
const ROUNDS = 4;
const RUNS = 4;
for (let round = 0; round < ROUNDS; round += 1)
  for (const name of round % 2 ? [...names].reverse() : names) {
    const start = performance.now();
    console.error(`     round ${round + 1}, ${name}, ${(performance.now() / 1000).toFixed(0)} s`);
    install(db, VARIANTS[name]);
    sizes[name] ??= { buildMs: performance.now() - start };
    finalizeOnce();
    for (let run = 0; run < RUNS; run += 1) samples[name].push(finalizeOnce());
  }
try {
  for (const name of names) {
    install(db, VARIANTS[name]);
    sizes[name].bytes = db.prepare("SELECT SUM(pgsize) AS n FROM dbstat WHERE name IN (?, ?)").get(COMPLETED, LENGTH).n;
  }
} catch (error) {
  console.log(`     index sizes not read: ${error.message}`);
}
for (const name of names) {
  install(db, VARIANTS[name]);
  const sample = finalizeOnce(true);
  console.log(
    `     ${name.padEnd(16)} whole call with the pages, one sample: ${sample.callSteps} steps, ${sample.callMs.toFixed(0)} ms, transaction ${sample.steps} steps, ${sample.changes} rows`,
  );
}
const column = (name, key) => median(samples[name].map((sample) => sample[key]));
console.log(`     medians of ${ROUNDS * RUNS} finalizes per variant, page ${pageSize} bytes`);
for (const name of names) {
  const of = (key) => column(name, key);
  const delta = (key, digits = 0) =>
    `${of(key).toFixed(digits)} (${of(key) - column("base", key) >= 0 ? "+" : ""}${(of(key) - column("base", key)).toFixed(digits)})`;
  console.log(
    `     ${name.padEnd(16)} transaction steps ${delta("steps")}, call steps ${delta("callSteps")}, rows ${delta("changes")}, ` +
      `log frames ${delta("frames")}, transaction ${delta("transactionMs", 2)} ms, call ${delta("callMs", 2)} ms, ` +
      `size ${((sizes[name].bytes ?? 0) / 1e6).toFixed(1)} MB, build ${sizes[name].buildMs.toFixed(0)} ms`,
  );
}
check(
  "the transaction's steps are the same in every sample of a variant",
  names.every((name) => new Set(samples[name].map((sample) => sample.steps)).size === 1),
);
const quartiles = (values) =>
  [0.25, 0.75].map((q) => [...values].sort((a, b) => a - b)[Math.floor(values.length * q)].toFixed(2)).join("–");
for (const name of names)
  console.log(
    `     ${name.padEnd(16)} transaction ms, middle half ${quartiles(samples[name].map((s) => s.transactionMs))}`,
  );
const wrongRows = (list) => list.filter((name) => column(name, "changes") !== column("base", "changes"));
check("no variant writes another table row", wrongRows(names).length === 0);

// What they save: the same two answers, with and without them, over the largest project.
const read = (sql, ...values) => {
  const { value, totals } = withReadProbe(db, () => db.prepare(sql).all(...values));
  const times = [0, 1, 2, 3, 4].map(() => {
    const start = performance.now();
    db.prepare(sql).all(...values);
    return performance.now() - start;
  });
  return { value, text: `${value.length} rows, ${totals.vmSteps} steps, ${median(times).toFixed(2)} ms` };
};
const whole = [project.id, "2000", "2100"];
install(db, VARIANTS.both);
const [wide, longestWith] = [read(PERIOD(), ...whole), read(LONGEST(), project.id)];
console.log(`     period columns, wide index: ${wide.text}`);
console.log(`     longest, length index: ${longestWith.text}`);
install(db, VARIANTS.base);
const narrow = read(PERIOD(), ...whole);
const scan = read(
  `SELECT MAX(${LENGTH_SQL}) AS ms FROM sessions INDEXED BY ${COMPLETED} WHERE project_id = ? AND voided_at IS NULL`,
  project.id,
);
console.log(`     period columns, today's index: ${narrow.text}`);
console.log(`     longest, today's index: ${scan.text}`);
check(
  "both ways give the same rows and the same longest",
  JSON.stringify(wide.value) === JSON.stringify(narrow.value) && longestWith.value[0].ms === scan.value[0].ms,
);

// B at the same scale: the whole-period risk count that would replace the newest-200 one, and today's whole report.
{
  const start = performance.now();
  store.getReport({ period: "custom", from: "2026-01-01", to: "2026-12-31", projectId: project.id, timeZone: "UTC" });
  console.log(`     B: today's report of one year of that project: ${(performance.now() - start).toFixed(0)} ms`);
  const status = `SELECT ${STATUS} AS status, COUNT(*) AS n FROM sessions INDEXED BY ${COMPLETED}
    WHERE project_id = ? AND voided_at IS NULL AND completed_at >= ? AND completed_at < ? GROUP BY 1`;
  console.log(`     B: risk counts by status over all its years, today's index: ${read(status, ...whole).text}`);
  install(db, VARIANTS["wide completion"]);
  console.log(`     B: the same, wide index: ${read(status, ...whole).text}`);
}
db.exec = originalExec;
store.close();
finish();
