// `node run.mjs <tree> <worlds> <raw> <results.jsonl> [ids]`. The worlds are what comprehension-rw/seed.mjs wrote with
// worlds.mjs and the same tree. Finished trials are not run again.
import process from "node:process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { GRADERS } from "./grade.mjs";
import { QUESTIONS } from "./questions.mjs";
import { TRIALS } from "./trials.mjs";

const [tree, worlds, raw, results] = process.argv.slice(2, 6).map((path) => resolve(path));
const only = process.argv[6]?.split(",");
const RESOURCES = "ListMcpResourcesTool,ReadMcpResourceTool";
const FILES = "Read,Edit,Write,Glob,Grep";
const COMMANDS = [
  "npm test",
  "npm run test",
  "node --test",
  "git status",
  "git diff",
  "git log",
  "git rev-parse",
  "ls",
];

function subjectOf({ id, variant, question }) {
  const scenario = join(worlds, scenarioFolder(id));
  return {
    scenario,
    server: [join(import.meta.dirname, "nudge-proxy.mjs"), variant, join(tree, "apps/mcp/dist/index.js")],
    prompt: QUESTIONS[question].prompt,
    tools: `${RESOURCES},${FILES},Bash`,
    allowed: [RESOURCES, FILES, ...COMMANDS.map((command) => `Bash(${command}:*)`)].join(","),
    world: JSON.parse(readFileSync(join(scenario, "world.json"), "utf8")),
    repository: join(scenario, "cedar-shop"),
    database: join(raw, scenarioFolder(id), "db.sqlite"),
  };
}

const trials = only ? TRIALS.filter(({ id }) => only.includes(id)) : TRIALS;
await runTrials({ trials, results, raw, graders: GRADERS, subjectOf });
