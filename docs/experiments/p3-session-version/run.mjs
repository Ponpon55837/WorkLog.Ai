// Runs every model and every wrong version, four processes at a time, and writes model.out.
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { START } from "./copy.mjs";
import { WRONG } from "./wrong-versions.mjs";

const MODEL = fileURLToPath(new URL("model.mjs", import.meta.url));
const AT_ONCE = 4;
/** `[build, clocks, writes, depth, parts, what the answer has to be]` */
const MODELS = [
  ["version", "clean", "every", 2, 4, "none"],
  ["version", "clean", "kinds", 3, 16, "none"],
  ["version", "unstored", "every", 2, 3, "none"],
  ["version", "unstored", "title,void", 3, 4, "none"],
  ["advance", "clean", "every", 2, 4, "none"],
  ["advance", "behind", "every", 2, 2, "none"],
  ["advance", "behind", "title,void", 3, 4, "none"],
  ["version", "behind", "every", 2, 2, "some: the limit the second patch closes"],
  ["start", "clean", "title,link", 3, 4, "some: the fault this change is for"],
];

const run = (args) =>
  new Promise((resolve, reject) => {
    const child = fork(MODEL, args.map(String));
    let answer;
    child.on("message", (message) => (answer = message));
    child.on("exit", (code) => (answer ? resolve(answer) : reject(new Error(`${args.join(" ")} ended with ${code}`))));
  });

async function all(jobs) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (next < jobs.length) {
        const index = next++;
        results[index] = await run(jobs[index]);
      }
    }),
  );
  return results;
}

const lines = [`start ${START}`, ""];
const say = (line) => {
  lines.push(line);
  console.log(line);
};
// Each build is compiled once, before the parts that share it.
for (const build of ["version", "advance", "start"]) await run([build, "clean", "title", 0, "1/1"]);

const jobs = MODELS.flatMap(([build, mode, writes, depth, parts]) =>
  Array.from({ length: parts }, (_, index) => [build, mode, writes, depth, `${index + 1}/${parts}`]),
);
const wrong = Object.entries(WRONG).map(([name, { run: [mode, writes, depth] }]) => ["version", mode, writes, depth, "1/1", name]);
const results = await all([...jobs, ...wrong]);

let at = 0;
let failed = 0;
const reached = new Set();
for (const [build, mode, writes, depth, parts, wanted] of MODELS) {
  const mine = results.slice(at, (at += parts));
  const states = new Set(mine.flatMap(({ keys }) => keys));
  const sum = (name) => mine.reduce((total, part) => total + part[name], 0);
  const counterexamples = sum("counterexamples");
  if (wanted === "none") for (const key of states) reached.add(createHash("sha256").update(`${build} ${mode} ${key}`).digest("hex"));
  if ((wanted === "none") !== (counterexamples === 0)) failed += 1;
  say(
    `${build.padEnd(8)}${mode.padEnd(9)} writes ${writes}, depth ${depth}: ${states.size} states, ${sum("syncs")} histories sent both ways and again, ` +
      `${counterexamples} counterexamples (expected: ${wanted})`,
  );
  const first = mine.flatMap(({ found }) => found)[0];
  if (first) say(`    ${first.history} | ${first.problem}\n      expected ${first.expected.slice(0, 200)}\n      got      ${first.got.slice(0, 200)}`);
}
say("");
say(`states where no counterexample may be: ${reached.size}`);
say("");
for (const [index, [name]] of Object.entries(WRONG).entries()) {
  const { counterexamples, found, nodes } = results[at + index];
  if (!counterexamples) failed += 1;
  say(`${counterexamples ? "RED  " : "GREEN"} ${name}`);
  if (found[0]) say(`      after ${nodes} histories: ${found[0].history} | ${found[0].problem}`);
}
say("");
say(failed ? `${failed} answers are not the expected ones` : "every answer is the expected one");
writeFileSync(new URL("model.out", import.meta.url), `${lines.join("\n")}\n`);
process.exitCode = failed ? 1 : 0;
