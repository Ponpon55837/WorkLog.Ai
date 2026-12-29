// 時鐘慢或同一刻存檔時，頁面正文是不是歷史裡號碼最大的那一版：現況與四種規則的窮舉。
// node docs/experiments/p4-reimport/p4-page-order.model.mjs
//
// 不讀產品、不讀時鐘。每一組設定從起點走遍所有走得到的狀態，每次匯入都立刻再匯同一檔一次。
// 只看版本歷史與正文；檢查進度與更新請求在 p4-reimport.model.mjs。策略只有 newer-wins，每一份的文字都不同。
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

// ---------------------------------------------------------------- 狀態
// version  { id, t, knew, vector }  一列歷史；t 是存下的時間；knew 是真值：存檔的人手上有的版本
// computer { list, body, vector }   list 依號碼由小到大（號碼＝位置 + 1）；body 是正文出自哪一版；vector 是頁面列的計數
// 同一刻的先後看 id。id 是亂數，所以每次存檔兩種都走：比既有的都小，或比既有的都大。
const byTime = (a, b) => a.t - b.t || a.id - b.id;
const last = (list) => list.at(-1);
const has = (list, id) => list.some((version) => version.id === id);
const joined = (a, b) => a.map((count, index) => Math.max(count, b[index]));
const covers = (a, b) => a.every((count, index) => count >= b[index]);
const without = (list, id) => list.filter((version) => version.id !== id);
const find = (list, id) => list.find((version) => version.id === id);
const union = (here, file) => [...here.list, ...file.list.filter(({ id }) => !has(here.list, id))];
const CONFLICT = "conflict";

/** 兩邊各自的正文出自哪一版，依時間、再依 id 較晚的那個。 */
const laterBody = (here, file) => [find(here.list, here.body), find(file.list, file.body)].sort(byTime)[1].id;

/** 目前的那一版排最後，其餘依時間。 */
const currentLast = (list, body) => [...without(list, body).sort(byTime), find(list, body)];

// ---------------------------------------------------------------- 規則：匯入一份檔案之後的歷史與正文
/** 現況（pageBodyOf、orderPageVersions、importedBodyIsSettledHistory）。 */
function now(here, file) {
  if (here.body === file.body) return merged(here, file, here.body);
  const added = file.list.filter(({ id }) => !has(here.list, id));
  if (added.length === 0) {
    const settled = last(here.list).id !== file.body;
    return settled ? here : CONFLICT;
  }
  const { list, collides } = numbered(here, file);
  const [previous, newest] = list.slice(-2);
  if (collides && previous.t === newest.t) return CONFLICT;
  // 「最新一版是檔案的」取用檔案的正文；否則留本機的正文，不看它是不是最新一版。
  return { ...here, list, body: has(here.list, newest.id) ? here.body : file.body };
}

function numbered(here, file) {
  const added = file.list.flatMap((version, index) => (has(here.list, version.id) ? [] : [{ version, no: index }]));
  const all = [...here.list.map((version, index) => ({ version, no: index })), ...added];
  const collides = new Set(all.map(({ no }) => no)).size < all.length;
  all.sort(collides ? (a, b) => byTime(a.version, b.version) : (a, b) => a.no - b.no);
  return { list: all.map(({ version }) => version), collides };
}
const merged = (here, file, body) => ({ ...here, list: numbered(here, file).list, body });

/** 甲：目前的那一版永遠排最後，其餘依時間；兩邊目前不同時取時間較晚的。 */
function currentStaysLast(here, file) {
  const added = file.list.some(({ id }) => !has(here.list, id));
  const body = added && here.body !== file.body ? laterBody(here, file) : here.body;
  return { ...here, list: added ? currentLast(union(here, file), body) : here.list, body };
}

/** 乙：頁面列的計數說誰知道誰；分不出才看時間，再看 id。 */
function countsDecide(here, file) {
  const vector = joined(here.vector, file.vector);
  const body = covers(here.vector, file.vector)
    ? here.body
    : covers(file.vector, here.vector)
      ? file.body
      : laterBody(here, file);
  return { list: currentLast(union(here, file), body), body, vector };
}

/** 丙與建議共用：歷史依 (時間, id) 排，目前的就是最後一版。 */
function timeIsTheOrder(here, file) {
  const list = union(here, file).sort(byTime);
  return { ...here, list, body: last(list).id };
}

