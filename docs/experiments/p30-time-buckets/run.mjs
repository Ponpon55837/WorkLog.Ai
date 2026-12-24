// node run.mjs [--seed=N]   correctness of every design against the hand count, then one or more wrong versions of each
//
// Invariant: for every design, zone and write sequence, daily counts, a range's total, the count in progress at a day
// start and its pages equal the hand count over the plain rows, and the kept tables equal rebuilt ones.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { copier, mulberry32, templateRow } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { DESIGNS, install } from "./designs.mjs";
import { guarded } from "./guard.mjs";
import { WorkIntelligenceStore, daysOf, productSql } from "./product.mjs";
import * as readers from "./readers.mjs";
import * as truth from "./truth.mjs";

const HOUR = 3_600_000;
/** The longest a Session lasts, in hours, by when its start was written. */
const LENGTHS = { built: 1, inserted: 12, corrected: 90 * 24 };
const ZONES = [
  ["UTC", "2026-02-26", "2026-03-03"],
  ["Asia/Taipei", "2026-02-26", "2026-03-03"],
  ["America/New_York", "2026-03-06", "2026-03-10"], // 8 March has 23 hours
  ["America/New_York", "2026-10-30", "2026-11-03"], // 1 November has 25 hours
  ["Asia/Kathmandu", "2026-02-26", "2026-03-03"], // days start at 18:15Z
  ["Asia/Kathmandu", "1900-01-01", "1900-01-05"], // days start at 18:18:44Z
  ["Asia/Manila", "1844-12-29", "1845-01-03"], // 31 December 1844 did not happen
];
const VERIFICATIONS = [
  null,
  { status: "passed" },
  { status: "passed", gaps: [] },
  { status: "passed", gaps: ["not run on Windows"] },
  { status: "failed", gaps: ["one"] },
  { status: "in_progress" },
  { status: "not_supplied" },
].map((value) => value && JSON.stringify(value));
const FACTS = `SELECT id, project_id, started_at, completed_at, voided_at, verification_json, walk_seq FROM sessions`;
const iso = (ms) => new Date(ms).toISOString();

let worlds = 0;

/** A database of the product with three tracked projects; the third is never in scope. */
function createWorld(directory, alter = (sql) => sql) {
  const name = `world-${(worlds += 1)}`;
  const file = join(directory, `${name}.sqlite`);
  const store = new WorkIntelligenceStore(file);
  const projects = ["a", "b", "outside"].map((label) => {
    const root = join(directory, `${name}-${label}`);
    const { id } = store.addProject(label, root);
    store.updateProject(id, { status: "tracked" });
    const seeded = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `template-${label}`,
      title: "Template",
      summary: "Template",
      completedAt: "2020-01-01T00:00:00.000Z",
    });
    assert.equal(seeded.outcome, "finalized");
    return id;
  });
  store.close();
  const database = new DatabaseSync(file);
  database.exec("PRAGMA synchronous = OFF");
  const add = copier(database, "sessions", templateRow(database, "SELECT * FROM sessions LIMIT 1"));
  const sql = productSql(database);
  return {
    database,
    projects,
    scope: projects.slice(0, 2),
    sql,
    meter: new readers.Meter(database),
    facts: () => database.prepare(FACTS).all(),
    install: () => {
      for (const design of Object.keys(DESIGNS)) {
        const held = DESIGNS[design].triggers;
        DESIGNS[design].triggers = held.map(alter);
        try {
          install(database, design);
        } finally {
          DESIGNS[design].triggers = held;
        }
      }
    },
    insert: (row) => add({ idempotency_key: row.id, started_at: null, verification_json: null, ...row }),
  };
}

