// What comprehension-p4-3/round.mjs runs: the questions of this round, and how a subject of each is started.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { firstDatabase } from "../comprehension-p3/subject.mjs";
import { stateOf } from "../comprehension-p4-3/state.mjs";
import { QUESTIONS, gradeOf } from "./grade.mjs";
import { TASKS } from "./tasks.mjs";

export const ASKED_QUESTIONS = QUESTIONS;
export const GRADERS = Object.fromEntries(
  QUESTIONS.map((question) => [
    question,
    (run, { world, version }) => {
      const [then, now] = [firstDatabase(run.scratch), join(run.scratch, "db.sqlite")].map(stateOf);
      return gradeOf(question, { run, then, now, world, told: version !== "old" });
    },
  ]),
);

/** `new` or `old` (the product before these texts): the folder of the tree, and of the worlds its build seeded. */
const scenarioOf = (worlds, question, version) => join(worlds, version, scenarioFolder(question));
export const worldOf = (worlds, question, version) =>
  JSON.parse(readFileSync(join(scenarioOf(worlds, question, version), "world.json"), "utf8"));

export function subjectOf({ trees, worlds, question, version }) {
  const world = worldOf(worlds, question, version);
  return {
    scenario: scenarioOf(worlds, question, version),
    world,
    version,
    server: [join(trees, version, "apps/mcp/dist/index.js")],
    prompt: TASKS[question].first(world),
    followUp: TASKS[question].indirect(world),
  };
}
