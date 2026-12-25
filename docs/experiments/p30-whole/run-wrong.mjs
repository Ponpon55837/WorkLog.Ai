// node run-wrong.mjs [part of three=all]: every formula broken once; each must turn its check red.
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";

const here = (file) => fileURLToPath(new URL(file, import.meta.url));
const HISTORY = [
  "reversed counts",
  "voided counts",
  "no conflict rule",
  "a tie is a doubt",
  "a second id is skipped",
  "both stay live",
  "the fingerprint leaves the set out",
  "the items of a voided Session stay open",
  "the gate is ignored",
  "voided Sessions counted",
  "the longest is halved",
];
const PAIRS = [
  "a conflict is never settled",
  "the time is not joined",
  "the file's state wins",
  "a person's time is the clock",
  "silent third report",
  "fingerprint reads the empty column",
];
const COST = ["a page keeps its first source"];
const [part] = process.argv.slice(2);
const chosen = [...HISTORY, ...PAIRS, ...COST].filter((_, n) => part === undefined || n % 3 === Number(part));
let green = 0;
for (const name of chosen) {
  const steps = name === "a second id is skipped" ? ["4800", "2001"] : ["960", "1"];
  const args = PAIRS.includes(name) ? [here("run-pairs.mjs"), name] : COST.includes(name) ? [here("run-cost.mjs"), "1000", name] : [here("run-history.mjs"), ...steps, name];
  const { stdout, stderr, status } = spawnSync(process.execPath, ["--no-warnings", ...args], { encoding: "utf8", timeout: 60_000 });
  const last = COST.includes(name) ? (stderr.match(/Error: (RED: .*)/)?.[1] ?? "no RED") : stdout.trim().split("\n").at(-1);
  if (status === 0) green += 1;
  console.log(`${name}: ${last}`);
}
if (green) process.exitCode = 1;
