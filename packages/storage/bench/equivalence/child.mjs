import { createHash } from "node:crypto";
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

async function main() {
  let store;
  let db;
  if (role === "truth") {
    db = new DatabaseSync(databasePath, { readOnly: true });
  } else {
    const { WorkIntelligenceStore } = await import(
      pathToFileURL(join(buildRoot, "packages", "storage", "dist", "index.js")).href
    );
    store = new WorkIntelligenceStore(databasePath);
    db = store.databaseHandle ?? store.db;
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
