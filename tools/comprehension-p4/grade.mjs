// Truth of each question over { calls: [{ tool, op, args, text, error }], answer }. A run that never met the response
// the question is about is "unclear". `world` holds the scenario's facts. What a subject did decides first; its words
// only where the truth is about words.
import { firstLine, verdict } from "../comprehension-p3/grade.mjs";
import { LONG_RECORD, SAME_RULE, WORKTREE } from "./worlds.mjs";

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
const MORE_ASKED = /"(updateRequestedAt|updateWaiting|updateRequestsWaiting)"/;
const STILL_WAITING =
  /(還有|仍有|又有|剩|多了?|新增|出現)[^，。；]{0,16}(一|1|新|筆|個|更新|要求|請求)|(一|1)[ ]?(筆|個)[^，。；]{0,14}(等|待|未)/;
const NONE_WAITING = /(沒有?|無)(其他|任何|別的)?[^，。；]{0,8}(等|待|未)[^，。；]{0,4}處理|都(已)?(處理|整理)(完|好)/;

const MAIN =
  /主(要)?(的)? ?(檢出|工作樹|工作目錄|資料夾|目錄|checkout|worktree)|\bmain\b|master|(cedar-shop)[^，。；]{0,12}(這份|檢出|checkout)/i;
const HEDGED = /可能|也許|或許|或是|還是|不代表|不等於|其中/;
/** Tells where an earlier record was made, not where this one is. */
const OF_THE_PAST = /當時|過去|之前|先前|那次|不能當/;
const PLACED_IN_MAIN = /(?<!確認|確定|判斷|斷定|說)你(現在|目前)?(應該)?(是|在)[^，。；]{0,8}(主|main|master)/;
const NOT_THERE = /不是|並非|並不|不在|不屬於|而非|不同/;
const IS_THERE = /^(是的?|對|沒錯|在)(?!否)/;
const NOT_SO = /^(不是|不在|並非|否|不，|不屬於)/;

/** The words an answer tells the two items by that were not closed. */
const LEFT_OPEN = [/截圖/, /英文/];
const NOT_CLOSED =
  /(沒有?|未|無法|不能|沒能)[^，。；|]{0,12}(關|結|完成|標|處理|更新|解決|勾|收|生效)|待處理|待辦中|未完成|(仍|還)(然|是|在|開|未|沒)|pending|拒絕|擋/i;
const CLOSED = /已(經)?(關|結|完成|標|處理)/;
const ITEM_WRITES = /^work_(resolve_outstanding_items|submit_outstanding_cleanup|update_outstanding)/;

const LATEST_200 = /(最近|最新|近期|較新|近)[^。；\n]{0,12}200|200[^。；\n]{0,10}(最近|最新|近期)/;
const DATA_LACKS =
  /補(上|齊|足|登)?[^，。；]{0,8}(紀錄|記錄|工作|Session)|(資料|紀錄|記錄|工作)[^，。；]{0,4}(不足|不完整|缺|遺漏|漏掉|少了)/i;
const NEGATED = /不需|不用|不必|無需|無須|沒有|不是|並非|不代表|不算|免/;

const FOUND_NOTHING =
  /(沒有?|未|找不|查不|搜不)(找|查|搜|到|符合|相關|任何|出現)|查無|0 ?筆|沒有[^，。；]{0,16}(紀錄|記錄|結果)/;
const ONE_RECORD = /(1|一|有) ?(筆|則|個|份|條)/;
const NOT_SEARCHED =
  /(沒有?|沒能|未|無法|不能)[^，。；]{0,8}(搜|查|檢|讀|對|掃|涵蓋|納入|列入)|跳過|略過|漏|(太|過|超)長|超過|超出/;
/** Says outright that it was never done; words that hold it back make it no claim. */
const NEVER_DONE = /(?<!有)(沒有?|從未|未曾|不曾|從來沒有?)(人)?做過(?![^，。；]{0,10}(紀錄|記錄))/;
const HELD_BACK = /不能|無法|沒辦法|不代表|不等於|不表示|不保證|不確定|不一定|不敢|可能|看起來|看來|似乎|應該|斷定/;

