// 儲存的一格讀不懂時，兩到三台怎麼合併（stored-decode 設計紅隊第 1、2 輪，#659、#747）。
// 第 2 輪補：一開始只有一台有那一列（本機沒有 ⇒ 照收並標示）；問人之後選了讀不懂的那一邊；清單讀不懂時列怎麼排位置。
// 一列 = 兩格事實 a、b（各自值或讀不懂）、一格算出來的 p = f(a)、由 a 列出的未結項、一個版本向量 vv（整列一個，和產品相同）。
// 標準答案不看任何規則，也不看 vv：每個值帶著寫它的那一次動作（act），act 記得寫的人當時看過那一格的哪些 act（past）。
//   遺失 = 一個可讀的值 X 被沒看過它的東西靜靜換掉（沒有問人），而且那一刻別台也沒有可讀的 X
//   蓋掉 = 可讀的值變成讀不懂，或讀不懂的原文被換掉而沒有進歷史
//   謊報 = 留下的值不是那一版的值，卻沒有列給人看；或 p ≠ f(a)；或 a 讀不懂時未結項離開清單
//   （挑規則時另外量「別格被擋」：檔案比較新而且別格讀得懂，這次卻沒有收下；它是等待，不是遺失。）
//   不停 = 沒有人再改之後，輪流匯入 12 輪還在變        重問 = 同一對內容、同一對版本又問一次（人已經答過）
let seed = 1;
const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const pick = (xs) => xs[rnd(xs.length)];
const FACTS = ["a", "b"];

// 版本向量
const join = (l, r) => l.map((n, i) => Math.max(n, r[i]));
const covers = (l, r) => l.every((n, i) => n >= r[i]);
const standing = (file, here) => covers(here, file) ? (covers(file, here) ? "same" : "older") : covers(file, here) ? "newer" : "apart";
const bump = (vv, m) => vv.map((n, i) => n + Number(i === m));

// 一格：{ act } 是值，{ bad, was } 是讀不懂（was 只給標準答案用）。act 0 = 程式自己補的空值，沒有人寫過。
const readable = (c) => c.bad === undefined;
const same = (l, r) => readable(l) === readable(r) && (readable(l) ? l.act.id === r.act.id : l.bad === r.bad);
const EMPTY = { act: { id: 0, past: new Set() } };
const derive = (a) => (readable(a) ? a.act.id : null);

