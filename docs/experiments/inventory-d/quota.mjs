// 盤點 d（甲）：Agent 讀取與回條的大小上限。純 JavaScript、去重的廣度優先搜尋，不匯入產品。
//
//   s = ⌊(B − F − |server| − |K|) / max(n, 1)⌋，f + 1 ≤ s，最多 10 個 Session，max-min 分配
//
// 判準只看「存了什麼」與「輸出的 JSON 文字」，不看組裝時的中間值：
//   Q1 輸出 ≤ B                         Q2 有東西沒顯示 ⟹ 有標記
//   Q3 沒有東西被切 ⟹ 沒有標記          Q4 每個列出的 Session 有 id，沒列出的有計數
//
// 用法：node quota.mjs > quota.model.out
import { availableParallelism } from "node:os";
import { URL } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

const B = 24_000, ID = 66, TEXT = 200, MAX_LISTED = 10, PREVIEW = 240;
const t0 = Date.now(), LIMIT_MS = 50_000;
const memo = (make) => { const known = new Map(); return (...key) => { const k = key.join("|"); if (!known.has(k)) known.set(k, make(...key)); return known.get(k); }; };
const widths = new Map();
const width = (text) => { if (!widths.has(text)) widths.set(text, JSON.stringify(text).length - 2); return widths.get(text); };
const size = (value) => JSON.stringify(value).length;
const SECTIONS = ["decisions", "outcomes", "nextSteps"];

/** 最長的前綴，連同刪節號的 JSON 寬度 ≤ limit。同一字元重複的文字，寬度除以倍率即可。 */
function cut(text, limit) {
  if (width(text) <= limit) return { text, cut: false };
  const each = width(text[0]);
  return { text: text.slice(0, Math.max(0, Math.floor((limit - 1) / each))) + "…", cut: true };
}
/** 錯版用：上限算成字元數，不是 JSON 寬度。 */
const cutUnits = (text, limit) =>
  text.length <= limit ? { text, cut: false } : { text: `${text.slice(0, limit - 1)}…`, cut: true };
const text = memo((jsonWidth, scale) => ({ 1: "a", 2: '"', 6: "\u0001" })[scale].repeat(Math.ceil(jsonWidth / scale)));

/* ---------- 系統一：候選 context（配額） ---------- */

function share(demands, total, even) {
  const given = demands.map(() => 0);
  if (even) return demands.map((d) => Math.min(d, Math.floor(total / Math.max(demands.length, 1))));
  let left = total;
  demands.map((d, i) => [d, i]).sort((a, b) => a[0] - b[0]).forEach(([d, i], k) => {
    given[i] = Math.min(d, Math.floor(left / (demands.length - k)));
    left -= given[i];
  });
  return given;
}

