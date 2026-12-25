// node --expose-gc docs/experiments/w2-restore-preview/cost.mjs                 the counted work, at 1,000 and 20,000 Sessions
// node --expose-gc docs/experiments/w2-restore-preview/cost.mjs --database=FILE time and memory on a large file, one part
//                                                                         per process (`--part=`, else all in turn)
// Counted by the product's own read probe (executions, rows, bytes, VM steps); needs Node 26.8 or later.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setImmediate } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspectDatabaseBackup, PRODUCT_ROOT, storage } from "./product.mjs";
import { option } from "./options.mjs";
import { compareStates, sourceKey, STATE_SQL } from "./model.mjs";
import { raw, World } from "./world.mjs";

const load = (path) => import(pathToFileURL(join(PRODUCT_ROOT, path)).href);
const { withProcessReadProbe } = await load("packages/storage/dist/query/read-probe.js");
const { copier, templateRow } = await load("packages/storage/bench/lib/synthetic-scale.mjs");

/** The same by joins on the primary key, as `ATTACH` would allow; `other` is then opened past the connection factory. */
const STATE = (of) => STATE_SQL.slice(STATE_SQL.indexOf("COALESCE"), STATE_SQL.indexOf(" AS verification")).replaceAll("verification_json", `${of}.verification_json`);
const JOINS = [
  `SELECT sum(b.id IS NULL) AS onlyCurrent, sum(b.id IS NOT NULL AND (${STATE("c")} <> ${STATE("b")}
    OR (c.voided_at IS NULL) <> (b.voided_at IS NULL))) AS stateChanged
    FROM main.sessions c LEFT JOIN other.sessions b ON b.id = c.id`,
  "SELECT count(*) AS onlyBackup FROM other.sessions b WHERE NOT EXISTS (SELECT 1 FROM main.sessions c WHERE c.id = b.id)",
];

function both(current, source, run) {
  const readers = [current, source].map((path) => storage.openDatabaseConnection(path, { readOnly: true }));
  try {
    return run(...readers);
  } finally {
    for (const reader of readers) reader.close();
  }
}

async function counted(name, run) {
  const { value, totals } = await withProcessReadProbe(run);
  const { executions, rows, aggregatedRows, bytes, vmSteps } = totals;
  console.log(`  ${name}: ${executions} executions, ${rows} rows, ${aggregatedRows} counted, ${bytes} bytes, ${vmSteps} VM steps`);
  return value;
}

/** `size` Sessions on each side: 1 in 100 only here, 1 in 100 only there, 1 in 50 in another state. */
async function small(size) {
  const world = new World().seed();
  const first = world.add();
  world.stop();
  raw(world.path, (db) => {
    const add = copier(db, "sessions", templateRow(db, "SELECT * FROM sessions WHERE id = ?", first));
    db.exec("BEGIN");
    for (let i = 1; i < size; i += 1) add({ id: `s-${String(i).padStart(6, "0")}`, idempotency_key: `k-${i}` });
    db.exec("COMMIT");
  });
  const source = world.backup("chosen");
  raw(world.path, (db) =>
    db.exec(`PRAGMA foreign_keys = OFF; UPDATE sessions SET id = 'n' || id WHERE rowid % 100 = 3;
      UPDATE sessions SET voided_at = '2026-02-01T00:00:00.000Z' WHERE rowid % 50 = 2`),
  );
  const files = [world.path, source].map((path) => statSync(path).size);
  console.log(`${size} Sessions a side, files of ${files.join(" and ")} bytes`);
  const shown = await counted("the preview's comparison", () => both(world.path, source, (a, b) => compareStates(a, b)));
  const joined = await counted("the same by joins (ATTACH)", () =>
    both(world.path, source, (reader) => {
      reader.prepare("ATTACH ? AS other").run(source);
      return Object.assign({}, ...JOINS.map((sql) => reader.prepare(sql).get()));
    }),
  );
  await counted("existing: a backup's counts, no check", () => inspectDatabaseBackup(source, { integrity: false }));
  await counted("existing: a backup's counts and quick_check", () => inspectDatabaseBackup(source));
  await counted("existing: a backup's counts and integrity_check", () => inspectDatabaseBackup(source, { full: true }));
  console.log(`  answer ${JSON.stringify(shown)}, by joins ${JSON.stringify(joined)}`);
}

const PARTS = {
  "hash of the backup": (_current, source) => sourceKey(source),
  "comparison, two readers": (current, source) => both(current, source, (a, b) => compareStates(a, b)),
  "existing: quick_check of the backup": (_current, source) => inspectDatabaseBackup(source).sessions,
  "existing: integrity_check of the backup": (_current, source) => inspectDatabaseBackup(source, { full: true }).sessions,
};

const file = option("database");
const part = option("part");
if (!file) {
  for (const size of [1_000, 20_000]) await small(size);
} else if (part) {
  globalThis.gc();
  await new Promise((done) => setImmediate(done));
  const [rss, heap] = [process.resourceUsage().maxRSS, process.memoryUsage().heapUsed];
  const times = [];
  let answer;
  for (let i = 0; i < 3; i += 1) {
    const from = performance.now();
    answer = PARTS[part](option("current"), file);
    times.push(Math.round(performance.now() - from));
  }
  const grown = Math.round((process.resourceUsage().maxRSS - rss) / 1024);
  const left = Math.round((process.memoryUsage().heapUsed - heap) / 1048576);
  console.log(`  ${part}: ${times.join(", ")} ms; peak memory +${grown} MB; heap after +${left} MB (uncollected)`, JSON.stringify(answer).slice(0, 80));
} else {
  const current = `${file}.current`;
  if (existsSync(current)) throw new Error(`${current} is in the way`);
  try {
    cpSync(file, current);
    raw(current, (db) =>
      db.exec("UPDATE sessions SET voided_at = '2026-02-01T00:00:00.000Z' WHERE rowid % 50 = 2 AND voided_at IS NULL"),
    );
    console.log(`${file.split("/").at(-1)}: ${statSync(file).size} bytes`);
    for (const name of Object.keys(PARTS)) {
      const args = ["--no-warnings", "--expose-gc", fileURLToPath(import.meta.url), `--database=${file}`, `--current=${current}`];
      const run = spawnSync(process.execPath, [...args, `--part=${name}`], { encoding: "utf8" });
      process.stdout.write(run.stdout + run.stderr);
    }
  } finally {
    for (const suffix of ["", "-wal", "-shm", ".name-lock"]) rmSync(`${current}${suffix}`, { force: true });
  }
}
