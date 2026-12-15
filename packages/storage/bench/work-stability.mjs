// The precondition of every `result` the work baseline records: the same commit measured twice says the same thing.
// Runs `read-paths.bench.mjs --work` in two processes (the second under another temporary directory, so a path that
// leaked into a result shows) and compares what each emitted: the `(fixture)` hash, and for every case `result` and
// every measure, exactly. Any difference is an unstable case; the cause is fixed in the bench or the product, never
// masked in the comparison. `pnpm run test:work:stable`; docs/testing.md, "讀取工作量".
import console from "node:console";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const bench = fileURLToPath(new URL("read-paths.bench.mjs", import.meta.url));
const sessions = process.argv[2] ?? "5000";
const scratch = mkdtempSync(join(tmpdir(), "wi-stab-"));

function emit(name, env) {
  const file = join(scratch, `${name}.json`);
  const run = spawnSync(process.execPath, [bench, sessions, "--work", `--emit=${file}`], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (run.status !== 0) throw new Error(`The work bench failed (${name}, exit ${run.status}).`);
  return JSON.parse(readFileSync(file, "utf8"));
}

try {
  const elsewhere = mkdtempSync(join(scratch, "tmp-"));
  const first = emit("first", {});
  const second = emit("second", { TMPDIR: elsewhere, TEMP: elsewhere, TMP: elsewhere });
  const differences = [];
  if (first.fixture !== second.fixture) differences.push(`(fixture) ${first.fixture} against ${second.fixture}`);
  for (const name of new Set([...Object.keys(first.cases), ...Object.keys(second.cases)])) {
    const one = first.cases[name];
    const two = second.cases[name];
    if (!one || !two) differences.push(`${name}: measured in only one run`);
    else
      for (const measure of new Set([...Object.keys(one), ...Object.keys(two)]))
        if (one[measure] !== two[measure])
          differences.push(`${name}: ${measure} ${one[measure]} against ${two[measure]}`);
  }
  for (const line of differences) console.error(`UNSTABLE ${line}`);
  const count = Object.keys(first.cases).length;
  if (differences.length > 0) {
    console.error(`${differences.length} differences between two runs of ${count} cases.`);
    process.exitCode = 1;
  } else
    console.log(`Stable: ${count} cases and (fixture) ${first.fixture} are the same in two runs, results included.`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