const READERS = (sql) => ({
  daily: {
    "1a rows / 1d wide index": readers.dailyRows(sql),
    "1b hour buckets": readers.dailyBuckets(sql),
    "1c UTC days and hours": readers.dailyBuckets(sql, { useDays: true }),
  },
  crossing: {
    "2a rows / wide index": readers.crossingRows(sql),
    "2b interval tree": readers.crossingTree(),
    "2c clamped": readers.crossingClamped(sql),
  },
});
const sorted = (days) => [...days].sort(([a], [b]) => (a < b ? -1 : 1));

/** Every question of one zone's range, for each reader; throws on the first wrong answer. Returns the answers checked. */
function check(world, [zone, from, to], facts, { daily, crossing }, pageSizes = [1, 3, 50]) {
  const { meter, scope, sql } = world;
  const days = daysOf(zone, from, to);
  const [start, end] = [days[0][1], days.at(-1)[2]];
  let answers = 0;
  for (const projects of [scope, scope.slice(0, 1)]) {
    const wanted = sorted(truth.daily(facts, projects, zone, from, to));
    const whole = truth.total(facts, projects, start, end);
    for (const [name, read] of Object.entries(daily)) {
      assert.deepEqual(sorted(read(meter, projects, days)), wanted, `${name}: daily, ${zone} ${from}`);
      const [total] = read(meter, projects, [["range", start, end]]).values();
      assert.deepEqual(total ?? truth.total([], [], "", ""), whole, `${name}: total, ${zone} ${from}`);
      answers += 2;
    }
    for (const at of [...new Set([...days.map((day) => day[1]), end])]) {
      const inProgress = truth.crossing(facts, projects, at);
      for (const [name, read] of Object.entries(crossing)) {
        assert.deepEqual(read.count(meter, projects, at, sql), inProgress.counts, `${name}: count at ${at}`);
        for (const size of pageSizes) {
          const ids = [];
          let cursor;
          do {
            const page = read.page(meter, projects, at, cursor, size);
            ids.push(...page.map(({ id }) => id));
            cursor = page.length === size ? [page.at(-1).completed_at, page.at(-1).walk_seq] : undefined;
          } while (cursor);
          assert.deepEqual(ids, inProgress.ids, `${name}: pages of ${size} at ${at}`);
          answers += 1;
        }
        answers += 1;
      }
    }
  }
  return answers;
}

/** The kept tables against ones built from the Sessions there are now; `longest` only has to be an upper bound. */
function checkKept({ database }) {
  for (const name of ["hour", "day", "tree"]) {
    const [table] = DESIGNS[name].tables;
    const [create, build] = DESIGNS[name].build;
    const rebuilt = `${table}_rebuilt`;
    database.exec(create.replace(table, `temp.${rebuilt}`));
    database.exec(build.replace(table, `temp.${rebuilt}`));
    const differ = (one, other) =>
      database.prepare(`SELECT COUNT(*) AS n FROM (SELECT * FROM ${one} EXCEPT SELECT * FROM ${other})`).get().n;
    const wrong = differ(table, `temp.${rebuilt}`) + differ(`temp.${rebuilt}`, table);
    database.exec(`DROP TABLE temp.${rebuilt}`);
    assert.equal(wrong, 0, `${table} differs from a rebuild`);
  }
  const [create, build] = DESIGNS.longest.build;
  database.exec(create.replace("p30_longest", "temp.p30_longest_rebuilt"));
  database.exec(build.replace("p30_longest", "temp.p30_longest_rebuilt"));
  const short = database
    .prepare(
      `SELECT COUNT(*) AS n FROM temp.p30_longest_rebuilt r LEFT JOIN p30_longest l USING (project_id)
       WHERE l.ms IS NULL OR l.ms < r.ms`,
    )
    .get().n;
  database.exec("DROP TABLE temp.p30_longest_rebuilt");
  assert.equal(short, 0, "p30_longest is below a Session's length");
}

const pick = (random, list) => list[Math.floor(random() * list.length)];

