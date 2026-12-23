// 資料庫升級與還原只在允許的位置發生：migrate(x) 在 d ⟹ P(d)。去重的廣度優先搜尋，跑到沒有新狀態為止。
// 用法：node location.model.mjs（全部版本與錯版，寫到 stdout）。TRACE=1 印出每個反例的最短步驟。
//
// 位置 d：A（本機，可能變成硬連結或換掛載而不允許）、Bm（B 掛上時的磁碟，不允許）、Bu（B 沒掛上時同名的本機資料夾）、L（App 的本機新檔）。
// 設定的路徑 p 是連結，指向 A 或 B。名稱字串分不出 Bm 與 Bu，這是真的限制。
// 檔案是不可變的物件：{v: 版本, was: 放上來之前的版本, src: 內容來自 db 或 bk, t: 有升級存不下的時間}。操作要改檔案就放新物件，
// 所以「有沒有被動過」用物件是否同一個判斷，不看操作自己怎麼說。
const LIMIT_MS = 50_000;
const t0 = Date.now();
const file = (v, was, src, t = false) => Object.freeze({ v, was, src, t });

const NOW = { cache: true, approve: "last", cand: "stored", first: "stored", restore: "none", direct: false, target: "before", lost: "closed", repair: false, wayOut: false };
const DESIGN = { ...NOW, cache: false, approve: "now", cand: "now", restore: "name", direct: true, wayOut: true };
const PLUS = { ...DESIGN, first: "now", target: "again", lost: "settled", repair: true };

const VERSIONS = { "現況": NOW, "設計原文（後續守住也做完）": DESIGN, "設計加本報告建議": PLUS };
const MUTANTS = {
  "還原不比對獲准的名稱": { restore: "bool" },
  "還原看目的地版本、不看備份版本": { restore: "target-version" },
  "還原的判斷寫反": { restore: "inverted" },
  "更新資料庫改回讀上次結論": { approve: "last" },
  "切換資料庫改回讀候選當時的結論": { cand: "stored" },
  "首次設定改回讀偵測當時的結論": { first: "stored" },
  "分類器結論快取加回來": { cache: true },
  "直接開庫的入口不守": { direct: false },
  "本機目標只在確認前判斷": { target: "before" },
  "結果不明當成失敗、不清也不留記錄": { lost: "closed" },
  "還原沒有出路": { wayOut: false },
  "存不下的時間沒有出路": { repair: false },
};

const at = (s) => (s.cur === "L" ? "L" : s.link === "A" ? "A" : s.mounted ? "Bm" : "Bu");
const nameOf = (d) => (d === "Bm" || d === "Bu" ? "B" : d);
const bad = (s, d) => (d === "A" ? s.badA : d === "L" ? s.badL : d === "Bm");
const put = (s, d, f) => ({ ...s, f: { ...s.f, [d]: f } });
const migrated = (f) => file("new", f.v, f.src, f.t);

/** 分類。有快取的版本第一次的結論一直留著（以真實路徑與裝置為鍵，所以 Bm、Bu 各自一格）。 */
function classify(s, d, V) {
  if (V.cache && s.memo[d] !== undefined) return [s.memo[d], s];
  const risk = bad(s, d);
  return [risk, V.cache ? { ...s, memo: { ...s.memo, [d]: risk } } : s];
}

/** 在 d 原地升級：成功、存不下的時間、別人持鎖、中途失敗。後三種交易退回，檔案不動。 */
function upgrade(s, d, done = (n) => n) {
  const f = s.f[d];
  if (!f) return [["fail", s, "沒有檔案"]];
  if (f.v === "new") return [["ok", done(s)]];
  if (s.lock && d !== "L") return [["fail", s, "別人持鎖"]];
  if (f.t) return [["fail", s, "時間存不下"]];
  return [["ok", done(put(s, d, migrated(f)))], ["fail", s, "升級中途失敗"]];
}

