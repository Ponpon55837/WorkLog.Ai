// Runs fresh agents against the built MCP server of a tree and grades them:
//   node run.mjs <pilot|rest> <newTree> <baseTree> <worlds> <raw> <results.jsonl>
// <worlds>/a and <worlds>/b hold what seed.ts wrote with the new and the base tree. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { GRADERS, scenarioFolder } from "./grade.mjs";
import { runTrials } from "./subject.mjs";
import { TASKS } from "./tasks.mjs";

const [phase, newTree, baseTree, worlds, raw, results] = process.argv.slice(2);
const MODELS = ["haiku", "sonnet", "opus"];
const VERSIONS = {
  new: { tree: newTree, worlds: join(worlds, "a"), questions: Object.keys(TASKS) },
  base: { tree: baseTree, worlds: join(worlds, "b"), questions: ["q2a", "q3", "q4"] },
};
const REPEATS = 5;
const trials = Object.entries(VERSIONS)
  .flatMap(([version, { questions }]) =>
    questions.flatMap((question) =>
      MODELS.flatMap((model) =>
        Array.from({ length: REPEATS }, (_, repeat) => ({
          id: `${version}-${question}-${model}-${repeat + 1}`,
          version,
          question,
          model,
          repeat: repeat + 1,
        })),
      ),
    ),
  )
  .filter((trial) => (phase === "pilot" ? trial.repeat === 1 : trial.repeat > 1))
  // The cap on subjects leaves the one question added beyond the asked ones four runs a model.
  .filter((trial) => trial.question !== "q9" || trial.repeat <= 4)
  // A fixed shuffle: by the hash of the id.
  .map((trial) => [createHash("sha256").update(trial.id).digest("hex"), trial])
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, trial]) => trial);

await runTrials({
  trials,
  results,
  raw,
  graders: GRADERS,
  subjectOf: ({ version, question }) => ({
    scenario: join(VERSIONS[version].worlds, scenarioFolder(question)),
    server: [join(VERSIONS[version].tree, "apps/mcp/dist/index.js")],
    prompt: TASKS[question],
  }),
});
