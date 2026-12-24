// Copied from docs/experiments/p27-report-source-change/report.mjs at 81663446aba2d3f872d041a05bdcfabf3c58ad40.
// Printing and exit codes shared by the runners: 0 all as stated, 1 something is not, 2 the script itself failed.
import process from "node:process";

let failures = 0;
const started = process.hrtime.bigint();

export function check(name, passed, detail = "") {
  if (!passed) failures += 1;
  console.log(`${passed ? "ok  " : "FAIL"} ${name}${detail ? `：${detail}` : ""}`);
}

/** Sources judged wrongly: a false alarm, a miss, or "unknown". A `target` of null cannot be decided and is not judged. */
export function judge(answers, target) {
  const count = { alarm: 0, miss: 0, unknown: 0 };
  answers.forEach((answer, index) => {
    if (target[index] === null) return;
    if (answer === "unknown") count.unknown += 1;
    else if (answer === "changed" && !target[index]) count.alarm += 1;
    else if (answer === "same" && target[index]) count.miss += 1;
  });
  return count;
}

export function table(header, rows) {
  console.log(`| ${header.join(" | ")} |`);
  console.log(`| ${header.map(() => "---").join(" | ")} |`);
  for (const row of rows) console.log(`| ${row.join(" | ")} |`);
  console.log("");
}

export function finish() {
  const seconds = Number(process.hrtime.bigint() - started) / 1e9;
  console.log(
    `\n${failures === 0 ? "全部符合" : `${failures} 項不符`}（Node ${process.version}，${process.platform} ${process.arch}，${seconds.toFixed(1)} 秒）`,
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

process.on("uncaughtException", (error) => {
  console.error(error);
  process.exit(2);
});
