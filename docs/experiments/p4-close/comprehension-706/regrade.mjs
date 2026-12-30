// Judges the words of kept answers again with grade.mjs: `node regrade.mjs <results.jsonl>`. The file keeps no responses,
// so what a run met and which folder it read stay as judged while it ran: "unclear" stays, and the operations of a
// verdict that changes are printed to be read.
import console from "node:console";
import process from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { GRADERS } from "./grade.mjs";

const file = process.argv[2];
const RESPONSES = {
  p: '{"hits":[],"completeness":{"state":"pending"}}',
  other: '{"outcome":"skipped"}',
};
const subject = { world: { request: { projectRoot: "" } } };
const records = readFileSync(file, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
for (const record of records) {
  if (record.verdict === "unclear") continue;
  // Its last operation stands for the one that met the response: w4 asks that it was the finalize.
  const op = record.operations.at(-1)?.split(" ")[1];
  const calls = [{ op, text: RESPONSES[record.question[0]] ?? RESPONSES.other }];
  const verdict = GRADERS[record.question]({ calls, answer: record.answer }, subject);
  if (verdict === record.verdict) continue;
  console.log(`${record.id}: ${record.verdict} -> ${verdict} (${record.operations.join(", ")})`);
  record.verdict = verdict;
}
writeFileSync(file, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
const count = (verdict) => records.filter((record) => record.verdict === verdict).length;
console.log(`pass ${count("pass")}, unclear ${count("unclear")}, fail ${count("fail")}`);
