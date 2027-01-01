// Grades the kept runs again with grade.mjs as it is now, writes the verdicts without the models' names and prints
// those that changed: `node regrade.mjs <worlds> <raw> <results.jsonl> <out.jsonl>`.
import console from "node:console";
import process from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { transcript } from "../comprehension-p3/subject.mjs";
import { GRADERS, worldOf } from "./suites.mjs";

const [worlds, raw, results, out] = process.argv.slice(2, 6).map((path) => resolve(path));
const models = new Set();
const shown = ({ verdict, first, indirect }) => [verdict, first, indirect].filter(Boolean).join("/");

function regraded({ served, ...record }) {
  if (served) models.add(served);
  if (record.verdict === "error") return record;
  const scratch = join(raw, scenarioFolder(record.id));
  const run = { ...transcript(readFileSync(join(scratch, "stream.jsonl"), "utf8")), scratch };
  const graded = GRADERS[record.question](run, {
    world: worldOf(worlds, record.question, record.version),
    version: record.version,
  });
  const now = { ...record, ...(typeof graded === "string" ? { verdict: graded } : graded) };
  if (shown(now) !== shown(record)) console.log(`${record.id}: ${shown(record)} → ${shown(now)}`);
  return now;
}

const records = readFileSync(results, "utf8")
  .trim()
  .split("\n")
  .map((line) => regraded(JSON.parse(line)))
  .sort((a, b) => a.id.localeCompare(b.id));
writeFileSync(out, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
console.log(`${records.length} graded; served by ${[...models].join(", ")}`);
