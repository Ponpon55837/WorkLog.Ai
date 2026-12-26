/*
 * Runs every wrong version from its seed until a history fails, at most 100 histories; each must fail. A history also
 * depends on the clock (backup file names carry the time), so a single seed does not always reproduce it.
 * `no-quick-check` alone is equivalent to the product (the page hash covers it) and `nameless-must-pass` is a variant
 * that has to pass: both must not fail.
 * After `pnpm build`: node tests/backup-identity/run-mutants.mjs   (needs python3; about 2 minutes on 4 cores)
 */
import console from "node:console";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const dist = here("../../packages/storage/dist");
// Beside `dist`, so that a mutated build resolves the same relative and package imports as the real one.
const out = here("../../packages/storage");
const clean = () => {
  for (const name of [...Object.keys(CAUGHT_FROM), "no-quick-check", "nameless-must-pass"])
    rmSync(`${out}/dist-${name}`, { recursive: true, force: true });
};
const CAUGHT_FROM = {
  "no-hash-compare": 9001,
  "no-page-hash": 1037,
  "no-quick-check-no-page-hash": 1037,
  "prune-without-commit": 9001,
  "prune-before-write": 9001,
  "discard-on-failure": 9000,
  "reused-is-ranked": 9001,
  "reused-room-k": 9001,
  "prune-ignores-lineage": 9009,
  "identity-by-size": 9001,
  "identity-of-main-file": 1018,
  "nameless-always-publishes": 9001,
  "never-reuse": 9001,
  "violations-by-count": 9004,
  "violations-must-be-none": 9001,
  "violations-not-checked": 9002,
  "violations-by-rowid": 9010,
  "violations-without-row-key": 9021,
};

const failures = (version, first, count) => {
  const run = spawnSync(
    process.execPath,
    [here("histories.mjs"), `${out}/dist-${version}`, String(first), String(count), "--stop-at-first"],
    { encoding: "utf8", maxBuffer: 2 ** 26 },
  );
  if (run.status !== 0) throw new Error(`${version}: ${run.stderr}`);
  const [, seed, rule] = /SEED (\d+) (\S+)/.exec(run.stdout) ?? [];
  return { failed: JSON.parse(run.stdout.trim().split("\n").at(-1)).failures > 0, seed, rule };
};

let wrong = 0;
const report = (version, seed, ok, what) => {
  if (!ok) wrong += 1;
  console.log(`${ok ? "ok   " : "WRONG"} ${version} seed ${seed}: ${what}`);
};

clean();
try {
  const made = spawnSync("python3", [here("mutants.py"), dist, out], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(made.stderr);
  for (const [version, first] of Object.entries(CAUGHT_FROM)) {
    const { failed, seed, rule } = failures(version, first, 100);
    report(version, first, failed, failed ? `caught at ${seed} (${rule})` : "not caught");
  }
  report("no-quick-check", 1037, !failures("no-quick-check", 1037, 1).failed, "equivalent, passes");
  report("nameless-must-pass", "9000..9059", !failures("nameless-must-pass", 9000, 60).failed, "variant, passes");
} finally {
  clean();
}
console.log(`${wrong} unexpected`);
process.exitCode = wrong === 0 ? 0 : 1;
