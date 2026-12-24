#!/usr/bin/env node
// Domain boundaries of packages/storage/src against ledger.txt (not part of CI yet). Needs `pnpm build`: the schema is
// a fresh database made by packages/storage/dist.
//   node scripts/storage-boundaries/check.mjs             compare the measurement with the ledger and its history
//   node scripts/storage-boundaries/check.mjs --write     regenerate the ledger
//   node scripts/storage-boundaries/check.mjs --report    files and their categories, counts, matrix, cost
//   --root <dir>   judge that checkout's source and ledger (the schema still comes from this one)
import console from "node:console";
import { writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { ledgerProblems } from "./ratchet.mjs";
import { openSchema, scan } from "./scan.mjs";

const LEDGER = "scripts/storage-boundaries/ledger.txt";
const repository = resolve(import.meta.dirname, "../..");
const { values } = parseArgs({
  options: { root: { type: "string" }, write: { type: "boolean" }, report: { type: "boolean" } },
});
const root = resolve(values.root ?? repository);

const schema = await openSchema(repository);
const result = scan(join(root, "packages/storage/src"), schema);
schema.close();

const count = (items, key) => {
  const found = new Map();
  for (const item of items) found.set(key(item), (found.get(key(item)) ?? 0) + 1);
  return [...found].sort(([a], [b]) => a.localeCompare(b));
};
const report = () => {
  const { category, users, edges, reads, statements } = result;
  console.log("## files (category, rule)");
  for (const [file, { value, rule }] of category) console.log(`${file}\t${value}\t${rule}`);
  console.log("## unclassified (imported by)");
  for (const [file, { value }] of category)
    if (value === "?")
      console.log(`${file}\t${[...new Set(users.get(file).map((u) => category.get(u).value))].join(",")}`);
  console.log("## categories");
  for (const [name, n] of count(category.values(), (c) => c.value)) console.log(`${name}\t${n}`);
  console.log("## ledger entries by kind");
  const kind = (key) => {
    const [first, , third, fourth] = key.split(" ");
    if (first !== "sql") return first;
    return third === "write" ? "sql write" : `sql read ${fourth.endsWith(".*") ? "*" : "column"}`;
  };
  for (const [name, n] of count(result.keys, kind)) console.log(`${name}\t${n}`);
  console.log("## cross-category imports (legal | illegal downward | illegal upward or sideways; value or type)");
  const way = (e) => `${e.legal ? "legal" : e.down ? "down" : "up-or-side"} ${e.typeOnly ? "type" : "value"}`;
  for (const [name, n] of count(edges, way)) console.log(`${name}\t${n}`);
  console.log("## content reads: reader domain -> owner domain (entries)");
  const unique = [...new Map(reads.map((r) => [r.key, r])).values()];
  for (const [name, n] of count(unique, (r) => `${r.reader} -> ${r.owner}`)) console.log(`${name}\t${n}`);
  console.log("## SQL of files that are not a domain's, on domain tables (not judged)");
  for (const [name, files] of result.exempt) console.log(`${name}\t${files.size}\t${[...files].sort().join(" ")}`);
  console.log("## cross-domain reads in a statement with a hole the source cannot follow");
  for (const line of result.openReads) console.log(line);
  console.log("## cost");
  console.log(`files\t${category.size}`);
  console.log(`statements\t${statements.length}`);
  console.log(`compiled\t${statements.filter((s) => s.compiled).length}`);
  console.log(`milliseconds\t${Math.round(result.milliseconds)}`);
  console.log(`authorizer differences\t${result.differences.length}`);
  console.log(
    `assembly files\t${[...category.keys()]
      .filter((f) => category.get(f).value === "assembly")
      .map((f) => posix.basename(f))
      .join(" ")}`,
  );
};

if (values.report) report();
if (values.write) {
  const header =
    "# Generated: node scripts/storage-boundaries/check.mjs --write. It only shrinks; do not edit by hand.";
  writeFileSync(join(root, LEDGER), `${[header, ...[...result.keys].sort()].join("\n")}\n`);
  console.log(`${result.keys.size} entries written to ${LEDGER}.`);
}
const problems = [
  ...result.differences.map((line) => `authorizer sees a use the scan misses: ${line}`),
  ...result.refused.map((line) => `table position is neither a name nor a hole: ${line}`),
  ...(values.write || values.report ? [] : ledgerProblems(root, LEDGER, result.keys)),
];
for (const problem of problems) console.error(`FAIL ${problem}`);
if (problems.length > 0) process.exitCode = 1;
else if (!values.write && !values.report) console.log(`Storage boundaries: ${result.keys.size} entries, none new.`);
