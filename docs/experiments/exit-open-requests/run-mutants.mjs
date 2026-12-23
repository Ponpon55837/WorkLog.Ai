// node docs/experiments/exit-open-requests/run-mutants.mjs
// Each mutant breaks one rule and must turn the property that rule protects red. A model mutant is the model or the
// merge with one text replaced; an index mutant is another spelling of the SQL.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, URL } from "node:url";
import { consolidation, INDEXES, judgeConsolidation, judgeIndex, TARGETS } from "./index.mjs";
import { ModelWorld } from "./model-world.mjs";
import { at, Report } from "./report.mjs";
import { breachesOf, generate, shrink, show } from "./sequences.mjs";

const SKIP = "if (holdsPlace(theirs)) continue;";
const HELD = "openByScope(this.rows()).has(JSON.stringify(theirs.projectId))";
/** [name, text as it is, text instead, the property that must turn red (none for the control)] */
const MODEL_MUTANTS = [
  ["(control) no change", SKIP, SKIP],
  [
    "the upgrade leaves two open",
    "consolidate(OPEN, CONSOLIDATED_STATUS.metadata_backfill, this.rows())",
    "consolidate(OPEN, CONSOLIDATED_STATUS.metadata_backfill, this.rows().slice(1))",
    "one-open-per-scope",
  ],
  [
    "the upgrade keeps the one created first",
    "compareKeys(order(row), order(held)) > 0",
    "compareKeys(order(row), order(held)) < 0",
    "upgrade-keeps-the-newest",
  ],
  [
    "the upgrade gives the others a status that is still open",
    'metadata_backfill: "failed"',
    'metadata_backfill: "processing"',
    "one-open-per-scope",
  ],
  [
    "an import skips an open request only where the scope is held here",
    SKIP,
    `if (holdsPlace(theirs) && ${HELD}) continue;`,
    "no-open-one-carried",
  ],
  [
    "the same, with the scopes read once before the file",
    "for (const theirs of file) {",
    `const heldHere = new Set(openByScope(this.rows()).keys());
    for (const theirs of file) {
      if (holdsPlace(theirs) && !heldHere.has(JSON.stringify(theirs.projectId)) && !this.#rows.has(theirs.id)) {
        this.#rows.set(theirs.id, { ...theirs });
      }`,
    "one-open-per-scope",
  ],
  [
    "an open request that is known here is written",
    SKIP,
    "if (holdsPlace(theirs) && !ours) continue;",
    "no-open-one-carried",
  ],
  [
    "only the bundle entry is guarded",
    SKIP,
    'if (holdsPlace(theirs) && arguments[1].entry === "bundle") continue;',
    "no-open-one-carried",
  ],
  [
    "open ones are skipped, but closed does not dominate open",
    "(open.includes(status) ? 0 : status",
    "(status",
    "settles-newer-wins",
  ],
  [
    "two closings at one time have no order",
    "\n  STATUS_ORDER.indexOf(row.status),\n  JSON.stringify(row),",
    "",
    "settles-newer-wins",
  ],
  [
    "two closings of one time and status have no order of their texts",
    "\n  JSON.stringify(row),",
    "",
    "settles-newer-wins",
  ],
  ["completed and cancelled are of one level", 'status === "completed" ? 2 : 1', "1", "completed-stays-completed"],
  ["create does not look for the open one", "if (open) return open.id;", "void open;", "one-open-per-scope"],
];

const report = new Report("mutants");
const folder = mkdtempSync(join(tmpdir(), "wi-exit-open-mutants-"));
const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const [model, merge] = [read("./model.mjs"), read("./merge.mjs")];
const truth = JSON.stringify(new URL("./truth.mjs", import.meta.url).href);
try {
  for (const [index, [name, was, instead, property]] of MODEL_MUTANTS.entries()) {
    const places = [model, merge].map((source) => source.split(was).length - 1);
    if (places[0] + places[1] !== 1)
      throw new Error(`"${name}" names a text that is there ${places.join(" + ")} times.`);
    const [mutant, joined] = [model, merge].map((source) => source.replace(was, () => instead));
    writeFileSync(join(folder, `merge-${index}.mjs`), joined);
    const file = join(folder, `model-${index}.mjs`);
    writeFileSync(file, mutant.replace('"./truth.mjs"', truth).replace('"./merge.mjs"', `"./merge-${index}.mjs"`));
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
const { metadata_backfill: backfill, knowledge_candidate: candidates } = TARGETS;
const SQL_MUTANTS = [
  ["(control) index", () => judgeIndex(INDEXES.expression)],
  ["the index leaves NULL out", () => judgeIndex(INDEXES.naive), "two open of all projects are refused"],
  ["NULL is spelled as a text", () => judgeIndex(INDEXES.text), "no project id can stand for all projects"],
  ...Object.entries(TARGETS).flatMap(([name, target]) => {
    const settled = consolidation(target);
    const judge = (sql) => () => judgeConsolidation(sql, target);
    return [
      [`(control) ${name}, consolidation`, judge(settled)],
      [
        `${name}, the consolidation leaves two`,
        judge(settled.replace("place > 1", "place > 2")),
        "the index is accepted afterwards",
      ],
      [
        `${name}, the consolidation keeps the one created first`,
        judge(consolidation(target, { keep: "requested_at, id" })),
        "the same rows as the one consolidation",
      ],
    ];
  }),
  [
    "backfill, the consolidation forgets the all-projects scope",
    () => judgeConsolidation(consolidation(backfill).replace("place > 1)", "place > 1) AND project_id IS NOT NULL")),
    "every scope holds at most one",
  ],
  [
    "candidates, the consolidation writes failed, which is open there",
    () => judgeConsolidation(consolidation(candidates, { closed: "failed" }), candidates),
    "the index is accepted afterwards",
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
