import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { columnsOf, DECODED, VOLATILE } from "./body.mjs";
import { isWriteCase, selectCases, settled, windowed } from "./cases.mjs";
import { endedOpen, measureWindow, recordCalls } from "./endpoint.mjs";
import { repositoryRoot } from "./prepare-base.mjs";
import { ftsSegments, pinClock, seedRandomUuids } from "../lib/work-baseline.mjs";
import { projectionSettler } from "../lib/settle-projections.mjs";

const args = process.argv.slice(2);
const option = (name) => args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const roleOption = option("role");
const buildRoot = option("build");
const timeMode = args.includes("--time");
const caseNames = option("cases")?.split("|").filter(Boolean);
const endpointStep = option("endpoint");
const wantsTruth = args.includes("--truth");
const wantsBody = args.includes("--body");
const bodyRoot = option("body-root");
const wantsSamples = args.includes("--body-sample");
const preparedPath = option("prepared");
const preparedSha = option("prepared-sha");

if (roleOption !== "base" && roleOption !== "branch" && roleOption !== "truth")
  throw new Error("--role must be base, branch or truth.");
const role = roleOption;
/**
 * `value`, or an error with `message` when it is missing: the checked value is what the functions below see (a const
 * narrowed by an `if` is not narrowed inside a function declaration).
 * @param {string | undefined} value
 * @param {string} message
 * @returns {string}
 */
const required = (value, message) => {
  if (!value) throw new Error(message);
  return value;
};
const databasePath = required(option("db"), "--db and --out are required.");
const outputPath = required(option("out"), "--db and --out are required.");
const salt = required(process.env.WI_EQ_SALT, "WI_EQ_SALT must be 32 random bytes as hex.");
if (!/^[0-9a-f]{64}$/.test(salt)) throw new Error("WI_EQ_SALT must be 32 random bytes as hex.");
const now = process.env.WI_EQ_NOW;
if (!now || Number.isNaN(Date.parse(now))) throw new Error("WI_EQ_NOW must be the instant every build reads at.");
// Before any build loads: the global Date is replaced, so a build that calls Date.now() or new Date() itself (the base
// build has no clock of its own to inject) reads at the same instant as the others (run.mjs, runChild).
// The endpoint mode compares work, so its clock and its ids are functions of the code (run.mjs, runEndpoint). The body is
// compared with fixed values (body.mjs), so its clock is a function of the code too: it reads the same in two runs.
const shiftClock = pinClock(now, { logical: endpointStep !== undefined || wantsBody });
if (endpointStep !== undefined) seedRandomUuids();
const DAY_MS = 86_400_000;

function hashed(value) {
  return createHash("sha256").update(salt).update(value).digest("hex").slice(0, 16);
}

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/** What a truth answers for, and what an answer says it does not show of it. */
function validateScope(projection) {
  for (const name of ["shown", "matched"]) {
    const sets = projection[name];
    if (sets !== undefined && !Object.values(sets).every((ids) => ids.every((id) => typeof id === "string")))
      throw new Error(`Projection ${name} must be lists of string IDs.`);
  }
  if (projection.leftOut !== undefined && !Object.values(projection.leftOut).every(isCount))
    throw new Error("Projection leftOut counts must be non-negative integers.");
  if (projection.covers !== undefined && !projection.covers.every((section) => typeof section === "string"))
    throw new Error("Projection covers must be a list of section names.");
}

function validateProjection(projection) {
  if (!projection || !Array.isArray(projection.ids) || projection.ids.some((id) => typeof id !== "string"))
    throw new Error("A projection needs `ids` as an array of strings.");
  const facts = projection.facts ?? {};
  for (const value of Object.values(facts))
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error("Projection facts must be finite numbers.");
  for (const name of ["groups", "sections"]) {
    const values = projection[name];
    if (values !== undefined && (values.length !== projection.ids.length || values.some((v) => typeof v !== "string")))
      throw new Error(`Projection ${name} must be one string per id.`);
  }
  if (projection.popped !== undefined && !Object.values(projection.popped).every(isCount))
    throw new Error("Projection popped counts must be non-negative integers.");
  if (
    projection.omitted !== undefined &&
    !Object.values(projection.omitted).every(
      (omission) =>
        Array.isArray(omission?.named) &&
        omission.named.every((id) => typeof id === "string") &&
        isCount(omission.more),
    )
  )
    throw new Error("Projection omissions need string `named` IDs and a non-negative integer `more`.");
  validateScope(projection);
  return {
    ordered: projection.ordered === true,
    covers: projection.covers,
    shown: projection.shown,
    matched: projection.matched,
    leftOut: projection.leftOut,
    ids: projection.ids,
    facts,
    groups: projection.groups,
    sections: projection.sections,
    popped: projection.popped,
    omitted: projection.omitted,
  };
}

