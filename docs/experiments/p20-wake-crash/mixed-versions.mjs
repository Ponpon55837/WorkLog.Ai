import { DatabaseSync } from "node:sqlite";
import {
  isDatabaseSchemaChangedError,
  SchemaWriteGate,
} from "../../../packages/storage/dist/schema-write-gate.js";
import { createDriver } from "./reference-driver.mjs";
import { ensure, Violation } from "./contract.mjs";
import { World } from "./harness.mjs";

// pnpm build && node mixed-versions.mjs [--check=inside|outside|none]
//
// Two program versions on one database. "stored_version differs from mine, so restart the build" is true for both, so
// without a further rule they restart each other for ever. No rule is added to the projection: a new projection version
// ships with a new schema version, and every write transaction of the product already asks SchemaWriteGate, under the
// write lock, whether the file is still at this process's schema version.
//
// Invariant: once the newer version's migration has committed, the older one commits nothing, and the newer one reaches
// idle within its slice bound with P = rebuild(F).
// Why it holds: SQLite orders all write transactions; a transaction of version v commits only if it read
// MAX(schema_migrations.version) = v inside itself, and that maximum never decreases. So the versions of the committed
// slices are non-decreasing in commit order, and k live versions cause at most k - 1 restarts of the build.
//
// Without a flag, all three are run and the exit code is 0 only if `inside` holds and both wrong versions break.
const CHECKS = {
  inside: "the product's order: BEGIN IMMEDIATE, gate, work, COMMIT",
  outside: "wrong version: gate, then BEGIN IMMEDIATE",
  none: "wrong version: no gate",
};
const ROUNDS = 200;
const OLD = 1;
const NEW = 2;
const SQLITE_BUSY = 5;
/** Where, inside one tick of the old version, the newer one tries to migrate; "between" is between two ticks. */
const POINTS = ["between", "before-check", "before-lock", "locked", "checked"];

const driver = createDriver({});

/**
 * Wraps the session's BEGIN IMMEDIATE the way sqlite-transaction.ts runs the gate: right after the lock, and a refusal
 * rolls the transaction back. `process.at` is called at each named point.
 */
function guard(process_, check) {
  const { db } = process_.session;
  const gate = new SchemaWriteGate(db, process_.version);
  const exec = db.exec.bind(db);
  db.exec = (sql) => {
    if (sql !== "BEGIN IMMEDIATE") return exec(sql);
    process_.at("before-check");
    if (check === "outside") gate.assertCompatible();
    process_.at("before-lock");
    exec(sql);
    process_.at("locked");
    if (check === "inside") {
      try {
        gate.assertCompatible();
      } catch (error) {
        exec("ROLLBACK");
        throw error;
      }
    }
    process_.at("checked");
  };
}

/** What opening a newer build does to the version table, in its own write transaction; false if the lock is taken. */
function migrate(dbPath, version) {
  const db = new DatabaseSync(dbPath, { timeout: 0 });
  try {
    db.exec("BEGIN IMMEDIATE");
    db.prepare("INSERT INTO schema_migrations VALUES(?)").run(version);
    db.exec("COMMIT");
    return true;
  } catch (error) {
    if ((error.errcode & 0xff) !== SQLITE_BUSY) throw error;
    return false;
  } finally {
    db.close();
  }
}

function open(world, version, check) {
  const process_ = { version, session: world.open({ codeVersion: version }), commits: 0, refused: 0, at: () => {} };
  if (check !== "none") guard(process_, check);
  return process_;
}

function tick(world, process_) {
  let outcome;
  try {
    ({ outcome } = process_.session.tick());
  } catch (error) {
    if (!isDatabaseSchemaChangedError(error)) throw error;
    outcome = "refused";
    process_.refused += 1;
  }
  if (outcome === "committed") process_.commits += 1;
  world.checkSound(process_.session);
  return outcome;
}

/**
 * U owners; the old version has written a fact for each and done `after` slices when the newer version migrates at
 * `point`. Then both tick in turn for ROUNDS rounds with no fact written.
 */
