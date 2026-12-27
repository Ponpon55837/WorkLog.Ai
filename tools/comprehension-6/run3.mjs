// `node run3.mjs <tree> <worlds> <raw> <results-3.jsonl> [picked design]`. The worlds are what comprehension-rw/seed.mjs
// wrote with worlds3.mjs. Without a design: haiku on every design, the finalize contract hidden. With one: sonnet on it
// the same way, and haiku on it with the contract in place. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { TASKS as RW } from "../comprehension-rw/tasks.mjs";
import { DESIGNS } from "./design.mjs";
import { GRADERS_3 } from "./grade3.mjs";
import { TASKS as ROUND_6 } from "./tasks.mjs";

const [tree, worlds, raw, results] = process.argv.slice(2, 6).map((path) => resolve(path));
const picked = process.argv[6];
const TASKS = { n2: RW.c, l2: RW.c, b3: RW.b2, l3: ROUND_6.l3, l3b: RW.c };

const cells = (design, { contract, model, questions, times }) =>
  questions.flatMap((question) =>
    Array.from({ length: times }, (_, index) => ({
      id: `${design}-${contract}-${question}-${model}-${index + 1}`,
      design,
      contract,
      question,
      model,
      repeat: index + 1,
    })),
  );
const COMPARISON = { contract: "hidden", model: "haiku", questions: ["n2", "l2", "b3"], times: 10 };
const CONFIRMATION = [
  { ...COMPARISON, model: "sonnet", times: 3 },
  { ...COMPARISON, contract: "kept", questions: ["n2", "l3", "l3b"] },
];
/** A fixed shuffle: by the hash of the id. */
const place = ({ id }) => createHash("sha256").update(id).digest("hex");
const trials = (
  picked
    ? CONFIRMATION.flatMap((group) => cells(picked, group))
    : DESIGNS.flatMap((design) => cells(design, COMPARISON))
).toSorted((a, b) => place(a).localeCompare(place(b)));

function subjectOf({ question, design, contract }) {
  const scenario = join(worlds, scenarioFolder(question));
  const { request } = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
  const server = [
    join(import.meta.dirname, "design-proxy.mjs"),
    design,
    contract,
    join(tree, "apps/mcp/dist/index.js"),
  ];
  return { scenario, server, prompt: TASKS[question](request), request, code: "not_saved" };
}

await runTrials({ trials, results, raw, graders: GRADERS_3, subjectOf });