function context(input, rule) {
  const shorten = rule.units ? cutUnits : cut;
  const fits = (id) => rule.anyId || width(id) <= ID;
  const wide = input.sessions.filter((x) => fits(x.id));
  const listed = rule.noListCap ? wide : wide.slice(0, MAX_LISTED);
  const unlisted = input.sessions.length - listed.length;
  const name = shorten(input.projectName, TEXT);
  const hidden = ["id", "projectId"].filter((key) => !fits(input[key]));
  const answer = {
    outcome: "knowledge_candidate_context",
    request: {
      ...(hidden.includes("id") ? {} : { id: input.id }),
      ...(hidden.includes("projectId") ? {} : { projectId: input.projectId }),
      ...(hidden.length && !rule.silentId ? { notShown: hidden } : {}),
      projectName: name.text,
      ...(name.cut ? { projectNameTruncated: true } : {}),
      sourceSessionCount: input.sessions.length,
    },
    sessions: [],
    ...(unlisted && !rule.silentUnlisted ? { sessionsNotListed: unlisted } : {}),
    existingKnowledge: input.knowledge,
    server: input.server,
  };
  const items = listed.map((x) => {
    const title = shorten(x.title, TEXT);
    // 今天的規則：outcomes 不是陣列時，整份 workSummary 當成沒有。
    const readable = rule.wholeSummary && !Array.isArray(x.work.outcomes) ? {} : x.work;
    const queue = SECTIONS.flatMap((name) => (readable[name] ?? []).map((value) => ({ name, value })));
    const totals = Object.fromEntries(SECTIONS.map((name) => [name, (readable[name] ?? []).length]));
    const shell = { id: x.id, title: title.text, completedAt: "2026-01-01T00:00:00.000Z", totals, shown: { decisions: [], outcomes: [], nextSteps: [] }, handoff: x.handoff, truncated: false };
    return { shell, queue, cutTitle: title.cut, summary: queue.length ? undefined : x.summary };
  });
  const full = items.map(({ shell, queue, summary }) => {
    // 完整的大小：外框，加上每一項的 JSON 寬度、引號與逗號；再加這個 Session 自己的逗號（f + 1 ≤ s）。
    const items = queue.reduce((sum, q) => sum + width(q.value) + 3, 0);
    return size({ ...shell, truncated: true }) + items + (summary === undefined ? 0 : width(cut(summary, PREVIEW).text) + 13) + 1;
  });
  const n = Math.max(items.length, 1);
  const frame = rule.noServer ? size({ ...answer, server: null }) - 4 : size(answer);
  const total = n * Math.floor((B - frame) / n);
  const quota = share(full, total, rule.even);
  answer.sessions = items.map(({ shell, queue, cutTitle, summary }, index) => {
    const out = { ...shell, shown: { decisions: [], outcomes: [], nextSteps: [] } };
    let left = quota[index] - 1 - size({ ...shell, truncated: true });
    let whole = !cutTitle;
    if (summary !== undefined) {
      const shown = cut(summary, Math.max(1, Math.min(PREVIEW, left - 13)));
      if (left >= 14) out.summary = shown.text;
      whole &&= left >= 14 && !shown.cut;
    }
    for (const { name, value } of queue) {
      const cost = width(value) + 3;
      if (cost <= left) { out.shown[name].push(value); left -= cost; continue; }
      if (left >= 24) out.shown[name].push(cut(value, left - 3).text);
      whole = false;
      break;
    }
    out.truncated = rule.neverMark ? false : rule.alwaysMark ? true : !whole;
    return out;
  });
  return JSON.stringify(answer);
}

function judgeContext(input, output) {
  const bad = [];
  if (output.length > B) bad.push("Q1 輸出超過 B");
  const answer = JSON.parse(output);
  const stored = new Map(input.sessions.map((x) => [x.id, x]));
  for (const shown of answer.sessions) {
    const x = shown.id && stored.get(shown.id);
    if (!x) { bad.push("Q4 列出的 Session 沒有可用的 id"); continue; }
    const lost =
      shown.title !== x.title ||
      SECTIONS.some((name) => { const kept = x.work[name] ?? []; return shown.shown[name].length !== kept.length || kept.some((value, i) => shown.shown[name][i] !== value); }) ||
      (SECTIONS.every((name) => !(x.work[name] ?? []).length) && shown.summary !== x.summary);
    if (lost && !shown.truncated) bad.push("Q2 有內容沒顯示卻沒有標記");
    if (!lost && shown.truncated) bad.push("Q3 沒被切卻有標記");
  }
  if (new Set(answer.sessions.map((x) => x.id)).size + (answer.sessionsNotListed ?? 0) !== input.sessions.length)
    bad.push("Q4 沒列出的 Session 沒有計數");
  for (const key of ["id", "projectId"])
    if (answer.request[key] !== input[key] && !answer.request.notShown?.includes(key)) bad.push("Q2 固定部分的 id 無聲消失");
  if ((answer.request.projectName !== input.projectName) !== Boolean(answer.request.projectNameTruncated)) bad.push("Q2 專案名稱的標記不對");
  return bad;
}

const idOf = (index, w, scale = 1) => String.fromCharCode(97 + index) + text(Math.max(0, w - 1), scale);
const knowledgeOf = (w) => (w <= 2 ? "" : "k".repeat(w - 2));
const work = (d, o, n) => ({ decisions: d, outcomes: o, nextSteps: n });

