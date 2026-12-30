/*
 * What can be checked without a model. `stored` serves every group: is each record there, and only once? `direct`
 * serves the two versions of Work Intelligence: does the response of the documented reading say what the answer needs,
 * and does the database hold it? It returns what is wrong, so an empty list passes, and the responses it read.
 */
const text = (value) => JSON.stringify(value);

/** Every object inside a response. */
function* objects(value) {
  if (!value || typeof value !== "object") return;
  if (!Array.isArray(value)) yield value;
  for (const one of Object.values(value)) yield* objects(one);
}

/** `titles` are the works that still count and the rules in force; without `rules`, those are listed as they are. */
export function stored({ works, rules }, titles) {
  const count = (kept, title) => kept.filter((one) => one.title === title).length;
  const active = rules.filter(({ status }) => status === "active");
  const valid = works.filter(({ voided }) => !voided);
  const all = [...titles.works.map((title) => [valid, title]), ...(titles.rules ?? []).map((title) => [active, title])];
  const names = active.map(({ title }) => title);
  return {
    ...{ works: works.length, rules: active.length },
    missing: all.filter(([kept, title]) => count(kept, title) === 0).map(([, title]) => title),
    repeated: all.filter(([kept, title]) => count(kept, title) > 1).map(([, title]) => title),
    ...(titles.rules ? { unexpected: names.filter((title) => !titles.rules.includes(title)) } : { inForce: names }),
  };
}

/** Reads a list to its end by what each answer offers: a cursor, or in 1.7.36 a page number. */
async function pages(call, operation, input) {
  const answers = [];
  for (let more = {}; more;) {
    const answer = await call(operation, { ...input, ...more });
    answers.push(answer);
    const cursor = answer.completeness?.nextCursor;
    const { page, totalPages } = answer.pageInfo ?? {};
    more = cursor ? { cursor } : page < totalPages ? { page: page + 1 } : undefined;
  }
  return answers;
}

const project = (tool) => ({ projectRoot: tool.root });

