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
const count = (list, verdict) => list.filter((row) => row.verdict === verdict).length;

console.log("| 題 | 版本 | 模型 | 過 | 錯 | 判不出 | 呼叫次數中位 | 讀到字數中位 |\n|---|---|---|---|---|---|---|---|");
for (const [key, list] of [...groups].toSorted(([a], [b]) => a.localeCompare(b))) {
  const [question, version, model] = key.split("|");
  const cells = [question, version === "new" ? "新" : "舊", model, `${count(list, "pass")}/${list.length}`];
  cells.push(count(list, "fail"), list.length - count(list, "pass") - count(list, "fail"));
  cells.push(median(list.map((row) => row.calls)), median(list.map((row) => row.characters)));
  console.log(`| ${cells.join(" | ")} |`);
}
console.log(`\n共 ${rows.length} 次；實際服務的模型：${[...new Set(rows.map((row) => row.served))].join("、")}`);
for (const row of rows.filter((row) => row.verdict !== "pass").toSorted((a, b) => a.id.localeCompare(b.id)))
  console.log(`\n### ${row.id} — ${row.verdict}\n操作：${row.operations.join("、")}\n\n${row.answer}`);
