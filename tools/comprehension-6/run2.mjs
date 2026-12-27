// `node run2.mjs <tree> <worlds> <raw> <results-2.jsonl> [picked code | unread]`. The worlds are what
// comprehension-rw/seed.mjs wrote with worlds2.mjs. Without a code: haiku on every code, unexplained. With one: sonnet
// on that code, unexplained, and haiku on it with the explanation in place. `unread`: haiku on every code with n2 and
// the whole finalize contract hidden, a supplement the rule does not look at. Finished trials are not run again.
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { TASKS as RW } from "../comprehension-rw/tasks.mjs";
import { GRADERS_2 } from "./grade2.mjs";
import { CODES } from "./pick.mjs";

const [tree, worlds, raw, results] = process.argv.slice(2, 6).map((path) => resolve(path));
const mode = process.argv[6];
const TASKS = { n2: RW.c, l2: RW.c, b3: RW.b2 };
const QUESTIONS = Object.keys(TASKS);

const cell = (group, times) =>
  Array.from({ length: times }, (_, index) => {
    const { code, explanation, question, model } = group;
    return { id: `${code}-${explanation}-${question}-${model}-${index + 1}`, ...group, repeat: index + 1 };
  });
const comparison = () =>
  CODES.flatMap((code) =>
    QUESTIONS.flatMap((question) => cell({ code, explanation: "removed", question, model: "haiku" }, 10)),
  );
const supplement = () =>
  CODES.flatMap((code) => cell({ code, explanation: "hidden", question: "n2", model: "haiku" }, 10));
const confirmation = (code) => [
  ...QUESTIONS.flatMap((question) => cell({ code, explanation: "removed", question, model: "sonnet" }, 3)),
  ...cell({ code, explanation: "kept", question: "n2", model: "haiku" }, 10),
];
const cellsOf = { undefined: comparison, unread: supplement };
const cells = (cellsOf[mode] ?? confirmation)(mode);
/** A fixed shuffle: by the hash of the id. */
const place = ({ id }) => createHash("sha256").update(id).digest("hex");
const trials = cells.toSorted((a, b) => place(a).localeCompare(place(b)));

function subjectOf({ question, code, explanation }) {
  const scenario = join(worlds, scenarioFolder(question));
  const { request } = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
  const server = [join(import.meta.dirname, "code-proxy.mjs"), code, explanation, join(tree, "apps/mcp/dist/index.js")];
  return { scenario, server, prompt: TASKS[question](request), request, code };
}

await runTrials({ trials, results, raw, graders: GRADERS_2, subjectOf });
