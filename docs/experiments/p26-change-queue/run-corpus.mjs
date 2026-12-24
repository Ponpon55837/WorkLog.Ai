// Evidence 2 and 4: around every write of the existing experiment sequences,
//   - every document the write newly marks in `search_dirty` has a queue row (session or knowledge, id);
//   - every part of the four rebuilt projections that changed is covered by a queue row (rebuild.mjs).
// Corpora: the p20-record-refs cases and sequences, the p20-adjacency sequences and the p26-file-history sequences,
// each written through its own product driver. `WITHOUT=<table,…>` runs it without those tables' entries.
import console from "node:console";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { ProductDriver as LinkDriver } from "../p20-adjacency/product-driver.mjs";
import { applyStep, sequence as linkSequence } from "../p20-adjacency/run.mjs";
import { CASES } from "../p20-record-refs/cases.mjs";
import { generate as generateRefs } from "../p20-record-refs/sequences.mjs";
import { World } from "../p20-record-refs/world.mjs";
import { ProductDriver as FileDriver } from "../p26-file-history/product-driver.mjs";
import { generate as generateFiles } from "../p26-file-history/sequences.mjs";
import { counterOf, queuedSince, rebuild, uncovered, withoutEntries } from "./rebuild.mjs";

const without = (process.env.WITHOUT ?? "").split(",").filter(Boolean);
const tally = { writes: 0, marked: 0, changedParts: 0 };
const problems = new Map();
const report = (kind, detail) => problems.set(kind, [...(problems.get(kind) ?? []), detail]);
const watched = new WeakSet();

function watch(db) {
  if (watched.has(db)) return;
  watched.add(db);
  withoutEntries(db, without);
  db.exec(`CREATE TEMP TABLE marked (doc_type TEXT, doc_id TEXT);
    CREATE TEMP TRIGGER marked_insert AFTER INSERT ON main.search_dirty
    BEGIN INSERT INTO marked VALUES (NEW.doc_type, NEW.doc_id); END;`);
}

function observed(db, label, write) {
  watch(db);
  db.exec("DELETE FROM search_dirty; DELETE FROM marked;");
  const before = rebuild(db);
  const counter = counterOf(db);
  write();
  tally.writes += 1;
  const queued = queuedSince(db, counter);
  for (const row of db.prepare("SELECT DISTINCT doc_type, doc_id FROM marked").all()) {
    tally.marked += 1;
    if (!queued.has(`${row.doc_type}\u0000${row.doc_id}`))
      report("search mark without a queue row", `${label}: ${row.doc_type}`);
  }
  const { changed, missing } = uncovered(before, rebuild(db), queued);
  tally.changedParts += changed.length;
  for (const key of missing) report(`uncovered ${key.split("\u0000")[0]}`, label);
}

function recordRefs() {
  const sequences = [
    ...CASES.map(({ name, steps }) => [name, steps]),
    ...Array.from({ length: 24 }, (_, index) => [
      `refs seed ${index + 1}`,
      generateRefs({ seed: index + 1, steps: 120 })
        .filter((entry) => entry.do === "write")
        .map((entry) => entry.fact),
    ]),
  ];
  for (const [name, steps] of sequences) {
    const world = new World();
    for (const step of steps) observed(world.db, `${name} ${step.op}`, () => world.apply(step));
    world.close();
  }
}

function links() {
  for (let seed = 1; seed <= 12; seed += 1) {
    const directory = mkdtempSync(join(tmpdir(), "p26-queue-links-"));
    const driver = new LinkDriver(directory);
    const { start, steps } = linkSequence(seed, { sessions: 16, count: 60 });
    for (const step of [...start, ...steps])
      observed(driver.db, `links seed ${seed} ${step.type}`, () => applyStep(driver, step));
    driver.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** The file history driver keeps its store private: the store is taken from its first write. */
function files() {
  const addProject = WorkIntelligenceStore.prototype.addProject;
  for (let seed = 1; seed <= 12; seed += 1) {
    const stores = [];
    WorkIntelligenceStore.prototype.addProject = function (...input) {
      stores.push(this);
      return addProject.apply(this, input);
    };
    const driver = new FileDriver();
    const steps = generateFiles({ seed, steps: 60, bulk: 8 }).filter((step) => step.op && !step.read);
    // The first project write creates the tables' rows; the later ones are observed.
    let applied = 0;
    for (const step of steps) {
      const write = () => {
        try {
          driver.apply(step);
          applied += 1;
        } catch (error) {
          if (!/Unknown step/.test(error.message)) throw error;
        }
      };
      if (stores[0]) observed(stores[0].db, `files seed ${seed} ${step.op}`, write);
      else write();
    }
    if (applied === 0) report("no file history write ran", `seed ${seed}`);
    driver.close();
  }
  WorkIntelligenceStore.prototype.addProject = addProject;
}

recordRefs();
links();
files();
console.log(`writes observed: ${tally.writes}, documents marked: ${tally.marked}, parts changed: ${tally.changedParts}`);
for (const [kind, details] of problems) console.log(`FAIL ${kind}: ${details.length}, e.g. ${details[0]}`);
console.log(problems.size === 0 ? "uncovered: 0" : "uncovered: see above");
process.exitCode = problems.size === 0 ? 0 : 1;
