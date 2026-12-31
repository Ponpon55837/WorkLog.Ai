# 模型：recheck-roots-b

規則模型：無新規則（審查用的窮舉模型原文）
例外：無

輸出：
```
依據：狀態 39｜反例 0
慣例：狀態 46｜反例 0
同一時刻：狀態 5184｜反例 0
來源：狀態 120｜反例 0
錯版 依據 設計原式：剩下的列全部有效 紅（30）
錯版 依據 還有一件就算 紅（84）
錯版 依據 沒擋 0 列 紅（39）
錯版 依據 刪一件就清掉整組的列，不存件數 紅（27）
錯版 慣例 設計原式：只有標記還在時才寫下撤回 紅（15）
錯版 慣例 現在的白名單 紅（3）
錯版 慣例 紅隊第 1 組的修法：再加匯入寫的封存 紅（2）
錯版 慣例 存疑也放行 紅（5）
錯版 慣例 人封存也放行 紅（10）
錯版 同一時刻 設計原式：位置照樣前進 紅（92）
錯版 同一時刻 現在：只比 id 紅（864）
錯版 來源 字面的取上界：明說的也併進去 紅（290）
錯版 來源 匯入的兩份之間也取上界 紅（32）
錯版 來源 現在：只看配對到的那列 紅（18）
窮舉結果：反例 0｜狀態 5389
錯版：紅 14
```

