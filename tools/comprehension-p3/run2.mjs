// The second round: `node run2.mjs <group> <newTree> <baseTree> <worlds> <raw> <results.jsonl>`.
// Versions a and b are the new tree behind rename-proxy.mjs. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { scenarioFolder } from "./grade.mjs";
import { GRADERS_2 } from "./grade2.mjs";
import { runTrials } from "./subject.mjs";
import { TASKS_2 } from "./tasks2.mjs";

const [group, newTree, baseTree, worlds, raw, results] = process.argv.slice(2);
const MODELS = ["haiku", "sonnet", "opus"];
const RENAME_PROXY = join(import.meta.dirname, "rename-proxy.mjs");
/** `first` numbers the repeats, so those of q5 and q8 do not repeat the ids of the first round. */
const GROUPS = {
  b: { questions: ["r1", "r2", "r3"], versions: ["b"] },
  a: { questions: ["r1", "r2", "r3"], versions: ["a"] },
  compare: { questions: ["q5", "q8"], versions: ["base", "new"], first: 6 },
  s1: { questions: ["s1", "s1c"], versions: ["new"] },
  s2: { questions: ["s2"], versions: ["new"] },
  s3: { questions: ["s3a", "s3b"], versions: ["new"] },
  s4: { questions: ["s4"], versions: ["new"] },
  s5: { questions: ["s5"], versions: ["new"] },
};
const REPEATS = 5;
/** The one scenario the three renamed questions share. */
const SCENARIO_OF = { r1: "rename", r2: "rename", r3: "rename" };

function server(version) {
  const built = join(version === "base" ? baseTree : newTree, "apps/mcp/dist/index.js");
  return version === "a" || version === "b" ? [RENAME_PROXY, version, built] : [built];
}

const { questions, versions, first = 1 } = GROUPS[group];
const trials = versions
  .flatMap((version) =>
    questions.flatMap((question) =>
      MODELS.flatMap((model) =>
        Array.from({ length: REPEATS }, (_, index) => ({
          id: `${version}-${question}-${model}-${first + index}`,
          version,
          question,
          model,
          repeat: first + index,
        })),
      ),
    ),
  )
  // A fixed shuffle: by the hash of the id.
  .map((trial) => [createHash("sha256").update(trial.id).digest("hex"), trial])
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, trial]) => trial);

await runTrials({
  trials,
  results,
  raw,
  graders: GRADERS_2,
  subjectOf: ({ version, question }) => ({
    scenario: join(worlds, version === "base" ? "b" : "a", scenarioFolder(SCENARIO_OF[question] ?? question)),
    server: server(version),
    prompt: TASKS_2[question],
  }),
});