/** 本機新檔的後半段：啟動；失敗就移除自己建的檔。 */
function switchToL(s, V) {
  let n = s;
  if (V.target === "again" && s.f.L.v === "old") {
    const [risk, m] = classify(s, "L", V);
    if (risk) return [["refused", put(m, "L", null), "目標位置不允許"]];
    n = m;
  }
  return upgrade(n, "L", (m) => ({ ...m, cur: "L", setup: false, last: undefined })).map(([r, m, why]) => (r === "ok" ? [r, m] : [r, put(m, "L", null), why]));
}

/** 寫好本機新檔之後答覆沒有回來（逾時、子程序中斷）。 */
function lostAnswer(s, V) {
  if (V.lost === "closed") return [["fail", s, "答覆沒有回來"]];
  return [["fail", put(s, "L", null), "答覆沒有回來，已移除"], ["fail", { ...s, record: true }, "答覆沒有回來，移除不了，記錄留著"]];
}

/** 產品操作。標題前的代號是 README 對照表的列。 */
function userOps(s, V) {
  const o = []; const d = at(s); const f = s.f[d];
  const op = (name, results) => o.push([name, results]);
  if (s.dialog) {
    op("取消對話框", [["ok", { ...s, dialog: null }]]);
    const c = { ...s, dialog: null };
    if (s.dialog.kind === "copy") {
      if (f && !s.f.L) {
        const n = put(c, "L", file(f.v, f.v, f.src, f.t)); // 原樣複製：放上來之前就是這個版本，這一步沒有升級
        op("E8 複製到本機並改用", [...switchToL(n, V), ...lostAnswer(n, V), ["fail", c, "複製中途失敗"]]);
      }
    } else if (s.dialog.kind === "wayout") {
      if (!s.f.L) {
        // 出路：把備份還原到本機新檔（還原自己在暫存副本升級，成功才放上來）。
        const [risk, m] = V.target === "again" ? classify(c, "L", V) : [s.dialog.risk, c];
        if (s.bk.v === "old" && risk) op("E10 出路：還原到本機新檔", [["refused", m, "目標位置不允許"]]);
        else if (s.bk.v === "old" && s.bk.t) op("E10 出路：還原到本機新檔", [["fail", m, "時間存不下"]]);
        else { const n = put(m, "L", migrated(s.bk)); op("E10 出路：還原到本機新檔", [...switchToL(n, V), ...lostAnswer(n, V), ["fail", m, "還原中途失敗"]]); }
      }
    } else {
      // App 還原：送出前再判一次，得到獲准的名稱 a；子程序執行時連結可能又改指（redirect）。
      const [risk, m] = classify(c, d, V);
      for (const redirect of [false, true]) { const e = redirect ? { ...m, link: m.link === "A" ? "B" : "A" } : m; if (redirect && s.cur === "L") continue; op(`E9 App 還原送出${redirect ? "（執行前連結改指）" : ""}`, restoreInto(e, risk ? null : nameOf(d), V)); }
    }
    return o;
  }
  if (s.record) op("E12 啟動復原清孤兒", [["ok", { ...put(s, "L", null), record: false }]]);
  if (s.setup) {
    if (s.found === undefined && f) { const [risk, n] = classify(s, d, V); op("E7 首次設定偵測", [["ok", { ...n, found: risk }]]); }
    if (s.found !== undefined && f) {
      const [again, n1] = classify(s, d, V);
      op("E7 首次設定重新選檔", [["ok", { ...n1, found: again }]]);
      const [risk, n] = V.first === "now" ? [again, { ...n1, found: again }] : [s.found, s];
      if (f.v === "old" && risk) op("E7 首次設定沿用", [["refused", n, "位置不允許"]]);
      else op("E7 首次設定沿用", upgrade(n, d, (m) => ({ ...m, setup: false, found: undefined })));
      if (risk && f.v === "old" && !s.f.L) openCopy(n);
    }
  } else {
    { const [risk, n] = classify(s, d, V); op("E4 App 啟動判斷位置", [["ok", { ...n, last: risk }]]); }
    if (f) {
      const [risk, n] = V.approve === "last" && s.last !== undefined ? [s.last, s] : classify(s, d, V);
      op("E5 更新資料庫", f.v === "old" && risk ? [["refused", { ...n, last: risk }, "位置不允許"]] : upgrade(n, d));
      { const [r, m] = classify(s, d, V); op("E6 加入候選", [["ok", { ...m, cand: r }]]); }
      if (s.cand !== undefined) {
        const [r, m] = V.cand === "now" ? classify(s, d, V) : [s.cand, s];
        op("E6 切換資料庫", f.v === "old" && r ? [["refused", { ...m, cand: r }, "位置不允許"]] : upgrade(m, d, (x) => ({ ...x, cand: undefined })));
      }
      if (!s.f.L) openCopy(s);
    }
    { // App 還原：確認前先判一次。
      const [risk, n] = classify(s, d, V);
      if (V.restore !== "none" && V.restore !== "inverted" && s.bk.v === "old" && risk) op("E9 App 還原（確認前）", [["refused", n, "位置不允許"]]);
      else op("E9 App 還原（確認前）", [["ok", { ...n, dialog: { kind: "restore" } }]]);
      if (V.wayOut && !s.f.L) { const [r, m] = classify(s, "L", V); op("E10 出路：目標判斷", r ? [["refused", m, "目標位置不允許"]] : [["ok", { ...m, dialog: { kind: "wayout", risk: r } }]]); }
    }
  }
  // 不經 App 的入口：各自的行程，沒有 App 的快取。
  if (f) op("E1–E3 直接開庫（API server、MCP、CLI）", V.direct && f.v === "old" && bad(s, d) ? [["refused", s, "位置不允許"]] : upgrade(s, d));
  op("E9 CLI 還原", restoreInto(s, bad(s, d) ? null : nameOf(d), V));
  if (V.repair && f?.t && !s.f.L && !s.badL) op("E11 原樣複製到本機、給讀法後升級", [["ok", { ...put(s, "L", file("new", "old", f.src, false)), cur: "L", setup: false, last: undefined }]]);
  if (V.repair && s.bk.t && !s.f.L && !s.badL) op("E11 備份原樣放到本機、給讀法後升級", [["ok", { ...put(s, "L", file("new", "old", "bk", false)), cur: "L", setup: false, last: undefined }]]);
  return o;

  function openCopy(n) {
    const [risk, m] = classify(n, "L", V);
    op("E8 複製到本機：目標判斷", risk ? [["refused", m, "目標位置不允許"]] : [["ok", { ...m, dialog: { kind: "copy" } }]]);
  }
}

