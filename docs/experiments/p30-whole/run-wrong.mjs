// node run-wrong.mjs [part of four=all]: every formula broken once; each must turn its check red. A check that ran out of
// time says nothing, so only an answer that names a difference, or a write the product refused, counts.
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const here = (file) => fileURLToPath(new URL(file, import.meta.url));
const HISTORY = [
  "reversed counts",
  "voided counts",
  "a tie is a doubt",
  "both stay live",
  "the fingerprint leaves the set out",
  "the items of a voided Session stay open",
  "the gate is ignored",
  "voided Sessions counted",
  "the longest is halved",
  "times in the fingerprint",
  "the last time decides",
  "a report keeps its own time",
  "a Session's version is any write",
  "a voided report is live to other readers",
  "only a report withdraws a mark",
  "the tail reads the empty column",
];
const PAIRS = [
  "no conflict rule",
  "a copy's seen set is compared",
  "a deleted Session comes back in a seen set",
  "a conflict is never settled",
  "the time is not joined",
  "the file's state wins",
  "two confirmations share a time",
  "a seen set is not joined",
  "a second id is skipped",
  "the revision is the counter alone",
  "a Session's other time is compared",
  "silent third report",
  "fingerprint reads the empty column",
];
const COST = ["a page keeps its first source"];
const [part] = process.argv.slice(2);
const chosen = [...HISTORY, ...PAIRS, ...COST].filter((_, n) => part === undefined || n % 4 === Number(part));
let missed = 0;
for (const name of chosen) {
  const steps = ["960", "1"];
  const args = PAIRS.includes(name) ? [here("run-pairs.mjs"), name] : COST.includes(name) ? [here("run-cost.mjs"), "1000", name] : [here("run-history.mjs"), ...steps, name];
  const { stdout, stderr, status, signal } = spawnSync(process.execPath, ["--no-warnings", ...args], { encoding: "utf8", timeout: 60_000 });
  const refused = stderr.match(/Error: (?!shard)(.{1,160})/)?.[1];
  const last = COST.includes(name) ? refused : (stdout.trim().split("\n").at(-1) || (refused && `RED: threw ${refused}`));
  const red = status !== 0 && signal === null && last?.startsWith("RED");
  if (!red) missed += 1;
  console.log(`${red ? "" : "NOT RED "}${name}: ${last ?? (signal ? "ran out of time" : "no answer")}`);
}
if (missed) process.exitCode = 1;
