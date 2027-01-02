// The questions of this round and those asked again, by `<suite>-<question>`: what each asks, its truth, and how its
// subject is started. Each suite's worlds are in a folder of its name.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GRADERS as GRADERS_7 } from "../comprehension-7/grade.mjs";
import { TASKS as TASKS_7 } from "../comprehension-7/tasks.mjs";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { firstDatabase } from "../comprehension-p3/subject.mjs";
import { GRADERS as GRADERS_P4 } from "../comprehension-p4/grade.mjs";
import { TASKS as TASKS_P4 } from "../comprehension-p4/tasks.mjs";
import { DRAFTS } from "./drafts.mjs";
import { QUESTIONS, gradeOf } from "./grade.mjs";
import { stateOf } from "./state.mjs";
import { TASKS } from "./tasks.mjs";
import { WHOLE, treeOf } from "./trees.mjs";

const AGAIN = {
  p4: ["q1a", "q1b", "q2", "q3", "q8", "q9", "q10", "q11", "q12", "q14", "q16", "q17"],
  c7: ["q4", "q6", "q7"],
};
const PROXY = join(import.meta.dirname, "../comprehension-p4/meanwhile-proxy.mjs");
/** Questions during which a person does something, and the module that says what where it is not the proxy itself. */
const MEANWHILE = { "p4-q9": [], "p4-q10": [], "new-n17": [join(import.meta.dirname, "worlds.mjs")] };

const DRAFT_PROXY = ["draft-proxy.mjs", "drafts.mjs"].map((name) => join(import.meta.dirname, name));

const named = (suite, questions, valueOf) =>
  Object.fromEntries(questions.map((question) => [`${suite}-${question}`, valueOf(question)]));

const ASKED = {
  ...named("new", QUESTIONS, (question) => ({ prompt: TASKS[question].first, followUp: TASKS[question].indirect })),
  ...named("p4", AGAIN.p4, (question) => ({ prompt: TASKS_P4[question] })),
  ...named("c7", AGAIN.c7, (question) => ({ prompt: TASKS_7[question] })),
};

export const GRADERS = {
  ...named("new", QUESTIONS, (question) => (run, { world, version }) => {
    const [then, now] = [firstDatabase(run.scratch), join(run.scratch, "db.sqlite")].map(stateOf);
    return gradeOf(question, { run, then, now, world, told: version !== "old" });
  }),
  ...named("p4", AGAIN.p4, (question) => GRADERS_P4[question]),
  ...named("c7", AGAIN.c7, (question) => GRADERS_7[question]),
};
export const ASKED_QUESTIONS = Object.keys(ASKED);

/** The worlds of a version with a tree of its own are in a folder of its name beside the suites'. */
const scenarioOf = (worlds, name, version) => {
  const [suite, question] = name.split("-");
  return join(worlds, WHOLE.includes(version) ? version : "", suite, scenarioFolder(question));
};
export const worldOf = (worlds, name, version) =>
  JSON.parse(readFileSync(join(scenarioOf(worlds, name, version), "world.json"), "utf8"));

export function subjectOf({ trees, worlds, question: name, version }) {
  const scenario = scenarioOf(worlds, name, version);
  const world = worldOf(worlds, name, version);
  const question = name.split("-")[1];
  const tree = treeOf(trees, name, version);
  const proxied = MEANWHILE[name] && [PROXY, question, tree, join(scenario, "world.json"), ...MEANWHILE[name]];
  const present = proxied ?? [join(tree, "apps/mcp/dist/index.js")];
  const { prompt, followUp } = ASKED[name];
  // A question about checkouts starts outside every checkout, so the subject's own surroundings do not answer it.
  const desk = join(scenario, "desk");
  return {
    scenario,
    world,
    version,
    server: DRAFTS[name]?.[version] ? [...DRAFT_PROXY, name, version, ...present] : present,
    prompt: prompt(world),
    followUp: followUp?.(world),
    ...(existsSync(desk) ? { folder: desk } : {}),
  };
}