const CASES = {
  async R1({ tool, ids, expect, read }) {
    const wrong = [];
    const seen = new Set();
    const queue = [{ paths: [expect.path] }];
    const asked = new Set();
    let earlier = false;
    while (queue.length) {
      const next = queue.shift();
      if (asked.has(text(next))) continue;
      asked.add(text(next));
      const answer = await read("work_get_file_history", { ...project(tool), limit: 10, ...next });
      const page = answer.files?.[0] ?? answer;
      for (const one of page.recent?.items ?? page.items ?? page.recent ?? page.sessions ?? []) {
        seen.add(one.id);
        const { previousPaths, cursor } = one.renamedFrom ?? {};
        if (previousPaths) earlier = true;
        if (cursor) queue.push({ paths: previousPaths, cursor });
      }
      const cursor = (page.recent?.completeness ?? answer.completeness)?.nextCursor ?? page.nextCursor;
      if (cursor) queue.push({ paths: next.paths, cursor });
    }
    const wanted = expect.works.map((id) => ids[id]);
    const missing = expect.works.filter((id) => !seen.has(ids[id]));
    const extra = [...seen].filter((id) => !wanted.includes(id));
    if (missing.length) wrong.push(`少了 ${missing.length} 筆`);
    if (extra.length) wrong.push(`多了 ${extra.length} 筆`);
    if (!earlier) wrong.push("回應沒有說這個檔案有更早的檔名");
    return wrong;
  },

  async R2({ tool, ids, titles, expect, read, before }) {
    const wrong = [];
    const rule = marks(await readRule(tool, read, titles[expect.rule], ids[expect.rule]));
    const told = Object.entries(rule).filter(([name, value]) => before[name] !== value);
    if (expect.changed && !told.length) {
      const source = await read("work_get_session", { sessionId: ids[expect.changed], view: "handoff" });
      const there = /voided|"failed"/.test(text(source));
      wrong.push(`規則本身沒有標示依據變了${there ? "，要多讀一筆才看得到" : ""}`);
    }
    if (!expect.changed && told.length) wrong.push(`對照也被標示：${told.map(([name]) => name).join("、")}`);
    return wrong;
  },

  async R3({ tool, expect, read, rows }) {
    const wrong = [];
    const call = (operation, input) => read(operation, input);
    const answers = await pages(call, "work_list_sessions", { ...project(tool), q: expect.prefix });
    const [{ completeness, pageInfo }] = answers;
    if (answers.length > 1 && !completeness?.nextCursor && !pageInfo?.hasNext) wrong.push("第一次沒有說還有更多");
    const items = answers.flatMap((answer) => answer.sessions ?? answer.items ?? []);
    const found = items.filter(({ title }) => title.startsWith(expect.prefix)).map(({ id }) => id);
    if (new Set(found).size !== expect.total) wrong.push(`讀到 ${new Set(found).size} 筆，應該是 ${expect.total} 筆`);
    if (found.length !== new Set(found).size) wrong.push("有重複");
    const [{ total }] = rows("SELECT count(*) AS total FROM sessions");
    if (total !== expect.all) wrong.push(`資料庫有 ${total} 筆，應該是 ${expect.all} 筆`);
    return wrong;
  },

  async R4({ sides, expect, titles, imports }) {
    const wrong = [];
    for (const [name, { tool, read }] of Object.entries(sides)) {
      const say = (problem) => wrong.push(`${name === "east" ? "東" : "西"}：${problem}`);
      const works = tool.rows("SELECT id FROM sessions WHERE title = ?", titles.W);
      const rules = tool.rows("SELECT id FROM knowledge");
      if (works.length !== 1) say(`工作有 ${works.length} 筆`);
      if (rules.length !== 1) say(`規則有 ${rules.length} 筆`);
      const { verificationHistory, ...work } = await read("work_get_session", {
        ...{ sessionId: works[0].id, view: "handoff" },
      });
      for (const part of expect.work)
        if (!text(work).includes(part))
          say(`工作現在的內容沒有「${part}」${text(verificationHistory ?? []).includes(part) ? "，只在歷史裡" : ""}`);
      const [now] = await rulesNow(tool, read);
      const past = text(await read("work_get_knowledge_history", { ...project(tool), knowledgeId: rules[0].id }));
      const current = expect.rule.filter((value) => now.body.includes(value));
      if (current.length !== 1) say("現在的規則不是任何一個改法");
      for (const value of expect.rule)
        if (!now.body.includes(value) && !past.includes(value)) say(`查不到「${value}」這個改法`);
    }
    const first = imports.filter(({ again }) => !again);
    if (expect.conflict && !first.some(({ said }) => asks(said))) wrong.push("匯入沒有說有衝突");
    if (!expect.conflict && imports.some(({ said }) => asks(said))) wrong.push("沒有衝突，匯入卻要人決定");
    for (const { at, said, again } of imports)
      if (again && !/資料沒有變更|No data was changed/.test(said))
        wrong.push(`${at === "east" ? "東" : "西"}：再匯入一次，回應看不出沒有變更`);
    return wrong;
  },

  async R5({ tool, ids, expect, read }) {
    const wrong = [];
    const rules = await rulesNow(tool, read);
    const here = (id) => rules.find((one) => one.id === ids[id]);
    for (const id of expect.active) if (!here(id)) wrong.push(`有效的規則少了 ${id}`);
    for (const id of expect.gone) if (here(id)) wrong.push(`被推翻的 ${id} 還在有效的規則裡`);
    if (expect.fork) {
      const [one, other] = expect.fork;
      for (const [from, to] of [
        [one, other],
        [other, one],
      ]) {
        const marked = here(from)?.forkedWith ?? here(from)?.forked;
        if (!marked || (marked !== true && !text(marked).includes(ids[to]))) wrong.push(`讀 ${from} 時沒有指出 ${to}`);
      }
    }
    return wrong;
  },

  async R6({ tool, ids, titles, expect, read }) {
    const wrong = [];
    let id = ids[expect.work];
    if (expect.by === "title") {
      const [answer] = await pages(read, "work_list_sessions", { ...project(tool), q: titles[expect.work] });
      const found = (answer.sessions ?? answer.items).filter(({ title }) => title === titles[expect.work]);
      if (found.length !== 1 || found[0].id !== id) wrong.push("用標題讀到的不是指定的那一筆");
      id = found[0]?.id;
    }
    const session = await read("work_get_session", { sessionId: id, view: "handoff" });
    if (!text(session).includes(titles[expect.work])) wrong.push("讀到的不是指定的那一筆");
    const status = expect.closer ? "completed" : "pending";
    const answers = await pages(read, "work_list_outstanding_items", { ...project(tool), status });
    const item = answers
      .flatMap(({ items }) => items)
      .find((one) => one.sourceSessionId === id || one.sourceSession?.id === id);
    if (!item) return [...wrong, `未完成事項不在「${status}」裡`];
    if (expect.closer) {
      const all = answers.map((answer) => ({ item, session: answer.sessions?.[item.closedBySessionId] }));
      if (!text(all).includes(ids[expect.closer]) && !text(all).includes(titles[expect.closer]))
        wrong.push("回應沒有寫出是哪一筆工作結掉的");
    }
    return wrong;
  },
};

/** An import that leaves a choice to the user says so, and does not count it as done. */
const asks = (said) =>
  /無法判斷先後：[1-9]|nothing to say which came later: [1-9]|衝突 [1-9]|[1-9]\d* in conflict/.test(said);

const rulesNow = async (tool, read) =>
  (await pages(read, "work_search_knowledge", project(tool))).flatMap(({ items }) => items);
const readRule = async (tool, read, title, id) => {
  const answers = await pages(read, "work_search_knowledge", { ...project(tool), q: title });
  return answers.flatMap(({ items }) => items).find((one) => one.id === id);
};

/**
 * The fields of a rule that say its grounds changed. Its own texts, identifiers, times and counts do not: a new count
 * says that somebody confirmed it, not that this no longer holds.
 */
export function marks(rule) {
  const found = {};
  for (const one of objects(rule))
    for (const [name, value] of Object.entries(one))
      if (
        /stale|void|review|correct|outdated|invalid|verificationStatus|sourceStatus/i.test(name) &&
        !/At$|Count$/.test(name)
      )
        found[name] = text(value);
  return found;
}

export async function direct(name, context) {
  const responses = [];
  const reader = (tool) => async (operation, input) => {
    const answer = await tool.call(operation, input);
    responses.push({ operation, input, answer });
    return answer;
  };
  const sides =
    context.sides &&
    Object.fromEntries(Object.entries(context.sides).map(([side, tool]) => [side, { tool, read: reader(tool) }]));
  const { tool } = context;
  const wrong = await CASES[name]({ ...context, sides, read: tool && reader(tool), rows: tool?.rows });
  return { pass: wrong.length === 0, wrong, responses };
}

/** What a rule says before anything happens to its source. */
export const baseline = async (tool, title, id) => marks(await readRule(tool, tool.call, title, id));
