// Runs fresh agents against the built MCP server of a tree and grades them:
//   node run.mjs <pilot|rest> <excerptTree> <replayTree> <worlds> <raw> <results.jsonl> [question prefix]
// <worlds>/a and <worlds>/b hold what seed.ts wrote with those two trees. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { GRADERS } from "./grade.mjs";
import { TASKS } from "./tasks.mjs";

const [phase, excerptTree, replayTree, worlds, raw, results, only = ""] = process.argv.slice(2);
const MODELS = ["haiku", "sonnet", "opus"];
const REPEATS = 5;
const STRIP_PROXY = join(import.meta.dirname, "strip-proxy.mjs");
const QUESTIONS = {
  a1: { tree: excerptTree, worlds: "a", scenario: "cache" },
  a2: { tree: excerptTree, worlds: "a", scenario: "refund" },
  a3: { tree: excerptTree, worlds: "a", scenario: "cache", before: [STRIP_PROXY] },
  c1: { tree: excerptTree, worlds: "a", scenario: "cacheInRecord" },
  c2: { tree: excerptTree, worlds: "a", scenario: "refundInRecord" },
  c3: { tree: excerptTree, worlds: "a", scenario: "cacheInRecord", before: [STRIP_PROXY] },
  b1: { tree: replayTree, worlds: "b", scenario: "closedSince" },
  b2: { tree: replayTree, worlds: "b", scenario: "earlierVersion" },
  b3: { tree: replayTree, worlds: "b", scenario: "allWritten" },
  b4: { tree: replayTree, worlds: "b", scenario: "stillOpen" },
};

const trials = Object.keys(QUESTIONS)
  .filter((question) => question.startsWith(only))
  .flatMap((question) =>
    MODELS.flatMap((model) =>
      Array.from({ length: REPEATS }, (_, index) => ({
        id: `${question}-${model}-${index + 1}`,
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
  graders: GRADERS,
  subjectOf: ({ question }) => {
    const { tree, worlds: seeded, scenario, before = [] } = QUESTIONS[question];
    const folder = join(worlds, seeded, scenarioFolder(scenario));
    const request = () => readFileSync(join(folder, "request.json"), "utf8");
    return {
      scenario: folder,
      server: [...before, join(tree, "apps/mcp/dist/index.js")],
      prompt: TASKS[question].replace("{request}", request),
    };
  },
});
