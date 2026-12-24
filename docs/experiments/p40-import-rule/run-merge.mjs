// B. Every cell of the rule in `merge` and in `newer-wins`, for each of the five tables; and what the product lists.
//   node run-merge.mjs
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { group } from "./print.mjs";
import { runAll } from "./pool.mjs";

const TABLES = ["sessions", "knowledge", "session_decisions", "outstanding_items", "knowledge_pages"];
const answers = await runAll([
  ...TABLES.flatMap((table) => ["merge", "newer-wins"].map((strategy) => ({ kind: "pairs", table, strategy }))),
  { kind: "pairs", table: "knowledge", strategy: "newer-wins", decision: { divergedApplies: true } },
]);
const grid = answers.filter((each) => !each.decision).flatMap((each) => each.grid);
const own = grid.filter(({ pick }) => pick === "");
const shown = (list) => [...new Set(list)].join(" / ");
for (const strategy of ["merge", "newer-wins"]) {
  console.log(`${strategy}\n  cell | the row after | why it is listed | the product says | file, here -> after`);
  for (const [cell, list] of group(own.filter((each) => each.strategy === strategy), (each) => each.cell)) {
    const said = [...group(list, (each) => (each.product || each.reason ? `conflict ${each.product || each.reason}` : each.plan))].map(([what, those]) => `${what} (${shown(those.map(({ table }) => table))})`);
    console.log(`  ${cell} | ${shown(list.map(({ row }) => row))} | ${shown(list.map(({ why }) => why || "not listed"))} | ${said.join("; ")} | ${shown(list.map(({ file, here, after }) => `${file}, ${here} -> ${after}`))}`);
  }
}
console.log("  picked, both modes, any cell: " + shown(grid.filter(({ pick }) => pick).map(({ pick, row }) => `${pick} -> the row of ${row}`)));
console.log("");

const EXPECTED = {
  "same content": ["same", ""],
  "here covers": ["here", ""],
  diverged: ["here", "diverged"],
  "unknown (file has none)": ["here", "unknown"],
  "unknown (none here)": ["here", "unknown"],
  "equal, other content": ["here", ""],
};
const right = ({ cell, strategy, row, why }) => {
  const [wantRow, wantWhy] = EXPECTED[cell] ?? (strategy === "merge" ? ["here", "newer in the file"] : ["file", ""]);
  return row === wantRow && why === wantWhy;
};
check(`${own.length} cells (5 tables, 7 cells, 2 modes, file or here newer by time): the row and the list are as the rule says`, own.every(right), JSON.stringify(own.find((each) => !right(each))));
const vector = ({ cell, strategy, file, here, after, pick }) => {
  const [f, h] = [file, here].map((text) => JSON.parse(text));
  const join = Object.fromEntries([...new Set([...Object.keys(f), ...Object.keys(h)])].sort().map((name) => [name, Math.max(f[name] ?? 0, h[name] ?? 0)]));
  const want = pick ? { ...join, B: (join.B ?? 0) + 1 } : cell === "same content" ? join : cell === "file covers" && strategy === "newer-wins" ? f : h;
  return JSON.stringify(want) === after;
};
check(`${grid.length} cells with a choice or none: the vector after`, grid.every(vector), JSON.stringify(grid.find((each) => !vector(each))));
check("a choice of the file or of here is what the row then says", grid.every(({ pick, row }) => !pick || row === (pick === "local" ? "here" : "file")));
const silent = own.filter(({ why, product }) => why && !product);
check(`the product itself does not list ${silent.length} of the cells that must be listed: all of them titles of knowledge pages`, silent.length > 0 && silent.every(({ table }) => table === "knowledge_pages"));
const [byTime] = await runAll([{ kind: "directed", name: "timeOnly", rule: "none", count: 2 }]);
check(`the product as it is, merge, equal content under a later time: lists ${byTime.timeOnly.length} of 5 tables (${byTime.timeOnly.join(", ")})`, byTime.timeOnly.length > 0);
for (const [decision, list] of group(answers, (each) => (each.decision ? "wrong" : "right"))) {
  const found = list.flatMap((each) => each.found);
  const cases = list.reduce((n, each) => n + each.cases, 0);
  if (decision === "right") check(`${cases} pairs of vectors (4 × 4, equal or other content, both modes): an empty vector never decides, two first versions never do`, found.length === 0, found[0]);
  else check(`wrong version, a diverged row is applied: ${found.length} pairs red, e.g. ${found[0]}`, found.length > 0);
}
finish();
