// Wrong versions of the reference model, one replaced line each. Every one must be caught, and the unchanged copy must
// not be: `node docs/experiments/p20-adjacency/mutants.mjs [--only <part of a name>]`.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { URL, fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { guarded } from "./guard.mjs";
import { explain, firstFailure, sequence } from "./run.mjs";

const MODEL = new URL("./model.mjs", import.meta.url);

const MUTANTS = [
  {
    name: "the voided condition is missing",
    line: "    const live = mine.filter((row) => !row.neighbourVoided);",
    instead: "    const live = mine;",
  },
  {
    name: "a changed Session updates only the links it made",
    line: "    const ends = (link) => changed.has(link.sessionId) || changed.has(link.relatedId);",
    instead: "    const ends = (link) => changed.has(link.sessionId);",
  },
  {
    name: "a link gets the row of one direction only",
    line: "    for (const direction of [0, 1]) {",
    instead: "    for (const direction of [0]) {",
  },
  {
    name: "a later trigger clears a shared row and leaves writing it to the earlier one",
    line: "      for (const id of touched) this.write(links.get(id), sessions, projects);",
    instead:
      "      for (const id of touched) if (!order.slice(0, order.indexOf(source)).some((earlier) => this.touched(earlier, before, after).has(id))) this.write(links.get(id), sessions, projects);",
  },
  {
    name: "the cursor compares the relation and not walk_seq",
    line: "    const rest = after === undefined ? all : all.filter(({ position }) => comparePosition(position, after) > 0);",
    instead:
      "    const rest = after === undefined ? all : all.filter(({ position }) => compareValue(position[0], after[0]) > 0);",
  },
  {
    name: "text keys use the default order of JavaScript",
    line: "  return compareSqlText(left, right);",
    instead: "  return left < right ? -1 : left > right ? 1 : 0;",
  },
  {
    name: "the links page follows the key (relation, walk_seq) instead of walk_seq",
    line: '        position: [0, row.linkWalkSeq],\n        text: `${row.relation} ${row.neighbourId}${row.neighbourVoided ? " voided" : ""}`,',
    instead:
      '        position: [row.relation, row.linkWalkSeq],\n        text: `${row.relation} ${row.neighbourId}${row.neighbourVoided ? " voided" : ""}`,',
  },
  {
    name: "a project's status is no trigger",
    line: 'const PROJECT_COLUMNS = ["status"];',
    instead: "const PROJECT_COLUMNS = [];",
  },
  {
    name: "a corrected start is no trigger",
    line: 'const SESSION_COLUMNS = ["projectId", "startedAt", "completedAt", "voidedAt"];',
    instead: 'const SESSION_COLUMNS = ["projectId", "completedAt", "voidedAt"];',
  },
  {
    name: "one instant is not decided by walk_seq",
    line: "    const own = [self.completedAt, self.walkSeq];",
    instead: "    const own = [self.completedAt, 0];",
  },
];

const SEEDS = Array.from({ length: 6 }, (_, index) => index + 1);
const SIZE = { sessions: 10, count: 24 };
const OPTIONS = { sizes: [1, 50] };

/** The model with `line` replaced, as a module of its own; its relative imports keep pointing at this folder. */
async function load(directory, index, { line, instead }) {
  const source = readFileSync(fileURLToPath(MODEL), "utf8");
  assert.equal(source.split(line).length, 2, `the line must be there once: ${line}`);
  const text = source
    .replace(line, () => instead)
    .replaceAll(/from "(\.[^"]+)"/g, (_, path) => `from "${new URL(path, MODEL)}"`);
  const file = join(directory, `mutant-${index}.mjs`);
  writeFileSync(file, text);
  return (await import(pathToFileURL(file).href)).ModelDriver;
}

function findFailure(Driver) {
  for (const seed of SEEDS) {
    const failure = firstFailure(new Driver(), sequence(seed, SIZE), OPTIONS);
    if (failure) return { seed, failure };
  }
  return undefined;
}

await guarded(async ({ directory, stage }) => {
  const { only = "" } = parseArgs({ options: { only: { type: "string" } } }).values;
  const wanted = MUTANTS.filter(({ name }) => name.includes(only));
  assert.ok(wanted.length > 0, "no such mutant");
  stage("the unchanged copy");
  const same = await load(directory, "none", { line: MUTANTS[0].line, instead: MUTANTS[0].line });
  assert.equal(findFailure(same)?.failure.message, undefined, "the unchanged model must pass");
  console.log(`unchanged model: passes seeds ${SEEDS[0]} to ${SEEDS.at(-1)}`);
  let survived = 0;
  for (const [index, mutant] of wanted.entries()) {
    stage(mutant.name);
    const Driver = await load(directory, index, mutant);
    const found = findFailure(Driver);
    if (found === undefined) {
      survived += 1;
      console.log(`\nSURVIVED: ${mutant.name}`);
      continue;
    }
    const { text } = explain(() => new Driver(), found.failure, OPTIONS, 400);
    console.log(`\ncaught: ${mutant.name} (seed ${found.seed})\n${text}`);
  }
  if (survived > 0) throw new Error(`${survived} mutants survived`);
  console.log(`\n${wanted.length} of ${wanted.length} mutants caught`);
});
