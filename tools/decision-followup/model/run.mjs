// `node run.mjs [histories]`: every scheme on the same random histories, and whether the wrong ones are caught.
import console from "node:console";
import process from "node:process";
import { compare } from "./compare.mjs";
import { SCHEMES } from "./schemes.mjs";

const histories = Number(process.argv[2] ?? 20_000);
const totals = compare(
  SCHEMES,
  Array.from({ length: histories }, (_, at) => at + 1),
);
const share = (part, whole) => `${((100 * part) / whole).toFixed(2)}%`;

console.log(`${histories} histories`);
console.log("| 方案 | 讀取 | 答對 | 分不出來 | 沒做完說成做完 | 做完說成沒做完 | 其他答錯 | 出錯的歷史 | 兩台不同 |");
console.log("|---|---|---|---|---|---|---|---|---|");
for (const [name, total] of Object.entries(totals)) {
  const { reads, right, unknown, falseDone, falseOpen, otherWrong, wrongHistories, apart } = total;
  const cells = [reads, share(right, reads), share(unknown, reads), falseDone, falseOpen, otherWrong, wrongHistories];
  console.log(`| ${[name, ...cells, apart].join(" | ")} |`);
}
const failed = Object.entries(SCHEMES).filter(([name, { kind }]) => {
  const { wrongHistories, apart } = totals[name];
  return (kind === "right" && wrongHistories + apart > 0) || (kind === "wrong" && wrongHistories === 0);
});
for (const [name] of failed) console.log(`不符預期：${name}`, JSON.stringify(totals[name].firstWrong));
process.exitCode = failed.length ? 1 : 0;
