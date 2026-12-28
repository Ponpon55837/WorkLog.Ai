// Grades the kept streams again with grade.mjs as it is now, writes the verdicts and prints those that changed:
// `node regrade.mjs <worlds> <old worlds> <raw> <results.jsonl>`.
import console from "node:console";
import process from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { transcript } from "../comprehension-p3/subject.mjs";
import { GRADERS } from "./grade.mjs";

const [worlds, oldWorlds, raw, results] = process.argv.slice(2, 6).map((path) => resolve(path));

function regraded(record) {
  const { id, version, question, ended } = record;
  if (ended !== "success") return record;
  const scenario = join(version === "base" ? oldWorlds : worlds, scenarioFolder(question));
  const world = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
  const run = transcript(readFileSync(join(raw, scenarioFolder(id), "stream.jsonl"), "utf8"));
  const verdict = GRADERS[question](run, { world });
  if (verdict !== record.verdict) console.log(`${id}: ${record.verdict} → ${verdict}`);
  return { ...record, verdict };
}

const records = readFileSync(results, "utf8")
  .trim()
  .split("\n")
  .map((line) => regraded(JSON.parse(line)));
writeFileSync(results, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
console.log(`${records.length} graded`);