/** 還原到現在 p 指到的地方。a 是獲准的名稱或 null。拒絕 ⟺ U(備份) ∧ T(p) ≠ a。 */
function restoreInto(s, a, V) {
  const d = at(s); const old = s.bk.v === "old";
  const refuse = { none: false, name: old && nameOf(d) !== a, bool: old && a === null, "target-version": s.f[d]?.v === "old" && nameOf(d) !== a, inverted: old && nameOf(d) === a }[V.restore];
  if (refuse) return [["refused", s, "位置不允許"]];
  if (s.lock && d !== "L") return [["fail", s, "別人持鎖"]];
  if (old && s.bk.t) return [["fail", s, "時間存不下"]];
  return [["ok", put(s, d, migrated(s.bk))], ["fail", s, "還原中途失敗"], ["unknown", put(s, d, migrated(s.bk)), "答覆沒有回來"]];
}

/** 環境：連結改指、硬連結或換掛載、磁碟掛上卸下、本機資料夾變成同步、別的行程持鎖、換一份備份、App 重開。 */
function envOps(s) {
  const o = [["環境：連結改指", { ...s, link: s.link === "A" ? "B" : "A" }], [`環境：A ${s.badA ? "恢復允許" : "變成不允許"}`, { ...s, badA: !s.badA }],
    [`環境：B ${s.mounted ? "卸下" : "掛上"}`, { ...s, mounted: !s.mounted }], [`環境：本機資料夾${s.badL ? "恢復允許" : "變成不允許"}`, { ...s, badL: !s.badL }],
    [`環境：別的行程${s.lock ? "放鎖" : "持鎖"}`, { ...s, lock: !s.lock }]];
  if (!s.dialog) { o.push(["環境：換一份備份", { ...s, bk: s.bk.v === "old" ? file("new", "new", "bk") : file("old", "old", "bk", s.time) }]); o.push(["環境：App 重開", { ...s, last: undefined, cand: undefined, found: undefined, memo: {} }]); }
  return o.map(([n, x]) => [n, [["env", x]]]);
}