// 一甲：每個欄位各自由窄到寬。狀態＝每個欄位的級數；操作＝把一個欄位加寬一級。所有組合都會走到。
const AXES = {
  n: [0, 1, 2, 9, 10, 11, 12],
  id: [1, ID - 2, ID, ID + 1, 30_000],
  title: [0, 1, TEXT, TEXT + 1, 30_000],
  scale: [1, 2, 6],
  item: [0, 1, 400, 5_000],
  count: [0, 1, 20],
  fixed: [1, ID, ID + 1, 30_000],
  knowledge: [2, 12_000],
  server: [40, 184],
};
const axisNames = Object.keys(AXES);
function fieldInput(levels) {
  const v = Object.fromEntries(axisNames.map((name, i) => [name, AXES[name][levels[i]]]));
  const items = Array.from({ length: v.count }, () => text(v.item, v.scale));
  return {
    id: text(v.fixed, 1), projectId: text(v.fixed, 1), projectName: text(v.fixed, v.scale),
    knowledge: knowledgeOf(v.knowledge), server: "s".repeat(v.server - 2),
    sessions: Array.from({ length: v.n }, (_, i) => ({ id: idOf(i, v.id), title: text(v.title, v.scale), summary: text(v.item, v.scale), handoff: false, work: work(items, items.slice(0, 1), []) })),
  };
}
const fieldSystem = {
  name: "一甲 配額：每個欄位的寬度", start: axisNames.map(() => 0), key: (s) => s.join(),
  next: (s) => axisNames.flatMap((name, i) => (s[i] + 1 < AXES[name].length ? [s.map((x, j) => (i === j ? x + 1 : x))] : [])),
  check: (s, rule) => { const input = fieldInput(s); return judgeContext(input, context(input, rule)); },
  show: (s) => axisNames.map((name, i) => `${name}=${AXES[name][s[i]]}`).join(" "),
};

// 一乙：寬窄不同的 Session 混在一起。狀態＝每一類的個數（順序不影響判準）；操作＝多一個某類的 Session。
const KINDS = {
  "短": (i) => ({ id: idOf(i, 36), title: "t", summary: "s", handoff: false, work: work(["a"], ["b"], []) }),
  "跳脫極限": (i) => ({ id: idOf(i, ID), title: text(30_000, 6), summary: "s", handoff: true, work: work(Array(20).fill(text(4_000, 6)), Array(20).fill(text(4_000, 6)), []) }),
  "三段皆空": (i) => ({ id: idOf(i, 36), title: "t", summary: text(20_000, 2), handoff: false, work: work([], [], []) }),
  "只有決策的匯入摘要": (i) => ({ id: idOf(i, 36), title: "t", summary: "s", handoff: false, work: { decisions: ["d"], nextSteps: ["n"] } }),
  "極寬 id": (i) => ({ id: idOf(i, 3_000), title: "t", summary: "s", handoff: false, work: work(["a"], [], []) }),
};
const kindNames = Object.keys(KINDS);
const mixSystem = {
  name: "一乙 配額：不同的 Session 混合", start: kindNames.map(() => 0), key: (s) => s.join(),
  next: (s) => (s.reduce((a, b) => a + b, 0) < 12 ? kindNames.map((_, i) => s.map((x, j) => (i === j ? x + 1 : x))) : []),
  check: (s, rule) => {
    const kinds = kindNames.flatMap((name, i) => Array(s[i]).fill(name));
    return [2, 12_000].flatMap((knowledge) => {
      const input = { id: "r", projectId: "p", projectName: text(1_000, 6), knowledge: knowledgeOf(knowledge), server: "s".repeat(182), sessions: kinds.map((name, i) => KINDS[name](i)) };
      return judgeContext(input, context(input, rule));
    });
  },
  show: (s) => kindNames.map((name, i) => `${name}×${s[i]}`).join(" "),
};

/* ---------- 系統二：自己分頁的讀取（回補、審查、報告 context） ---------- */

