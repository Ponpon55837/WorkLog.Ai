// The third round: `node run3.mjs <pilot|rest> <tree> <worlds> <raw> <results.jsonl>`.
// <worlds> holds what seed3.ts wrote in <tree>. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { scenarioFolder } from "./grade.mjs";
import { GRADERS_3 } from "./grade3.mjs";
import { runTrials } from "./subject.mjs";
import { TASKS_3 } from "./tasks3.mjs";

const [phase, tree, worlds, raw, results] = process.argv.slice(2);
const MODELS = ["haiku", "sonnet", "opus"];
const REPEATS = 5;
const SCENARIO_OF = {
  a1: "review",
  a2: "review",
  b1: "history",
  b2: "history",
  b3: "history",
  c1: "pages",
  c2: "pages",
};
/** The two review questions run behind behind-proxy.mjs. */
const PROXY_MODE = { a1: "stay", a2: "recover" };

function server(question, scenario) {
  const mode = PROXY_MODE[question];
  if (!mode) return [join(tree, "apps/mcp/dist/index.js")];
  return [join(import.meta.dirname, "behind-proxy.mjs"), mode, tree, join(scenario, "cedar-shop")];
}

const trials = Object.keys(TASKS_3)
  .flatMap((question) =>
    MODELS.flatMap((model) =>
      Array.from({ length: REPEATS }, (_, index) => ({
        id: `new-${question}-${model}-${index + 1}`,
        version: "new",
        question,
        model,
        repeat: index + 1,
      })),
    ),
  )
  .filter((trial) => (phase === "pilot" ? trial.repeat === 1 : trial.repeat > 1))
  // A fixed shuffle: by the hash of the id.
  .map((trial) => [createHash("sha256").update(trial.id).digest("hex"), trial])
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, trial]) => trial);

await runTrials({
  trials,
  results,
  raw,
  graders: GRADERS_3,
  subjectOf: ({ question }) => {
    const scenario = join(worlds, scenarioFolder(SCENARIO_OF[question]));
    return { scenario, server: server(question, scenario), prompt: TASKS_3[question] };
  },
});