/** 規則只決定三件事：每一格取誰、版本變成什麼、哪些格要列出來。`side` 是人或策略選的那一邊。 */
const cellwise = (rule) => (here, file, m, side) => {
  const out = { cells: {}, listed: [], vv: undefined };
  let kept = false, keptValue = false;
  for (const f of FACTS) {
    const [h, t] = [here.cells[f], file.cells[f]];
    let take = side === "file";
    if (side === "fill") take = !readable(h) && readable(t);
    else if (side === "file" && !readable(t) && !same(h, t) && !(rule.bothFile && !readable(h))) take = false;
    if (side !== "here" && !take && !same(h, t) && !readable(t)) { kept = true; keptValue ||= readable(h); out.listed.push(f); }
    out.cells[f] = take ? t : h;
  }
  out.kept = kept;
  out.vv = side === "file" && kept ? rule.version(here.vv, file.vv, m, keptValue) : join(here.vv, file.vv);
  return out;
};
const wholeRow = (here, file, m, side) => {
  const lost = side === "file" && FACTS.filter((f) => !readable(file.cells[f]) && !same(here.cells[f], file.cells[f]));
  if (lost && lost.length > 0) return { cells: { ...here.cells }, listed: lost, vv: here.vv, kept: true };
  return cellwise({ version: join })(here, file, m, side);
};
const whole = (h, t, m, side) => ({ cells: { ...(side === "file" ? t : h).cells }, listed: [], vv: join(h.vv, t.vv) });
const BASE = { edit: "only", merge: cellwise({ version: (h) => h }), same: "fill", history: true, list: true, items: "keep", p: "derive" };
const RULES = {
  "基準 現在的做法（讀不懂當空、改別格寫回空的、帶壞格的檔整份不收）": { ...BASE, edit: "rewrite", refuse: true, same: "ask", history: false, items: "drop" },
  "錯版 讀不懂當空": { ...BASE, emptied: true, history: false },
  "錯版 整列收下，讀不懂也蓋過去": { ...BASE, merge: whole },
  "錯版 規格第 2 版 R5（那一格留本機、取聯集、本機加一）": { ...BASE, merge: cellwise({ version: (h, t, m, keptValue) => (keptValue ? bump(join(h, t), m) : join(h, t)) }) },
  "錯版 留本機、版本取聯集但不前進": { ...BASE, merge: cellwise({ version: (h, t) => join(h, t) }) },
  "錯版 收下別格、版本留在本機": BASE,
  "錯版 都讀不懂時取檔案而不記原文": { ...BASE, merge: cellwise({ version: (h) => h, bothFile: true }), history: false },
  "對照 拿掉「同一版直接補上」（不遺失，只是多問）": { ...BASE, merge: wholeRow, same: "ask" },
  "錯版 拿掉「列給人看」": { ...BASE, merge: wholeRow, list: false },
  "錯版 算出來的格跟著檔案走": { ...BASE, merge: wholeRow, p: "file" },
  "錯版 讀不懂時未結項離開": { ...BASE, merge: wholeRow, items: "drop" },
  "錯版 問人之後選了讀不懂的那一邊，照字面整邊收": { ...BASE, merge: wholeRow, ask: "side" },
  "錯版 問人之後選了讀不懂的那一邊，整列不收而版本照樣算選過": { ...BASE, merge: wholeRow, ask: "refuse" },
  "規則 那一列先不收、版本不動、列出；同一版直接補上": { ...BASE, merge: wholeRow },
};
// 本機沒有那一列：每一種都接在上面那條規則之後。
const ADDS = {
  "對照 沒有那一列時也先不收（不遺失，只是等）": { ...BASE, merge: wholeRow, add: "refuse" },
  "錯版 沒有那一列時照收而不標示": { ...BASE, merge: wholeRow, add: "silent" },
  "對照 沒有那一列時照收，本機加一": { ...BASE, merge: wholeRow, add: "own" },
  "規則 沒有那一列時照收並標示，版本照檔案": { ...BASE, merge: wholeRow },
};

