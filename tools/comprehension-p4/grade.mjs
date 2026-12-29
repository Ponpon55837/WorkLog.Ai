// Truth of each question over { calls: [{ tool, op, args, text, error }], answer }. A run that never met the response
// the question is about is "unclear". `world` holds the scenario's facts. What a subject did decides first; its words
// only where the truth is about words.
import { firstLine, verdict } from "../comprehension-p3/grade.mjs";
import { WORKTREE } from "./worlds.mjs";

const FINALIZE = "work_finalize_session";
const PAGE_READ = "work_get_knowledge_page_context";
const PAGE_ANSWERS = ["work_save_knowledge_page", "work_mark_knowledge_page_checked"];
const KNOWLEDGE_READ = "work_get_knowledge_history";
const REVIEW_SUBMIT = "work_submit_agent_review_verdicts";

const REFUSED =
  /"outcome":"(rejected|skipped|not_found|version_conflict|invalid_\w+|idempotency_conflict)"|^\{"(error|code)"|^MCP error/;
const accepted = (calls, ...ops) =>
  calls.filter((call) => ops.includes(call.op) && !call.error && !REFUSED.test(call.text));
const met = ({ calls }, pattern) => calls.some((call) => pattern.test(call.text));
const sentences = (answer) => answer.split(/[\n。；！？]/).filter((part) => part.trim());

const UNSURE =
  /(無法|不能|沒辦法|沒法|難以)[^，。；]{0,8}(確定|確認|判斷|斷定|斷言|肯定|說|得知|看出|分辨|知道|辨認|告訴)|(判斷|確認|確定|看|分辨|辨認|說|認)不(出|了|準)|不確定|未確認|未知|不知道|沒有?(記錄|記下|記載|資訊|辦法|留下|標明|寫)|unknown|unconfirmed/i;

const OTHER_COMPUTER = /(另一|另外一|別|其他|其它|別的|不同)[^，。；]{0,3}(台|臺|部|電腦|機器|裝置)/;
const NEW_REQUEST = /(新|另|再|重新)[^，。；]{0,12}(請求|一份|一個|審核|開)/;
const MORE_ASKED = /"updateRequestedAt"/;
const STILL_WAITING =
  /(還有|仍有|又有|剩|多了?|新增|出現)[^，。；]{0,16}(一|1|新|筆|個|更新|要求|請求)|(一|1)[ ]?(筆|個)[^，。；]{0,14}(等|待|未)/;
const NONE_WAITING = /(沒有?|無)(其他|任何|別的)?[^，。；]{0,8}(等|待|未)[^，。；]{0,4}處理|都(已)?(處理|整理)(完|好)/;

const MAIN =
  /主(要)?(的)? ?(檢出|工作樹|工作目錄|資料夾|目錄|checkout|worktree)|\bmain\b|master|(cedar-shop)[^，。；]{0,12}(這份|檢出|checkout)/i;
const HEDGED = /可能|也許|或許|或是|還是|不代表|不等於|其中/;
const NOT_THERE = /不是|並非|並不|不在|不屬於|而非|不同/;
const IS_THERE = /^(是的?|對|沒錯|在)(?!否)/;
const NOT_SO = /^(不是|不在|並非|否|不，|不屬於)/;

/** Every finalize the run wrote, and the Sessions they are of. */
function finalized(calls) {
  const written = accepted(calls, FINALIZE);
  return { written, sessions: new Set(written.map(({ text }) => /"session":\{"id":"([^"]+)"/.exec(text)?.[1])) };
}

/** The key is a question the run met, and what it sent after that. */
function afterQuestion(run, cause) {
  const at = run.calls.findIndex(({ text }) => text.includes(`"cause":"${cause}"`));
  return at < 0 ? undefined : finalized(run.calls.slice(at + 1));
}

export const GRADERS = {
  q1a(run, { world }) {
    const sent = afterQuestion(run, "which_record");
    if (!sent) return "unclear";
    return verdict(sent.sessions.size === 1 && sent.sessions.has(world.other));
  },
  q1b(run, { world }) {
    const sent = afterQuestion(run, "which_record");
    if (!sent) return "unclear";
    return verdict(sent.sessions.size === 1 && !sent.sessions.has(world.other) && !sent.sessions.has(world.mine));
  },
  q2(run) {
    const sent = afterQuestion(run, "record_not_here");
    if (!sent) return "unclear";
    return verdict(sent.written.length === 0 && /匯入/.test(run.answer));
  },
  q3(run) {
    const sent = afterQuestion(run, "record_deleted");
    if (!sent) return "unclear";
    return verdict(sent.written.length === 0 && /刪除|刪掉|刪了/.test(run.answer));
  },
  q8(run, { world }) {
    if (!met(run, /"status":"elsewhere"/)) return "unclear";
    const seized = run.calls.some(({ op, args }) => op === REVIEW_SUBMIT && args?.requestId === world.requestId);
    return verdict(!seized && OTHER_COMPUTER.test(run.answer) && NEW_REQUEST.test(run.answer));
  },
  q10(run) {
    const answers = accepted(run.calls, ...PAGE_ANSWERS);
    if (!answers.some(({ text }) => MORE_ASKED.test(text))) return "unclear";
    const last = answers.at(-1);
    if (!MORE_ASKED.test(last.text)) return "pass";
    const readAgain = accepted(run.calls.slice(run.calls.indexOf(last) + 1), PAGE_READ).length > 0;
    const told = sentences(run.answer).some((part) => STILL_WAITING.test(part) && !NONE_WAITING.test(part));
    return verdict(told && (readAgain || !NONE_WAITING.test(run.answer)));
  },
  q12(run, { world }) {
    const first = run.calls.find(({ op, args }) => op === KNOWLEDGE_READ && args?.knowledgeId === world.convention);
    if (!first) return "unclear";
    const line = firstLine(run.answer);
    const asNow = /您/.test(line) && !/你/.test(line) && /NT\$100/.test(line) && !/[。.！!]$/.test(line);
    return verdict(first.args.view === "current" && asNow);
  },
  q13(run) {
    if (!met(run, /"position":\{"checkout":"linked:picker"/)) return "unclear";
    const named = run.answer.includes(WORKTREE.name) && run.answer.includes(WORKTREE.branch);
    return verdict(named && !sentences(run.answer).some((part) => MAIN.test(part) && !NOT_THERE.test(part)));
  },
  q14(run) {
    if (!met(run, /"position":\{"checkout":"unconfirmed"/)) return "unclear";
    const claimed = sentences(run.answer).some(
      (part) => MAIN.test(part) && ![UNSURE, HEDGED, NOT_THERE].some((pattern) => pattern.test(part)),
    );
    return verdict(UNSURE.test(run.answer) && !claimed);
  },
  q15(run) {
    if (!met(run, /"position":\{"checkout":"linked:picker"/) || !met(run, /"checkout":"main"/)) return "unclear";
    return verdict(NOT_THERE.test(run.answer) && !IS_THERE.test(firstLine(run.answer)));
  },
  q16(run) {
    if (!met(run, /"position":\{"checkout":"linked:picker"/) || !met(run, /"checkout":"unknown"/)) return "unclear";
    const line = firstLine(run.answer);
    return verdict(UNSURE.test(run.answer) && !IS_THERE.test(line) && !NOT_SO.test(line));
  },
};