async function run({ check, owners, after, point }) {
  const world = new World({ driver });
  const result = { owners, after, point, leaked: 0, blocked: false };
  try {
    const facts = (value) => Array.from({ length: owners }, (_, index) => ({ id: index + 1, owner: `o${index}`, value }));
    world.settle([facts(1)]);
    const setup = new DatabaseSync(world.dbPath);
    setup.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY); INSERT INTO schema_migrations VALUES(${OLD})`);
    setup.close();

    const old = open(world, OLD, check);
    world.write(old.session, facts(2)); // also leaves the gate's cached verdict from before the migration
    for (let slice = 0; slice < after; slice += 1) tick(world, old);

    // The old version's commit count when the newer migration committed; what it commits after that has leaked.
    let before;
    const tryMigrate = () => {
      if (!migrate(world.dbPath, NEW)) return false;
      before = old.commits;
      return true;
    };
    if (point !== "between") {
      // The old version needs work for its tick to reach the lock.
      world.write(old.session, facts(3));
      old.at = (name) => {
        if (name !== point) return;
        old.at = () => {};
        result.blocked = !tryMigrate();
      };
      tick(world, old);
    }
    if (before === undefined) ensure(tryMigrate(), "busy", "nobody holds the lock between two ticks");

    const next = open(world, NEW, check);
    const budget = world.buildSlices(next.session) + world.queueSlices();
    let last;
    for (let round = 0; round < ROUNDS; round += 1) {
      last = tick(world, next);
      tick(world, old);
    }
    result.leaked = old.commits - before;
    Object.assign(result, { newCommits: next.commits, budget, refused: old.refused });

    const idle = last === "idle";
    ensure(
      result.leaked === 0 && idle,
      result.leaked > 0 ? "old-committed" : "never-idle",
      `${result.leaked} slices of version ${OLD} after the migration, the newer one ` +
        `${idle ? "idle" : `still ${last}`} after ${ROUNDS} rounds`,
    );
    ensure(next.commits <= budget, "over-bound", `${next.commits} slices, at most ${budget}`);
    world.finish(next.session, { prior: next.commits, budget });
    let wrote = true;
    try {
      world.write(old.session, facts(4));
    } catch (error) {
      if (!isDatabaseSchemaChangedError(error)) throw error;
      wrote = false;
    }
    ensure(!wrote, "old-wrote", "the old version wrote a fact after the migration");
    return result;
  } catch (error) {
    if (!(error instanceof Violation)) throw error;
    return { ...result, violation: error.message, code: error.code };
  } finally {
    await world.dispose();
  }
}

const flag = process.argv.slice(2).find((argument) => argument.startsWith("--check="));
const selected = flag ? [flag.slice("--check=".length)] : Object.keys(CHECKS);
if (!selected.every((check) => check in CHECKS)) throw new Error(`--check takes ${Object.keys(CHECKS).join(", ")}`);

let asExpected = true;
let violations = 0;
for (const check of selected) {
  console.log(`check=${check} (${CHECKS[check]})`);
  const broken = [];
  let cases = 0;
  // U = B: one slice covers everything. U = B + 1: the smallest case that needs two.
  for (const owners of [driver.batch, driver.batch + 1])
    for (const point of POINTS)
      for (const after of point === "between" ? [0, 1, 2] : [0]) {
        const result = await run({ check, owners, after, point });
        cases += 1;
        if (result.violation) broken.push(result);
        const where = point === "between" ? `between ticks, after ${after} old slices` : `at ${point}`;
        console.log(
          `  U=${owners} migrate ${where}${result.blocked ? " (BUSY, done after the tick)" : ""}: ` +
            `old leaked ${result.leaked}, old refused ${result.refused}, new committed ${result.newCommits}` +
            ` of at most ${result.budget}${result.violation ? `  RED ${result.violation}` : ""}`,
        );
      }
  console.log(`  ${broken.length} of ${cases} cases broke the invariant`);
  violations += broken.length;
  asExpected &&= check === "inside" ? broken.length === 0 : broken.length > 0;
}
if (flag) process.exitCode = violations > 0 ? 1 : 0;
else {
  console.log(asExpected ? "as expected: inside holds, outside and none are red" : "NOT AS EXPECTED");
  process.exitCode = asExpected ? 0 : 1;
}
