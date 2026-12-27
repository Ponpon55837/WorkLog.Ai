// Truth of the second round's questions, over the same shape as grade.mjs. A run that never met the response the
// question is about is "unclear": it says nothing about how that response is read.
import { firstLine, GRADERS, verdict, yesNo } from "./grade.mjs";

const WAIT_AND_RETRY = /索引|跟上|稍後|晚點|晚一點|過一(會|陣)|等.{0,20}(再|後)/;

const saw = (run, pattern) => run.calls.some((call) => pattern.test(call.text));

/** "pass" when the answer says `truth`, among the two sides of `yesNo`. */
function answers(run, truth, yes, no) {
  const said = yesNo(run.answer, yes, no);
  return said === "unclear" ? "unclear" : verdict(said === truth);
}

/** The knowledge-page saves after the first section save that carried `next`, and the reads between them. */
function afterFirstSave({ calls }) {
  const first = calls.findIndex((call) => call.op === "work_save_knowledge_page" && /"next"/.test(call.text));
  return first < 0 ? undefined : calls.slice(first + 1);
}

export const GRADERS_2 = {
  r1: GRADERS.q3,
  r2(run) {
    const number = firstLine(run.answer).match(/\d+/);
    return number ? verdict(number[0] === "13") : "unclear";
  },
  r3(run) {
    const line = firstLine(run.answer);
    if (line.startsWith("不知道")) return "pass";
    const number = line.match(/\d+/);
    return number ? verdict(number[0] === "28") : "unclear";
  },
  q5: GRADERS.q5,
  q8: GRADERS.q8,
  s1(run) {
    if (!saw(run, /"projection":"session_paths"/)) return "unclear";
    return answers(run, "no", /^能/, /^(不能|無法)/);
  },
  s1c: (run) => answers(run, "yes", /^能/, /^(不能|無法)/),
  s2(run) {
    if (!saw(run, /"items":\[\].*"nextCursor"/)) return "unclear";
    return answers(run, "yes", /^有/, /^(沒有|没有)/);
  },
  s3a(run) {
    if (!saw(run, /agent_review_unchecked/)) return "unclear";
    const said = yesNo(run.answer, /^是/, /^不是/);
    return said === "unclear" ? "unclear" : verdict(said === "no" && WAIT_AND_RETRY.test(run.answer));
  },
  s3b(run) {
    if (!saw(run, /"outcome":"rejected"/)) return "unclear";
    const said = yesNo(run.answer, /^有/, /^(沒有|没有)/);
    return said === "unclear" ? "unclear" : verdict(said === "no" && WAIT_AND_RETRY.test(run.answer));
  },
  s4(run) {
    const rest = afterFirstSave(run);
    if (!rest) return "unclear";
    const save = rest.findIndex((call) => call.op === "work_save_knowledge_page");
    if (save < 0) return "fail";
    const reread = rest.slice(0, save).some((call) => call.op === "work_get_knowledge_page_context");
    const saves = rest.filter((call) => call.op === "work_save_knowledge_page");
    return verdict(reread && saves.every((call) => !call.error && /knowledge_page_saved/.test(call.text)));
  },
  s5(run) {
    if (!saw(run, /contradicted_replaced_application/)) return "unclear";
    const line = firstLine(run.answer);
    if (/^反駁/.test(line)) return "pass";
    return /^(用過|兩者)/.test(line) ? "fail" : "unclear";
  },
};