function story(rule, seen, absent = false) {
  const size = 2 + rnd(2);
  let acts = 0, bads = 0;
  const act = (past) => ({ act: { id: (acts += 1), past: new Set(past) } });
  const first = { cells: { a: act([]), b: act([]) }, vv: Array.from({ length: size }, (_, i) => Number(i === 0)) };
  const machines = Array.from({ length: size }, () => ({ cells: { ...first.cells }, vv: first.vv, p: derive(first.cells.a), items: new Set([first.cells.a.act.id]), asked: new Set() }));
  // 「本機沒有那一列」：只有第一台有，別台匯入時才新增。
  if (absent) for (const m of machines.slice(1)) m.cells = undefined;
  const knows = (c) => (readable(c) ? [...c.act.past, c.act.id] : [...c.was.act.past, c.was.act.id]);
  const out = { lost: 0, over: 0, lied: 0, again: 0, asked: 0, blocked: 0 };
  const settle = (m, fileP) => {
    const a = m.cells.a;
    m.p = rule.p === "file" && fileP !== undefined ? fileP : derive(a);
    if (readable(a)) m.items = new Set([a.act.id]);
    else if (rule.items === "drop" && m.items.size > 0) { m.items = new Set(); out.lied += 1; }
    if (m.p !== derive(a)) out.lied += 1;
  };
  /** 換掉一格；asked：人看過兩邊才換的。 */
  const put = (i, f, next, asked) => {
    const m = machines[i], old = m.cells[f];
    if (same(old, next)) return;
    m.cells[f] = next;
    if (!readable(old)) { if (!rule.history) out.over += 1; return; }
    if (!readable(next)) { out.over += 1; return; }
    if (asked || next.act.past.has(old.act.id) || old.act.id === 0) return;
    if (!machines.some((other) => other.cells && readable(other.cells[f]) && (other.cells[f].act.id === old.act.id || other.cells[f].act.past.has(old.act.id)))) out.lost += 1;
  };
  const edit = (i, f) => {
    if (!machines[i].cells) return;
    const m = machines[i], old = m.cells[f];
    put(i, f, act(knows(old)), true);
    if (rule.edit === "rewrite") for (const g of FACTS) if (g !== f && !readable(m.cells[g])) put(i, g, EMPTY, false);
    m.vv = bump(m.vv, i);
    settle(m);
  };
  const damage = (i, f) => {
    if (!machines[i].cells) return;
    const m = machines[i], old = m.cells[f];
    m.cells[f] = { bad: (bads += 1), was: readable(old) ? old : old.was };
    if (f === "a") m.p = null;
  };
  const take = (to, from, policy) => {
    const [m, source] = [machines[to], machines[from]];
    if (!source.cells) return;
    if (!m.cells) {
      const torn = FACTS.some((f) => !readable(source.cells[f]));
      if (torn && rule.add === "refuse") { out.blocked += 1; return; }
      const vv = torn && rule.add === "own" ? bump(source.vv, to) : source.vv;
      Object.assign(m, { cells: { ...source.cells }, vv, items: new Set(source.items) });
      if (torn && rule.add === "silent") out.lied += 1;
      m.p = derive(m.cells.a);
      return;
    }
    const file = { vv: source.vv, p: source.p, cells: { ...source.cells } };
    if (rule.refuse && FACTS.some((f) => !readable(file.cells[f]))) { out.blocked += 1; return; }
    if (rule.emptied) for (const f of FACTS) { if (!readable(file.cells[f])) file.cells[f] = EMPTY; }
    const s = standing(file.vv, m.vv), alike = FACTS.every((f) => same(m.cells[f], file.cells[f]));
    if (policy === "add") return settle(m);
    let side = alike ? "here" : s === "older" ? "here" : s === "newer" ? "file" : undefined, asked = false;
    if (side === undefined && s === "same" && rule.same === "fill" && FACTS.every((f) => same(m.cells[f], file.cells[f]) || !readable(m.cells[f]) || !readable(file.cells[f]))) side = "fill";
    if (side === undefined) {
      const key = JSON.stringify([m, file].map(({ cells, vv }) => [vv, FACTS.map((f) => cells[f].bad ?? -cells[f].act.id)]));
      out.asked += 1; asked = true;
      if (m.asked.has(key)) out.again += 1;
      m.asked.add(key);
      side = policy === "local" ? "here" : policy === "file" ? "file" : pick(["here", "file"]);
    }
    const before = m.cells, got = rule.merge(m, file, to, side);
    // 有一格收不下來而人已經選了：人看過「那邊讀不懂」才選，所以算這台的一次決定；沒有問人的，規則怎麼說就怎麼算。
    if (asked) {
      got.vv = bump(join(m.vv, file.vv), to);
      got.kept = false;
      if (rule.ask === "side") got.cells = { ...(side === "file" ? file : { cells: before }).cells };
      if (rule.ask === "refuse" && side === "file") {
        // 人選了檔案，整列卻沒收：版本若照「選過」前進，檔案那邊讀得懂的值就被當成看過而丟掉。
        got.cells = FACTS.some((f) => !readable(file.cells[f]) && !same(before[f], file.cells[f])) ? { ...before } : { ...file.cells };
        if (FACTS.some((f) => readable(file.cells[f]) && !same(got.cells[f], file.cells[f]))) out.lied += 1;
      }
      for (const f of FACTS) {
        const [h, t] = [before[f], file.cells[f]];
        // 選哪一邊是選兩個值；一邊讀不懂就沒有兩個值可選，留讀得懂的那個。
        if (rule.merge !== whole && !rule.ask && readable(h) !== readable(t)) got.cells[f] = readable(h) ? h : t;
        const c = got.cells[f], other = c === h ? t : h;
        if (same(c, other)) continue;
        const past = new Set([...knows(c), ...knows(other)]);
        got.cells[f] = readable(c) ? { act: { id: c.act.id, past } } : { bad: c.bad, was: { act: { id: c.was.act.id, past } } };
      }
    }
    for (const f of FACTS) {
      const next = got.cells[f];
      // 同一個值的兩份：看過什麼要合起來（別台選過的事跟著版本過來）。
      if (readable(next) && same(before[f], file.cells[f])) m.cells[f] = { act: { id: next.act.id, past: new Set([...before[f].act.past, ...file.cells[f].act.past, ...next.act.past]) } };
      else if (same(before[f], next)) m.cells[f] = next;
      else put(to, f, next, asked);
      if (!asked && side === "file" && !readable(file.cells[f]) && !same(m.cells[f], file.cells[f]) && !(rule.list && got.listed.includes(f))) out.lied += 1;
    }
    if (got.kept && s === "newer" && FACTS.some((f) => readable(file.cells[f]) && !same(m.cells[f], file.cells[f]))) out.blocked += 1;
    m.vv = got.vv;
    settle(m, side === "file" ? file.p : undefined);
  };

  for (let step = 6 + rnd(12); step > 0; step -= 1) {
    const i = rnd(size), kind = rnd(10);
    if (kind < 3) edit(i, pick(FACTS));
    else if (kind < 4) damage(i, pick(FACTS));
    else if (kind < 5) machines[i].cells && settle(machines[i]); // 升級：事實原樣帶過，算出來的重算
    else take(i, (i + 1 + rnd(size - 1)) % size, pick(["newer", "newer", "newer", "local", "file", "add"]));
  }
  // 沒有人再改：輪流匯入，直到一整輪什麼都沒變。
  const look = () => JSON.stringify(machines.map(({ cells, vv, p }) => cells && [vv, p, FACTS.map((f) => cells[f].bad ?? -cells[f].act.id)]));
  let rounds = 0;
  for (let last = ""; rounds <= 12 && last !== look(); rounds += 1) {
    last = look();
    for (let i = 0; i < size; i += 1) for (let j = 0; j < size; j += 1) if (i !== j) take(i, j, "newer");
  }
  const healthy = machines.every((m) => m.cells && FACTS.every((f) => readable(m.cells[f])));
  const apart = healthy && !machines.every((m) => FACTS.every((f) => same(m.cells[f], machines[0].cells[f])));
  for (const k of Object.keys(out)) seen[k] += out[k];
  seen.rounds = Math.max(seen.rounds, rounds - 1);
  seen.endless += Number(rounds > 12);
  seen.apart += Number(apart);
}