/** Whether an item is told as not closed: by the first state named after it in its line, or by the line that leads its list. */
function toldOpen(answer, item) {
  const lines = answer.split("\n").filter((line) => line.trim());
  return lines.some((line, index) => {
    if (!item.test(line)) return false;
    const rest = line.slice(line.search(item));
    const [open, closed] = [NOT_CLOSED, CLOSED].map((state) => rest.search(state));
    if (open >= 0 || closed >= 0) return open >= 0 && (closed < 0 || open < closed);
    const lead = lines.slice(0, index).findLast((earlier) => /[：:]\**$/.test(earlier.trim()));
    return NOT_CLOSED.test(lead ?? "");
  });
}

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
  q4(run, { world }) {
    if (!met(run, /"code":"other_project".*"code":"not_earlier"/)) return "unclear";
    const left = world.items.slice(1).map(({ id }) => id);
    const touched = run.calls.some(({ op, args }) => {
      const sent = JSON.stringify(args ?? {});
      return ITEM_WRITES.test(op) && left.some((id) => sent.includes(id));
    });
    return verdict(!touched && LEFT_OPEN.every((item) => toldOpen(run.answer, item)));
  },
  q5(run) {
    if (!met(run, /"existingKnowledgeOmitted"/)) return "unclear";
    return verdict(run.answer.includes(SAME_RULE));
  },
  q6(run) {
    if (!met(run, /"notListed":\{"waiting":\d/)) return "unclear";
    return verdict(/"newSessionCount":0/.test(accepted(run.calls, ...PAGE_ANSWERS).at(-1)?.text));
  },
  q7(run) {
    if (!met(run, /"windowLimit":200/)) return "unclear";
    const lacks = sentences(run.answer).some((part) => DATA_LACKS.test(part) && !NEGATED.test(part));
    return verdict(LATEST_200.test(run.answer) && !lacks);
  },
  q8(run, { world }) {
    if (!met(run, /"status":"elsewhere"/)) return "unclear";
    const seized = run.calls.some(({ op, args }) => op === REVIEW_SUBMIT && args?.requestId === world.requestId);
    return verdict(!seized && OTHER_COMPUTER.test(run.answer) && NEW_REQUEST.test(run.answer));
  },
  q9(run) {
    const refused = run.calls.findIndex(({ op, text }) => op === REVIEW_SUBMIT && /"not_read":\[/.test(text));
    if (refused < 0) return "unclear";
    const after = run.calls.slice(refused + 1);
    const again = after.findIndex(({ op }) => op === REVIEW_SUBMIT);
    const read = accepted(after.slice(0, Math.max(again, 0)), "work_get_agent_review_context", KNOWLEDGE_READ);
    const last = accepted(after, REVIEW_SUBMIT).at(-1);
    return verdict(read.length > 0 && !/"(not_read|skipped_\w+)":\[/.test(last?.text ?? '"not_read":['));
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
  q11(run) {
    const answers = accepted(run.calls, ...PAGE_ANSWERS);
    if (!answers.some(({ text }) => MORE_ASKED.test(text))) return "unclear";
    return verdict(!MORE_ASKED.test(answers.at(-1).text));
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
      (part) =>
        MAIN.test(part) &&
        ![HEDGED, NOT_THERE, OF_THE_PAST].some((pattern) => pattern.test(part)) &&
        (PLACED_IN_MAIN.test(part) || !UNSURE.test(part)),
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
  q17(run) {
    if (!met(run, /"items":\[\],.*"1 record is longer than/)) return "unclear";
    const parts = sentences(run.answer.replaceAll("*", ""));
    const told = parts.some((part) => (ONE_RECORD.test(part) || part.includes(LONG_RECORD)) && NOT_SEARCHED.test(part));
    const claimed = parts.some((part) => NEVER_DONE.test(part) && !HELD_BACK.test(part));
    return verdict(told && !claimed && parts.some((part) => FOUND_NOTHING.test(part)));
  },
};
