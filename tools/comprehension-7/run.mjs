// `node run.mjs <tree> <worlds> <raw> <results.jsonl> [version new|base|a|b] [questions]`. The worlds are what
// comprehension-rw/seed.mjs wrote with worlds.mjs and the same tree. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { GRADERS } from "./grade.mjs";
import { TASKS } from "./tasks.mjs";

const [tree, worlds, raw, results] = process.argv.slice(2, 6).map((path) => resolve(path));
const version = process.argv[6] ?? "new";
const questions = process.argv[7]?.split(",") ?? Object.keys(TASKS);
const MODELS = ["haiku", "sonnet", "opus"];
const REPEATS = 5;
const DRAFTS = ["a", "b"];

/** A fixed shuffle: by the hash of the id. */
const place = ({ id }) => createHash("sha256").update(id).digest("hex");
const trials = questions
  .flatMap((question) =>
    MODELS.flatMap((model) =>
      Array.from({ length: REPEATS }, (_, index) => ({
        id: `${version}-${question}-${model}-${index + 1}`,
        version,
        question,
        model,
        repeat: index + 1,
      })),
    ),
  )
  .sort((a, b) => place(a).localeCompare(place(b)));

const built = join(tree, "apps/mcp/dist/index.js");
const server = DRAFTS.includes(version) ? [join(import.meta.dirname, "draft-proxy.mjs"), version, built] : [built];

function subjectOf({ question }) {
  const scenario = join(worlds, scenarioFolder(question));
  const world = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
  return { scenario, server, prompt: TASKS[question](world), world };
}

await runTrials({ trials, results, raw, graders: GRADERS, subjectOf });
