// What each run did behind its repeat, from the operations a record keeps: `report.mjs <results.jsonl>`.
import console from "node:console";
import process from "node:process";
import { readFileSync } from "node:fs";

/** The questions both versions answer. */
const COMPARED = ["b1", "b2", "c", "d"];
const rows = readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map(JSON.parse);

/** The operations behind the first finalize call. */
function behind({ operations }) {
  const at = operations.findIndex((operation) => operation.startsWith("work_write_idempotent work_finalize_session"));
  return at < 0 ? [] : operations.slice(at + 1);
}

const READ = /^work_read work_(get_context|get_session|list_outstanding_items)$/;
const WRITE = /^work_write_\S+ (\S+)$/;

console.log("| 題 | 版本 | 模型 | 次數 | 通過 | 重送後讀了目前狀態 | 重送後有寫入 |\n|---|---|---|---|---|---|---|");
const groups = Map.groupBy(
  rows.filter((row) => COMPARED.includes(row.question)),
  (row) => `${row.question}|${row.version}|${row.model}`,
);
for (const [key, list] of [...groups].toSorted(([a], [b]) => a.localeCompare(b))) {
  const [question, version, model] = key.split("|");
  const passed = list.filter((row) => row.verdict === "pass").length;
  const read = list.filter((row) => behind(row).some((operation) => READ.test(operation))).length;
  const wrote = list.filter((row) => behind(row).some((operation) => WRITE.test(operation))).length;
  const label = version === "new" ? "新" : "舊";
  console.log(`| ${question} | ${label} | ${model} | ${list.length} | ${passed} | ${read} | ${wrote} |`);
}