const hashedSets = (sets) => Object.fromEntries(Object.entries(sets).map(([type, ids]) => [type, ids.map(hashed)]));

function sealed(projection) {
  const valid = validateProjection(projection);
  return {
    ids: valid.ids.map(hashed),
    facts: valid.facts,
    ...(valid.groups ? { groups: valid.groups.map(hashed) } : {}),
    // Section names are labels the case chose, not data, so they stay readable.
    ...(valid.sections ? { sections: valid.sections } : {}),
    ...(valid.covers ? { covers: valid.covers } : {}),
    ...(valid.ordered ? { ordered: true } : {}),
    ...(valid.shown ? { shown: hashedSets(valid.shown) } : {}),
    ...(valid.matched ? { matched: hashedSets(valid.matched) } : {}),
    ...(valid.leftOut ? { leftOut: valid.leftOut } : {}),
    // Keyed by the same section labels.
    ...(valid.popped ? { popped: valid.popped } : {}),
    ...(valid.omitted
      ? {
          omitted: Object.fromEntries(
            Object.entries(valid.omitted).map(([section, { named, more }]) => [
              section,
              { named: named.map(hashed), more },
            ]),
          ),
        }
      : {}),
  };
}

function count(db, table, where = "") {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`).get().n;
}

function totalsOf(db) {
  return {
    projects: count(db, "projects"),
    sessions: count(db, "sessions"),
    knowledge: count(db, "knowledge"),
    pages: count(db, "knowledge_pages"),
    outstanding: count(db, "outstanding_items"),
    schemaVersion: db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get().v,
  };
}

const WARM_UP_RUNS = 5;
const TIMED_RUNS = 40;
const probe = { rows: 0, bytes: 0 };

/** Counts the rows and bytes every statement returns. The base build has no read probe of its own, so the harness carries this one. */
function installReadProbe() {
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function patched(sql) {
    const statement = prepare.call(this, sql);
    for (const method of ["all", "get"]) {
      const original = statement[method].bind(statement);
      statement[method] = (...parameters) => {
        const result = original(...parameters);
        const list = method === "all" ? result : result === undefined ? [] : [result];
        probe.rows += list.length;
        probe.bytes += JSON.stringify(list).length;
        return result;
      };
    }
    return statement;
  };
}

/**
 * What the read is given: the input as selected, or what the case's `prepare` made of it outside any window. A case with
 * a `prepare` selects an input of strings (ids), which is checked, not assumed.
 * @param {import("./cases.mjs").EquivalenceCase} entry
 * @param {import("./cases.mjs").PrepareStore} store
 * @param {unknown} input
 * @param {import("node:sqlite").DatabaseSync} db
 */
function preparedInput(entry, store, input, db) {
  if (!entry.prepare) return input;
  const strings = typeof input === "object" && input !== null ? Object.entries(input) : [];
  if (strings.length === 0 || !strings.every(([, value]) => typeof value === "string"))
    throw new Error(`The case "${entry.name}" has a prepare, so its input must be an object of strings.`);
  return entry.prepare(store, Object.fromEntries(strings), db);
}

/** @param {"base" | "branch"} build */
async function timeCases(store, db, build) {
  const timing = {};
  for (const entry of selectCases(caseNames)) {
    if (entry.timed === false) continue;
    try {
      const input = entry.select(db);
      if (input === undefined) continue;
      const context = { db, buildRoot };
      const prepared = preparedInput(entry, store, input, db);
      for (let run = 0; run < WARM_UP_RUNS; run += 1)
        await settled(await entry[build](store, prepared, context), store);
      const samples = [];
      for (let run = 0; run < TIMED_RUNS; run += 1) {
        const started = performance.now();
        await settled(await entry[build](store, prepared, context), store);
        samples.push(performance.now() - started);
      }
      probe.rows = 0;
      probe.bytes = 0;
      await settled(await entry[build](store, prepared, context), store);
      samples.sort((a, b) => a - b);
      timing[entry.name] = {
        medianUs: Math.round(samples[Math.floor(samples.length / 2)] * 1000),
        rows: probe.rows,
        bytes: probe.bytes,
      };
    } catch {
      timing[entry.name] = { medianUs: -1, rows: -1, bytes: -1 };
    }
  }
  timing.finalizeSession = timeFinalize(store, db);
  return timing;
}

/** The write path: one finalizeSession transaction per run in the project with the most Sessions, timed like a read. */
function timeFinalize(store, db) {
  const project = db
    .prepare(
      `SELECT p.root_path AS root FROM projects p JOIN sessions s ON s.project_id = p.id
       WHERE p.status = 'tracked' GROUP BY p.id ORDER BY COUNT(*) DESC, p.id ASC LIMIT 1`,
    )
    .get();
  if (!project) return { medianUs: -1, rows: -1, bytes: -1 };
  // The keys and times depend only on how many probes the copy already holds, so every build writes identical rows.
  const before = db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE title LIKE 'Timing probe %'").get().n;
  const write = (run) => {
    const index = before + run;
    return store.finalizeSession({
      projectRoot: project.root,
      idempotencyKey: `equivalence-timing-${index}`,
      title: `Timing probe ${index}`,
      summary: "Equivalence timing probe.",
      completedAt: new Date(Date.UTC(2030, 0, 1) + index * 1000).toISOString(),
      workSummary: { outcomes: ["Probe"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/equivalence-timing.ts"],
      verification: { status: "passed" },
    });
  };
  for (let run = 0; run < WARM_UP_RUNS; run += 1) write(run);
  const samples = [];
  for (let run = 0; run < TIMED_RUNS; run += 1) {
    const started = performance.now();
    write(WARM_UP_RUNS + run);
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return { medianUs: Math.round(samples[Math.floor(samples.length / 2)] * 1000), rows: 0, bytes: 0 };
}

/**
 * The loaded build's module `name` under `root`, by its path in dist.
 * @param {string} root
 * @param {string} name
 */
async function buildModule(root, name) {
  return import(pathToFileURL(join(root, "packages", "storage", "dist", name)).href);
}

/**
 * What a case's `prepare` made in the process before this one: the file is sealed by its SHA-256, which is checked here,
 * so the read gets exactly the bytes that were sealed and this process makes no business read before the window.
 * @param {import("./cases.mjs").EquivalenceCase} entry
 */
function sealedProduct(entry) {
  if (preparedPath === undefined || preparedSha === undefined)
    throw new Error(
      `The case "${entry.name}" has a prepare, so its product must be given (--prepared, --prepared-sha).`,
    );
  const bytes = readFileSync(preparedPath);
  if (createHash("sha256").update(bytes).digest("hex") !== preparedSha)
    throw new Error(`The product of the prepare of "${entry.name}" is not the bytes that were sealed.`);
  return JSON.parse(bytes.toString("utf8"));
}

/**
 * The build's store on this child's database, its projections built as the sweep leaves them in an app. `behind`: the
 * database is the product of a case's `prepare`, settled before it left work for the read, and stays as sealed.
 */
async function openStore({ behind = false } = {}) {
  if (buildRoot === undefined) throw new Error("--build is required for the base and branch roles.");
  const { WorkIntelligenceStore } = await buildModule(buildRoot, "index.js");
  const store = new WorkIntelligenceStore(databasePath);
  if (!behind) (await projectionSettler(buildRoot))(store);
  return { store, db: store.databaseHandle ?? store.db };
}

/**
 * The endpoint mode (docs/testing.md, "端點證明"): one case, once, on a new copy in a new process, so every cache is empty
 * and nothing is warmed. Everything but the read itself is outside the window: opening the store, choosing the input, the
 * truth query and sealing the result. The probe is this checkout's, one probe only (installReadProbe stays off), and
 * the budget probe is the measured build's own.
 */
async function endpointMeasure() {
  if (role === "truth" || caseNames?.length !== 1 || buildRoot === undefined)
    throw new Error("--endpoint=measure needs --role=base|branch, --build and exactly one case in --cases.");
  const [entry] = selectCases(caseNames);
  const read = entry[role];
  const { setAppliesToBudgetProbe } = await buildModule(buildRoot, "applies-to-match.js");
  const { withProcessReadProbe } = await buildModule(repositoryRoot, join("query", "read-probe.js"));
  const { store, db } = await openStore({ behind: entry.leavesWork === true });
  const output = { role, case: entry.name, totals: totalsOf(db) };
  try {
    const input = entry.select(db);
    if (input === undefined) return { ...output, skipped: true };
    shiftClock((entry.daysAfterNow ?? 0) * DAY_MS);
    const recorder = recordCalls(store);
    const context = { db, buildRoot, exhaustive: true };
    const truthOf = async () => (wantsTruth && entry.truth ? sealed(await entry.truth(db, input, context)) : undefined);
    const prepared = entry.prepare ? sealedProduct(entry) : input;
    let measured;
    try {
      measured = await measureWindow({
        run: () => read(recorder.store, prepared, context),
        probe: withProcessReadProbe,
        setBudgetProbe: setAppliesToBudgetProbe,
        segmentsOf: ftsSegments,
        now: () => performance.now(),
      });
    } catch (error) {
      shiftClock(0);
      // A read that threw is the empty answer to the ledger's judgement, which still needs the truth to judge it by.
      const truth = await truthOf();
      return { ...output, absent: [...recorder.absent], error: describeError(error), ...(truth ? { truth } : {}) };
    }
    shiftClock(0);
    // The truth query and the projection are made in every case, uncounted work included: the ledger's judgement of the rows
    // the read returned does not wait on how its work was counted.
    const truth = await truthOf();
    const answer = {
      ...output,
      open: endedOpen(recorder.trace),
      projection: sealed(windowed(measured.value)),
      leaves: recorder.leaves(),
      ...(truth ? { truth } : {}),
    };
    return measured.counted
      ? { ...answer, vector: measured.vector, wallMs: measured.wallMs }
      : { ...answer, uncounted: measured.uncounted };
  } finally {
    store.close();
  }
}

/** @param {unknown} value @returns {value is Iterable<unknown>} */
function isIterable(value) {
  return typeof value === "object" && value !== null && Symbol.iterator in value;
}

/**
 * The bytes of one returned row, counted by this file and not by the probe: a string is its UTF-8 length, a number or a
 * bigint 8, a blob its length, anything else 0.
 * @param {unknown} row
 */
function bytesOfRow(row) {
  if (row === null || typeof row !== "object") return 0;
  let total = 0;
  for (const value of Object.values(row)) {
    if (typeof value === "string") total += Buffer.byteLength(value, "utf8");
    else if (typeof value === "number" || typeof value === "bigint") total += 8;
    else if (value instanceof Uint8Array) total += value.byteLength;
  }
  return total;
}

/**
 * @param {object} statement
 * @returns {statement is { stat(name: "vmStep"): number, resetStats(): void }} whether this Node counts VM steps per statement
 */
function hasStats(statement) {
  return (
    typeof Reflect.get(statement, "stat") === "function" && typeof Reflect.get(statement, "resetStats") === "function"
  );
}

/**
 * Counts, by wrapping the statements themselves and nothing else, the work of one read: executions, returned rows, their
 * bytes and (where Node has `StatementSync.stat`) VM steps. No probe is installed in the process that uses it, so what it
 * counts is the proof of what the probe counts.
 * @param {{ executions: number, rows: number, bytes: number, vmSteps?: number }} counted
 * @param {() => boolean} armed whether a read is running
 * @param {Set<string>} walked the statement methods the read called (all, get, iterate, run): which ways of reading the case went
 */
function installCallCounter(counted, armed, walked) {
  const scratch = new DatabaseSync(":memory:");
  if (hasStats(scratch.prepare("SELECT 1"))) counted.vmSteps = 0;
  scratch.close();
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function patched(/** @type {string} */ sql) {
    const statement = prepare.call(this, sql);
    const stats = hasStats(statement) ? statement : undefined;
    for (const method of ["all", "get", "run", "iterate"]) {
      /** @type {(...parameters: unknown[]) => unknown} */
      const original = Reflect.get(statement, method).bind(statement);
      /** @param {unknown[]} rows */
      const tally = (rows) => {
        counted.rows += rows.length;
        for (const row of rows) counted.bytes += bytesOfRow(row);
      };
      const stepsOf = () => {
        if (stats && counted.vmSteps !== undefined) counted.vmSteps += stats.stat("vmStep");
      };
      /** @type {(...parameters: unknown[]) => unknown} */
      const counting = (...parameters) => {
        if (!armed()) return original(...parameters);
        walked.add(method);
        counted.executions += 1;
        stats?.resetStats();
        if (method === "iterate") {
          const result = original(...parameters);
          if (!isIterable(result)) return result;
          return (function* () {
            try {
              for (const row of result) {
                tally([row]);
                yield row;
              }
            } finally {
              stepsOf();
            }
          })();
        }
        const result = original(...parameters);
        stepsOf();
        if (method === "all" && Array.isArray(result)) tally(result);
        if (method === "get" && result !== undefined) tally([result]);
        return result;
      };
      Object.defineProperty(statement, method, { value: counting });
    }
    return statement;
  };
}

/**
 * The independent count of the probe case (docs/testing.md, "端點證明"): the same case on the same snapshot, read in a process
 * that has no probe, counted by its own statement wrappers and `total_changes()` alone (it imports nothing the probe is made
 * of; vmSteps and changes read the same SQLite counters as the probe, so what is checked is the aggregation of the probe's
 * wrappers, not SQLite). The caller sets each component of `COUNTED` against what the probe counted for the same case.
 */
async function endpointCalibrate() {
  if (role === "truth" || caseNames?.length !== 1 || buildRoot === undefined)
    throw new Error("--endpoint=calibrate needs --role=base|branch, --build and exactly one case in --cases.");
  const [entry] = selectCases(caseNames);
  /** @type {{ executions: number, rows: number, bytes: number, vmSteps?: number, changes?: number }} */
  const counted = { executions: 0, rows: 0, bytes: 0 };
  let armed = false;
  /** @type {Set<string>} */
  const walked = new Set();
  installCallCounter(counted, () => armed, walked);
  const { store, db } = await openStore();
  try {
    const input = entry.select(db);
    if (input === undefined) return { role, case: entry.name, skipped: true };
    shiftClock((entry.daysAfterNow ?? 0) * DAY_MS);
    const prepared = entry.prepare ? sealedProduct(entry) : input;
    const changes = () => db.prepare("SELECT total_changes() AS n").get().n;
    const before = changes();
    armed = true;
    await entry[role](store, prepared, { db, buildRoot, exhaustive: true });
    armed = false;
    counted.changes = changes() - before;
    return { role, case: entry.name, counted, walked: [...walked].sort() };
  } finally {
    store.close();
  }
}

/**
 * A case's `prepare`, in a process of its own on a copy of the build's snapshot: it makes the product the read is given and
 * leaves the copy as the read must find it. The caller seals both. Nothing here is measured.
 */
async function endpointPrepare() {
  if (role === "truth" || caseNames?.length !== 1 || buildRoot === undefined)
    throw new Error("--endpoint=prepare needs --role=base|branch, --build and exactly one case in --cases.");
  const [entry] = selectCases(caseNames);
  const { store, db } = await openStore();
  try {
    const input = entry.select(db);
    if (input === undefined) return { role, case: entry.name, skipped: true };
    shiftClock((entry.daysAfterNow ?? 0) * DAY_MS);
    return { role, case: entry.name, product: preparedInput(entry, store, input, db) };
  } finally {
    store.close();
  }
}

/** Opens the store once, which is the build's own upgrade of the file. */
async function endpointUpgrade() {
  if (role !== "branch" || buildRoot === undefined)
    throw new Error("--endpoint=upgrade needs --role=branch and --build.");
  const { WorkIntelligenceStore } = await buildModule(buildRoot, "index.js");
  const store = new WorkIntelligenceStore(databasePath);
  const totals = totalsOf(store.databaseHandle ?? store.db);
  store.close();
  return { role, totals };
}

/** @param {unknown} error */
function describeError(error) {
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: "Error", message: String(error) };
}

function integrityOf(db) {
  const integrity = db.prepare("PRAGMA integrity_check").all();
  const foreign = db.prepare("PRAGMA foreign_key_check").all();
  return {
    integrityOk: integrity.length === 1 && integrity[0].integrity_check === "ok" ? 1 : 0,
    foreignKeyViolations: foreign.length,
  };
}

async function main() {
  if (endpointStep !== undefined) {
    const result =
      endpointStep === "measure"
        ? await endpointMeasure()
        : endpointStep === "upgrade"
          ? await endpointUpgrade()
          : endpointStep === "prepare"
            ? await endpointPrepare()
            : endpointStep === "calibrate"
              ? await endpointCalibrate()
              : undefined;
    if (result === undefined) throw new Error("--endpoint is measure, upgrade, prepare or calibrate.");
    writeFileSync(outputPath, JSON.stringify(result));
    return;
  }
  let store;
  let db;
  if (role === "truth") {
    db = new DatabaseSync(databasePath, { readOnly: true });
  } else {
    if (timeMode) installReadProbe();
    if (buildRoot === undefined) throw new Error("--build is required for the base and branch roles.");
    ({ store, db } = await openStore());
  }
  if (timeMode) {
    if (role === "truth") throw new Error("--time runs the base and branch roles only.");
    const timing = await timeCases(store, db, role);
    const output = { role, timing, ...integrityOf(db), totals: totalsOf(db) };
    store.close();
    writeFileSync(outputPath, JSON.stringify(output));
    return;
  }
  const output = { role, cases: {} };
  for (const entry of selectCases(caseNames)) {
    const read = entry[role];
    // Only the truth role may lack one (a case without its own SQL answer is not asked there): a case that cannot be
    // asked of a build is an error, not a case that is left out, or the run would pass by comparing less.
    if (read === undefined) {
      if (role === "truth") continue;
      throw new Error(`The case "${entry.name}" has no ${role} function.`);
    }
    try {
      const input = entry.select(db);
      if (input === undefined) {
        output.cases[entry.name] = { ids: [], facts: { skipped: 1 } };
        continue;
      }
      const context = { db, buildRoot };
      shiftClock((entry.daysAfterNow ?? 0) * DAY_MS);
      const prepared = store ? preparedInput(entry, store, input, db) : input;
      // The body is what the store answered during the read (body.mjs). The recorder only keeps each answer; the columns are
      // made after the read has returned. A write case answers with new ids and the instants of its writes: it has no body.
      const recorder = wantsBody && store && !isWriteCase(entry.name) ? recordCalls(store) : undefined;
      const from = Date.now();
      const answer = await read(role === "truth" ? db : (recorder?.store ?? store), prepared, context);
      const to = Date.now();
      const projection = store ? settled(answer, store) : answer;
      output.cases[entry.name] = {
        ...sealed(projection),
        ...(recorder
          ? columnsOf({
              answers: recorder.answers(),
              salt,
              volatile: VOLATILE[entry.name],
              decoded: DECODED[entry.name],
              roots: bodyRoot ? [bodyRoot] : [],
              samples: wantsSamples,
              window: { from, to },
            })
          : {}),
      };
    } catch (error) {
      output.cases[entry.name] = {
        ids: [],
        facts: { threw: 1 },
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  shiftClock(0);
  output.totals = totalsOf(db);
  store?.close();
  if (role === "truth") db.close();
  writeFileSync(outputPath, JSON.stringify(output));
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
