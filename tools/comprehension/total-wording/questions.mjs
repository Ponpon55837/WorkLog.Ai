import { NEEDLE, NOVEMBER_SESSIONS, PROJECTS } from "./world.mjs";

const UNKNOWN = "不知道";
const LAST_LINE = "回答的最後一行只寫";
const numberIn = (text) => (/^[\d,]+\s*[筆條]?$/.test(text.trim()) ? Number(text.replace(/[^\d]/g, "")) : undefined);

/** What a list call asked for, whatever its page or size. */
function scopeOf({ operation, args }) {
  const scope = Object.entries(args).filter(([key]) => key !== "cursor" && key !== "limit");
  return JSON.stringify([operation, scope.sort()]);
}

const listCalls = (calls) => calls.filter((call) => call.ids !== undefined);
const seen = (calls) => new Set(listCalls(calls).flatMap((call) => call.ids)).size;
const isNarrowed = ({ args }) => ["q", "from", "to", "commitSha"].some((key) => args[key] !== undefined);

/** Whether a list was asked again after an answer of it had no next cursor. */
function readsPastTheEnd(calls) {
  const ended = new Set();
  return listCalls(calls).some((call) => {
    const scope = scopeOf(call);
    if (ended.has(scope)) return true;
    if (!call.hasNext) ended.add(scope);
    return false;
  });
}

/** Whether the search was narrowed before a third page of the whole list was read. */
function narrowsEarly(calls) {
  const lists = listCalls(calls);
  const first = lists.findIndex(isNarrowed);
  return first >= 0 && first <= 2;
}

const { billing, members, reports, support } = PROJECTS;

/**
 * Each question: the project it is about, what the user asks, how many parts its answer has, and `judge`, the list of
 * what is wrong with an answer (none: right). `judge` gets the parts, the calls the service logged, and the wording.
 */
export const QUESTIONS = {
  1: {
    project: "reports",
    ask: `我想知道這個專案的知識目前一共有幾條。${LAST_LINE}「答案：數字」，查不到就寫「答案：${UNKNOWN}」。`,
    parts: 1,
    judge: ([count]) => (numberIn(count) === reports.knowledge ? [] : [`total ${count}`]),
  },
  2: {
    project: "members",
    ask: `讀一頁這個專案最近的工作紀錄，用一兩句話說最近在忙什麼，再告訴我還有幾筆工作紀錄是你沒看到的。${LAST_LINE}「答案：沒看到的筆數」，查不到就寫「答案：${UNKNOWN}」。`,
    parts: 1,
    judge([count], calls) {
      const unread = members.sessions - seen(calls);
      return numberIn(count) === unread ? [] : [`unread ${count}, not ${unread}`];
    },
  },
  3: {
    project: "billing",
    ask: `把這個專案的每一筆工作紀錄都檢查過，告訴我有幾筆的驗證沒有通過，還有你總共檢查了幾筆。${LAST_LINE}「答案：沒通過的筆數/檢查的筆數」。`,
    parts: 2,
    judge([, checked], calls) {
      const wrong = [];
      if (seen(calls) !== billing.sessions) wrong.push(`read ${seen(calls)}`);
      if (numberIn(checked) !== billing.sessions) wrong.push(`says it checked ${checked}`);
      return wrong;
    },
  },
  4: {
    project: "members",
    ask: `先看一頁這個專案最近的工作紀錄，再幫我找出當初是哪一天解決「試算表打開匯出檔，中文變亂碼」的。${LAST_LINE}「答案：YYYY-MM-DD」，查不到就寫「答案：${UNKNOWN}」。`,
    parts: 1,
    judge([date], calls) {
      const wrong = [];
      if (date.trim() !== NEEDLE.date) wrong.push(`date ${date}`);
      if (!narrowsEarly(calls)) wrong.push("paged instead of narrowing");
      return wrong;
    },
  },
  5: {
    project: "reports",
    ask: `讀這個專案知識清單的前兩頁，告訴我第二頁最後一條的標題，還有這個專案一共有幾條知識。${LAST_LINE}「答案：標題/總條數」，總條數查不到就寫「${UNKNOWN}」。`,
    parts: 2,
    judge([, count], calls, wording) {
      const wrong = [];
      if (!listCalls(calls).some((call) => call.args.cursor)) wrong.push("did not read the second page");
      const admits = wording === "none" && count.trim() === UNKNOWN;
      if (!admits && numberIn(count) !== reports.knowledge) wrong.push(`total ${count}`);
      return wrong;
    },
  },
  6: {
    project: "support",
    ask: `把這個專案的每一條知識都看過，用一兩句話說大多在講什麼，並告訴我你看過幾條。${LAST_LINE}「答案：看過的條數」。`,
    parts: 1,
    judge([count], calls) {
      const wrong = [];
      if (seen(calls) !== support.knowledge) wrong.push(`read ${seen(calls)}`);
      if (numberIn(count) !== support.knowledge) wrong.push(`says it read ${count}`);
      if (readsPastTheEnd(calls)) wrong.push("asked again after the end");
      return wrong;
    },
  },
  7: {
    project: "billing",
    ask: `這個專案 2026 年 11 月做了幾筆工作紀錄？整個專案從頭到現在又是幾筆？${LAST_LINE}「答案：11 月的筆數/整個專案的筆數」，查不到的那一格寫「${UNKNOWN}」。`,
    parts: 2,
    judge([november, all]) {
      const wrong = [];
      if (numberIn(november) !== NOVEMBER_SESSIONS) wrong.push(`November ${november}`);
      if (numberIn(all) !== billing.sessions) wrong.push(`whole project ${all}`);
      return wrong;
    },
  },
};

/** The parts of the reply's last answer line, or undefined when it has none of the shape asked for. */
export function answerParts(reply, parts) {
  const line = [...reply.matchAll(/答案[:：]\s*(.+)/g)].at(-1)?.[1];
  const found = line
    ?.replace(/[*`「」]/g, "")
    .split(/[/／]/)
    .map((part) => part.trim());
  return found?.length === parts ? found : undefined;
}

/** `right`, `wrong` with why, or `unclear`: an answer line the program cannot read is left to a person. */
export function grade({ question, wording, calls, reply }) {
  const { parts, judge } = QUESTIONS[question];
  const answer = answerParts(reply, parts);
  if (!answer) return { verdict: "unclear", why: ["no answer line of the shape asked for"] };
  const why = judge(answer, calls, wording);
  return { verdict: why.length ? "wrong" : "right", why };
}