```js
// 設計紅隊 recheck-roots-b：四條有共用狀態的規則，每條窮舉可達狀態。真值只用「人與 Agent 做過什麼」寫，不讀實作欄位。
// 「設計原式」＝advice-recheck-roots.md 的字面寫法；「更正」＝本報告的最小修法。兩者不同處：
//   C  設計：成立(g) ⟺ 剩下的證據列全部有效且非空。更正：有效的證據列數 = 提案當時的件數。
//   D  設計：撤回只在有標記時寫下（產品的 withdrawConvention）。更正：曾有標記或撤回的規則，人封存與存疑也要寫下。
//   B2 設計：同一時刻只改「列不列」。更正：同內容匯入時，位置那一刻還有沒看過、檔案也沒擔保的工作，位置就不前進。
//   F2 設計：origin = max(各列)。更正：origin = 這次明說的 ?? max(自己, 離開清單的同字列)；匯入的兩份之間照版本，不取 max。
let states = 0, bad = 0; const reds = [], greens = [], parts = [];
/** 從 start 走遍 step 給的狀態；ok(前, 後, 動作) 為 false 就是反例。 */
function walk(starts, step, ok) {
  const seen = new Map(starts.map((s) => [JSON.stringify(s), null])), queue = [...starts]; let wrong = 0, first;
  for (let i = 0; i < queue.length; i++) for (const [name, next] of step(queue[i])) {
    if (!ok(queue[i], next, name)) { wrong++; first ??= [name, queue[i]]; }
    const key = JSON.stringify(next);
    if (!seen.has(key)) { seen.set(key, name); queue.push(next); }
  }
  return { n: queue.length, wrong, first };
}
function part(name, run, rule, versions) {
  const r = run(rule); states += r.n; bad += r.wrong; parts.push(`${name}：狀態 ${r.n}｜反例 ${r.wrong}${r.wrong ? " " + JSON.stringify(r.first) : ""}`);
  for (const [label, v] of Object.entries(versions)) { const x = run(v); (x.wrong ? reds : greens).push(`錯版 ${name} ${label} ${x.wrong ? "紅" : "綠"}（${x.wrong}）`); }
}

// ---- C 依據：整理審查的 k 件證據（1 到 3）。每件：live / voided / deleted，row = 這件的證據列還在不在
const evidence = (rule) => walk([1, 2, 3].map((k) => ({ k, s: Array(k).fill("live"), row: Array(k).fill(true) })),
  ({ k, s, row }) => {
    const out = [];
    const put = (name, i, to, rows) => out.push([name, { k, s: s.map((x, j) => (j === i ? to : x)), row: rows ?? row }]);
    for (let i = 0; i < k; i++) {
      if (s[i] === "live") put("作廢", i, "voided");
      if (s[i] === "voided") { put("還原", i, "live"); put("永久刪除", i, "deleted", row.map((r, j) => r && j !== i && !rule.clears)); }
    }
    // 另一台的檔案帶來它有的證據列；這台刪掉的工作仍被擋下
    out.push(["匯入另一台的檔案", { k, s, row: row.map((r, i) => r || s[i] !== "deleted") }]);
    return out;
  },
  (_, x) => rule.stands(x) === x.s.every((one) => one === "live"));
const left = (x) => x.s.filter((_, i) => x.row[i]);
const allLeft = (x) => left(x).length > 0 && left(x).every((one) => one === "live");
part("依據", evidence, { stands: (x) => left(x).filter((one) => one === "live").length === x.k }, {
  "設計原式：剩下的列全部有效": { stands: allLeft },
  "還有一件就算": { stands: (x) => left(x).includes("live") },
  "沒擋 0 列": { stands: (x) => left(x).every((one) => one === "live") },
  "刪一件就清掉整組的列，不存件數": { stands: allLeft, clears: true },
});

// ---- D 慣例：一條規則在這一台。w：null / user / doubt / agent / system / superseded / cap
const START = { mark: false, w: null, active: true, doubt: false, room: true, had: false, no: false, doubted: false };
const convention = (rule) => walk([START], (x) => {
  const out = []; const to = (name, change) => out.push([name, { ...x, ...change }]);
  const take = (w) => (x.mark ? { mark: false, w } : rule.records && x.w !== null && (w === "user" || (w === "doubt" && x.w !== "user")) ? { w } : {});
  if (x.active && !x.doubt && x.room && !x.mark) to("人標記", { mark: true, w: null, had: true, no: false, doubted: false });
  if (x.mark) to("人取消", { mark: false, w: "user", no: true });
  if (x.active) {
    to("人封存", { active: false, ...take("user"), no: x.no || x.had });
    to("Agent 封存", { active: false, ...take("agent") });
    to("被取代", { active: false, ...take("superseded") });
    to("匯入帶來封存", { active: false, ...take("system") });
    if (!x.doubt) to("回報不成立", { doubt: true, ...take("doubt"), doubted: x.doubted || x.had });
  } else {
    // 人按恢復使用：Agent 封存的那次放回標記（1-L1）
    const back = x.w === "agent" && !x.doubt && x.room;
    to("人恢復", { active: true, ...(back ? { mark: true, w: null } : {}) });
    to("匯入帶來恢復", { active: true });
  }
  if (x.doubt) to("那筆回報作廢", { doubt: false });
  to(x.room ? "名額滿" : "名額空出", { room: !x.room });
  // 同一份內文、標著的檔案。名額滿的新規則記成 cap
  const fits = x.active && !x.doubt && !x.mark && rule.open(x.w);
  to("匯入標著的檔案", fits && x.room ? { mark: true, w: null, had: true } : fits && x.w === null ? { w: "cap", had: true } : {});
  return out;
}, (x, y, name) => {
  if (name !== "人標記" && !x.mark && y.mark && (y.no || y.doubted)) return false; // 人說過不要、或存疑過的，自己回來了
  return name !== "匯入標著的檔案" || y.mark || !(x.active && !x.doubt && x.room && !x.no && !x.doubted); // 該進來的沒進來
});
const open = (w) => w !== "user" && w !== "doubt";
part("慣例", convention, { records: true, open }, {
  "設計原式：只有標記還在時才寫下撤回": { records: false, open },
  "現在的白名單": { records: true, open: (w) => w === null || w === "cap" },
  "紅隊第 1 組的修法：再加匯入寫的封存": { records: true, open: (w) => [null, "cap", "system"].includes(w) },
  "存疑也放行": { records: true, open: (w) => w !== "user" },
  "人封存也放行": { records: true, open: (w) => w !== "doubt" },
});

// ---- B2 同一時刻。位置 = (時刻 1, id 1.5)；三筆沒被引用、和來源無關的工作，id 0、1、2；時刻 0／1／2；看過沒；檔案有沒有
const point = { t: 1, id: 1.5 };
const upTo = (x, p) => x.t < p.t || (x.t === p.t && x.id <= p.id);
function page(rule) {
  let n = 0, wrong = 0, first;
  const each = [0, 1, 2].flatMap((t) => [false, true].flatMap((seen) => [false, true].map((inFile) => ({ t, seen, inFile }))));
  for (const a of each) for (const b of each) for (const c of each) for (const through of [{ t: 1, id: 9 }, { t: 2, id: 0 }, { t: 2, id: 9 }]) {
    const all = [a, b, c].map((x, id) => ({ ...x, id })).map((x) => ({ ...x, seen: x.seen && upTo(x, point) })); n++;
    const vouched = (x) => x.inFile && upTo(x, through);
    // 檔案擔保的晚到工作由 advancedRevision 收掉；這裡只問沒人看過、也沒人擔保的
    const listed = (x, p) => !upTo(x, p) || (!x.seen && !vouched(x) && rule.late(x, p));
    let p = point;
    const held = rule.holds && all.some((x) => x.t === point.t && upTo(x, point) && !x.seen && !vouched(x));
    if (!held) for (const x of all.filter((y) => !upTo(y, point)).sort((x, y) => x.t - y.t || x.id - y.id)) { if (!vouched(x)) break; p = x; }
    for (const x of all) {
      const waits = !x.seen && !vouched(x) && x.t >= point.t; // 不能證明比位置早，又沒有人看過
      if ((waits && !(listed(x, point) && listed(x, p))) || (x.seen && listed(x, point))) { wrong++; first ??= [all, through]; }
    }
  }
  return { n, wrong, first };
}
const instant = (x, p) => x.t === p.t;
part("同一時刻", page, { late: instant, holds: true }, {
  "設計原式：位置照樣前進": { late: instant, holds: false },
  "現在：只比 id": { late: () => false, holds: true },
});

// ---- F2 來源。清單 1 到 2 列同字；0 沒說、1 Agent、2 使用者。old = 更早匯出的一份
const ORIGINS = [0, 1, 2]; const LISTS = [...ORIGINS.map((o) => [o]), ...ORIGINS.flatMap((o) => ORIGINS.map((p) => [o, p]))];
const origin = (rule) => walk(LISTS.map((here) => ({ here, old: null })), ({ here, old }) => [
  ...LISTS.map((sent) => {
    const gone = here.slice(sent.length);
    return [`送出 ${sent}`, { here: sent.map((o, i) => rule.write(o, here[i] ?? 0, gone)), old }];
  }),
  ["匯出一份", { here, old: here }],
  ...(old ? [["匯入那份舊檔", { here: here.map((o, i) => rule.merge(o, old[i] ?? 0)), old }]] : []),
], (x, y, name) => {
  if (name === "匯入那份舊檔") return String(x.here) === String(y.here); // 舊的那份不改這台後來說的
  if (!name.startsWith("送出")) return true;
  const sent = name.slice(3).split(",").map(Number);
  if (sent.some((o, i) => o !== 0 && y.here[i] !== o)) return false; // 明說的就是答案，才改得掉
  return !x.here.includes(2) || sent.some((o) => o !== 0) || y.here.includes(2); // 沒明說時，使用者決定不消失
});
const write = (o, mine, gone) => (o !== 0 ? o : Math.max(mine, ...gone)), keep = (o) => o;
part("來源", origin, { write, merge: keep }, {
  "字面的取上界：明說的也併進去": { write: (o, mine, gone) => Math.max(o, mine, ...gone), merge: keep },
  "匯入的兩份之間也取上界": { write, merge: Math.max },
  "現在：只看配對到的那列": { write: (o, mine) => o || mine, merge: keep },
});

console.log(parts.join("\n")); console.log([...reds, ...greens].join("\n"));
console.log(`窮舉結果：反例 ${bad}｜狀態 ${states}`); console.log(`錯版：紅 ${reds.length}${greens.length ? `｜綠 ${greens.length}` : ""}`);
process.exitCode = bad || greens.length ? 1 : 0;
```
