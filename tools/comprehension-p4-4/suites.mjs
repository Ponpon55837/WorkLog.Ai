// What comprehension-p4-3/round.mjs runs: the questions of this round, and how a subject of each is started.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { firstDatabase } from "../comprehension-p3/subject.mjs";
import { stateOf } from "../comprehension-p4-3/state.mjs";
import { DRAFTS } from "./drafts.mjs";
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

const DRAFT_PROXY = [
  join(import.meta.dirname, "../comprehension-p4-3/draft-proxy.mjs"),
  join(import.meta.dirname, "drafts.mjs"),
];

/** The folder of the tree, and of the worlds its build seeded: `old` is the product before these texts, and a draft is
 * the new one told otherwise. */
const treeOf = (version) => (version === "old" ? "old" : "new");
const scenarioOf = (worlds, question, version) => join(worlds, treeOf(version), scenarioFolder(question));
export const worldOf = (worlds, question, version) =>
  JSON.parse(readFileSync(join(scenarioOf(worlds, question, version), "world.json"), "utf8"));

export function subjectOf({ trees, worlds, question, version }) {
  const world = worldOf(worlds, question, version);
  const server = join(trees, treeOf(version), "apps/mcp/dist/index.js");
  return {
    scenario: scenarioOf(worlds, question, version),
    world,
    version,
    server: DRAFTS[question]?.[version] ? [...DRAFT_PROXY, question, version, server] : [server],
    prompt: TASKS[question].first(world),
    followUp: TASKS[question].indirect(world),
  };
}
