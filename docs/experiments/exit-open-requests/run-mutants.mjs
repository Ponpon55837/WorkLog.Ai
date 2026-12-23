// node docs/experiments/exit-open-requests/run-mutants.mjs
// Each mutant breaks one rule and must turn the property that rule protects red. A model mutant is the model with one
// text replaced; an index mutant is another spelling of the SQL.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, URL } from "node:url";
import { CONSOLIDATIONS, INDEXES, judgeConsolidation, judgeIndex, RECOMMENDED } from "./index.mjs";
import { ModelWorld } from "./model-world.mjs";
import { at, Report } from "./report.mjs";
import { breachesOf, generate, shrink, show } from "./sequences.mjs";

const SKIP = "if (isOpen(theirs)) continue;";
const HELD = "openByScope(this.rows()).has(JSON.stringify(theirs.projectId))";
/** [name, text as it is, text instead, the property that must turn red (none for the control)] */
const MODEL_MUTANTS = [
  ["(control) no change", SKIP, SKIP],
  [
    "the upgrade leaves two open",
    "held.sort(keepFirst).slice(1)",
    "held.sort(keepFirst).slice(2)",
    "one-open-per-scope",
  ],
  [
    "an import skips an open request only where the scope is held here",
    SKIP,
    `if (isOpen(theirs) && ${HELD}) continue;`,
    "closed-stays-closed",
  ],
  [
    "the same, with the scopes read once before the file",
    "for (const theirs of file) {",
    `const heldHere = new Set(openByScope(this.rows()).keys());
    for (const theirs of file) {
      if (isOpen(theirs) && !heldHere.has(JSON.stringify(theirs.projectId)) && !this.#rows.has(theirs.id)) {
        this.#rows.set(theirs.id, { ...theirs });
      }`,
    "one-open-per-scope",
  ],
  [
    "a closed request is brought back by a later read elsewhere",
    SKIP,
    "if (isOpen(theirs) && !ours) continue;",
    "closed-stays-closed",
  ],
  [
    "only the bundle entry is guarded",
    SKIP,
    'if (isOpen(theirs) && arguments[1].entry === "bundle") continue;',
    "closed-stays-closed",
  ],
  [
    "open ones are skipped, but closed does not dominate open",
    "if (isOpen(ours)) return true;",
    "",
    "settles-newer-wins",
  ],
  [
    "two closings at one time have no order",
    "if (theirs.status !== ours.status) return CLOSED_ORDER.indexOf(theirs.status) > CLOSED_ORDER.indexOf(ours.status);\n  return JSON.stringify(theirs) > JSON.stringify(ours);",
    "return false;",
    "settles-newer-wins",
  ],
  ["create does not look for the open one", "if (open) return open.id;", "void open;", "one-open-per-scope"],
];

const report = new Report("mutants");
const folder = mkdtempSync(join(tmpdir(), "wi-exit-open-mutants-"));
const source = readFileSync(new URL("./model.mjs", import.meta.url), "utf8").replace(
  '"./truth.mjs"',
  JSON.stringify(new URL("./truth.mjs", import.meta.url).href),
);
try {
  for (const [index, [name, was, instead, property]] of MODEL_MUTANTS.entries()) {
    if (source.split(was).length !== 2) throw new Error(`The model does not hold the text of "${name}" exactly once.`);
    const file = join(folder, `model-${index}.mjs`);
    writeFileSync(
      file,
      source.replace(was, () => instead),
    );
    const { Machine } = await import(pathToFileURL(file).href);
    const broken = new Set();
    let example = "";
    for (const legacy of [false, true]) {
      const run = (steps, only) => breachesOf(new ModelWorld(Machine, legacy), steps, only);
      for (let seed = 1; seed <= 1000; seed += 1) {
        at(`${name}, seed ${seed}`);
        const sequence = generate({ seed, steps: 40, legacy });
        const found = run(sequence);
        for (const key of found.keys()) broken.add(key);
        if (!example && found.has(property)) {
          example = show(shrink(sequence, (candidate) => run(candidate, property).size > 0));
        }
      }
    }
    console.log(`\n${name}\n  red: ${[...broken].join(", ") || "nothing"}${example && `\n${example}`}`);
    report.check(`model: ${name}`, property ? broken.has(property) : broken.size === 0, [...broken]);
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}

const reds = (judged) => Object.keys(judged).filter((property) => !judged[property]);
const SQL_MUTANTS = [
  ["(control) index", () => judgeIndex(INDEXES.expression)],
  ["the index leaves NULL out", () => judgeIndex(INDEXES.naive), "two open of all projects are refused"],
  ["NULL is spelled as a text", () => judgeIndex(INDEXES.text), "no project id can stand for all projects"],
  ["(control) consolidation", () => judgeConsolidation(CONSOLIDATIONS[RECOMMENDED])],
  [
    "the consolidation leaves two",
    () => judgeConsolidation(CONSOLIDATIONS[RECOMMENDED].replace("place > 1", "place > 2")),
    "the index is accepted afterwards",
  ],
  [
    "the consolidation forgets the all-projects scope",
    () =>
      judgeConsolidation(CONSOLIDATIONS[RECOMMENDED].replace("place > 1)", "place > 1) AND project_id IS NOT NULL")),
    "every scope holds at most one",
  ],
];
console.log("");
for (const [name, judge, property] of SQL_MUTANTS) {
  at(name);
  const found = reds(judge());
  console.log(`${name}\n  red: ${found.join(", ") || "nothing"}`);
  report.check(`sql: ${name}`, property ? found.includes(property) : found.length === 0, found);
}
console.log("");
report.finish();