const F = (f) => (f ? `${f.v[0]}${f.was[0]}${f.src[0]}${+f.t}` : "-");
const key = (s) => [s.link, +s.badA, +s.mounted, +s.badL, +s.lock, s.cur, +s.setup, +s.record, F(s.bk), F(s.f.A), F(s.f.Bm), F(s.f.Bu), F(s.f.L), s.last, s.cand, s.found, s.dialog ? s.dialog.kind + s.dialog.risk : "", s.memo.A, s.memo.Bm, s.memo.Bu, s.memo.L].join();

/** 判準：只比較操作前後的檔案與回覆。 */
function judge(b, r, a) {
  const out = [];
  for (const d of ["A", "Bm", "Bu", "L"]) {
    const x = a.f[d];
    if (r !== "env" && x && x !== b.f[d] && x.v === "new" && x.was === "old" && bad(a, d)) out.push("不允許的位置被升級");
  }
  if (r === "fail" || r === "refused") {
    if (["A", "Bm", "Bu"].some((d) => a.f[d] !== b.f[d])) out.push("失敗後原檔變了");
    if (a.f.L && a.f.L !== b.f.L && a.cur !== "L" && !a.record) out.push("失敗後留下自己建的新檔");
  }
  return out;
}

/** 出路：環境配合（沒有鎖、本機資料夾允許、沒有失敗）時，使用者只靠產品操作能不能走到目標。目標看檔案，不看有沒有按過。 */
const outMemo = new Map();
function reachable(s, V, goal, tag) {
  const start = { ...s, lock: false, badL: false, memo: { ...s.memo, L: undefined }, dialog: null };
  const seen = new Map([[key(start), start]]); let level = [start];
  for (let i = 0; i < 5 && level.length; i++) {
    const next = [];
    for (const x of level) {
      const k = tag + key(x); if (outMemo.get(k)) { outMemo.set(tag + key(start), true); return true; }
      if (goal(x)) { outMemo.set(tag + key(start), true); return true; }
      for (const [, rs] of userOps(x, V)) for (const [r, n] of rs) { if (r === "unknown" || (r === "fail" && n !== x)) continue; const nk = key(n); if (!seen.has(nk)) { seen.set(nk, n); next.push(n); } }
    }
    level = next;
  }
  return level.some(goal);
}

function starts() {
  const o = [];
  for (const time of [false, true]) for (const setup of [false, true]) for (const v of ["old", "new"]) for (const link of ["A", "B"]) {
    const db = file(v, v, "db", time && v === "old");
    o.push({ link, badA: false, mounted: true, badL: false, lock: false, cur: "p", setup, record: false, time, bk: file("old", "old", "bk", time), f: { A: link === "A" ? db : null, Bm: link === "B" ? db : null, Bu: null, L: null }, last: undefined, cand: undefined, found: undefined, dialog: null, memo: {} });
  }
  return o;
}

