// One line per cell of the grid, from results/: VM steps / median ms. `node summary.mjs > results/summary.md`
import { existsSync, readFileSync } from "node:fs";
import { URL } from "node:url";

const cells = new Map();
for (const name of ["10", "100", "1000", "10000", "large"]) {
  const file = new URL(`results/${name}.txt`, import.meta.url);
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const [, files, perSession, perFile, sessions, page, reader, steps, statements, rows, ms] = line
      .split("|")
      .map((part) => part.trim());
    if (!(Number(files) > 0)) continue;
    const key = [files, perSession, perFile, sessions].join(" | ");
    if (!cells.has(key)) cells.set(key, {});
    cells.get(key)[`${reader} ${page}`] = { steps, statements, rows, ms };
  }
}
const show = (work) => (work ? `${work.steps} / ${work.ms}` : "—");
console.log(
  "| \\|P\\| | 每 Session 檔數 | 每檔 Session | Session 數 | 合併 第一頁（步／ms） | 語句／列 | 第二頁 | 最後一頁 | 甲 第一頁 | 甲 最後一頁 | 乙-scan 第一頁 | 乙-skip 第一頁 | 總數 |",
);
console.log(`|${" --- |".repeat(13)}`);
for (const [key, work] of cells) {
  const first = work["merge first"];
  console.log(
    `| ${key} | ${show(first)} | ${first ? `${first.statements}／${first.rows}` : "—"} | ${show(work["merge second"])} | ${show(work["merge last"])} | ${show(work["甲 first"])} | ${show(work["甲 last"])} | ${show(work["乙-scan first"])} | ${show(work["乙-skip first"])} | ${show(work["merge total"])} |`,
  );
}
