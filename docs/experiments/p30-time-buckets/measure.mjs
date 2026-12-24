// node measure.mjs --tier=S|M|L --part=daily|crossing [--out=file.json]   the work of one question's designs at a tier
// node measure.mjs --tier=S|M --verify-fixture      the reduced generator gives the Sessions of the full one
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { DESIGNS, install, uninstall } from "./designs.mjs";
import { addStartsAndStatuses, generate, sessionsHash } from "./fixture.mjs";
import { guarded } from "./guard.mjs";
import { COMPLETION_INDEX, daysOf, productSql } from "./product.mjs";
import * as readers from "./readers.mjs";
import { measureRead, measureWrite, sizeOf } from "./work.mjs";

const given = process.argv.slice(2);
const option = (name) => given.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const tier = option("tier");
const part = option("part");
const verifying = given.includes("--verify-fixture");
if (!["S", "M", "L"].includes(tier)) throw new Error("--tier takes S, M or L.");
if (!verifying && !["daily", "crossing"].includes(part)) throw new Error("--part takes daily or crossing.");

const HOUR = 3_600_000;
const RANGES = {
  "28 days": ["2026-03-04", "2026-03-31"],
  month: ["2026-03-01", "2026-03-31"],
  year: ["2025-04-01", "2026-03-31"],
  all: ["2022-11-29", "2026-12-01"],
};
const ZONES = ["UTC", "Asia/Taipei", "Asia/Kathmandu"];
/** Range ends early in the history, eight months before its end, and after it (the timeline's default). */
const INSTANTS = { early: "2023-04-01", middle: "2026-04-01", latest: "2026-12-02" };
const PAGE_SIZE = 50;
const LONG = { "5 days": 5 * 24 * HOUR, "30 days": 30 * 24 * HOUR, "2 years": 730 * 24 * HOUR };

/** Which designs a variant holds, and the readers measured on it. */
const VARIANTS = (sql) => ({
  current: { designs: [], daily: readers.dailyRows(sql), crossing: readers.crossingRows(sql) },
  "hour buckets": { designs: ["hour"], daily: readers.dailyBuckets(sql) },
  "UTC day + hour buckets": { designs: ["hour", "day"], daily: readers.dailyBuckets(sql, { useDays: true }) },
  "wide index": { designs: ["wide"], daily: readers.dailyRows(sql), crossing: readers.crossingRows(sql) },
  "interval tree": { designs: ["tree"], crossing: readers.crossingTree() },
  clamped: { designs: ["longest"], crossing: readers.crossingClamped(sql) },
  "clamped + wide index": { designs: ["longest", "wide"], crossing: readers.crossingClamped(sql) },
});

function readDaily(context, read, add) {
  for (const [scope, projects] of Object.entries(context.scopes))
    for (const [range, [from, to]] of Object.entries(RANGES))
      for (const zone of ZONES) {
        const days = daysOf(zone, from, to);
        add(["daily", scope, range, zone], (meter) => read(meter, projects, days));
        const whole = [["range", days[0][1], days.at(-1)[2]]];
        add(["total", scope, range, zone], (meter) => read(meter, projects, whole));
      }
}

function readCrossing(context, read, add, instants = INSTANTS, note = "") {
  for (const [scope, projects] of Object.entries(context.scopes))
    for (const [when, date] of Object.entries(instants)) {
      const [[, at]] = daysOf("Asia/Taipei", date, date);
      add(["crossing", scope, `${when}${note}`, "count"], (meter) => read.count(meter, projects, at, context.sql));
      add(["crossing", scope, `${when}${note}`, "page"], (meter) =>
        read.page(meter, projects, at, undefined, PAGE_SIZE),
      );
    }
}