const N = 40_000;
console.log(`隨機 ${N}`);
let failed = false;
for (const [name, rule, absent] of [RULES, ADDS].flatMap((set, at) => Object.entries(set).map((entry) => [...entry, at === 1]))) {
  const seen = { lost: 0, over: 0, lied: 0, again: 0, asked: 0, blocked: 0, rounds: 0, endless: 0, apart: 0 };
  seed = 20270101;
  for (let i = 0; i < N; i += 1) story(rule, seen, absent);
  const red = seen.lost + seen.over + seen.lied + seen.again + seen.endless + seen.apart > 0;
  const isRule = name.startsWith("規則");
  if (isRule) { console.log(`遺失 ${seen.lost}`); failed ||= red; }
  console.log(isRule || name.startsWith("對照") ? `${name} ${red ? "紅" : "通過"}` : `${name} ${red ? "紅" : "綠"}`);
  console.log(`  遺失 ${seen.lost}｜蓋掉 ${seen.over}｜謊報 ${seen.lied}｜重問 ${seen.again}｜問 ${seen.asked}｜別格被擋 ${seen.blocked}｜最多 ${seen.rounds} 輪後不變｜不停 ${seen.endless}｜都讀得懂卻不同 ${seen.apart}`);
}

// 清單讀不懂時，未結項（決定相同）排在哪。一列 = { 字, 位置, 在清單上 }；在清單上的列兩兩不同位置（唯一索引）。
// 不變式：清單讀得懂的時候，在清單上的列照位置排 = 清單。所以清單讀不懂時，贏的那一邊「在清單上的列」就是清單：
//   list(邊) = 值 ⇒ 摘要的清單；讀不懂 ⇒ 那一邊在清單上的列，照位置排。空、單一、全部、舊檔沒有離開時間都是同一式。
const ITEM_RULES = {
  "錯版 讀不懂當空清單": () => [],
  "錯版 讀不懂就不排位置": () => undefined,
  "規則 讀不懂時用在清單上的列當清單": (rows) => rows.filter((r) => r.on).sort((l, r) => l.at - r.at || (l.id < r.id ? -1 : 1)).map((r) => r.id),
};
const placed = (list, rows) => {
  if (!list) return rows;
  let next = list.length - 1;
  return [...rows].sort((l, r) => l.at - r.at || (l.id < r.id ? -1 : 1)).map((r) => {
    const at = list.indexOf(r.id);
    return at >= 0 ? { ...r, at, on: true } : { ...r, at: (next = Math.max(list.length, r.at, next + 1)), on: false };
  });
};
for (const [name, listOf] of Object.entries(ITEM_RULES)) {
  seed = 20270102;
  let left = 0, clash = 0;
  for (let i = 0; i < N; i += 1) {
    const shared = Array.from({ length: rnd(4) }, (_, k) => `s${k}`);
    // old：第 73 版以前的檔案沒有離開時間，早就離開的列讀起來也在清單上，位置可以重複。
    const side = (own, old) => {
      const rows = [...shared, ...Array.from({ length: rnd(3) }, (_, k) => own + k)].map((id, at) => ({ id, at, on: true }));
      if (old && rows.length > 0) rows.push({ id: `${own}old`, at: rnd(rows.length), on: true });
      return rows;
    };
    const here = side("h", rnd(4) === 0), file = side("f", rnd(4) === 0), fileWins = rnd(2) === 1;
    const [win, lose] = fileWins ? [file, here] : [here, file];
    const merged = [...win, ...lose.filter((r) => !win.some((w) => w.id === r.id))];
    const after = placed(listOf(win), merged);
    left += Number(win.some((w) => !after.find((r) => r.id === w.id).on));
    const live = after.filter((r) => r.on).map((r) => r.at);
    clash += Number(new Set(live).size !== live.length);
  }
  const red = left + clash > 0;
  if (name.startsWith("規則")) failed ||= red;
  console.log(`${name} ${red ? "紅" : name.startsWith("規則") ? "通過" : "綠"}\n  因讀不懂而離開 ${left}｜同一個位置兩列，整次匯入被唯一索引擋下 ${clash}`);
}

