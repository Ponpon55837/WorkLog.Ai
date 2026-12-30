/* node report.mjs <results.jsonl> : medians, ranges, ratios and the base-against-base noise, as markdown tables. */
import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";

const rows = readFileSync(process.argv[2], "utf8").trim().split("\n").map(JSON.parse);
const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const spread = (values, digits) =>
  `${median(values).toFixed(digits)} (${Math.min(...values).toFixed(digits)}–${Math.max(...values).toFixed(digits)})`;

const byName = Map.groupBy(rows, (r) => `${r.name}|${r.base.slice(0, 8)}|${r.head.slice(0, 8)}`);
const metrics = [
  ["時間 ms", 0, (r) => r.ms, 1.15],
  ["尖峰 MiB", 0, (r) => r.peakKiB / 1024, 1.1],
];
for (const [label, digits, value, limit] of metrics) {
  console.log(`\n### ${label}（上限 ${limit}）\n`);
  console.log("| 情境 | n | 基準中位（範圍） | 新版中位（範圍） | 比例 | 基準對基準 | 判定 |");
  console.log("|---|---|---|---|---|---|---|");
  for (const [id, all] of byName) {
    const timed = all.filter((r) => r.round > 0);
    const of = (arm) => timed.filter((r) => r.arm === arm).map(value);
    const [base, head, again] = [of("base"), of("head"), of("base2")];
    if (!base.length || !head.length || !again.length) continue;
    const ratio = median(head) / median(base);
    const noise = median(again) / median(base);
    // Indistinguishable: the difference is within what base against base showed, or the ranges of both overlap it.
    const within = Math.abs(ratio - 1) <= Math.abs(noise - 1);
    const verdict = ratio > limit ? "超標" : within ? "分不出來" : "在上限內";
    console.log(
      `| ${id.split("|")[0]} | ${head.length} | ${spread(base, digits)} | ${spread(head, digits)} | ${ratio.toFixed(2)} | ${noise.toFixed(2)} | ${verdict} |`,
    );
  }
}

console.log("\n### 不受機器影響的數字（插樁單次）\n");
console.log("| 情境 | 語句 基→新 | VM 步 基→新 | 寫入列 基→新 | 匯入結果 新版 加/改/略/衝突 |");
console.log("|---|---|---|---|---|");
for (const [id, all] of byName) {
  const counted = (arm) => all.find((r) => r.round === 0 && r.arm === arm);
  const [a, b] = [counted("base"), counted("head")];
  if (!a || !b) continue;
  const pair = (k) => `${a.counts[k]} → ${b.counts[k]} (${(b.counts[k] / a.counts[k]).toFixed(2)})`;
  const outcome = b.additions === undefined ? "" : `${b.additions}/${b.updates}/${b.skipped}/${b.conflicts}`;
  console.log(`| ${id.split("|")[0]} | ${pair("statements")} | ${pair("vmSteps")} | ${pair("changes")} | ${outcome} |`);
}

console.log("\n### 其他量（中位）\n");
console.log("| 情境 | 版 | 讀檔 ms | 寫入 ms | 開啟 ms | 開啟尖峰 MiB | WAL MiB | DB MiB |");
console.log("|---|---|---|---|---|---|---|---|");
for (const [id, all] of byName) {
  for (const arm of ["base", "head"]) {
    const timed = all.filter((r) => r.round > 0 && r.arm === arm);
    if (!timed.length) continue;
    const m = (f, scale = 1) => {
      const v = timed.map(f).filter((x) => x !== undefined);
      return v.length ? (median(v) / scale).toFixed(0) : "";
    };
    console.log(
      `| ${id.split("|")[0]} | ${arm} | ${m((r) => r.readMs)} | ${m((r) => r.writeMs)} | ${m((r) => r.openMs)} | ${m((r) => r.openPeakKiB, 1024)} | ${m((r) => r.walBytes ?? r.walAtEndBytes, 1 << 20)} | ${m((r) => r.dbBytes, 1 << 20)} |`,
    );
  }
}