/** The writes a Session takes, on the largest project, each undone by the next so every variant starts the same. */
function writes({ database, scopes }) {
  const [project] = scopes.one;
  const near = "completed_at BETWEEN '2026-03-10T00:00:00.000Z' AND '2026-03-20T00:00:00.000Z'";
  const chosen = database
    .prepare(
      `SELECT * FROM sessions WHERE project_id = ? AND voided_at IS NULL AND started_at < completed_at AND ${near}
       AND json_extract(verification_json, '$.status') = 'passed' AND substr(completed_at, 15, 2) < '50'
       ORDER BY completed_at LIMIT 1`,
    )
    .get(project);
  const { id, completed_at, started_at, verification_json } = chosen;
  const later = (instant, ms) => new Date(Date.parse(instant) + ms).toISOString();
  const columns = Object.keys(chosen).filter((column) => !["walk_seq", "change_seq"].includes(column));
  const insertSql = `INSERT INTO sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
  const insert = (run, key, completed) => {
    const times = { completed_at: completed, started_at: later(completed, -HOUR), created_at: completed };
    const row = { ...chosen, ...times, id: key, idempotency_key: key, updated_at: completed };
    run(insertSql, ...columns.map((column) => row[column]));
  };
  const set = (column, value) => (run) => run(`UPDATE sessions SET ${column} = ? WHERE id = ?`, value, id);
  const imported = Array.from({ length: 100 }, (_, index) => `import-${index}`);
  return {
    finalize: (run) => insert(run, "finalized", "2026-11-30T12:34:56.000Z"),
    "delete it": (run) => run("DELETE FROM sessions WHERE id = 'finalized'"),
    "completion, same hour": set("completed_at", later(completed_at, 5 * 60_000)),
    "completion, 26 hours on": set("completed_at", later(completed_at, 26 * HOUR)),
    "completion, back": set("completed_at", completed_at),
    "start, an hour earlier": set("started_at", later(started_at, -HOUR)),
    "start, back": set("started_at", started_at),
    "verification to failed": set("verification_json", verification_json.replace('"passed"', '"failed"')),
    "verification, back": set("verification_json", verification_json),
    void: set("voided_at", "2026-12-01T00:00:00.000Z"),
    restore: set("voided_at", null),
    "title only": set("title", "Another title"),
    // Spread over the whole history, as another computer's Sessions are.
    "import 100": (run) =>
      imported.forEach((key, index) => insert(run, key, later("2022-12-05T03:21:00.000Z", index * 350 * HOUR))),
    "delete them": (run) => run("DELETE FROM sessions WHERE id LIKE 'import-%'"),
  };
}

function measureVariant(context, name, { designs, daily, crossing }) {
  const { database, file } = context;
  const narrow = sizeOf(database, [COMPLETION_INDEX]);
  const built = designs.map((design) => install(database, design));
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const tables = designs.flatMap((design) => DESIGNS[design].tables);
  const kept = tables.filter((table) => table !== COMPLETION_INDEX);
  const count = (table) => database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const result = {
    build: {
      steps: built.reduce((sum, { steps }) => sum + steps, 0),
      ms: Math.round(built.reduce((sum, { milliseconds }) => sum + milliseconds, 0)),
      rows: kept.reduce((sum, table) => sum + count(table), 0),
      pages: sizeOf(database, tables) - (tables.length > kept.length ? narrow : 0),
    },
    reads: {},
    writes: {},
  };
  const answers = {};
  const add = (key, read) => {
    result.reads[key.join(" | ")] = measureRead(database, file, read);
    const answer = read(new readers.Meter(database));
    answers[key.join(" | ")] = answer instanceof Map ? [...answer].sort() : answer;
  };
  if (daily) readDaily(context, daily, add);
  if (crossing) readCrossing(context, crossing, add);
  // Twice, the second time kept: the first leaves the marks of the search queue, which the next finds there.
  for (let round = 0; round < 2; round += 1)
    for (const [write, run] of Object.entries(writes(context)))
      result.writes[write] = measureWrite(database, file, run);
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  if (crossing) {
    // One Session of each project that ended long before the instants, lasting ever longer: only the limit moves.
    const restore = context.lengthen();
    for (const [length, ms] of Object.entries(LONG)) {
      restore.to(ms);
      database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      readCrossing(context, crossing, add, INSTANTS, `, longest ${length}`);
    }
    restore.back();
  }
  // Every variant is also held to the current read's answers on this data.
  for (const [key, answer] of Object.entries(answers))
    if (context.answers[key]) assert.deepEqual(answer, context.answers[key], `${name}: ${key}`);
    else context.answers[key] = answer;
  for (const design of designs) uninstall(database, design);
  return result;
}

function lengthener(database, projects) {
  return () => {
    const oldest = projects.map((project) =>
      database
        .prepare(
          `SELECT id, started_at, completed_at FROM sessions
           WHERE project_id = ? AND voided_at IS NULL AND started_at < completed_at ORDER BY completed_at LIMIT 1`,
        )
        .get(project),
    );
    const set = database.prepare("UPDATE sessions SET started_at = ? WHERE id = ?");
    return {
      to: (ms) => {
        for (const row of oldest) set.run(new Date(Date.parse(row.completed_at) - ms).toISOString(), row.id);
      },
      back: () => {
        for (const row of oldest) set.run(row.started_at, row.id);
      },
    };
  };
}

async function measure(directory) {
  const { file, projects } = await generate(tier, directory);
  const database = new DatabaseSync(file);
  database.exec("PRAGMA synchronous = OFF; PRAGMA wal_autocheckpoint = 0; PRAGMA cache_size = -500000");
  const sql = productSql(database);
  const scopes = { one: projects.slice(0, 1), all: projects };
  const context = { database, file, sql, scopes, answers: {}, lengthen: lengthener(database, projects) };
  const generated = {};
  for (const [name, [from, to]] of Object.entries({
    "timeline (month)": ["2026-03-01", "2026-03-31"],
    "timeline (year)": ["2026-01-01", "2026-12-31"],
  })) {
    const days = daysOf("UTC", from, to);
    generated[`${name}: daily`] = measureRead(database, file, (meter) =>
      readers.dailyRows(sql)(meter, projects, days),
    );
    generated[`${name}: after the range`] = measureRead(database, file, (meter) =>
      readers.crossingRows(sql).count(meter, projects, days.at(-1)[2]),
    );
  }
  addStartsAndStatuses(database);
  // The index as compact as a new one, so a wider one is compared by its width and not by its age.
  database.exec(`REINDEX ${COMPLETION_INDEX}`);
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const facts = database
    .prepare(
      "SELECT COUNT(*) AS sessions, SUM(project_id = ?) AS largestProject, SUM(voided_at IS NOT NULL) AS voided FROM sessions",
    )
    .get(projects[0]);
  const result = {
    node: process.version,
    sqlite: database.prepare("SELECT sqlite_version() AS v").get().v,
    tier,
    part,
    facts: { ...facts, projects: projects.length, sessionPages: sizeOf(database, ["sessions"]) },
    generated,
    variants: {},
  };
  for (const [name, { designs, [part]: read }] of Object.entries(VARIANTS(sql))) {
    if (!read) continue;
    const started = performance.now();
    result.variants[name] = measureVariant(context, name, { designs, [part]: read });
    console.log(`${name}: ${((performance.now() - started) / 1000).toFixed(1)} s`);
  }
  database.close();
  const out = option("out");
  if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  else console.log(JSON.stringify(result, null, 2));
}

async function verifyFixture(directory) {
  const reduced = sessionsHash(await generate(tier, `${directory}/reduced`));
  const full = sessionsHash(await generate(tier, `${directory}/full`, { full: true }));
  assert.equal(reduced, full, "the reduced fixture's Sessions differ from the generator's");
  console.log(`${tier}: the same Sessions (${full.slice(0, 16)})`);
}

await guarded(verifying ? verifyFixture : measure);
