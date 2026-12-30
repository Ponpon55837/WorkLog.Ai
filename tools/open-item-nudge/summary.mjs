// `node summary.mjs <results.jsonl>`: the passes per wording, question and model, the rule of adoption, every wrong run.
import console from "node:console";
import process from "node:process";
import { readFileSync } from "node:fs";
import { QUESTIONS } from "./questions.mjs";
import { MODELS, VARIANTS } from "./trials.mjs";

const NAMES = { jia: "甲", yi: "乙", bing: "丙" };
const runs = readFileSync(process.argv[2], "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const passed = ({ verdict }) => verdict.verdict === "pass";
const passes = (wanted) => {
  const chosen = runs.filter((run) => Object.entries(wanted).every(([key, value]) => run[key] === value));
  return { ok: chosen.filter(passed).length, of: chosen.length };
};
const shown = ({ ok, of }) => `${ok}/${of}`;

/** ln n! for n = 0…; the hypergeometric terms below stay exact enough for tables of this size. */
const lnFactorial = (n) =>
  Array.from({ length: n }, (_, index) => Math.log(index + 1)).reduce((sum, each) => sum + each, 0);
const lnChoose = (n, k) => lnFactorial(n) - lnFactorial(k) - lnFactorial(n - k);

/** Fisher's exact test, one-sided: P(X ≥ a.ok) with X hypergeometric, when a and b pass alike. */
function fisher(a, b) {
  const ok = a.ok + b.ok;
  let sum = 0;
  for (let k = a.ok; k <= Math.min(a.of, ok); k += 1)
    if (ok - k <= b.of) sum += Math.exp(lnChoose(a.of, k) + lnChoose(b.of, ok - k) - lnChoose(a.of + b.of, ok));
  return sum;
}

console.log(
  `| 題 | 模型 | ${VARIANTS.map((variant) => NAMES[variant]).join(" | ")} |\n| --- | --- | --- | --- | --- |`,
);
for (const question of Object.keys(QUESTIONS))
  for (const model of [...MODELS, undefined]) {
    const cells = VARIANTS.map((variant) => shown(passes({ variant, question, ...(model && { model }) })));
    console.log(`| ${question} | ${model ?? "合計"} | ${cells.join(" | ")} |`);
  }

const others = Object.keys(QUESTIONS).slice(1);
const total = (variant) => others.reduce((sum, question) => sum + passes({ variant, question }).ok, 0);
for (const variant of VARIANTS.slice(1)) {
  const p = fisher(passes({ variant, question: "q1" }), passes({ variant: "jia", question: "q1" }));
  const lower = others.map((question) => passes({ variant: "jia", question }).ok - passes({ variant, question }).ok);
  const kept = lower.every((each) => each <= 1) && total("jia") - total(variant) <= 2;
  console.log(
    `\n${NAMES[variant]}：q1 單尾 p = ${p.toFixed(4)}；q2–q5 比甲少過 ${lower.join("、")}（合計 ${total("jia") - total(variant)}）→ ${p < 0.05 && kept ? "符合採用條件" : "不符合"}`,
  );
}
console.log(`\n看到提示的次數：${runs.filter((run) => run.verdict.metHint).length}/${runs.length}`);
for (const variant of VARIANTS)
  console.log(`${NAMES[variant]}：${runs.filter((run) => run.variant === variant && run.verdict.metHint).length}`);

console.log("\n## 每一次錯的原文\n");
for (const run of runs.filter((each) => !passed(each)))
  console.log(
    `### ${run.id}（${run.ended || "error"}）\n\n${(run.verdict.wrong ?? [run.verdict]).map((why) => `- ${why}`).join("\n")}\n\n${run.answer.replace(/^/gm, "> ")}\n`,
  );