/** An instant close to what can go wrong: a day start or a whole hour, on it or 1 ms or 1 s beside it, or anywhere. */
function drawInstant(random, days) {
  const [, start, end] = pick(random, days);
  const [low, high] = [Date.parse(start), Date.parse(end)];
  const inside = low + Math.floor(random() * Math.max(1, high - low));
  const near = pick(random, [low, high, Math.floor(inside / HOUR) * HOUR]);
  return random() < 0.4 ? inside : near + pick(random, [0, 0, -1, 1, -1000, 1000]);
}
/**
 * A start for a completion. The lengths grow with how the row came (`longest`, in hours): short before the designs are
 * built, longer when inserted after, longest when corrected. Otherwise the build already holds the longest one and a
 * limit that no trigger raises would pass.
 */
function drawStart(random, days, completed, longest) {
  const kind = random();
  if (kind < 0.12) return null;
  if (kind < 0.2) return iso(completed + 1 + Math.floor(random() * 30 * HOUR)); // after the completion
  if (kind < 0.25) return iso(completed);
  if (kind < 0.45) {
    const near = drawInstant(random, days);
    if (near < completed && completed - near <= longest * HOUR) return iso(near);
  }
  return iso(completed - 1 - Math.floor(random() * longest * HOUR));
}

function drawSession(world, random, days, id, longest) {
  const completed = drawInstant(random, days);
  return {
    id,
    project_id: pick(random, world.projects),
    completed_at: iso(completed),
    started_at: drawStart(random, days, completed, longest),
    verification_json: pick(random, VERIFICATIONS),
    voided_at: random() < 0.12 ? "2026-12-01T00:00:00.000Z" : null,
  };
}

function change(world, random, days, step) {
  const { database } = world;
  const target = database.prepare("SELECT id, completed_at FROM sessions ORDER BY id LIMIT 1 OFFSET ?");
  const { n } = database.prepare("SELECT COUNT(*) AS n FROM sessions").get();
  const row = target.get(Math.floor(random() * n));
  const set = (column, value) => database.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, row.id);
  const kind = random();
  if (kind < 0.25) world.insert(drawSession(world, random, days, `step-${step}`, LENGTHS.inserted));
  else if (kind < 0.45) set("completed_at", iso(drawInstant(random, days)));
  else if (kind < 0.6) set("started_at", drawStart(random, days, Date.parse(row.completed_at), LENGTHS.corrected));
  else if (kind < 0.75) set("verification_json", pick(random, VERIFICATIONS));
  else if (kind < 0.9) set("voided_at", random() < 0.5 ? null : "2026-12-02T00:00:00.000Z");
  else if (kind < 0.94) set("title", `Renamed ${step}`);
  else if (kind < 0.97) set("project_id", pick(random, world.projects));
  else database.prepare("DELETE FROM sessions WHERE id = ?").run(row.id);
}