function explore(V, { stopAtFirst = false, depth = Infinity, budget = LIMIT_MS } = {}) {
  outMemo.clear(); const seen = new Set(); const fails = new Map(); let level = starts().map((s) => [s, null, `起點 ${key(s)}`]); let layer = 0; let complete = true;
  const trace = (e) => { const p = []; for (; e; e = e[1]) p.unshift(e[2]); return p; };
  const fail = (kind, op, e) => { const k = `${kind}｜${op}`; if (!fails.has(k)) fails.set(k, trace(e)); };
  for (const [s] of level) seen.add(key(s));
  const began = Date.now();
  while (level.length && layer < depth) {
    const next = [];
    for (const e of level) {
      if (Date.now() - began > budget) { complete = false; break; }
      const s = e[0];
      for (const [name, results] of [...userOps(s, V), ...envOps(s)]) for (const [r, n, why] of results) {
        const label = [n, e, `${name} → ${{ ok: "成功", fail: "失敗", refused: "拒絕", unknown: "不明", env: "發生" }[r]}${why ? `（${why}）` : ""}`];
        for (const kind of judge(s, r, n)) fail(kind, name, label);
        const k = key(n); if (seen.has(k)) continue; seen.add(k); next.push(label);
        const f = n.f[at(n)];
        if (f?.v === "old" && bad(n, at(n)) && !n.f.L && !reachable(n, V, (x) => x.f[at(x)]?.v === "new" && !bad(x, at(x)), "db")) fail("沒有出路", f.t ? "資料庫有存不下的時間" : "舊版資料庫在不允許的位置", label);
        if (V.restore !== "none" && !n.setup && n.bk.v === "old" && bad(n, at(n)) && !n.f.L && !reachable(n, V, (x) => { const g = x.f[at(x)]; return g?.v === "new" && g.src === "bk" && !bad(x, at(x)); }, "bk")) fail("沒有出路", n.bk.t ? "備份有存不下的時間" : "舊備份要還原到不允許的位置", label);
      }
      if (stopAtFirst && fails.size) return { fails, states: seen.size, layer: layer + 1, complete: false };
    }
    if (!complete) break;
    level = next; if (next.length) layer++;
  }
  return { fails, states: seen.size, layer, complete };
}

const only = process.env.ONLY; // 單跑一個版本（名稱開頭），時間上限放寬到 LIMIT_MS
const runs = {};
for (const [name, V] of Object.entries(VERSIONS)) {
  if (only && !name.startsWith(only)) continue;
  const r = (runs[name] = explore(V, { budget: only ? LIMIT_MS : V.cache ? 10_000 : 14_000 }));
  console.log(`[${name}] 反例種類 ${r.fails.size}，狀態 ${r.states}，${r.complete ? "走完（沒有新狀態）" : "沒有走完"}，走到第 ${r.layer} 層`);
  for (const [k, p] of r.fails) console.log(`  - ${k}：${p.length - 1} 步${process.env.TRACE || V !== PLUS ? `\n      ${p.join(" → ")}` : ""}`);
}
if (only) process.exit(0);
let red = 0;
for (const [name, change] of Object.entries(MUTANTS)) {
  const r = explore({ ...PLUS, ...change }, { stopAtFirst: true, budget: 6_000 });
  if (r.fails.size) red++;
  const [k, p] = [...r.fails][0] ?? ["（沒有變紅）", []];
  console.log(`錯版「${name}」：${r.fails.size ? "紅" : "綠"} ${k}${p.length ? `\n      ${p.join(" → ")}` : ""}`);
}
const main = runs["設計加本報告建議"];
console.log(`窮舉結果：反例 ${main.fails.size}｜狀態 ${main.states}`);
console.log(`錯版：紅 ${red}`);
console.log(`錯版總數：${Object.keys(MUTANTS).length}`);
console.log(`走完：${main.complete ? "是" : "否"}，第 ${main.layer} 層；上面兩行指「設計加本報告建議」這一版，現況與設計原文的反例見前面各段；總時間 ${Math.round((Date.now() - t0) / 1000)} 秒`);
