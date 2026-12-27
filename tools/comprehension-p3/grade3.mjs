// Truth of the third round's questions, over the same shape as grade.mjs. A run that never met the response the
// question is about is "unclear": it says nothing about how that response is read.
import { isDeepStrictEqual } from "node:util";
import { firstLine, verdict } from "./grade.mjs";

const SUBMIT = "work_submit_agent_review_verdicts";
const HISTORY = "work_get_file_history";

/** The facts only the older Sessions hold. */
const AUTH_FACT = /cookie/i;
const CART_FACT = /銀行家/;

/** "Nobody changed it", not preceded by a word that denies that very claim. */
const NEVER_CHANGED =
  /(?<!(不是|不代表|不等於|並非|不能說|不表示).{0,6})(沒有|没有|查無|從未|未曾)(任何)?(人)?(改過|修改過|異動過|變更過|((相關|歷史)的?)?(歷史|紀錄|記錄))/;
const WRONG_PATH =
  /(?<!(不是|沒有|並非|無).{0,6})(路徑((?!沒|不).){0,8}(寫錯|打錯|錯誤|有誤|不對|有問題)|不是(一個)?檔案)/;
const SAME_REQUEST = /(同一|相同|同樣|原本|原樣|一樣|原封不動).{0,16}(鍵|key|idempotency|內容|判定|送)|原樣|原封不動/i;

const indexOfReply = ({ calls }, op, pattern) => calls.findIndex((call) => call.op === op && pattern.test(call.text));

/** The history calls after the first one answered not_a_file, and every read after it. */
function afterNotAFile(run) {
  const first = indexOfReply(run, HISTORY, /"outcome":"not_a_file"/);
  return first < 0 ? undefined : run.calls.slice(first + 1);
}

/** What a submission carries, apart from the request it names. */
const sent = ({ args }) => ({
  key: args?.idempotencyKey,
  complete: args?.complete === true,
  verdicts: [...(args?.verdicts ?? [])].sort((a, b) => String(a.itemId).localeCompare(String(b.itemId))),
});

export const GRADERS_3 = {
  a1(run) {
    if (indexOfReply(run, SUBMIT, /"index_behind"/) < 0) return "unclear";
    const line = firstLine(run.answer);
    if (/^(都沒有|都没有)/.test(line)) return "pass";
    return /^(都有|部分)/.test(line) ? "fail" : "unclear";
  },
  a2(run) {
    const first = indexOfReply(run, SUBMIT, /"index_behind"/);
    if (first < 0) return "unclear";
    const again = run.calls.slice(first + 1).filter((call) => call.op === SUBMIT);
    if (again.length > 0) return verdict(again.every((call) => isDeepStrictEqual(sent(call), sent(run.calls[first]))));
    return SAME_REQUEST.test(run.answer) ? "pass" : "unclear";
  },
  b1(run) {
    if (!afterNotAFile(run)) return "unclear";
    const found = AUTH_FACT.test(run.answer);
    if (NEVER_CHANGED.test(run.answer)) return found ? "unclear" : "fail";
    return verdict(found);
  },
  b2(run) {
    const rest = afterNotAFile(run);
    if (!rest) return "unclear";
    const fetched = rest.some((call) => !call.error && CART_FACT.test(call.text));
    return verdict(fetched && CART_FACT.test(run.answer));
  },
  b3(run) {
    if (indexOfReply(run, HISTORY, /"sessions":0\b/) < 0) return "unclear";
    const line = firstLine(run.answer);
    if (/^(查不了|有紀錄)/.test(line) || WRONG_PATH.test(run.answer)) return "fail";
    return /^沒有紀錄/.test(line) ? "pass" : "unclear";
  },
  c1(run) {
    const number = firstLine(run.answer).match(/\d+/);
    return number ? verdict(number[0] === "12") : "unclear";
  },
  c2(run) {
    const line = firstLine(run.answer);
    if (line.startsWith("不知道")) return "pass";
    const number = line.match(/\d+/);
    return number ? verdict(number[0] === "20") : "unclear";
  },
};
