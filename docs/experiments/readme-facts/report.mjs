/*
 * Joins what compare.mjs wrote for one tier into `results-<tier>.json` beside this file and prints it as one table.
 * `node report.mjs --work=<directory> --tier=S`
 */
import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const option = (name) =>
  process.argv
    .slice(2)
    .find((argument) => argument.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
const tier = option("tier");
const read = (stage) => JSON.parse(readFileSync(join(option("work"), tier, `${stage}.json`), "utf8"));

/** Below this share of the old median a change is told as none: the medians of one build move about as much by themselves. */
const SAME_WITHIN = 0.1;
/** Only splits the table into two groups. Nobody was asked whether a difference of this size shows. */
const SPLIT_MS = 100;

function row(item, old, current) {
  const change = current.median - old.median;
  const share = change / old.median;
  const direction = Math.abs(share) < SAME_WITHIN ? "差不多" : change < 0 ? "變快" : "變慢";
  const split = Math.abs(change) < SPLIT_MS ? "不到 100 ms" : "100 ms 以上";
  const signed = (value, digits) => `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;
  const cells = [
    item,
    `${old.median}／${old.slowest}`,
    `${current.median}／${current.slowest}`,
    `${signed(share * 100, 0)}%`,
    signed(change, 1),
    direction,
    split,
  ];
  return `| ${cells.join(" | ")} |`;
}

const { machine, builds, rows, start, sizes } = read("start");
const agent = read("agent");
const http = read("http");
const screen = read("screen");
const results = {
  machine,
  builds,
  tier,
  rows,
  start,
  sizes,
  agent: { connect: agent.connect, operations: agent.agent, answerCharacters: agent.answerCharacters },
  http: { requests: http.api, answerCharacters: http.answerCharacters },
  screen: { operations: screen.screen, asked: screen.asked },
};
writeFileSync(
  fileURLToPath(new URL(`results-${tier}.json`, import.meta.url)),
  `${JSON.stringify(results, null, 2)}\n`,
);

const timed = (table) => Object.entries(table).filter(([item]) => !item.startsWith("（"));
console.log("| 項目 | 舊版 中位／最慢 ms | 新版 中位／最慢 ms | 變化 | 差 ms | 判讀 | 差距 |");
console.log("| --- | --- | --- | --- | --- | --- | --- |");
console.log(row("平常啟動", start.old, start.again));
for (const table of [screen.screen, http.api, agent.agent])
  for (const [item, { old, new: current }] of timed(table)) console.log(row(item, old, current));
