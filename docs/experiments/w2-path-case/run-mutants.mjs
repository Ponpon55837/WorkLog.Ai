// node docs/experiments/w2-path-case/run-mutants.mjs [--shard 1/4]
// Each mutant is the design with more lines replaced; the same cases and histories must find a difference in it.
import console from "node:console";
import process from "node:process";
import { parseArgs } from "node:util";
import { firstDifference } from "./histories.mjs";
import { DESIGN, PATHS, readerWith, SERVICE } from "./prototype.mjs";

const EXACT_SCOPE = '{ index: "idx_session_paths_exact", where: "exact_hash = ? AND project_id = ? AND path_exact = ?", parameters }';
const TOLD = 'const told = rows.length > 1 || (mode === "exact" && rows.some((row) => row.path !== match));';
const KEY_SCOPE = 'this.pathScope(projectId, "key", mode === "exact" ? pathKey(match) : match)';

const MUTANTS = [
  ["(control) the design", []],
  ["exact never tells (the product today)", [[SERVICE, TOLD, 'const told = mode === "key" && rows.length > 1;']]],
  ["exact tells only what has two recorded spellings", [[SERVICE, TOLD, "const told = rows.length > 1;"]]],
  ["exact tells its own single spelling", [[SERVICE, TOLD, 'const told = rows.length > 1 || mode === "exact";']]],
  ["key tells a single spelling", [[SERVICE, TOLD, "const told = rows.some((row) => row.path !== match);"]]],
  [
    "spellings count head rows only",
    [[SERVICE, "WHERE key_hash = ? AND project_id = ? AND path_key = ?", "WHERE key_hash = ? AND key_head = 1 AND project_id = ? AND path_key = ?"]],
  ],
  ["spellings of the exact text as a key", [[SERVICE, 'mode === "exact" ? pathKey(match) : match);', "match);"]]],
  ["long spellings may pass the budget", [[SERVICE, "spelled.spellings.pop();", "return false;"]]],
  ["more spellings than shown are not said", [[SERVICE, "moreSpellings: spellings.length > SPELLINGS_SHOWN", "moreSpellings: false"]]],
  ["totals of the key in exact", [[SERVICE, "this.totalsOf(chosen ? scope : undefined)", `this.totalsOf(chosen ? ${KEY_SCOPE} : undefined)`]]],
  [
    "newest Sessions of the key in exact",
    [[SERVICE, "const read = chosen ? this.pathRows(scope, undefined, limit + 1) : [];", `const read = chosen ? this.pathRows(${KEY_SCOPE}, undefined, limit + 1) : [];`]],
  ],
  [
    "attention of the key in exact",
    [[SERVICE, "? this.pathRows(scope, [new Date(", `? this.pathRows(${KEY_SCOPE}, [new Date(`]],
  ],
  [
    "exact without a record falls back to the key",
    [[SERVICE, "const scope = this.pathScope(projectId, mode, match);\n        const read", `const own = this.pathScope(projectId, mode, match);\n        const scope = this.pathRows(own, undefined, 1).length > 0 ? own : ${KEY_SCOPE};\n        const read`]],
  ],
  ["exact trusts the hash alone", [[SERVICE, EXACT_SCOPE, EXACT_SCOPE.replace("path_exact = ?", "? IS NOT NULL")]]],
  [
    "two exact spellings in one call are one answer",
    [
      [SERVICE, "if (!histories.has(match))", "if (!histories.has(pathKey(match)))"],
      [SERVICE, "histories.set(match, this", "histories.set(pathKey(match), this"],
    ],
  ],
  [
    "the cursor does not name its mode",
    [
      [SERVICE, "filter: { projectId, mode, path: match }", "filter: { projectId, path: match }"],
      [SERVICE, "const filter = { projectId, mode, path: candidate.match };", "const filter = { projectId, path: candidate.match };"],
    ],
  ],
  [
    "the cursor does not name its path",
    [
      [SERVICE, "filter: { projectId, mode, path: match }", "filter: { projectId, mode }"],
      [SERVICE, "const filter = { projectId, mode, path: candidate.match };", "const filter = { projectId, mode };"],
    ],
  ],
  ["exact folds case", [[PATHS, 'const match = mode === "exact" ? shown : pathKey(shown);', "const match = pathKey(shown);"]]],
  ["exact keeps the separators as written", [[PATHS, "const shown = pathExact(form);", 'const shown = mode === "exact" ? form : pathExact(form);']]],
  ["rename hints of the key in exact", [[PATHS, 'const same = mode === "exact" ? (path) => path : pathKey;', "const same = pathKey;"]]],
];

const { values } = parseArgs({ args: process.argv.slice(2), options: { shard: { type: "string", default: "1/1" } } });
const [part, parts] = values.shard.split("/").map(Number);
const seeds = Array.from({ length: 12 }, (_, index) => index);
let wrong = 0;
for (const [index, [name, edits]] of MUTANTS.entries()) {
  if (index % parts !== part - 1) continue;
  let found;
  try {
    found = firstDifference(await readerWith([...DESIGN, ...edits]), seeds);
  } catch (error) {
    if (/Not exactly once/.test(error.message)) throw error;
    found = `throws ${error.message}`;
  }
  const good = (found === undefined) === (index === 0);
  if (!good) wrong += 1;
  console.log(`${good ? "ok  " : "FAIL"} ${name}: ${found?.slice(0, 220) ?? "no difference"}`);
}
process.exitCode = wrong > 0 ? 1 : 0;

