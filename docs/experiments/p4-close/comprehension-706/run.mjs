// `node run.mjs <tools> <product tree> <worlds> <raw> <results.jsonl> [questions] [models] [repeats]`. <tools> is the folder of
// the comprehension-* tools (README.md); the worlds are what
// comprehension-rw/seed.mjs wrote with worlds.mjs and the same tree. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { GRADERS } from "./grade.mjs";
import { TASKS } from "./tasks.mjs";

const [tools, tree, worlds, raw, results] = process.argv.slice(2, 7).map((path) => resolve(path));
const questions = process.argv[7]?.split(",") ?? Object.keys(TASKS);
const models = process.argv[8]?.split(",") ?? ["haiku", "sonnet", "opus"];
const repeats = Number(process.argv[9] ?? 5);
const { scenarioFolder } = await import(pathToFileURL(join(tools, "comprehension-p3/grade.mjs")).href);
const { runTrials } = await import(pathToFileURL(join(tools, "comprehension-p3/subject.mjs")).href);

/** A fixed shuffle: by the hash of the id. */
const place = ({ id }) => createHash("sha256").update(id).digest("hex");
const trials = questions
  .flatMap((question) =>
    models.flatMap((model) =>
      Array.from({ length: repeats }, (_, index) => ({
        id: `${question}-${model}-${index + 1}`,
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
  // Outside every project, so the subject's own surroundings do not answer for the server.
  const folder = join(scenario, "desk");
  return { scenario, folder, world, prompt: TASKS[question](world), server: [join(tree, "apps/mcp/dist/index.js")] };
}

await runTrials({ trials, results, raw, graders: GRADERS, subjectOf });