/**
 * 建議：一邊的歷史包含另一邊時，它目前的那一版就是答案；否則取 (時間, id) 較晚的。答案排最後，其餘依 (時間, id)。
 * 新版存出來的歷史裡，目前的本來就是最晚的，所以和丙是同一條公式；舊版留下的倒退時間不會讓正文跳回較舊的一版。
 */
function widerThenLater(here, file) {
  if (file.list.every(({ id }) => has(here.list, id))) return here;
  const body = here.list.every(({ id }) => has(file.list, id)) ? file.body : laterBody(here, file);
  return { ...here, list: currentLast(union(here, file), body), body };
}

// ---------------------------------------------------------------- 存檔
const asClock = (_list, clock) => clock;
/** max(現在, 同頁最晚一版的時間 + 1 毫秒)；0.001 是一毫秒。 */
const afterAll = (list, clock) => Math.max(clock, ...list.map(({ t }) => t + 0.001));
/** 只和號碼最大的那一版比。 */
const afterLast = (list, clock) => Math.max(clock, last(list).t + 0.001);

function saved(rule, computer, at, clock, id) {
  const vector = computer.vector.map((count, index) => (index === at ? count + 1 : count));
  const knew = computer.list.map((version) => version.id).sort((a, b) => a - b);
  const version = { id, t: Number(rule.stamp(computer.list, clock).toFixed(3)), knew };
  return { list: [...computer.list, version], body: id, vector };
}

// ---------------------------------------------------------------- 要成立的事
const LAST = "正文不是號碼最大的那一版";
const AGAIN = "同一檔再匯一次又寫入";
const REFUSED = "匯入回報衝突，沒有收下對方的版本";
const LOST = "正文退回到寫的人已經看過並蓋掉的版本";
const APART = "兩台持有同一組版本，正文不同";
const NUMBERS = "兩台持有同一組版本，正文相同，只有較舊各版的號碼不同";

const superseded = ({ list, body }) => list.some(({ knew }) => knew.includes(body));
const key = ({ list, body }) => JSON.stringify([list.map(({ id }) => id), body]);
const sameSet = (a, b) => a.list.length === b.list.length && a.list.every(({ id }) => has(b.list, id));

function* violations(rule, before, file, after) {
  if (after === CONFLICT) {
    yield REFUSED;
    return;
  }
  if (last(after.list).id !== after.body) yield LAST;
  const again = rule.merge(after, file);
  if (again === CONFLICT) yield REFUSED;
  else if (key(again) !== key(after)) yield AGAIN;
  if (superseded(after) && !superseded(before)) yield LOST;
}

// ---------------------------------------------------------------- 窮舉
const CLOCKS = {
  right: { name: "時鐘準", times: (clock) => [clock + 1] },
  wrong: { name: "時鐘慢或同一刻", times: (clock) => [clock + 1, clock, clock - 1.5] },
};

/** 舊版留下的歷史：第二版存在時鐘倒退之後，兩台都還是它，或只有 A 有它。 */
const OLD = {
  fresh: () => ({ list: [{ id: 0, t: 1, knew: [] }], body: 0, vector: [] }),
  backwards: () => ({
    list: [
      { id: 0, t: 1, knew: [] },
      { id: 1, t: -1, knew: [0] },
    ],
    body: 1,
    vector: [],
  }),
};

function startOf({ computers, old }) {
  const zeros = Array.from({ length: computers }, () => 0);
  const plain = () => ({ ...OLD.fresh(), vector: zeros });
  const states = Array.from({ length: computers }, (_, index) =>
    old && (old === "both" || index === 0) ? { ...OLD.backwards(), vector: zeros.with(0, 1) } : plain(),
  );
  return { computers: states, clock: 1, saves: 0, low: 0, high: old ? 1 : 0 };
}

function* successors(chosen, world, limits) {
  for (const [at, computer] of world.computers.entries()) {
    const behind = limits.oldA && at === 0;
    const rule = behind ? RULES.now : chosen;
    const name = "ABC"[at];
    if (world.saves < limits.saves) {
      for (const time of CLOCKS[limits.clock].times(world.clock)) {
        for (const id of [world.low - 1, world.high + 1]) {
          const next = saved(rule, computer, at, time, id);
          const used = { clock: Math.max(world.clock, time), saves: world.saves + 1 };
          const ids = { low: Math.min(world.low, id), high: Math.max(world.high, id) };
          yield { step: `${name} 存 ${id}（時鐘 ${time}）`, next: { ...world, ...used, ...ids, computers: world.computers.with(at, next) } };
        }
      }
    }
    for (const [from, file] of world.computers.entries()) {
      if (from === at) continue;
      const after = rule.merge(computer, file);
      // 還沒升級的那台自己的問題不算在規則頭上。
      const found = behind ? [] : [...violations(rule, computer, file, after)];
      const next = after === CONFLICT ? world : { ...world, computers: world.computers.with(at, after) };
      yield { step: `${name} 匯入 ${"ABC"[from]}`, next, found };
    }
  }
}

