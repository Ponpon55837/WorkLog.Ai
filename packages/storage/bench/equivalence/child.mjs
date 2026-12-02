import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import console from "node:console";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { CASES } from "./cases.mjs";

const args = process.argv.slice(2);
const option = (name) => args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const role = option("role");
const buildRoot = option("build");
const databasePath = option("db");
const outputPath = option("out");
const timeMode = args.includes("--time");
const caseNames = option("cases")?.split("|").filter(Boolean);
const salt = process.env.WI_EQ_SALT;

if (!["base", "branch", "truth"].includes(role ?? "")) throw new Error("--role must be base, branch or truth.");
if (!databasePath || !outputPath) throw new Error("--db and --out are required.");
if (!salt || !/^[0-9a-f]{64}$/.test(salt)) throw new Error("WI_EQ_SALT must be 32 random bytes as hex.");

function hashed(value) {
  return createHash("sha256").update(salt).update(value).digest("hex").slice(0, 16);
}

function validateProjection(projection) {
  if (!projection || !Array.isArray(projection.ids) || projection.ids.some((id) => typeof id !== "string"))
    throw new Error("A projection needs `ids` as an array of strings.");
  const facts = projection.facts ?? {};
  for (const value of Object.values(facts))
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error("Projection facts must be finite numbers.");
  if (projection.groups !== undefined) {
    if (
      projection.groups.length !== projection.ids.length ||
      projection.groups.some((group) => typeof group !== "string")
    )
      throw new Error("Projection groups must be one string per id.");
  }
  return { ids: projection.ids, facts, groups: projection.groups };
}

function sealed(projection) {
  const valid = validateProjection(projection);
  return {
    ids: valid.ids.map(hashed),
    facts: valid.facts,
    ...(valid.groups ? { groups: valid.groups.map(hashed) } : {}),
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

const WARM_UP_RUNS = 1;
const TIMED_RUNS = 15;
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

async function timeCases(store, db) {
  const timing = {};
  for (const entry of CASES) {
    if (caseNames && !caseNames.includes(entry.name)) continue;
    if (entry.timed === false) continue;
    try {
      const input = entry.select(db);
      if (input === undefined) continue;
      const context = { db, buildRoot };
      for (let run = 0; run < WARM_UP_RUNS; run += 1) await entry[role](store, input, context);
      const samples = [];
      for (let run = 0; run < TIMED_RUNS; run += 1) {
        const started = performance.now();
        await entry[role](store, input, context);
        samples.push(performance.now() - started);
      }
      probe.rows = 0;
      probe.bytes = 0;
      await entry[role](store, input, context);
      samples.sort((a, b) => a - b);
      timing[entry.name] = {
        p90us: Math.round(samples[Math.ceil(0.9 * samples.length) - 1] * 1000),
        rows: probe.rows,
        bytes: probe.bytes,
      };
    } catch {
      timing[entry.name] = { p90us: -1, rows: -1, bytes: -1 };
    }
  }
  return timing;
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
  let store;
  let db;
  if (role === "truth") {
    db = new DatabaseSync(databasePath, { readOnly: true });
  } else {
    if (timeMode) installReadProbe();
    const { WorkIntelligenceStore } = await import(
      pathToFileURL(join(buildRoot, "packages", "storage", "dist", "index.js")).href
    );
    store = new WorkIntelligenceStore(databasePath);
    db = store.databaseHandle ?? store.db;
  }
  if (timeMode) {
    if (role === "truth") throw new Error("--time runs the base and branch roles only.");
    const timing = await timeCases(store, db);
    const output = { role, timing, ...integrityOf(db), totals: totalsOf(db) };
    store.close();
    writeFileSync(outputPath, JSON.stringify(output));
    return;
  }
  const output = { role, cases: {} };
  for (const entry of CASES) {
    if (caseNames && !caseNames.includes(entry.name)) continue;
    if (role === "truth" && entry.truth === undefined) continue;
    try {
      const input = entry.select(db);
      if (input === undefined) {
        output.cases[entry.name] = { ids: [], facts: { skipped: 1 } };
        continue;
      }
      const context = { db, buildRoot };
      const projection = role === "truth" ? entry.truth(db, input, context) : await entry[role](store, input, context);
      output.cases[entry.name] = sealed(projection);
    } catch (error) {
      output.cases[entry.name] = {
        ids: [],
        facts: { threw: 1 },
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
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
