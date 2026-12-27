// `node run.mjs <pilot|rest> <newTree> <oldTree> <newWorlds> <oldWorlds> <raw> <results.jsonl>`. The worlds are what
// seed.mjs wrote with each tree. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { GRADERS } from "./grade.mjs";
import { TASKS } from "./tasks.mjs";

const [phase, ...paths] = process.argv.slice(2);
const [newTree, oldTree, newWorlds, oldWorlds, raw, results] = paths.map((path) => resolve(path));
const MODELS = ["haiku", "sonnet", "opus"];
const VERSIONS = {
  new: { tree: newTree, worlds: newWorlds, questions: Object.keys(TASKS), repeats: 5 },
  base: { tree: oldTree, worlds: oldWorlds, questions: ["b1", "b2", "c", "d"], repeats: 3 },
};

const planned = Object.entries(VERSIONS).flatMap(([version, { questions, repeats }]) =>
  questions.flatMap((question) =>
    MODELS.flatMap((model) =>
      Array.from({ length: repeats }, (_, index) => ({
        id: `${version}-${question}-${model}-${index + 1}`,
        version,
        question,
        model,
        repeat: index + 1,
      })),
    ),
  ),
);
const trials = planned
  .filter((trial) => (trial.repeat === 1) === (phase === "pilot"))
  // A fixed shuffle: by the hash of the id.
  .map((trial) => [createHash("sha256").update(trial.id).digest("hex"), trial])
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, trial]) => trial);

await runTrials({
  trials,
  results,
  raw,
  graders: GRADERS,
  subjectOf: ({ question, version }) => {
    const { tree, worlds } = VERSIONS[version];
    const scenario = join(worlds, scenarioFolder(question));
    const { request } = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
    return { scenario, server: [join(tree, "apps/mcp/dist/index.js")], prompt: TASKS[question](request) };
  },
});
