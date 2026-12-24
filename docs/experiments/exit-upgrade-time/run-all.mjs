import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

/*
 * node docs/experiments/exit-upgrade-time/run-all.mjs [--fixture-dir=<dir>]
 *
 * Every check of this folder at tier S, one after another so that no timing disturbs another (about four minutes; each
 * script alone about one). Ends non-zero when a check fails or a planted mistake is not caught.
 */
const here = (file) => fileURLToPath(new URL(file, import.meta.url));
const given = process.argv.slice(2).find((argument) => argument.startsWith("--fixture-dir="))?.slice(14);
const fixtures = given ?? here("../../../node_modules/.cache/wi-upgrade-time");
const fixture = `${fixtures}/S/variant-T.sqlite`;
const runs = [
  ["ci-history.mjs"],
  ["growth.mjs"],
  ["compare-builds.mjs", "--tier=L"],
  ["run-stages.mjs", "--tier=S", "--runs=2", "--mistakes", `--fixtures=${fixtures}`],
  ["run-prototypes.mjs", `--fixture=${fixture}`],
  ["startup.mjs", `--fixture=${fixture}`],
];
let failed = 0;
for (const [file, ...options] of runs) {
  console.log(`\n=== ${file} ${options.join(" ")}`);
  const { status } = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", here(file), ...options], {
    stdio: "inherit",
  });
  if (status !== 0) failed += 1;
  console.log(`=== ${file}: ${status === 0 ? "passed" : `FAILED (${status})`}`);
}
// The one planted mistake that needs its own run: its exit code must be 1.
const late = spawnSync(process.execPath, [here("startup.mjs"), `--fixture=${fixture}`, "--mistake=late-clock"], {
  encoding: "utf8",
});
const caught = late.status === 1 && late.stdout.includes("the child says it started");
console.log(`mistake late-clock: ${caught ? "red" : "NOT CAUGHT"}`);
process.exitCode = failed === 0 && caught ? 0 : 1;