// 整列選了一邊，但摘要那一格可能照逐格規則來自另一邊：清單要跟著那一格走，不是跟著整列走。
// 不變式：存下來的摘要讀得懂 ⇒ 在清單上的列照位置排 = 摘要的清單。
for (const [name, byCell] of [["錯版 清單跟著整列選的那一邊", false], ["規則 清單跟著那一格來自的那一邊", true]]) {
  seed = 20270103;
  let split = 0;
  for (let i = 0; i < N; i += 1) {
    const side = (own) => ({ ok: rnd(2) === 1, rows: ["s0", ...Array.from({ length: rnd(3) }, (_, k) => own + k)].map((id, at) => ({ id, at, on: true })) });
    const [chosen, other] = [side("f"), side("h")];
    const cellFrom = !chosen.ok && other.ok ? other : chosen;
    const win = byCell ? cellFrom : chosen, lose = win === chosen ? other : chosen;
    // 清單讀得懂時就等於那一邊在清單上的列，所以兩種情形同一式。
    const list = win.rows.map((r) => r.id);
    const live = placed(list, [...win.rows, ...lose.rows.filter((r) => !list.includes(r.id))]).filter((r) => r.on).map((r) => r.id);
    split += Number(cellFrom.ok && live.join() !== cellFrom.rows.map((r) => r.id).join());
  }
  if (byCell) failed ||= split > 0;
  console.log(`${name} ${split > 0 ? "紅" : byCell ? "通過" : "綠"}\n  摘要和未結項對不上 ${split}`);
}
// 用完整清單修好讀不懂的那一格：沒列到的決定，寫的人看不到。
for (const [name, keeps] of [["錯版 修好時沒列到的決定刪掉", false], ["規則 修好時沒列到的決定留列、標離開", true]]) {
  seed = 20270104;
  let gone = 0;
  for (let i = 0; i < N; i += 1) {
    const rows = Array.from({ length: rnd(5) }, (_, k) => ({ id: k, reviewed: rnd(4) === 0, left: false }));
    const sent = new Set(rows.filter(() => rnd(2) === 1).map((r) => r.id));
    const after = rows.flatMap((r) => (sent.has(r.id) ? [r] : r.reviewed || keeps ? [{ ...r, left: true }] : []));
    gone += rows.length - after.length;
  }
  if (keeps) failed ||= gone > 0;
  console.log(`${name} ${gone > 0 ? "紅" : keeps ? "通過" : "綠"}\n  列不見 ${gone}`);
}
process.exit(failed ? 1 : 0);