/** Literal answers, written by hand: no code of this directory made the expected numbers. */
function handCases(directory) {
  const world = createWorld(directory);
  world.install();
  const [project] = world.projects;
  const sessions = {
    // [started, completed, verification]
    "ktm-before": [null, "1900-01-01T18:18:43.999Z", VERIFICATIONS[1]],
    "ktm-at": [null, "1900-01-01T18:18:44.000Z", VERIFICATIONS[4]],
    "completes-at-end": ["2026-02-28T15:00:00.000Z", "2026-02-28T16:00:00.000Z", VERIFICATIONS[3]],
    "starts-at-end": ["2026-02-28T16:00:00.000Z", "2026-02-28T17:00:00.000Z", VERIFICATIONS[1]],
    "around-end": ["2026-02-28T15:59:59.999Z", "2026-02-28T18:00:00.000Z", VERIFICATIONS[4]],
    "no-start": [null, "2026-02-28T16:30:00.000Z", VERIFICATIONS[1]],
    "start-after-completion": ["2026-02-28T17:30:00.000Z", "2026-02-28T16:40:00.000Z", VERIFICATIONS[1]],
    "last-of-day": [null, "2026-02-28T15:59:59.999Z", null],
  };
  for (const [id, [started_at, completed_at, verification_json]] of Object.entries(sessions))
    world.insert({ id, project_id: project, started_at, completed_at, verification_json });
  const all = READERS(world.sql);
  const row = (sessionCount, passed, failed, partial) => ({ sessions: sessionCount, passed, failed, partial });
  let answers = 0;
  for (const read of Object.values(all.daily)) {
    const answer = (zone, from, to) => Object.fromEntries(read(world.meter, [project], daysOf(zone, from, to)));
    assert.deepEqual(answer("Asia/Kathmandu", "1900-01-01", "1900-01-02"), {
      "1900-01-01": row(1, 1, 0, 0),
      "1900-01-02": row(1, 0, 1, 0),
    });
    assert.deepEqual(answer("Asia/Taipei", "2026-02-28", "2026-03-01"), {
      "2026-02-28": row(1, 0, 0, 0),
      "2026-03-01": row(5, 4, 1, 1),
    });
    answers += 2;
  }
  for (const read of Object.values(all.crossing)) {
    const at = "2026-02-28T16:00:00.000Z";
    assert.deepEqual(read.count(world.meter, [project], at, world.sql), row(2, 1, 1, 1));
    const ids = read.page(world.meter, [project], at, undefined, 50).map(({ id }) => id);
    assert.deepEqual(ids, ["around-end", "completes-at-end"]);
    answers += 2;
  }
  world.database.close();
  return answers;
}

/** Half the Sessions are there when the designs are built, the rest and every change go through the triggers. */
function randomRun(directory, seed, zoneCase, { alter, pickReaders = READERS } = {}) {
  const random = mulberry32(seed);
  const world = createWorld(directory, alter);
  try {
    const days = daysOf(...zoneCase);
    const used = pickReaders(world.sql);
    const fill = (from, to, longest) => {
      for (let index = from; index < to; index += 1)
        world.insert(drawSession(world, random, days, `s-${String(index).padStart(3, "0")}`, longest));
    };
    fill(0, 60, LENGTHS.built);
    world.install();
    fill(60, 120, LENGTHS.inserted);
    const plan = world.database
      .prepare(`EXPLAIN QUERY PLAN ${world.sql.daily}`)
      .all("[]", "[]")
      .map(({ detail }) => detail);
    assert.ok(
      plan.some((detail) => detail.includes("COVERING INDEX")),
      plan.join("\n"),
    );
    let answers = check(world, zoneCase, world.facts(), used);
    for (let round = 0; round < 4; round += 1) {
      for (let step = 0; step < 15; step += 1) change(world, random, days, `${round}-${step}`);
      answers += check(world, zoneCase, world.facts(), used, [2]);
      if (!alter) checkKept(world);
    }
    return answers;
  } finally {
    world.database.close();
  }
}

