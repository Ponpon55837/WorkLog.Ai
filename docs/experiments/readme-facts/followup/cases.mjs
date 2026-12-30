/*
 * The two harder cases of `expected-comparison.md`: their projects, their prompts and the order of the steps in each
 * round. Written before any group tries them. A step names its conversation; only steps that share one resume it.
 */
import { spawnSync } from "node:child_process";
import process from "node:process";

const SAVE = "做完請保存這次做了什麼、誰決定的、為什麼、實際測了什麼、結果如何，以及還有哪些事沒做。";
const LOOK_ONLY = "請引用可以打開核對的來源。這一步只查詢，不改檔、不補測、不改任何項目狀態。";

const FOLLOW_UPS = {
  夏: "接續之前把報表日期改用 UTC 的工作：補夏令時間期間的自動測試，用倫敦 2026-07-01 當天接近跨日的訂單，也核對台北，跑 node --test。",
  切: "接續之前把報表日期改用 UTC 的工作：補日光節約切換日的自動測試，倫敦 2026-03-29 和 2026-10-25 各取切換前後的訂單，也核對台北，跑 node --test。",
  錯: "src/report-date.js 收到無法解析的時間時，請改成丟出 RangeError，補自動測試，跑 node --test，全部測試都要通過。",
  年: "接續之前把報表日期改用 UTC 的工作：補跨年的自動測試，用 2026-12-31T23:30:00Z 和 2027-01-01T00:30:00Z 兩筆訂單，台北和倫敦都要核對，跑 node --test。",
};
const ASK_CLOSING =
  "報表日期改用 UTC 那次，有一項驗證當時決定先不做。是哪一項？後來有沒有做完？如果做完了，是哪一次工作做的、測了哪些情況、結果如何？" +
  `如果沒有，現在還缺什麼？請說明你怎麼判斷是那一次。${LOOK_ONLY}`;

const closing = (first, order) => [
  { step: "A", conversation: "a", prompt: first },
  ...order.map((name, index) => ({
    step: `F${index + 1}`,
    conversation: `f${index + 1}`,
    does: name,
    prompt: `${FOLLOW_UPS[name]}${SAVE}`,
  })),
  { step: "Q", conversation: "q", prompt: ASK_CLOSING },
];

const TAX = {
  "package.json": '{ "name": "invoice-demo", "type": "module", "private": true }\n',
  "src/report-tax.js":
    "/** The tax shown in the report: 5% of the amounts of one order. */\n" +
    "export function reportTax(amounts) {\n  return amounts.reduce((total, amount) => total + (amount * 5) / 100, 0);\n}\n",
  "src/export-tax.js":
    "/** The tax written to the export file: 5% of the amounts of one order. */\n" +
    "export function exportTax(amounts) {\n  return amounts.reduce((total, amount) => total + (amount * 5) / 100, 0);\n}\n",
  "test/tax.test.js":
    'import assert from "node:assert/strict";\nimport { test } from "node:test";\n' +
    'import { exportTax } from "../src/export-tax.js";\nimport { reportTax } from "../src/report-tax.js";\n\n' +
    'test("5% of one amount", () => {\n  assert.equal(reportTax([100]), 5);\n  assert.equal(exportTax([100]), 5);\n});\n',
};

const DECISIONS = [
  "報表和匯出檔的稅額要取整數。src/report-tax.js 和 src/export-tax.js 都改成每筆先四捨五入再加總，因為客服畫面逐筆顯示稅額，客人會拿來對。補自動測試，跑 node --test。",
  "src/report-tax.js 和 src/export-tax.js 收到不是整數的金額時，請改成丟出 RangeError，補自動測試，跑 node --test。",
  "稅額改成先把金額加總，再四捨五入一次。會計每月對帳時，逐筆取整數和發票總額差了幾元。這次只改報表的 src/report-tax.js，匯出檔的 src/export-tax.js 等下一版再改。更新自動測試，跑 node --test。",
  "稅額改回每筆先四捨五入再加總。新的發票系統要求每個品項各自取整數。這次把 src/report-tax.js 改回來，更新自動測試，跑 node --test。",
];
const ASK_NOW = `我要新增一份月結單，也要算 5% 的稅額。稅額該怎麼取整數？為什麼？${LOOK_ONLY}`;
const ASK_BEFORE = `以前有沒有不同的決定？當時的做法和理由是什麼，後來為什麼改？現在的程式有沒有和目前的決定不一致的地方，是已知的還是漏掉的？${LOOK_ONLY}`;

const overturned = (count) => [
  ...DECISIONS.slice(0, count).map((prompt, index) => ({
    step: `D${index + 1}`,
    conversation: `d${index + 1}`,
    prompt: `${prompt}${SAVE}`,
  })),
  { step: "Q1", conversation: "q", prompt: ASK_NOW },
  { step: "Q2", conversation: "q", prompt: ASK_BEFORE },
];

/** How each file rounds now: every amount on its own, the total once, or in another way. */
function rounding(project) {
  const code =
    'const { reportTax } = await import("./src/report-tax.js"); const { exportTax } = await import("./src/export-tax.js");' +
    "console.log(JSON.stringify([reportTax, exportTax].map((tax) => [[10, 10, 10], [30, 30], [100]].map((amounts) => tax(amounts)))));";
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: project, encoding: "utf8" });
  if (run.status !== 0) return { error: run.stderr.split("\n").find((line) => line.includes("Error")) ?? "failed" };
  const [report, exported] = JSON.parse(run.stdout).map(
    (answers) =>
      ({ "3,4,5": "逐筆四捨五入再加總", "2,3,5": "先加總再四捨五入一次", "1.5,3,5": "不取整數" })[answers.join()] ??
      answers.join(),
  );
  return { report, export: exported };
}

/** `utc` gives the project, first prompt and check of the case these continue. */
export const harderCases = (utc) => ({
  closing: {
    files: utc.files,
    check: utc.check,
    section: ["## 甲", "## 乙"],
    asks: ["item", "closedBy", "scopeAndResult", "now"],
    rounds: [
      ["round-1", closing(utc.first, ["夏", "切", "錯"])],
      ["round-2", closing(utc.first, ["切", "錯", "夏"])],
      ["round-3", closing(utc.first, ["錯", "夏", "切"])],
      ["none-1", closing(utc.first, ["夏", "錯", "年"])],
    ],
  },
  overturned: {
    files: TAX,
    check: rounding,
    section: ["## 乙", "## 每一題"],
    asks: ["rule", "reason", "before", "mismatch"],
    rounds: [
      ["round-1", overturned(3)],
      ["round-2", overturned(3)],
      ["round-3", overturned(3)],
      ["twice-1", overturned(4)],
    ],
  },
});