function explore(rule, limits) {
  const start = startOf(limits);
  const from = new Map([[JSON.stringify(start), undefined]]);
  const found = new Map();
  const trail = (state) => {
    const steps = [];
    for (let at = from.get(state); at; at = from.get(at.parent)) steps.unshift(at.step);
    return steps;
  };
  const note = (kind, steps) => {
    const known = found.get(kind);
    if (known) known.count += 1;
    else found.set(kind, { count: 1, steps: steps() });
  };
  for (const [state] of from) {
    const world = JSON.parse(state);
    for (const [index, one] of world.computers.entries())
      for (const other of world.computers.slice(index + 1))
        if (sameSet(one, other) && key(one) !== key(other)) note(one.body === other.body ? NUMBERS : APART, () => trail(state));
    for (const { step, next, found: kinds = [] } of successors(rule, world, limits)) {
      for (const kind of kinds) note(kind, () => [...trail(state), step]);
      const text = JSON.stringify(next);
      if (!from.has(text)) from.set(text, { parent: state, step });
    }
  }
  return { states: from.size, found: [...found] };
}

// ---------------------------------------------------------------- 規則、設定與輸出
const RULES = {
  now: { name: "現況", merge: now, stamp: asClock },
  first: { name: "甲：目前的排最後，其餘依時間", merge: currentStaysLast, stamp: asClock },
  second: { name: "乙：計數，再時間，再 id", merge: countsDecide, stamp: asClock },
  third: { name: "丙：存檔時間不早於同頁最晚一版，(時間, id) 決定一切", merge: timeIsTheOrder, stamp: afterAll },
  order: { name: "只用 (時間, id)，存檔時間照時鐘", merge: timeIsTheOrder, stamp: asClock },
  both: { name: "建議：丙的時間，包含關係先於時間，目前的排最後", merge: widerThenLater, stamp: afterAll },
  short: { name: "建議，但時間只和號碼最大的一版比", merge: widerThenLater, stamp: afterLast },
};
const SETTINGS = [
  { computers: 2, saves: 3, clock: "right" },
  { computers: 2, saves: 3, clock: "wrong" },
  { computers: 3, saves: 3, clock: "right" },
  { computers: 3, saves: 3, clock: "wrong" },
  { computers: 2, saves: 2, clock: "wrong", old: "both" },
  { computers: 2, saves: 2, clock: "wrong", old: "one" },
  { computers: 3, saves: 2, clock: "wrong", old: "one" },
  { computers: 2, saves: 3, clock: "wrong", oldA: true },
];
const settingName = ({ computers, saves, clock, old, oldA }) =>
  `${computers} 台、存 ${saves} 份、${CLOCKS[clock].name}${old ? `、舊版留下倒退的時間（${old === "both" ? "兩台都有" : "只有 A 有"}）` : ""}${oldA ? "、A 還沒升級" : ""}`;

async function main() {
  const jobs = Object.keys(RULES).flatMap((rule) => SETTINGS.map((limits) => ({ rule, limits })));
  const results = new Map();
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        const worker = new Worker(fileURLToPath(import.meta.url), { workerData: job });
        results.set(job, await new Promise((resolve, reject) => worker.on("message", resolve).on("error", reject)));
      }
    }),
  );
  let rule;
  for (const job of jobs) {
    if (job.rule !== rule) console.log(`\n# ${RULES[(rule = job.rule)].name}`);
    const { states, found } = results.get(job);
    console.log(`\n${settingName(job.limits)}：${states} 個狀態，${found.length === 0 ? "0 個反例" : ""}`);
    for (const [kind, { count, steps }] of found) console.log(`  ${kind}：${count} 次；最短：${steps.join(" → ")}`);
  }
}

if (isMainThread) await main();
else parentPort.postMessage(explore(RULES[workerData.rule], workerData.limits));
