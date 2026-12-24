// node run-measure.mjs [--sessions=3000] [--runs=3] [--file=<database>] [--folder=<path>]: question C, the work of the
// migrations stepwise and squashed: virtual-machine steps, rows written, bytes of the WAL. The time comes last, apart
// from the work and from runs without the step counter. "Migrations" is from the first statement that changes the file
// to COMMIT, so without the backup, which is the same in both.
import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, statSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { buildHard } from "./hard.mjs";
import { squashOf, STEPWISE } from "./product.mjs";
import { args, copyDatabase, folder, option, withDatabase } from "./report.mjs";
import { upgrade } from "./upgrade.mjs";

const RUNS = Number(option("runs", 3));
const place = folder();
const named = args.filter((argument) => argument.startsWith("--file=")).map((argument) => argument.slice(7));
const files = named.length > 0 ? named : [["small", 60], ["larger", Number(option("sessions", 3000))]].map(([name, sessions]) => {
  buildHard(join(place, name), 11, { sessions });
  return join(place, name);
});

const library = join(place, "steps.so");
const built = spawnSync("cc", ["-shared", "-fPIC", "-O2", "-o", library, fileURLToPath(new URL("./steps.c", import.meta.url))], { encoding: "utf8" });
const counts = built.status === 0;
if (!counts) console.log(`steps not measured: no C compiler with sqlite3ext.h (${built.error?.message ?? built.stderr.split("\n")[0]})`);

async function measured(variant, from, counting) {
  const path = copyDatabase(from, join(place, "measured"));
  const result = { migrations: 0 };
  await upgrade(variant, path, {
    options: { allowExtension: counting },
    prepare(db) {
      if (counting) db.loadExtension(library);
      const original = db.exec.bind(db);
      const asked = counting ? db.prepare("SELECT vm_steps() AS steps, total_changes() AS changes") : undefined;
      let started, first;
      db.exec = (sql) => {
        if (!started && sql.includes("CREATE TABLE IF NOT EXISTS projects")) {
          first = asked?.get();
          started = performance.now();
        }
        const answer = original(sql);
        if (started && /^\s*COMMIT/.test(sql) && !result.migrations) {
          result.migrations = performance.now() - started;
          if (asked) {
            const last = asked.get();
            result.steps = last.steps - first.steps;
            result.changes = last.changes - first.changes;
          }
          result.wal = existsSync(`${path}-wal`) ? statSync(`${path}-wal`).size : 0;
        }
        return answer;
      };
    },
  }).then(({ milliseconds }) => (result.whole = milliseconds));
  if (!result.migrations) throw new Error("the migrations were not seen: the product's statements changed");
  return result;
}

const middle = (list) => list.sort((left, right) => left - right)[Math.floor(list.length / 2)];
const share = (one, two) => `${((two / one) * 100).toFixed(1)}%`;
await measured(STEPWISE, files[0], false); // the modules are loaded and compiled once before anything is timed
await measured(squashOf(), files[0], false);
const times = [];
for (const file of files) {
  const rows = withDatabase(copyDatabase(file, join(place, "counted")), (db) => db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n);
  console.log(`${file.split("/").at(-1)}: ${rows} Sessions, ${statSync(file).size} bytes`);
  const [one, two] = [await measured(STEPWISE, file, counts), await measured(squashOf(), file, counts)];
  for (const [label, key] of [["VM steps", "steps"], ["rows written", "changes"], ["WAL bytes", "wal"]])
    if (one[key] !== undefined) console.log(`  ${label.padEnd(13)} stepwise ${one[key]}, squash ${two[key]} (${share(one[key], two[key])})`);
  const runs = { [STEPWISE]: [], squash: [] };
  for (let run = 0; run < RUNS; run += 1) {
    runs[STEPWISE].push(await measured(STEPWISE, file, false));
    runs.squash.push(await measured(squashOf(), file, false));
  }
  for (const [label, key] of [["migrations", "migrations"], ["whole upgrade", "whole"]]) {
    const [slow, fast] = Object.values(runs).map((list) => middle(list.map((run) => run[key])));
    times.push(`${file.split("/").at(-1)}, ${label}: stepwise ${slow.toFixed(0)} ms, squash ${fast.toFixed(0)} ms (${share(slow, fast)})`);
  }
}
console.log(`time, middle of ${RUNS} runs; ${cpus().length} x ${cpus()[0].model}, Linux ${release()}, Node ${process.version}, SQLite ${process.versions.sqlite}`);
for (const line of times) console.log(`  ${line}`);
