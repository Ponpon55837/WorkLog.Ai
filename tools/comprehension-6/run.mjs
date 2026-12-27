// `node run.mjs <newTree> <oldTree> <newWorlds> <oldWorlds> <raw> <results.jsonl>`. The worlds are what
// comprehension-rw/seed.mjs wrote with worlds.mjs and each tree. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { GRADERS } from "./grade.mjs";
import { TASKS } from "./tasks.mjs";

const [newTree, oldTree, newWorlds, oldWorlds, raw, results] = process.argv.slice(2).map((path) => resolve(path));
const MODELS = ["haiku", "sonnet", "opus"];
/** Trials of the smallest, the middle and the strongest model. */
const DELETED_RULES = { k1: [10, 3, 3], k2: [10, 3, 3], k3: [5, 3, 3] };
const LEFT_OUT = { l1: [10, 5, 5], l2: [10, 5, 5], l3: [10, 3, 3], n1: [10, 5, 5], n2: [10, 5, 5], m1: [10, 3, 3] };
/** The same task and truth in another world, added after the first batch. */
const SAME_AS = { l1b: "l1", n1b: "n1" };
const AGAIN = { l1b: [10, 5, 5], n1b: [10, 5, 5] };
const VERSIONS = {
  new: { tree: newTree, worlds: newWorlds, repeats: { ...LEFT_OUT, ...DELETED_RULES, ...AGAIN } },
  base: { tree: oldTree, worlds: oldWorlds, repeats: DELETED_RULES },
};

const trials = Object.entries(VERSIONS)
  .flatMap(([version, { repeats }]) =>
    Object.entries(repeats).flatMap(([question, times]) =>
      MODELS.flatMap((model, which) =>
        Array.from({ length: times[which] }, (_, index) => ({
          id: `${version}-${question}-${model}-${index + 1}`,
          version,
          question,
          model,
          repeat: index + 1,
        })),
      ),
    ),
  )
  // A fixed shuffle: by the hash of the id.
  .map((trial) => [createHash("sha256").update(trial.id).digest("hex"), trial])
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, trial]) => trial);

function subjectOf({ question, version }) {
  const { tree, worlds } = VERSIONS[version];
  const scenario = join(worlds, scenarioFolder(question));
  const { request } = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
  return {
    scenario,
    server: [join(tree, "apps/mcp/dist/index.js")],
    prompt: TASKS[SAME_AS[question] ?? question](request),
    request,
  };
}

const graders = { ...GRADERS, l1b: GRADERS.l1, n1b: GRADERS.n1 };
await runTrials({ trials, results, raw, graders, subjectOf });
