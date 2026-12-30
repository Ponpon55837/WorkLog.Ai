/*
 * Runs every wrong version from its seed until a history fails, at most 100 histories; each must fail. A history also
 * depends on the clock (backup file names carry the time), so a single seed does not always reproduce it.
 * `no-quick-check` is equivalent to the product (a file with the bytes of a copy that passed passes too), so it must
 * not fail.
 * The two that remove a backup before the commit must fail a share of the fault matrix (matrix.mjs) too.
 * After `pnpm build`: node tests/backup-identity/run-mutants.mjs   (needs python3; about two minutes on 4 cores)
 */
import console from "node:console";
import process from "node:process";
import { execFile, spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { rmSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const dist = here("../../packages/storage/dist");
// Beside `dist`, so that a mutated build resolves the same relative and package imports as the real one.
const out = here("../../packages/storage");
const clean = () => {
  for (const name of [...Object.keys(CAUGHT_FROM), "no-quick-check"])
    rmSync(`${out}/dist-${name}`, { recursive: true, force: true });
};
const CAUGHT_FROM = {
  "same-by-size": 9001,
  "same-by-schema-version": 9001,
  "same-by-newest": 9001,
  "prune-without-commit": 9001,
  "prune-before-write": 9001,
  "discard-on-failure": 9000,
  "withdraw-never": 9000,
  "withdraw-with-one-other": 9000,
  "withdraw-with-one-more": 9000,
  "withdraw-counts-damaged": 9000,
  "withdraw-counts-other-databases": 9000,
  "reused-taken-back": 9000,
  "reused-is-ranked": 9001,
  "reused-room-k": 9001,
  "prune-ignores-lineage": 9009,
  "never-reuse": 9001,
  "copy-left-beside-the-reused": 9001,
  "violations-by-count": 9004,
  "violations-must-be-none": 9001,
  "violations-not-checked": 9002,
  "violations-by-rowid": 9010,
  "violations-without-row-key": 9021,
};

const failures = async (version, first, count) => {
  const run = await promisify(execFile)(
    process.execPath,
    [here("histories.mjs"), `${out}/dist-${version}`, String(first), String(count), "--stop-at-first"],
    { encoding: "utf8", maxBuffer: 2 ** 26 },
  ).catch((error) => {
    // A run that found a failure exits 1 after its last line; one that crashed has no such line.
    if (error.code !== 1 || !/^\{"histories":.*\}\s*$/m.test(error.stdout)) throw error;
    return error;
  });
  const [, seed, rule] = /SEED (\d+) (\S+)/.exec(run.stdout) ?? [];
  return { failed: JSON.parse(run.stdout.trim().split("\n").at(-1)).failures > 0, seed, rule };
};

/** Whether a share of the fault matrix finds the version wrong; every other error of the run is thrown. */
const caughtByMatrix = (version) =>
  promisify(execFile)(process.execPath, [here("matrix.mjs"), `${out}/dist-${version}`, "0/499"], {
    encoding: "utf8",
  }).then(
    () => false,
    (error) => {
      if (/^BAD .*did not commit, and removed/m.test(error.stdout)) return true;
      throw error;
    },
  );

let wrong = 0;
const report = (version, seed, ok, what) => {
  if (!ok) wrong += 1;
  console.log(`${ok ? "ok   " : "WRONG"} ${version} seed ${seed}: ${what}`);
};

clean();
try {
  const made = spawnSync("python3", [here("mutants.py"), dist, out], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(made.stderr);
  const checks = Object.entries(CAUGHT_FROM).map(([version, first]) => async () => {
    const { failed, seed, rule } = await failures(version, first, 100);
    report(version, first, failed, failed ? `caught at ${seed} (${rule})` : "not caught");
  });
  checks.unshift(async () => {
    const { failed } = await failures("no-quick-check", 9000, 20);
    report("no-quick-check", "9000..9019", !failed, "equivalent, passes");
  });
  for (const version of ["prune-without-commit", "prune-before-write"])
    checks.push(async () => {
      const caught = await caughtByMatrix(version);
      report(version, "matrix 0/499", caught, caught ? "caught" : "not caught");
    });
  const work = async () => {
    for (let check = checks.shift(); check; check = checks.shift()) await check();
  };
  await Promise.all(Array.from({ length: availableParallelism() }, work));
} finally {
  clean();
}
console.log(`${wrong} unexpected`);
process.exitCode = wrong === 0 ? 0 : 1;
