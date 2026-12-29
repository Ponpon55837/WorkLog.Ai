// `node run.mjs <trees> <worlds> <raw> <results.jsonl> [version new|base] [questions]`. The worlds are what
// comprehension-rw/seed.mjs wrote with worlds.mjs and each question's tree. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { GRADERS } from "./grade.mjs";
import { TASKS } from "./tasks.mjs";
import { treeOf } from "./trees.mjs";

const [trees, worlds, raw, results] = process.argv.slice(2, 6).map((path) => resolve(path));
const version = process.argv[6] ?? "new";
const questions = process.argv[7]?.split(",") ?? Object.keys(TASKS);
const MODELS = ["haiku", "sonnet", "opus"];
const REPEATS = 5;
/** Questions during which a person does something. */
const MEANWHILE = ["q9", "q10"];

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

function subjectOf({ question }) {
  const scenario = join(worlds, scenarioFolder(question));
  const world = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
  const tree = treeOf(trees, question, version);
  const proxied = [join(import.meta.dirname, "meanwhile-proxy.mjs"), question, tree, join(scenario, "world.json")];
  const server = MEANWHILE.includes(question) ? proxied : [join(tree, "apps/mcp/dist/index.js")];
  // A question about checkouts starts outside every checkout, so the subject's own surroundings do not answer it.
  const desk = join(scenario, "desk");
  return { scenario, server, prompt: TASKS[question](world), world, ...(existsSync(desk) ? { folder: desk } : {}) };
}

await runTrials({ trials, results, raw, graders: GRADERS, subjectOf });