const ROWS = [1, B / 2, B - 400, B, 30_000, 139_000];
function pages(rows, rule) {
  const out = [];
  for (let at = 0; at < rows.length; ) {
    const frame = (more) => ({ request: { id: "r" }, items: [], more, server: "s".repeat(182) });
    const page = frame(true);
    let used = size(page) + (rule.noServerFrame ? -182 : 0);
    while (at < rows.length) {
      let item = { id: at, text: "x".repeat(rows[at]) };
      if (page.items.length === 0 && used + size(item) + 1 > B && !rule.firstRowAlways)
        item = { id: at, text: "x".repeat(Math.max(0, B - used - 60)), truncated: true };
      if (page.items.length > 0 && used + size(item) + 1 > B) break;
      used += size(item) + 1;
      page.items.push(item);
      at += 1;
    }
    page.more = at < rows.length;
    out.push(JSON.stringify(page));
  }
  return out;
}
const pageSystem = {
  name: "二 分頁讀取：每列的寬度", start: [], key: (s) => s.join(),
  next: (s) => (s.length < 5 ? ROWS.map((_, i) => [...s, i]) : []),
  check: (s, rule) => {
    const rows = s.map((i) => ROWS[i]), bad = [], seen = [];
    for (const output of pages(rows, rule)) {
      if (output.length > B) bad.push("Q1 輸出超過 B");
      for (const item of JSON.parse(output).items) {
        seen.push(item.id);
        if ((item.text.length !== rows[item.id]) !== Boolean(item.truncated)) bad.push("Q2 有內容沒顯示卻沒有標記");
      }
    }
    if (seen.join() !== rows.map((_, i) => i).join()) bad.push("Q4 有一列沒有列出");
    return bad;
  },
  show: (s) => `各列寬度=[${s.map((i) => ROWS[i]).join(", ")}]`,
};

/* ---------- 系統三：寫入回條（put：過寬就不寫） ---------- */

const RECEIPT = { id: ID, projectId: ID, previousTitle: TEXT, summary: TEXT, failureReason: TEXT };
const FIELD_WIDTHS = [null, 0, 1, "limit", "over", 30_000];
function receipt(values, rule) {
  const out = { outcome: "updated" }, missing = [];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const isId = RECEIPT[key] === ID;
    if (rule.echo) { out[key] = value; continue; }
    if (isId && width(value) > ID) { missing.push(key); continue; }
    const shown = isId ? { text: value, cut: false } : cut(value, TEXT);
    out[key] = shown.text;
    if (shown.cut) missing.push(key);
  }
  if (missing.length && !rule.silentPut) out.notWhole = missing;
  return JSON.stringify({ ...out, server: "s".repeat(182) });
}
const receiptValue = (key, level, scale) => {
  const w = FIELD_WIDTHS[level];
  if (w === null) return undefined;
  return text(w === "limit" ? RECEIPT[key] : w === "over" ? RECEIPT[key] + 1 : w, scale);
};
const receiptKeys = Object.keys(RECEIPT);
const receiptSystem = {
  name: "三 寫入回條：每個欄位的寬度", start: receiptKeys.map(() => 0), key: (s) => s.join(),
  next: (s) => receiptKeys.flatMap((_, i) => (s[i] + 1 < FIELD_WIDTHS.length ? [s.map((x, j) => (i === j ? x + 1 : x))] : [])),
  check: (s, rule) => [1, 6].flatMap((scale) => {
    const values = Object.fromEntries(receiptKeys.map((key, i) => [key, receiptValue(key, s[i], scale)]));
    const output = receipt(values, rule), answer = JSON.parse(output), bad = [];
    if (output.length > B) bad.push("Q1 輸出超過 B");
    for (const key of receiptKeys) {
      const lost = answer[key] !== values[key], marked = Boolean(answer.notWhole?.includes(key));
      if (lost && !marked) bad.push("Q2 有內容沒顯示卻沒有標記");
      if (!lost && marked) bad.push("Q3 沒被切卻有標記");
    }
    return bad;
  }),
  show: (s) => receiptKeys.map((key, i) => `${key}=${FIELD_WIDTHS[s[i]]}`).join(" "),
};

/* ---------- 去重的廣度優先搜尋 ---------- */

