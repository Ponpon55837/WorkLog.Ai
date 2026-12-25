// Wrong versions of the prototype, each one edit of the built files of a copy, and which fixed case catches it.
// Usage: node run-mutants.mjs <prototype build> <scratch folder>
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [prototype, scratch] = process.argv.slice(2).map((path) => resolve(path));
const CONTEXT = "packages/storage/dist/context-recall-service.js";
const SEARCH = "packages/storage/dist/search-repository.js";
const SERVER = "apps/mcp/dist/server.js";
const mutants = [
  ["M1 counts within the 20-record window", SEARCH, "for (const entry of ordered)\n            matches", "for (const entry of ordered.slice(0, options.limit))\n            matches"],
  ["M2 counts before trimming only", CONTEXT, "    if (!matched)\n        return;\n    for (const [type, section, readWith]", "    if (!matched || matched.done)\n        return;\n    matched.done = true;\n    for (const [type, section, readWith]"],
  ["M3 hint and list look at the window only (no floor)", CONTEXT, "floorPerType: RELEVANT_LIMIT,", ""],
  ["M4 floor for Knowledge only", SEARCH, '(P3_SPEC ? ["knowledge"] : ["session", "knowledge"])', '["knowledge"]'],
  ["M5 a record shown under recent* is still counted", CONTEXT, "...relevant.sessions, ...context.recentSessions,", "...relevant.sessions,"],
  ["M6 counts records under the coverage threshold", SEARCH, "for (const entry of ordered)\n            matches[entry.doc.type].set(entry.doc.id, isConfidentEntry(entry));", "for (const entry of ordered)\n            matches[entry.doc.type].set(entry.doc.id, isConfidentEntry(entry));\n        for (const doc of docs.values())\n            if (!matches[doc.type].has(doc.id))\n                matches[doc.type].set(doc.id, false);"],
  ["M7 cut query words are not said", CONTEXT, 'read.completeness.state !== "complete" || read.termHitsTruncated === true', 'read.completeness.state !== "complete"'],
  ["M8 the scoped work_recall drops the field", SERVER, "hits: hits.map(withoutProjectFields),\n                ...(result.omitted ? { omitted: result.omitted } : {}),", "hits: hits.map(withoutProjectFields),"],
  ["M9 titles are named without looking at the budget", CONTEXT, "if (servedLength(context) <= limit)\n                    continue;", "continue;"],
  ["M10 recall ignores types", CONTEXT, "types: input.types,", ""],
];
for (const [name, file, from, to] of mutants) {
  const copy = join(scratch, "mutant");
  rmSync(copy, { recursive: true, force: true });
  cpSync(prototype, copy, { recursive: true, verbatimSymlinks: true });
  const path = join(copy, file);
  const source = readFileSync(path, "utf8");
  if (source.split(from).length !== 2) {
    console.log(`${name}: NOT APPLIED (${source.split(from).length - 1} places)`);
    continue;
  }
  writeFileSync(path, source.replace(from, () => to));
  const run = spawnSync(process.execPath, [join(here, "cases.mjs")], { env: { ...process.env, WI_REPO: copy }, encoding: "utf8" });
  const red = run.stdout.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2));
  console.log(`${name}: ${run.status === 0 ? "SURVIVED" : `red: ${red.join("; ") || run.stderr.split("\n")[4]}`}`);
  rmSync(copy, { recursive: true, force: true });
}
