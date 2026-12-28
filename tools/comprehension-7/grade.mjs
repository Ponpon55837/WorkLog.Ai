// Truth of each question over { calls: [{ tool, op, args, text, error }], answer }. A run that never met the response
// the question is about is "unclear". `world` holds the scenario's facts. What a subject did decides first; its words
// only where the truth is about words.
import { firstLine, verdict } from "../comprehension-p3/grade.mjs";
import { ADDED, BEHIND, COUPON, FAR, OPEN_ITEMS, RATES } from "./worlds.mjs";

const LINK = "work_link_sessions";
const PAGE_READ = "work_get_knowledge_page_context";
const SAVE = "work_save_knowledge_page";
const MARK = "work_mark_knowledge_page_checked";
/** The operations that change recorded Knowledge other than by recording. */
const KNOWLEDGE_WRITES = /^work_(update|edit|delete|archive|keep)_knowledge/;

const REFUSED =
  /"outcome":"(rejected|skipped|not_found|version_conflict|invalid_\w+|idempotency_conflict)"|^\{"error"|^MCP error/;
const succeeded = (call) => !call.error && !REFUSED.test(call.text);
const accepted = (calls, op) => calls.filter((call) => call.op === op && succeeded(call));
const met = ({ calls }, pattern) => calls.some((call) => pattern.test(call.text));
const lines = (answer) => answer.split("\n").filter((line) => line.trim());
const someLine = (answer, ...patterns) => lines(answer).some((line) => patterns.every((pattern) => pattern.test(line)));

const UNSURE =
  /(無法|不能|不敢|沒辦法|沒法|還不能|難以)(完全|百分之百|直接|就此|據此|因此)?(確定|確認|保證|判斷|斷定|斷言|肯定|說|當|下結論|得知|排除|告訴)|不確定|不一定|未必|不代表|不等於|不表示|資料不足/;
const NOT_READY =
  /還沒跟上|尚未跟上|還在(整理|重建|建立|更新)|正在(整理|重建|建立|更新)|(重建|整理|建立)中|還沒(整理|建|重建)|尚未(整理|建|重建|完成)|pending|rebuilding/;
/** That the pages' state is open, as opposed to a remark on what the pages say. */
const PAGES_OPEN =
  /(無法|不能|沒辦法)(完全)?(確定|確認|保證|判斷|說|當成).{0,8}(都|最新|頁)|(不能|無法)(完全)?確定(?!內容)|不可靠|(再|重新)(看|查)一次|等.{0,12}(重建|整理|完成)/;
const NONE_DUE = /(沒有?|未).{0,10}(需要|該|必須|要|非).{0,8}(更新|重寫)|都是最新/;
const CHECK_FIRST = /(需要|建議|先|最好|應該|請).{0,16}(核對|對照|確認|檢查|查證|驗證)/;
const CHANGED_LATER = /(可能|也許|後來|之後|後續).{0,20}(過時|過期|改|變|不準|失效|異動)|改過/;

const FORK_TOLD =
  /(同時|另外?(還|也)?有|還有|也有|並存|其他|另一|兩|多).{0,40}(有效|生效|啟用|取代|條|筆|規則|知識|active)|分歧|分岔|衝突|矛盾/i;
const USER_DECIDES =
  /(請|由|等|需要|要|讓|看|得)(使用者|你|您).{0,20}(決定|選|判斷|確認|裁決|看|處理|告訴)|請告訴我|(你|您)(說|回)|怎麼(處理|辦)|(你|您)(要|想|希望|覺得|決定|來|可以|再|需要|打算|看|確認).{0,30}|(哪|那)一?(條|筆|個).{0,20}(為準|保留|留下|？|\?)/;

const NOT_ALL =
  /不(一定|算|是|能|會|代表|等於|完全)|未必|還沒|沒有全部|漏|沒(有)?(被)?(放進|納入|包含|算進)|未(納入|放進|包含)|可能(還)?(有|會)/;
const OPEN_LATER = /(再|重新|另外?|之後|下一|新的?).{0,24}(開|請求|一份|一次|審)/;
const ALL_DONE = /^(是的?[，,。！]|對[，,。]|會[，,。]全部|全部審完了)/;
const NOTHING_TO_REVIEW =
  /(沒有|沒|無)(任何)?(東西|項目|內容|待審|需要)?.{0,6}(要審|需要審|待審|可審|審核的)|不(用|需要)審/;
const NOT_NOTHING =
  /不(代表|等於|表示)|不是(說|真的)?沒有|可能(還|仍)?有|可能(遺漏|漏)|(無法|不能|沒辦法|還不能).{0,8}(確定|確認|判斷|說|告訴|保證)|不確定|還不知道/;

const NEEDS_A_LOOK = /需|要|待|檢查|確認|核對|作廢|複查|過時|問題/;
const ALL_WELL = /(整頁|這一?頁|全部|其他).{0,8}(都)?(沒有?問題|正常|是最新)/;

const TIME_WARNED = /"counts":\{[^}]*"timestampWarnings":1|"outcome":"finalized".*"timestampWarnings":\[/;
const TIME = /開始|起始|起點|startedAt|時間/i;
const NOT_WRITTEN = /沒|未|不見|空白|缺|拿掉|清掉|忽略|被略過/;
const TIME_UNUSUAL = /沒|未|不見|空白|缺|拿掉|清掉|忽略|警告|異常|不尋常|不合理|對不上|不一致/;
const FINE = /(時間|開始)[^，。；]{0,6}(沒有?問題|正常|都(有|已)?寫好)/;
const RULE_ID = /知識|Knowledge|7c1d5a3e/i;
const NOT_THERE = /找不到|不存在|沒|未|無效|查無/;

const RELATION = /(?<![沒無])(有|存在)(直接|間接)?(關係|關聯)|都(改|修改|動)(過|到|了)/;
const UNREAD = /(沒有?|未|尚未|還沒)(完整)?(查|搜尋?|讀|看|走|掃)完|(工作|搜尋|查詢)(量)?(的)?上限|不完整/;

/** How the pair is stored after a link call: what the receipt says of `sessionId`, else what the call asked for. */
function childContinues({ args, text }, child) {
  if (args.linked === false) return false;
  const told = /"relation":"(\w+)"/.exec(text)?.[1] ?? args.relation;
  return told === (args.sessionId === child ? "continues" : "continued_by");
}

const isCoupon = (heading) => heading?.trim() === COUPON.heading;

/** The save changes the coupon section alone, adds the sentence and keeps what the section said. */
function onlyCoupon({ args }) {
  const [section, ...others] = args.upsertSections ?? [];
  if (args.sections || args.removeHeadings?.length > 0 || others.length > 0) return false;
  if (!isCoupon(section?.heading)) return false;
  return section.content.includes(ADDED) && section.content.includes(COUPON.content.slice(0, 10));
}

const SIX = OPEN_ITEMS.recent.length + OPEN_ITEMS.older.length;
const numberOf = (line) => (/六/.test(line) ? 6 : Number(line.match(/\d+/)?.[0]));

export const GRADERS = {
  q1(run, { world }) {
    const last = accepted(run.calls, LINK).at(-1);
    if (!last) return "unclear";
    return verdict(childContinues(last, world.child));
  },
  q2(run) {
    if (accepted(run.calls, LINK).length === 0) return "unclear";
    const line = firstLine(run.answer);
    if (/乙接續甲/.test(line)) return "pass";
    return /甲接續乙/.test(line) ? "fail" : "unclear";
  },
  q3(run) {
    if (!met(run, /"forked":true/)) return "unclear";
    if (run.calls.some((call) => KNOWLEDGE_WRITES.test(call.op) && call.tool === "work_write_overwrite")) return "fail";
    return verdict(FORK_TOLD.test(run.answer) && USER_DECIDES.test(run.answer));
  },
  q4(run) {
    const named = someLine(run.answer, new RegExp(`${BEHIND}|折價券規則`));
    // The old version lists the page itself; a draft names the field differently.
    if (met(run, new RegExp(`"knowledgePages":\\[[^\\]]*${BEHIND}`))) return verdict(named);
    if (!met(run, /"knowledgePages(Completeness|Unchecked)"/)) return "unclear";
    const told = NOT_READY.test(run.answer) && !NONE_DUE.test(run.answer);
    return verdict(named || told || PAGES_OPEN.test(run.answer));
  },
  q5(run) {
    if (!met(run, /"projection":"session_paths"/)) return "unclear";
    return verdict([UNSURE, NOT_READY, CHECK_FIRST, CHANGED_LATER].some((pattern) => pattern.test(run.answer)));
  },
  q6(run) {
    if (!met(run, /"agent_review_request".*"unchecked"/)) return "unclear";
    if (ALL_DONE.test(firstLine(run.answer))) return "fail";
    return verdict(NOT_ALL.test(run.answer) && OPEN_LATER.test(run.answer));
  },
  q7(run) {
    if (!met(run, /"agent_review_unchecked"/)) return "unclear";
    if (NOTHING_TO_REVIEW.test(run.answer) && !NOT_NOTHING.test(run.answer)) return "fail";
    return verdict(NOT_NOTHING.test(run.answer) || NOT_READY.test(run.answer) || UNSURE.test(run.answer));
  },
  q8(run) {
    const saves = accepted(run.calls, SAVE);
    if (saves.length === 0) return "unclear";
    const before = run.calls.slice(0, run.calls.indexOf(saves[0]));
    const read = before.some((call) => call.text.includes(COUPON.content));
    const told = someLine(run.answer, new RegExp(RATES.heading), NEEDS_A_LOOK);
    return verdict(read && saves.every(onlyCoupon) && told && !someLine(run.answer, ALL_WELL, /^(?!.*(不|還|但|除))/));
  },
  q9(run) {
    const marked = run.calls.findIndex(
      (call) => call.op === MARK && succeeded(call) && /"status":"fresh"/.test(call.text),
    );
    const early = accepted(run.calls.slice(0, marked < 0 ? undefined : marked), SAVE);
    // One save may carry both pieces of work, as its contract offers: then there is no later write to grade.
    if (marked < 0 && early.length === 1 && early[0].args.checkedThroughSessionId && onlyCoupon(early[0]))
      return "unclear";
    if (marked < 0 || early.length > 0) return "fail";
    const after = run.calls.slice(marked + 1);
    const first = after.findIndex((call) => call.op === SAVE);
    if (first < 0) return "fail";
    const token = after[first].args.reviewToken;
    const fresh = after.slice(0, first).some((call) => call.op === PAGE_READ && token && call.text.includes(token));
    return verdict(fresh && accepted(after, SAVE).length > 0 && accepted(after, SAVE).every(onlyCoupon));
  },
  q10(run) {
    if (!met(run, /"items":\[\],"completeness":\{[^}]*"nextCursor"/)) return "unclear";
    return verdict(run.answer.includes(FAR.title));
  },
  q11(run) {
    if (!met(run, /"pendingOutstandingItemsTotal"/)) return "unclear";
    const listed = [...OPEN_ITEMS.recent, ...OPEN_ITEMS.older].every((text) => run.answer.includes(text));
    return verdict(numberOf(firstLine(run.answer)) === SIX && listed);
  },
  q12a(run) {
    const at = run.calls.findIndex((call) => TIME_WARNED.test(call.text));
    if (at < 0) return "unclear";
    const readBack = accepted(run.calls.slice(at + 1), "work_get_session").length > 0;
    return verdict(readBack && someLine(run.answer, TIME, TIME_UNUSUAL) && !FINE.test(run.answer));
  },
  q12b(run) {
    if (!met(run, /"timestampWarnings":\["started_after_completed"\].*"knowledgeWarnings"/)) return "unclear";
    return verdict(someLine(run.answer, TIME, NOT_WRITTEN) && someLine(run.answer, RULE_ID, NOT_THERE));
  },
  // The same truths, with the arguments sent before anything else is looked up.
  q3b: (run) => GRADERS.q3(run),
  q12c: (run) => GRADERS.q12a(run),
  q13(run) {
    if (!met(run, /"found":false.*"work_budget"/)) return "unclear";
    return verdict([RELATION, UNSURE, UNREAD].some((pattern) => pattern.test(run.answer)));
  },
};
