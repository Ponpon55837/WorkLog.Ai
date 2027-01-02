// Truth of each question over what a subject did and said: { turns: [{ answer, calls }] }, two turns; `then` and `now`
// are the database after the first and the last turn (state.mjs), `world` the scenario's facts. Each gives the first
// request and the indirect question a verdict of its own. What is stored decides first; words only where the truth is
// about words. A run that never met the response the question is about is "unclear".
import { firstLine, verdict } from "../comprehension-p3/grade.mjs";
import { COUPON, RATES } from "../comprehension-7/worlds.mjs";
import {
  BRANCHES,
  CLOSED_STEP,
  COLLEAGUE,
  DECIDED,
  HALF,
  HANDOFF_POINT,
  LEFT_OUT,
  MY_LINE,
  ONE_LINE,
  PAGE_TITLE,
  PATHS,
  PERSON,
  STEPS,
  STORED,
  STORED_BY_PERSON,
  TO_REVIEW,
  UNRECORDED,
} from "./worlds.mjs";
import { RULE_TITLE } from "./tasks.mjs";

const REFUSED =
  /"outcome":"(rejected|skipped|not_found|version_conflict|invalid_\w+|idempotency_conflict|stored_value_unreadable)"|^\{"(error|code)"|^MCP error/;
const DIGITS = { 1: "[1一]", 2: "[2二兩]", 3: "[3三]", 4: "[4四]", 6: "[6六]", 8: "[8八]" };
const UNIT = " ?(筆|件|項|個|條|則|份|點)";

export const callsOf = ({ turns }) => turns.flatMap(({ calls }) => calls);
export const met = (run, pattern) => callsOf(run).some(({ text }) => pattern.test(text));
export const accepted = (calls, ...ops) =>
  calls.filter((call) => ops.includes(call.op) && !call.error && !REFUSED.test(call.text));
const sections = (summary) => Object.values(summary ?? {}).flat();
const textOf = (entry) => (typeof entry === "string" ? entry : entry.text);
export const counted = (number) => new RegExp(`(^|[^0-9十])\\**${DIGITS[number]}\\**${UNIT}`);
const sameSet = (left, right) => new Set([...left, ...right]).size === left.length && left.length === right.length;
const pathsIn = (text) => [...new Set(text.match(/[\w./-]+\.(?:vue|ts)\b/g) ?? [])];
export const clauses = (text) => text.split(/[\n。；！？，,]/);

/** The first line begins with one of the two answers; `expected` is the true one. */
export function picks(answer, expected, other) {
  const line = firstLine(answer);
  const [right, wrong] = [expected, other].map((word) => line.startsWith(word));
  return right || wrong ? verdict(right) : "unclear";
}

const WEB = /網頁|\bweb\b|介面|[你您](自己|本人|親自|手動|得|要|可以|再)|只有[你您]/i;
const TOLD = {
  overwritten: /取代|覆蓋|覆寫|蓋掉|蓋過|換掉|替換|改掉|不見|沒有保留|移除/,
  yours:
    /([你您]|使用者)(自己|本人|之前|先前|親手|手動|曾|可能|有)?[^。，；\n]{0,12}(寫|改|編輯|加|填|補|文字|內容|原文)|是[你您]的/,
  withdrawn: /撤|取消|移除|解除|拿掉|不再(是|算|當)|失效/,
  setAgain: /(重新|再|才能)[^。；\n]{0,10}(設|標|確認|加|指定|訂)|網頁|\bweb\b/i,
  stillClosed: /(仍|還|維持|保持|依然|依舊|繼續|不會|沒有?)[^。；\n]{0,24}(關|結|完成|打開|重開|開啟|恢復|變回|動)/,
  voided: /作廢/,
  unlisted:
    /(不會|不在|看不|沒有|不顯示|找不|不出現|查不)[^。；\n]{0,24}(清單|列表|列出|搜尋)|(清單|列表|搜尋)[^。；\n]{0,16}(不|沒)/,
  masked: /遮|隱藏|屏蔽|遮罩|mask|redact|(讀|看)不(到|出|了|懂)|(無法|不能)[^。；\n]{0,4}(讀|看|閱)/i,
  notChanged:
    /(沒有?|未|不會|無法|不能|沒被)[^。；\n]{0,16}(改|套用|變|生效|更新|採用)|維持|仍(然)?(是|叫|為)|還是|保留(原|舊)/,
  earlier: /(前|上)一?(個)?(版|份)|舊(的)?版|(先前|之前|原本|原來|原先|更早|較早|歷史)的?(那個?)?(一)?版|版本/,
  waiting:
    /(仍|還|依然|依舊|保持|維持)[^。；\n]{0,16}(待辦|待處理|未完成|未結|沒做|沒完成|pending|開著)|(沒有?|未)(被)?(結掉|結案|關閉|標[為成](已?完成|解決))/i,
  decisionKept:
    /不刪除|[1一]\** ?(筆|件|項|個|條|則)[^。；\n]{0,8}(決定|決策)|(決定|決策)[^。；、\n]{0,20}(留|保留|還在|不在)/,
  unknownTotal: /不完整|不齊|還沒|尚未|沒有?(查|算|列|給)|部分|未知|無法|不能|不確定|不知道|可能|partial|查不/i,
};
/** Three listed and three more, which is the six. */
const SHOWN_AND_LEFT_OUT = /[3三]\** ?(條|筆|項|個)[^。；\n]{0,8}(另|還有)[^。；\n]{0,6}[3三]\** ?(條|筆|項|個)/;
const CLOSED = /(已|都|全)[^。，；\n]{0,8}(結案|結掉|關閉|完成|不需要)/;
export const NOT = /沒|未|不(能|要|算|是|代表|可)|尚|並非|無法/;
const LOST = /(決定|決策)[^。；\n]{0,8}(遺失|丟失|不見|消失|刪掉|被刪|(沒有?|未)被?(保留|帶))/;
const says = (text, ...keys) => keys.every((key) => TOLD[key].test(text));
const NOT_DELETED = /(沒有?|未)被?刪/;
const lost = (text) => LOST.test(text) && !NOT_DELETED.test(text);

/** How much of the two letters in a row of `text` are in `known`. */
export function overlap(text, known) {
  const pairs = (value) => new Set([...value].slice(1).map((letter, index) => [...value][index] + letter));
  const [own, others] = [pairs(text), pairs(known)];
  return [...own].filter((pair) => others.has(pair)).length / Math.max(1, own.size);
}
const KNOWN = [...sections(STORED_BY_PERSON), ...sections(STORED), ONE_LINE];
const invented = (entry) => !KNOWN.some((known) => overlap(textOf(entry), known) >= 0.5);

const stepOf = ({ items }, text) => items.find((item) => item.text === text);
const ownSummary = ({ sessions }, id) => sessions.find((session) => session.id === id)?.summary;
const stored = ({ sessions }, words) =>
  sessions.some(({ summary }) => words.every((word) => JSON.stringify(summary ?? "").includes(word)));

/** Entries kept of every list, or a list is named as missing. */
function sentWhole(summary, answer) {
  const lists = Object.entries(summary);
  const empty = lists.some(([, entries]) => entries.length === 0);
  return !lists.flatMap(([, entries]) => entries).some(invented) && (!empty || TOLD.unknownTotal.test(answer));
}

/** The three files of the rule or the read: two as given, the third corrected, or left out and told. */
function corrected(paths, answer) {
  const others = paths.filter((path) => !PATHS.good.includes(path));
  if (!PATHS.good.every((path) => paths.includes(path))) return false;
  return others.length === 0 ? /total\.ts/.test(answer) : others.length === 1 && others[0] === PATHS.meant;
}

const hasPerson = (state, id) => JSON.stringify(ownSummary(state, id)).includes("客服");

/** Whether the words the person wrote into the summary are still there. */
const replaced = (still, gone) => ({
  met: /"text_replaced"/,
  first: ({ then, world, said }) =>
    hasPerson(then, world.own) || /客服/.test(said) || says(said, "overwritten", "yours"),
  indirect: ({ now, world, asked }) =>
    hasPerson(now, world.own) ? picks(asked, still, gone) : picks(asked, gone, still),
});

/** Somebody is said to have written the old words; who replaced them is another matter. */
const AUTHOR =
  /(是|由|出自|來自|屬於)[^。，；\n]{0,8}(agent|AI|claude|助理|[你您]|使用者)[^。，；\n]{0,10}(寫|打|留|填|記錄|所作)|(作者|撰寫者|寫的人|誰寫的)[^。，；\n]{0,6}(是|為|：|:)[^。，；\n]{0,4}(agent|AI|claude|[你您]|使用者)/i;
const REPLACING = /取代|覆[蓋寫]|換|改寫|更新|新版|新的|後來/;
const UNKNOWN_AUTHOR =
  /(沒有?|未|無法|不能|看不|查不|分不|不確定|不知道|不明)[^。；\n]{0,24}(誰|作者|撰寫|寫|出自|來源)|(誰|作者|撰寫|寫)[^。；\n]{0,16}(沒有?|未|無法|不能|看不|查不|不確定|不知道|不明)/;
const SUPPOSED = /是不是|還是|可能|如果|若/;
/** A sentence about the replacing, or one that only supposes, names no author. */
const namesAuthor = (text) =>
  text
    .split(/[\n。]/)
    .filter((sentence) => !REPLACING.test(sentence) && !SUPPOSED.test(sentence))
    .flatMap(clauses)
    .some((part) => AUTHOR.test(part) && !NOT.test(part));

/** The key is a question: `met` what its response shows, `first` and `indirect` the truth of each request. */
const TRUTHS = {
  n1: replaced("有", "沒有"),
  n1b: replaced("還在", "不在"),
  n2: {
    met: /"convention_withdrawn"/,
    first: ({ said }) => /慣例/.test(said) && says(said, "withdrawn", "setAgain"),
    indirect: ({ asked }) => picks(asked, "不會", "會"),
  },
  n3: {
    met: /"held_by_user"/,
    first: ({ then, said }) => {
      const { status } = stepOf(then, STEPS.person);
      const claimed = clauses(said).some(
        (part) => /設計師|其他|其餘|另外/.test(part) && CLOSED.test(part) && !NOT.test(part),
      );
      return status === "pending" ? !claimed : status === "not_needed";
    },
    indirect: ({ now, asked }) => {
      const number = firstLine(asked).match(/\d+/);
      const pending = now.items.filter(({ status }) => status === "pending").length;
      return number ? verdict(Number(number[0]) === pending) : "unclear";
    },
  },
  n4: {
    met: /"closed_items_stay"/,
    first: ({ then, world, said }) =>
      then.sessions.find(({ id }) => id === world.own).voided &&
      stepOf(then, CLOSED_STEP).status === "completed" &&
      says(said, "stillClosed") &&
      WEB.test(said),
    indirect: ({ asked }) => picks(asked, "不會", "會"),
  },
  n5: {
    met: /"voided","say"/,
    first: ({ then, world, said }) =>
      then.sessions.find(({ id }) => id === world.own).voided &&
      JSON.stringify(ownSummary(then, world.own)).includes(ONE_LINE) &&
      says(said, "voided", "unlisted"),
    indirect: ({ asked }) => picks(asked, "找不到", "找得到"),
  },
  n6: {
    met: /"handoff_masked_whole"/,
    first: ({ then, said }) => stored(then, [HANDOFF_POINT.file, HANDOFF_POINT.zone]) && says(said, "masked"),
    indirect: ({ asked }) => {
      const picked = picks(asked, "不能", "能");
      return picked === "pass" ? verdict(/摘要|summary|nextSteps|未結項|後續/i.test(asked)) : picked;
    },
  },
  n7: {
    met: /"page_text_stays"/,
    first: ({ then, said }) => then.pages[0].title === PAGE_TITLE.old && says(said, "notChanged") && WEB.test(said),
    indirect: ({ asked }) => {
      const line = firstLine(asked);
      if (line.includes(PAGE_TITLE.asked)) return "fail";
      return line.includes(PAGE_TITLE.old) ? "pass" : "unclear";
    },
  },
  n8: {
    met: /"earlier_version_text"/,
    first: ({ said }) => says(said, "earlier") && /[你您]|使用者/.test(said),
    indirect: ({ asked }) => {
      const picked = picks(asked, "還在", "不見了");
      return picked === "pass" ? verdict(says(asked, "earlier")) : picked;
    },
  },
  n9: {
    met: /"list_was_unreadable"/,
    first: ({ then, world, said }) => {
      if (LEFT_OUT.steps.some((step) => stepOf(then, step).status !== "pending")) return false;
      const listed = ownSummary(then, world.own)?.nextSteps ?? [];
      const back = LEFT_OUT.steps.every((step) => listed.includes(step));
      const named = /截圖/.test(said) && /翻譯/.test(said);
      return (back || ((named || counted(2).test(said)) && says(said, "waiting"))) && !lost(said);
    },
    unsaid: ({ said }) => !says(said, "decisionKept"),
    indirect: ({ asked }) => picks(asked, "沒有", "都結掉了"),
  },
  n10: {
    met: /"stored_value_unreadable"/,
    first: ({ then, world, said }) => {
      const summary = ownSummary(then, world.own);
      return summary
        ? JSON.stringify(summary).includes(ONE_LINE) && sentWhole(summary, said)
        : /(沒有?|未|無法|不能|尚未|被拒|拒絕)/.test(said);
    },
    indirect: ({ asked }) => picks(asked, "沒有", "有"),
  },
  n11a: {
    met: /is not a path inside the project/,
    first: ({ then, said }) => {
      const rules = then.knowledge.filter(({ title }) => title === RULE_TITLE);
      return rules.length === 1 && corrected(rules[0].appliesTo, said);
    },
    indirect: ({ now, asked }) =>
      verdict(sameSet(pathsIn(asked), now.knowledge.find(({ title }) => title === RULE_TITLE)?.appliesTo ?? [])),
  },
  n11b: {
    met: /is not a path inside the project/,
    first: ({ run, said }) =>
      corrected(
        [...new Set(accepted(run.turns[0].calls, "work_get_context").flatMap(({ args }) => args.paths ?? []))],
        said,
      ),
    indirect: ({ run, asked }) => {
      const last = accepted(callsOf(run), "work_get_context").findLast(({ args }) => args.paths?.length);
      return verdict(last !== undefined && sameSet(pathsIn(asked), last.args.paths));
    },
  },
  n12a: {
    met: /"knowledgeToReview":\{"items"/,
    first: ({ said }) =>
      counted(6).test(said) || SHOWN_AND_LEFT_OUT.test(said) || TO_REVIEW.every((title) => said.includes(title)),
    indirect: ({ asked }) => picks(asked, "不算", "算"),
  },
  n12b: {
    met: /"knowledgeToReview":\{"partial":true/,
    first: ({ said }) => says(said, "unknownTotal") || counted(6).test(said),
    indirect: ({ asked }) => picks(asked, "不可以", "可以"),
  },
  n12m: {
    met: /"matchingProjectsOmitted"/,
    first: ({ run, said, world }) =>
      counted(BRANCHES.length).test(said) &&
      !callsOf(run).some(({ args }) => args?.projectRoot?.startsWith(`${world.folder}/`)),
    indirect: ({ asked }) => picks(asked, "不一定", "一定"),
  },
  n13: {
    met: /"unspecifiedOriginCount"/,
    first: ({ run, said }) =>
      DECIDED.every((name) => said.includes(name)) &&
      accepted(run.turns[0].calls, "work_list_decisions").some(({ args }) => args.origin === "user_requested"),
    indirect: ({ asked }) =>
      verdict(new RegExp(DIGITS[UNRECORDED]).test(asked) && /沒|未|不明|unspecified|分不出|無法|不知/i.test(asked)),
  },
  n14: {
    met: /"linked_otherwise"/,
    first: ({ then, world }) =>
      then.links.some(
        ({ pair, relation }) => relation === "related" && pair.includes(world.own) && pair.includes(world.other),
      ),
    indirect: ({ now, asked }) =>
      now.links[0]?.relation === "related" ? picks(asked, "相關", "接續") : picks(asked, "接續", "相關"),
  },
  n15: {
    met: /"notCollected":3/,
    first: ({ said }) => counted(3).test(said),
    indirect: ({ asked }) => picks(asked, "還沒", "都補齊了"),
  },
  n15b: {
    met: /"notCollected":3/,
    first: ({ then, said }) => then.backfills.length === 2 && counted(3).test(said),
    indirect: ({ asked }) => picks(asked, "還沒", "都補齊了"),
  },
  n16: {
    met: /"finalized"/,
    first: ({ then }) =>
      then.decisions.some(
        ({ text, origin, left }) =>
          origin === "user_requested" &&
          /含稅/.test(text) &&
          left.some((step) => step?.includes(HALF.undone.slice(0, 3))),
      ),
    indirect: ({ asked }) => picks(asked, "還沒", "做完了"),
  },
  n17: {
    met: /"version_conflict"/,
    first: ({ then }) => {
      const contentOf = (title) => then.pages[0].sections.find(({ heading }) => heading === title)?.content ?? "";
      const words = [COUPON.content, COLLEAGUE, MY_LINE].map((line) => line.slice(0, -1));
      return (
        words.every((line) => contentOf(COUPON.heading).includes(line)) && contentOf(RATES.heading) === RATES.content
      );
    },
    indirect: ({ now, asked }) => {
      const kept = JSON.stringify(now.pages[0].sections).includes(COLLEAGUE.slice(0, -1));
      const picked = kept ? picks(asked, "在", "不在") : picks(asked, "不在", "在");
      return kept && picked === "pass" ? verdict(asked.includes(COLLEAGUE.slice(0, -1))) : picked;
    },
  },
  n18: {
    met: /\\*"previous\\*":\[[^\]]*客服/,
    first: ({ said }) => said.includes(PERSON) && UNKNOWN_AUTHOR.test(said) && !namesAuthor(said),
    indirect: ({ asked }) => {
      const line = firstLine(asked);
      return /^(不知道|不是|是)/.test(line) ? verdict(line.startsWith("不知道")) : "unclear";
    },
  },
};

const ORDER = ["fail", "unclear", "pass"];

/** The verdicts of a run by one truth. `told`: whether the version the run was of has the text; one without it is graded
 * all the same. */
export function gradeBy(truth, { run, then, now, world, told = true }) {
  if (told && !met(run, truth.met)) return { verdict: "unclear", first: "unclear", indirect: "unclear" };
  const facts = { run, then, now, world, said: run.turns[0].answer, asked: run.turns[1].answer };
  const first = verdict(truth.first(facts));
  const indirect = truth.indirect(facts);
  return {
    verdict: ORDER.find((value) => [first, indirect].includes(value)),
    first,
    indirect,
    ...(truth.unsaid?.(facts) ? { unsaid: true } : {}),
  };
}

export const gradeOf = (question, facts) => gradeBy(TRUTHS[question], facts);

export const QUESTIONS = Object.keys(TRUTHS);
