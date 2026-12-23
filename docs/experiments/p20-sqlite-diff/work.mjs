import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WORK } from "./contract.mjs";
import { World } from "./harness.mjs";
import { createDriver } from "./reference-driver.mjs";

// node work.mjs     W_batch of one slice as counts, never time; exit 1 when a bound does not hold
//   1. slice size fixed, 1,000 -> 20,000 other owners: every count of a slice is the same
//   2. voided sources in front of the valid one: each one read uses up a unit, so a slice costs the same
//   3. large JSON: a slice stops at its byte limit, passing it by at most one source
// Each bound also has a wrong version that must break it.
const UNITS = 7;
const PATHS = 3;
const SIZES = [1_000, 20_000];
const VM_STEPS_SLACK = 1.05; // B-tree depth and page layout may differ a little between the sizes

/**
 * Replays one slice's statements on a copy of the database and counts progress handler calls, one per VM step, as in
 * packages/storage/bench/vmsteps: node:sqlite of Node 24.24.0 has no statement counters. Standard library only.
 */
const REPLAY = `
import json, sqlite3, sys
manifest = json.load(open(sys.argv[1], encoding="utf-8"))
connection = sqlite3.connect(manifest["database"], isolation_level=None)
steps = [0]
def tick():
    steps[0] += 1
    return 0
connection.execute("BEGIN IMMEDIATE")
connection.set_progress_handler(tick, 1)
for sql, values in manifest["statements"]:
    connection.execute(sql, values).fetchall()
connection.set_progress_handler(None, 1)
connection.execute("ROLLBACK")
print(json.dumps({"sqlite": sqlite3.sqlite_version, "vmSteps": steps[0]}))
`;

const id = (index) => `s${String(index).padStart(6, "0")}`;
const source = (index, { voided = false, value = 1, paths = PATHS, group = "g" } = {}) => ({
  source: id(index),
  group,
  voided,
  items: Array.from({ length: paths }, (_, at) => ({ path: `dir/file-${at}`, value })),
});
const sources = (count, options) => Array.from({ length: count }, (_, index) => source(index, options));

/** One slice's counts, with the VM steps of the same statements replayed on a copy taken just before it. */
function measure(world, driver, limits) {
  const copy = path.join(world.dir, `copy-${fs.readdirSync(world.dir).length}.db`);
  const reader = new DatabaseSync(world.dbPath);
  reader.prepare("VACUUM INTO ?").run(copy);
  reader.close();
  const statements = [];
  const session = driver.open({
    ...world.limits,
    ...limits,
    dbPath: world.dbPath,
    onStatement: (sql, values) => statements.push([sql, values]),
  });
  const { work, outcome } = session.step();
  session.close();
  if (outcome !== "committed") throw new Error(`the measured slice was ${outcome}`);
  const manifest = `${copy}.json`;
  fs.writeFileSync(manifest, JSON.stringify({ database: copy, statements }));
  const { status, stdout, stderr, error } = spawnSync("python3", ["-c", REPLAY, manifest], { encoding: "utf8", timeout: 20_000 });
  if (error?.code === "ENOENT") return { ...work, vmSteps: "not counted" };
  if (status !== 0) throw new Error(`replay failed: ${error?.message ?? stderr}`);
  const { sqlite, vmSteps } = JSON.parse(stdout);
  replayedWith = sqlite;
  return { ...work, vmSteps };
}

/** A settled database, then `prepare`, then one measured slice. */
function sliceOf(fault, facts, prepare, limits = {}) {
  const driver = createDriver({ fault });
  const world = new World(driver, { units: UNITS });
  try {
    const bulk = world.open({ units: 100_000 });
    world.write({ group: "g", label: "X" }, { group: "h", label: "X" }, ...facts);
    while (bulk.step().outcome === "committed");
    prepare(world);
    return measure(world, driver, limits);
  } finally {
    world.close();
  }
}

const JOBS = {
  queue: (world) => world.write(...sources(UNITS, { value: 2 })),
  rebuild: (world) => {
    world.worker.startRebuild();
    world.worker.step();
  },
  walk: (world) => {
    world.write({ group: "g", label: "Y" });
    world.worker.step();
  },
};

let replayedWith = "none";
let broken = 0;
const print = (label, work) =>
  console.log(`  ${label.padEnd(30)} ${[...WORK, "vmSteps"].map((name) => `${name} ${work[name]}`).join("  ")}`);
function check(holds, text) {
  if (!holds) broken += 1;
  console.log(`  ${holds ? "ok   " : "WRONG"} ${text}`);
}
const sameCounts = (left, right) => WORK.every((name) => left[name] === right[name]);
const sameSteps = (small, large) => small.vmSteps === "not counted" || large.vmSteps <= small.vmSteps * VM_STEPS_SLACK;

console.log(`1. ${UNITS} units per slice, ${PATHS} paths per source, others ${SIZES.join(" -> ")}`);
for (const [job, prepare] of Object.entries(JOBS)) {
  const [small, large] = SIZES.map((size) => sliceOf(undefined, sources(size), prepare));
  print(`${job}, ${SIZES[0]}`, small);
  print(`${job}, ${SIZES[1]}`, large);
  check(sameCounts(small, large) && sameSteps(small, large), `${job}: a slice does not grow with the other owners`);
}
const [scanSmall, scanLarge] = SIZES.map((size) => sliceOf("group-scan", sources(size), JOBS.walk));
print(`group-scan, ${SIZES[0]}`, scanSmall);
print(`group-scan, ${SIZES[1]}`, scanLarge);
check(
  sameCounts(scanSmall, scanLarge) && (scanLarge.vmSteps === "not counted" || !sameSteps(scanSmall, scanLarge)),
  "wrong version group-scan: same rows returned, but the VM steps grow",
);

console.log("2. voided sources before one valid source, group walk");
const voidedThenValid = (count) => [...sources(count, { voided: true }), source(count)];
const VOIDED = [50, 5_000];
const [few, many] = VOIDED.map((count) => sliceOf(undefined, voidedThenValid(count), JOBS.walk));
print(`${VOIDED[0]} voided`, few);
print(`${VOIDED[1]} voided`, many);
check(sameCounts(few, many) && sameSteps(few, many), "a slice does not grow with the voided sources it has to pass");
const [freeFew, freeMany] = VOIDED.map((count) =>
  sliceOf("invalid-is-free", voidedThenValid(count), (world) => world.write({ group: "g", label: "Y" })),
);
print(`invalid-is-free, ${VOIDED[0]}`, freeFew);
print(`invalid-is-free, ${VOIDED[1]}`, freeMany);
check(freeMany.keysRead > 50 * freeFew.keysRead, "wrong version invalid-is-free: the keys read grow with them");

console.log("3. sources of 100 paths each, byte limit 10,000");
const maxBytes = 10_000;
const large = sliceOf(undefined, sources(20, { paths: 100 }), JOBS.walk, { maxBytes });
print("walk", large);
check(large.jsonBytes >= maxBytes && large.jsonBytes < 2 * maxBytes, "JSON bytes of a slice < limit + one source");

const { version } = new DatabaseSync(":memory:").prepare("SELECT sqlite_version() AS version").get();
console.log(`counts: SQLite ${version} in Node ${process.version}; VM steps: SQLite ${replayedWith} in Python`);
process.exitCode = broken > 0 ? 1 : 0;