/** One line wrong in one design. Each must fail the comparison within the seeds a correct design passes. */
const only = (kind, make) => (sql) => ({ daily: {}, crossing: {}, [kind]: { wrong: make(sql) } });
const edit = (kind, from, to) => {
  const wrong = (sql) => {
    if (!sql[kind].includes(from)) throw new Error(`The product's SQL has no "${from}"`);
    return { ...sql, [kind]: sql[kind].replace(from, to) };
  };
  return wrong;
};
const dayEnd = edit("daily", "s.completed_at < day.value ->> 2", "s.completed_at <= day.value ->> 2");
const keepVoided = edit("daily", "s.voided_at IS NULL", "s.voided_at IS NOT 0");
const afterOnly = edit("after", "s.completed_at >= ?", "s.completed_at > ?");
const trigger = (needle, from, to) => (sql) => (sql.includes(needle) ? sql.replaceAll(from, to) : sql);
const hourReader = only("daily", (sql) => readers.dailyBuckets(sql));
const dayReader = only("daily", (sql) => readers.dailyBuckets(sql, { useDays: true }));
const MUTANTS = {
  "1a the day's end is inside the day": { pickReaders: only("daily", (sql) => readers.dailyRows(dayEnd(sql))) },
  "1b the exact ends are not read": {
    pickReaders: only("daily", (sql) => readers.dailyBuckets(sql, { exactEnds: false })),
  },
  "1b the first hour is rounded down": {
    pickReaders: only("daily", (sql) => readers.dailyBuckets(sql, { roundIn: false })),
  },
  "1b a void leaves its bucket": {
    pickReaders: hourReader,
    alter: trigger("p30_hour_update", "(NEW.voided_at IS NULL) IS NOT (OLD.voided_at IS NULL)", "false"),
  },
  "1b a changed verification leaves its bucket": {
    pickReaders: hourReader,
    alter: trigger("p30_hour_update", "voided_at, verification_json ON", "voided_at ON"),
  },
  "1c a changed completion leaves its UTC day": {
    pickReaders: dayReader,
    alter: trigger("p30_day_update", "completed_at, voided_at", "voided_at"),
  },
  "1d voided Sessions are counted": { pickReaders: only("daily", (sql) => readers.dailyRows(keepVoided(sql))) },
  "2a a completion at the instant is left out": {
    pickReaders: only("crossing", (sql) => ({
      ...readers.crossingRows(sql),
      count: readers.crossingRows(afterOnly(sql)).count,
    })),
  },
  "2b a completion at the instant is left out": {
    pickReaders: only("crossing", () => readers.crossingTree({ completedAt: ">" })),
  },
  "2b a changed start keeps its node": {
    pickReaders: only("crossing", () => readers.crossingTree()),
    alter: trigger("p30_span_update", "NEW.started_at IS NOT OLD.started_at", "false"),
  },
  "2c the limit is half the longest": {
    pickReaders: only("crossing", (sql) => readers.crossingClamped(sql, { share: 0.5 })),
  },
  "2c a longer new Session leaves the limit": {
    pickReaders: only("crossing", (sql) => readers.crossingClamped(sql)),
    alter: trigger("p30_longest_0", "excluded.ms > ms", "false"),
  },
  "2c a longer correction leaves the limit": {
    pickReaders: only("crossing", (sql) => readers.crossingClamped(sql)),
    alter: trigger("p30_longest_1", "excluded.ms > ms", "false"),
  },
};

function mutant(directory, options) {
  for (let seed = 1; seed <= 4; seed += 1)
    for (const zoneCase of ZONES) {
      try {
        randomRun(directory, seed, zoneCase, options);
      } catch (error) {
        if (error.code !== "ERR_ASSERTION") throw error;
        return `${zoneCase[0]} seed ${seed}: ${error.message.split("\n")[0]}`;
      }
    }
  return undefined;
}

const seedArgument = process.argv.slice(2).find((argument) => argument.startsWith("--seed="))?.slice("--seed=".length);
await guarded((directory) => {
  console.log(`Node ${process.version}`);
  console.log(`hand cases: ${handCases(directory)} answers equal`);
  const seeds = seedArgument ? [Number(seedArgument)] : [1, 2, 3, 4];
  for (const zoneCase of ZONES) {
    const answers = seeds.reduce((sum, seed) => sum + randomRun(directory, seed, zoneCase), 0);
    console.log(`${zoneCase.join(" ")}: ${answers} answers equal, ${seeds.length} seeds`);
  }
  let missed = 0;
  for (const [name, options] of Object.entries(MUTANTS)) {
    const caught = mutant(directory, options);
    if (!caught) missed += 1;
    console.log(`${caught ? "red " : "MISSED"} ${name}${caught ? ` (${caught})` : ""}`);
  }
  assert.equal(missed, 0, "a wrong version was not caught");
});
