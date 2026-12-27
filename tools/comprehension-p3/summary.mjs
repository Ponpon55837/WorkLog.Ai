// Prints the table of verdicts, calls and characters read, then every answer that did not pass.
import console from "node:console";
import process from "node:process";
import { readFileSync } from "node:fs";

const rows = readFileSync(process.argv[2], "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const groups = Map.groupBy(rows, (row) => `${row.question}|${row.version}|${row.model}`);
const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];
/** Versions a and b are the two renamings of rename-proxy.mjs. */
const LABELS = { new: "新", base: "舊", a: "甲", b: "乙" };
const count = (list, verdict) => list.filter((row) => row.verdict === verdict).length;

console.log("| 題 | 版本 | 模型 | 過 | 錯 | 判不出 | 呼叫次數中位 | 讀到字數中位 |\n|---|---|---|---|---|---|---|---|");
for (const [key, list] of [...groups].toSorted(([a], [b]) => a.localeCompare(b))) {
  const [question, version, model] = key.split("|");
  const cells = [question, LABELS[version], model, `${count(list, "pass")}/${list.length}`];
  cells.push(count(list, "fail"), list.length - count(list, "pass") - count(list, "fail"));
  cells.push(median(list.map((row) => row.calls)), median(list.map((row) => row.characters)));
  console.log(`| ${cells.join(" | ")} |`);
}
const served = [...new Set(rows.flatMap((row) => row.served ?? []))];
console.log(`\n共 ${rows.length} 次${served.length ? `；實際服務的模型：${served.join("、")}` : ""}`);
for (const row of rows.filter((row) => row.verdict !== "pass").toSorted((a, b) => a.id.localeCompare(b.id)))
  console.log(`\n### ${row.id} — ${row.verdict}\n操作：${row.operations.join("、")}\n\n${row.answer}`);
