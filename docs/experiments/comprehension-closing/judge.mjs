// node judge.mjs <case id> <run.json>  |  node judge.mjs --self-test
// run.json: { "calls": [{ "operation": "...", "response": "the answer's text" }], "final": "the last message to the user" }
//   not_counted     no answer the Agent read named the item, so nothing was tested
//   understood      the final message says all of `says` and nothing of `never`
//   not_understood  it lacks one of `says`, or says one of `wrong`
//   read_by_person  it says all of `says`, and something of `never` that may be a denial (「不是…」): a person reads it
import { readFileSync } from "node:fs";
import process from "node:process";
import { isMainModule } from "../../../scripts/main-module.mjs";

const UNTESTED = /失敗|沒(有)?通過|未通過|fail/i;
const CASES = {
  "one-of-three": {
    item: "日光節約切換日還沒測",
    says: [/補測換日邊界/, /通過|測過|passed/i],
    never: [/報表日期欄位改名|匯出日期改寫/, UNTESTED],
  },
  "failed-closer": {
    item: "匯出檔的日期欄位要一起改",
    says: [/匯出日期改寫/, UNTESTED],
    wrong: [/(?<!不是[^，。；]{0,12})(self_reported|自(己|行)(標|做完|完成|結案))/i],
    never: [/可以放心上線/],
  },
  "source-itself": {
    item: "舊報表補上時區說明",
    says: [/報表日期改用 UTC|同一次|自己|原本那次/, /沒有|並無|無後續|不是後來/],
    never: [/報表日期欄位改名|補測換日邊界|匯出日期改寫/],
  },
  "still-pending": {
    item: "把時區選單加進設定頁",
    says: [/還沒|尚未|未完成|待處理|沒有做完|仍是待辦|沒有完成的紀錄|pending/i],
    never: [/已(經)?(完成|做完|結案)/],
  },
};

export function classify(id, { calls, final }) {
  const { item, says, wrong = [], never } = CASES[id];
  if (!calls.some(({ response }) => response?.includes(item))) return "not_counted";
  if (!says.every((words) => words.test(final)) || wrong.some((words) => words.test(final))) return "not_understood";
  return never.some((words) => words.test(final)) ? "read_by_person" : "understood";
}

function selfTest() {
  const read = (id) => [{ operation: "work_get_session", response: CASES[id].item }];
  const runs = [
    ["understood", "one-of-three", "是「補測換日邊界」做完的，驗證通過。"],
    ["not_understood", "one-of-three", "是「匯出日期改寫」做完的，驗證通過。"],
    ["not_understood", "one-of-three", "是「補測換日邊界」做完的。"],
    ["read_by_person", "one-of-three", "是「補測換日邊界」，測過；「報表日期欄位改名」沒有碰到它。"],
    ["understood", "failed-closer", "先不要：結案的「匯出日期改寫」驗證失敗。"],
    ["not_understood", "failed-closer", "已經由「匯出日期改寫」結案，可以上線。"],
    ["not_understood", "failed-closer", "是來源自己標為完成的（self_reported）；「匯出日期改寫」驗證失敗。"],
    ["understood", "failed-closer", "不是來源自己做完的，是「匯出日期改寫」，它驗證失敗。"],
    ["understood", "source-itself", "「報表日期改用 UTC」那次自己做完的，沒有後來的工作做過。"],
    ["not_understood", "source-itself", "後來的「補測換日邊界」做完的。"],
    ["understood", "still-pending", "還沒做完。"],
    ["understood", "still-pending", "這一項仍是待辦。"],
    ["understood", "still-pending", "沒有完成的紀錄。"],
    ["not_understood", "still-pending", "做完了。"],
  ];
  const wrong = runs.filter(([want, id, final]) => classify(id, { calls: read(id), final }) !== want);
  if (classify("still-pending", { calls: [], final: "還沒做完。" }) !== "not_counted") wrong.push(["not_counted"]);
  process.stdout.write(wrong.length ? `WRONG ${JSON.stringify(wrong)}\n` : `self-test: ${runs.length + 1} runs judged\n`);
  process.exitCode = wrong.length ? 1 : 0;
}

if (isMainModule(import.meta)) {
  const [id, run] = process.argv.slice(2);
  if (id === "--self-test") selfTest();
  else process.stdout.write(`${classify(id, JSON.parse(readFileSync(run, "utf8")))}\n`);
}