function search(system, rule, stopAtFirst = false) {
  const seen = new Set([system.key(system.start)]);
  let level = [system.start], depth = 0, failures = 0, done = true;
  const kinds = new Map();
  while (level.length) {
    const next = [];
    for (const state of level) {
      if (Date.now() - t0 > LIMIT_MS) { done = false; break; }
      const bad = new Set(system.check(state, rule));
      if (bad.size) failures += 1;
      for (const kind of bad) if (!kinds.has(kind)) kinds.set(kind, system.show(state));
      if (stopAtFirst && bad.size) return { states: seen.size, depth, failures, kinds, done: true };
      for (const to of system.next(state)) {
        const key = system.key(to);
        if (!seen.has(key)) { seen.add(key); next.push(to); }
      }
    }
    if (!done) break;
    if (next.length) depth += 1;
    level = next;
  }
  return { states: seen.size, depth, failures, kinds, done };
}

const systems = [fieldSystem, mixSystem, pageSystem, receiptSystem];
const VARIANTS = [
  ["錯版", "配額沒有扣掉 server", mixSystem, { noServer: true }],
  ["錯版", "標題上限算字元數，不算 JSON 寬度", fieldSystem, { units: true }],
  ["錯版", "極寬的 id 照樣列出", fieldSystem, { anyId: true }],
  ["錯版", "沒列出的 Session 不計數", mixSystem, { silentUnlisted: true }],
  ["錯版", "固定部分的 id 無聲消失", fieldSystem, { silentId: true }],
  ["錯版", "被切也不標記", mixSystem, { neverMark: true }],
  ["錯版", "一律標記", mixSystem, { alwaysMark: true }],
  ["錯版", "分頁框架沒有扣掉 server", pageSystem, { noServerFrame: true }],
  ["錯版", "回條照樣回送文字", receiptSystem, { echo: true }],
  ["錯版", "回條過寬就不寫，也不標記", receiptSystem, { silentPut: true }],
  ["設計原文", "分頁的第一列一定放進去（發現 M1）", pageSystem, { firstRowAlways: true }],
  ["設計原文", "outcomes 不是陣列就當成沒有 workSummary（發現 M4）", mixSystem, { wholeSummary: true }],
  ["對照", "平均分配（應該是綠的）", mixSystem, { even: true }],
  ["對照", "不限 10 個（綠：n ≤ 12 時標題 200 仍放得下）", mixSystem, { noListCap: true }],
];

if (!isMainThread) {
  const { at, variant } = workerData;
  parentPort.postMessage(variant === undefined ? search(systems[at], {}) : search(VARIANTS[variant][2], VARIANTS[variant][3], true));
}
const run = (job) => new Promise((resolve, reject) => new Worker(new URL(import.meta.url), { workerData: job }).once("message", resolve).once("error", reject));
if (isMainThread) {
const jobs = [...systems.map((_, at) => ({ at })), ...VARIANTS.map((_, variant) => ({ variant }))];
const results = Array(jobs.length);
let taken = 0;
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, async () => { while (taken < jobs.length) { const i = taken++; results[i] = await run(jobs[i]); } }));
const main = systems.map((system, i) => ({ system, ...results[i] }));
const variants = VARIANTS.map(([group, label], i) => ({ group, label, ...results[systems.length + i] }));
console.log(`窮舉結果：反例 ${main.reduce((a, r) => a + r.failures, 0)}｜狀態 ${main.reduce((a, r) => a + r.states, 0)}`);

console.log(`錯版：紅 ${variants.filter((v) => v.group === "錯版" && v.failures).length}`);
console.log(`錯版總數：${variants.filter((v) => v.group === "錯版").length}`);
console.log("");
console.log("主版本＝設計最終處置，加上發現 M1、M4 的修正；設計原文的規則列在下面，各自單獨換回去。");
for (const r of main) console.log(`${r.system.name}：狀態 ${r.states}，反例 ${r.failures}，${r.done ? "走完" : "沒有走完"}，走到第 ${r.depth} 層`);
for (const r of main) for (const [kind, at] of r.kinds) console.log(`  反例 ${r.system.name}｜${kind}｜${at}`);
console.log("");
for (const v of variants) {
  console.log(`${v.group}｜${v.failures ? "紅" : "綠"}｜${v.label}`);
  for (const [kind, at] of v.kinds) console.log(`    ${kind}：${at}`);
}
console.error(`${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
}
