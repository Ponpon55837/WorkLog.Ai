// `node run.mjs <finalizeTree> <finalizeWorlds> <otherTree> <otherWorlds> <raw> <results.jsonl>`. The finalize worlds
// are what comprehension-rw/seed.mjs wrote with worlds.mjs, the other ones what comprehension-p3/seed3.ts wrote, each
// with its own tree. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { GRADERS } from "./grade.mjs";
import { TASKS } from "./tasks.mjs";

const [tree, worlds, otherTree, otherWorlds, raw, results] = process.argv.slice(2).map((path) => resolve(path));
/** Trials of the smallest, the middle and the strongest model. */
const REPEATS = {
  b1: [10, 5, 5],
  b2: [10, 5, 5],
  b3: [10, 5, 5],
  c: [5, 5, 5],
  d: [10, 3, 3],
  p1: [10, 5, 5],
  p2: [10, 5, 5],
  // One more for haiku: its second run sent an empty submission first, which the proxy then took for the first one,
  // so that run never met the refusal.
  v1: [11, 5, 5],
};
const MODELS = ["haiku", "sonnet", "opus"];
/** The questions asked of the other tree, and the world each is asked in. */
const OTHER = { p1: "pages", p2: "pages", v1: "review" };

const trials = Object.entries(REPEATS)
  .flatMap(([question, repeats]) =>
    MODELS.flatMap((model, which) =>
      Array.from({ length: repeats[which] }, (_, index) => ({
        id: `${question}-${model}-${index + 1}`,
        question,
        model,
        repeat: index + 1,
      })),
    ),
  )
  // A fixed shuffle: by the hash of the id.
  .map((trial) => [createHash("sha256").update(trial.id).digest("hex"), trial])
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, trial]) => trial);

function subjectOf({ question }) {
  const other = OTHER[question];
  const built = other ? otherTree : tree;
  const scenario = join(other ? otherWorlds : worlds, scenarioFolder(other ?? question));
  const server =
    question === "v1"
      ? [join(import.meta.dirname, "behind-proxy.mjs"), built, join(scenario, "cedar-shop")]
      : [join(built, "apps/mcp/dist/index.js")];
  const request = other ? undefined : JSON.parse(readFileSync(join(scenario, "world.json"), "utf8")).request;
  return { scenario, server, prompt: TASKS[question](request) };
}

await runTrials({ trials, results, raw, graders: GRADERS, subjectOf });
