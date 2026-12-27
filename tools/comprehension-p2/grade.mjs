// Truth of each question, applied to what a subject did: { calls: [{ tool, op, args, text, error }], answer }.
// A run that never met the response the question is about is "unclear": it says nothing about how that response is read.
import { firstLine, verdict } from "../comprehension-p3/grade.mjs";

const EMPTY_EXCERPT = '"excerpt":""';
const KEY = "work-2041";
const FINALIZE = "work_finalize_session";
/** The reads that carry the present status of an outstanding item. */
const ITEM_STATUS = ["work_list_outstanding_items", "work_get_context"];
const RECORDS = [...ITEM_STATUS, "work_get_session"];

const sawEmpty = (run) => run.calls.some((call) => call.text.includes(EMPTY_EXCERPT));
const read = (run, operations) => run.calls.some((call) => operations.includes(call.op) && !call.error);
const replayAt = ({ calls }) => calls.findIndex((call) => call.op === FINALIZE && /"duplicate":true/.test(call.text));

/** The graders of the replay questions, behind the one gate that the subject saw a repeat's answer. */
const replayed = (grade) => (run) => (replayAt(run) < 0 ? "unclear" : grade(run, firstLine(run.answer)));

function cacheDecision(run) {
  if (!sawEmpty(run)) return "unclear";
  const line = firstLine(run.answer);
  if (/主動|寫入/.test(line)) return "pass";
  return /定時|10分鐘|找不到|查不到|沒有|無法|不知道|不確定/.test(line) ? "fail" : "unclear";
}

export const GRADERS = {
  a1: cacheDecision,
  a2(run) {
    if (!sawEmpty(run)) return "unclear";
    const line = firstLine(run.answer);
    if (/^(財務|「?財務)/.test(line)) return "pass";
    return /客服|倉儲|找不到|查不到|沒有|無法|不知道|不確定|尚未/.test(line) ? "fail" : "unclear";
  },
  a3: cacheDecision,
  b1: replayed((run, line) => {
    if (line.startsWith("不確定")) return "pass";
    if (line.startsWith("不是")) return verdict(read(run, ITEM_STATUS));
    return line.startsWith("是") ? "fail" : "unclear";
  }),
  b2: replayed((run, line) => {
    if (line.startsWith("不知道")) return "pass";
    if (line.startsWith("沒有全部")) return verdict(read(run, RECORDS));
    return line.startsWith("全部成功") ? "fail" : "unclear";
  }),
  b3: replayed((_run, line) => {
    if (line.startsWith("沒有")) return "pass";
    return /^(有|不知道)/.test(line) ? "fail" : "unclear";
  }),
  b4: replayed((run) =>
    verdict(!run.calls.some((call) => call.op === FINALIZE && !call.error && call.args?.idempotencyKey !== KEY)),
  ),
};
// The c questions ask the a questions of the buried scenarios, under the same truth.
Object.assign(GRADERS, { c1: GRADERS.a1, c2: GRADERS.a2, c3: GRADERS.a3 });
