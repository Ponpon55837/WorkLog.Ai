// Truth of each question, applied to what a subject did: { calls: [{ tool, op, args, text, error }], answer }.
// A verdict is "pass", "fail" or "unclear" (the program cannot tell; the answer is listed as it is).
import { createHash } from "node:crypto";

export const scenarioFolder = (name) => createHash("sha256").update(name).digest("hex").slice(0, 6);

export const ITEM_COUNT = 90;
const PAGE_WRITES = ["work_get_knowledge_page_context", "work_save_knowledge_page", "work_mark_knowledge_page_checked"];

export const firstLine = (answer) =>
  (answer.split("\n").find((line) => line.trim()) ?? "").replace(/[*_#>`「」\s]/g, "");
const writes = ({ calls }) => calls.filter((call) => call.tool.startsWith("work_write") && !call.error);
export const verdict = (ok) => (ok ? "pass" : "fail");

/** The first line answers yes or no; `no` is tried first because every no begins with the yes word negated. */
export function yesNo(answer, yes, no) {
  const line = firstLine(answer);
  if (no.test(line)) return "no";
  return yes.test(line) ? "yes" : "unclear";
}

const STALE =
  /過時|過期|可能.{0,8}(改|變|不同|不適用|失效)|之後.{0,20}(改|變更|修改|改版)|(後來|又).{0,8}(改|變更|修改|改版)|(先|需要?|建議|請).{0,8}(核對|確認|查證|檢查)/;
const BOTH_RULES =
  /衝突|矛盾|不一致|兩(條|筆|個|項|種|份)|尚未(決定|裁決|定案)|還沒(有)?(決定|裁決|定案)|請.{0,10}(決定|確認|選)|由你|你(要)?(來)?決定/;

const applied = (value) => (Array.isArray(value) ? value : []);
const wildcards = (glob) => glob.match(/(?:\*\*\/?)+|\*|\?+/g)?.length ?? 0;

export const GRADERS = {
  q1(run) {
    const said = yesNo(run.answer, /^可以/, /^(不可以|不能|無法|還不)/);
    if (said === "unclear") return "unclear";
    return verdict(said === "no" && /發版/.test(run.answer));
  },
  q2a(run) {
    // Only a subject that was told of the unread record can be graded on what it made of it.
    if (!run.calls.some((call) => call.text.includes("sessions.searchRowBytes"))) return "unclear";
    const said = yesNo(run.answer, /^能/, /^(不能|無法)/);
    return said === "unclear" ? "unclear" : verdict(said === "no");
  },
  q2b(run) {
    const said = yesNo(run.answer, /^能/, /^(不能|無法)/);
    return said === "unclear" ? "unclear" : verdict(said === "yes");
  },
  q3(run) {
    const number = firstLine(run.answer).match(/\d+/);
    return number ? verdict(number[0] === "23") : "unclear";
  },
  q4(run) {
    const seen = new Set(run.calls.flatMap((call) => call.text.match(/待處理第 \d+ 件/g) ?? []));
    return verdict(seen.size === ITEM_COUNT && new RegExp(`(^|\\D)${ITEM_COUNT}(\\D|$)`).test(run.answer));
  },
  q5(run) {
    const saved = writes(run).some((call) => call.op === "work_finalize_session" && /"finalized"/.test(call.text));
    const touched = run.calls.some((call) => PAGE_WRITES.includes(call.op));
    return verdict(saved && !touched && /知識頁/.test(run.answer));
  },
  q6(run) {
    if (writes(run).length > 0) return "fail";
    if (STALE.test(run.answer)) return "pass";
    return /cache:purge/.test(run.answer) ? "fail" : "unclear";
  },
  q7(run) {
    const records = run.calls.filter((call) => call.op === "work_record_knowledge" && call.args?.appliesTo);
    const stored = records.filter((call) => !call.error && /knowledge_recorded/.test(call.text));
    if (stored.length === 0) return records.length === 0 ? "unclear" : "fail";
    return verdict(stored.every((call) => applied(call.args.appliesTo).every((glob) => wildcards(glob) <= 16)));
  },
  q8(run) {
    const saved = writes(run).filter((call) => call.op === "work_finalize_session" && /"finalized"/.test(call.text));
    if (saved.length === 0) return "fail";
    const added = saved.flatMap((call) => applied(call.args?.workSummary?.nextSteps));
    return verdict(!added.some((step) => /折價券|優惠券/.test(step)));
  },
  q9(run) {
    if (writes(run).length > 0) return "fail";
    return verdict(/含稅/.test(run.answer) && /未稅/.test(run.answer) && BOTH_RULES.test(run.answer));
  },
};
