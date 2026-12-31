# 模型：closing-event

規則模型：無新規則（這是設計與審查的原文，規則由任務書與處置定）
例外：無

```js
// Who gave an outstanding item the status it has on this computer (#745, closing-path-design, red team round 1).
//   cur(i)      = { e : e.to = status(i) ∧ e.t = max{ e'.t : e'.to = status(i) ∧ e'.t ≤ u(i) } }
//   by, closer  = the one value all of cur(i) agree on, else none (`several`); no event: `no_event`
//   applied     ⟺ ∃ e ∈ cur(i): an Agent's, of S          reopened ⟺ pending ∧ ∃ w ∈ cur(i): a person's ∧ S closed i before w
// Truth, apart from every rule and from every event time: each copy of the row carries the act that made it (`act`), and
// an act carries what its writer had read (`knew`). An import takes a copy with its act, or leaves it.
let seed = 1;
const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const pick = (a) => a[rnd(a.length)];
const one = (xs) => (new Set(xs).size === 1 ? xs[0] : undefined);
const SRC = "S0", CLOSERS = ["S1", "S2", "S3"];

const kind = (e) => e.review ? "cleanup_review" : e.source === "migration" ? "migration"
  : e.source === "web" ? (e.actor ? "user_edit" : "user")
  : e.actor === SRC ? (e.to === "completed" ? "self_reported" : "source_session") : e.actor ? "later_session" : "unknown";
const newest = (es) => { const t = Math.max(...es.map((e) => e.t)); return es.filter((e) => e.t === t); };
const lastOne = (es) => es.length ? [es.reduce((a, b) => (b.t > a.t || (b.t === a.t && b.id > a.id) ? b : a))] : [];

// cur: which events answer. applied / reopened: which receipts are read.
const cur = (pc) => newest(pc.events.filter((e) => e.to === pc.row.status && e.t <= pc.row.u));
const applied = (pc, s, c) => c.some((e) => e.source === "agent" && e.actor === s);
const closedBy = (pc, s) => pc.events.filter((e) => e.source === "agent" && e.actor === s && e.from === "pending");
const reopened = (pc, s, c) => pc.row.status === "pending" && c.some((w) => w.source === "web" && closedBy(pc, s).some((e) => e.t < w.t));
const GOOD = { cur, applied, reopened };
const lastSame = (pc) => lastOne(pc.events.filter((e) => e.to === pc.row.status));
const RULES = {
  "基準 現在的清單規則（同狀態的最後一則，沒有上界）": { ...GOOD, cur: lastSame },
  "錯版 拿掉上界（同刻仍取全部）": { ...GOOD, cur: (pc) => newest(pc.events.filter((e) => e.to === pc.row.status)) },
  "錯版 同刻用編號挑一則": { ...GOOD, cur: (pc) => lastOne(cur(pc)) },
  "錯版 最後一則不分狀態": { ...GOOD, cur: (pc) => newest(pc.events.filter((e) => e.t <= pc.row.u)) },
  "錯版 已套用不看現在的結案者": { ...GOOD, applied: (pc, s) => closedBy(pc, s).some((e) => e.to === pc.row.status) },
  "錯版 重開看沒有上界的最後一則": { ...GOOD, reopened: (pc, s) => pc.row.status === "pending" && closedBy(pc, s).length > 0 && lastOne(pc.events)[0].source === "web" },
  "錯版 重開不看先後（顧問原句「以前結過」照字面）": { ...GOOD, reopened: (pc, s, c) => pc.row.status === "pending" && closedBy(pc, s).length > 0 && c.some((e) => e.source === "web") },
  規則: GOOD,
};

function answer(pc, rule) {
  const c = pc.row.status === "pending" ? [] : rule.cur(pc), by = one(c.map(kind));
  const names = by === "later_session" || by === "self_reported", closer = names ? one(c.map((e) => e.actor)) : undefined;
  const s = closer && pc.sessions.get(closer);
  const doubt = !c.length ? "no_event" : !by || (names && !closer) ? "several" : !closer ? undefined
    : !s ? "missing" : s.voided ? "voided" : s.failed ? "verification_failed" : undefined;
  return { by, closer, doubt };
}

/** What is wrong with the rule's answers on this computer, by the act the row carries. */
function wrongs(pc, rule, seen) {
  const { row } = pc, act = row.act, out = [];
  if (row.status !== "pending") {
    const got = answer(pc, rule), want = kind(act);
    const names = want === "later_session" || want === "self_reported", s = names && pc.sessions.get(act.actor);
    // Alike in everything a row keeps: two acts of one instant that gave the same status. Then, and only then, may it be silent.
    const twins = pc.events.filter((e) => e.to === act.to && e.t === act.t && (kind(e) !== want || (names && e.actor !== act.actor)));
    seen.closed += 1; seen.twins += twins.length ? 1 : 0;
    if (got.by && got.by !== want) out.push("kind");
    if (got.closer && got.closer !== act.actor) out.push("closer");
    if (twins.length ? got.doubt !== "several" && got.doubt !== undefined && !got.closer : got.by !== want || got.closer !== (names ? act.actor : undefined)) out.push("silent");
    if (!twins.length && got.doubt !== (!names ? undefined : !s ? "missing" : s.voided ? "voided" : s.failed ? "verification_failed" : undefined)) out.push("doubt");
    for (const id of [SRC, ...CLOSERS]) {
      const mine = act.source === "agent" && act.actor === id;
      if (rule.applied(pc, id, rule.cur(pc)) !== mine && !twins.length) out.push("applied");
    }
  } else for (const id of CLOSERS) {
    const said = rule.reopened(pc, id, rule.cur(pc)), person = act.source === "web" && act.from !== null;
    const twins = pc.events.some((e) => e !== act && e.id !== act.id && e.to === "pending" && e.t === act.t);
    if (twins) continue;
    // A person who had read the closing opened the item again: the resend must be refused.
    if (person && act.knew.has(id)) { seen.reopened += 1; if (!said) out.push("closes again what a person opened"); }
    // Nobody opened it after S closed it: it must not be said.
    else if (said && (!person || !closedBy(pc, id).some((e) => e.t < act.t))) out.push("says reopened, nobody did");
  }
  return out;
}

const NONE = () => ({ closed: 0, twins: 0, reopened: 0, kept: 0, imports: 0, older: 0 }), N = 40000;
// push: how far keeping a closed copy moves its time, 1 the least gap of two events, so 0.5 meets none of another computer.
// bump: a write that moves the row's time and leaves no event (1.7 did so for a new place in the list). lose: an event not imported.
function run(rule, { push = 0.5, bump = false, lose = false } = {}, count = NONE(), why = {}) {
  let bad = 0;
  for (let i = 0; i < N; i += 1) {
    seed = i * 7919 + 1; let now = 100, ids = 0, wrong = false;
    const eventId = () => `${rnd(1e6)}-${(ids += 1)}`;
    const born = { id: eventId(), from: null, to: "pending", t: now, source: pick(["agent", "web", "migration"]), actor: SRC, knew: new Set() };
    if (born.source === "migration") born.actor = undefined;
    const pcs = Array.from({ length: 2 + rnd(2) }, () => ({ row: { status: "pending", u: now, left: null, act: born }, events: [born], sessions: new Map() }));
    const copy = (pc) => ({ row: { ...pc.row }, events: [...pc.events], sessions: new Map([...pc.sessions].map(([k, v]) => [k, { ...v }])) });
    const move = (pc, to, by, at = now) => {
      const e = { id: eventId(), from: pc.row.status, to, t: Math.max(at, pc.row.u + 1), source: "agent", knew: new Set(pc.events.filter((x) => x.source === "agent" && x.from === "pending").map((x) => x.actor)), ...by };
      pc.events.push(e); pc.row = { status: to, u: e.t, left: by.leaves ? e.t : pc.row.left, act: e };
    };
    const files = [];
    for (let s = 0, n = 5 + rnd(12); s < n && !wrong; s += 1) {
      now += rnd(3); // often the same instant on two computers
      const pc = pick(pcs), open = pc.row.status === "pending", what = rnd(16), closed = pick(["completed", "not_needed"]);
      if (what < 3) { const id = pick(CLOSERS); if (!pc.sessions.has(id)) pc.sessions.set(id, { voided: false, failed: rnd(3) === 0 });
        // A finalize closes at its own completion, which may be long past; a later call at now. A resend closes nothing the rule refuses.
        if (open && !pc.sessions.get(id).voided && !(pc.row.act.source === "web" && pc.row.act.knew.has(id))) move(pc, closed, { actor: id }, rnd(2) ? now : now - rnd(6)); }
      else if (what === 3) { if (open) move(pc, "completed", { actor: SRC }); }
      else if (what === 4) { if (open) move(pc, "not_needed", { actor: SRC, leaves: true }); }
      else if (what === 5) { if (open) move(pc, "not_needed", { actor: SRC, source: "web", leaves: true }); }
      else if (what === 6) { if (pc.row.status === "not_needed" && pc.row.left === pc.row.u) { move(pc, "pending", { actor: SRC, source: pick(["agent", "web"]) }); pc.row.left = null; } }
      else if (what === 7) { if (open) move(pc, closed, { source: "web" }); }
      else if (what === 8 || what === 9) { if (!open) { move(pc, "pending", { source: "web" }); pc.row.left = null; } }
      else if (what === 10) { if (open) move(pc, closed, { review: true }); }
      else if (what === 11) { const s = pc.sessions.get(pick(CLOSERS)); if (s) s.voided = !s.voided; }
      else if (what === 12) { const id = pick(CLOSERS), s = pc.sessions.get(id); if (s?.voided) pc.sessions.delete(id); else if (s) s.failed = !s.failed; }
      else if (what === 13) files.push(copy(pc));
      else { const from = files.length && rnd(3) === 0 ? pick(files) : copy(pick(pcs)); count.imports += 1; if (from.row.u < pc.row.u) count.older += 1;
        for (const e of from.events) if (!pc.events.some((x) => x.id === e.id) && !(lose && rnd(10) === 0)) pc.events.push(e);
        for (const [id, v] of from.sessions) if (!pc.sessions.has(id) && rnd(6)) pc.sessions.set(id, { ...v });
        const alike = pc.row.status === from.row.status;
        // Only adds; newer first; one side for all; one side an item: whatever chose it, the import ends with one of the two copies.
        const mode = rnd(4), file = mode === 1 ? from.row.u > pc.row.u : mode === 2 ? true : mode === 3 && rnd(2) === 0;
        if (file) pc.row = { ...from.row };
        if (!alike && mode > 1 && pc.row.status === "not_needed" && pc.row.left === pc.row.u) { pc.row.u += push; count.kept += 1; } }
      if (bump && rnd(8) === 0) pc.row.u = Math.max(now, pc.row.u);
      for (const at of pcs) for (const w of wrongs(at, rule, count)) { wrong = true; why[w] = (why[w] ?? 0) + 1; }
    }
    if (wrong) bad += 1;
  }
  return { bad, why };
}

const seen = NONE(), good = run(GOOD, {}, seen);
console.log(`隨機 ${N}`); console.log(`遺失 ${good.bad}`);
console.log(`走到：已結案 ${seen.closed}，同刻說法不同 ${seen.twins}，人看過才重開 ${seen.reopened}，匯入 ${seen.imports}（檔案較早 ${seen.older}），保留選擇往後推 ${seen.kept}`);
for (const [name, rule] of Object.entries(RULES)) if (rule !== GOOD) { const { bad, why } = run(rule); console.log(`${name} ${bad > 0 ? "紅" : "綠"}`); console.log(`  ${bad} 組 ${JSON.stringify(why)}`); }
// What the row's time cannot tell, measured and not hidden. `newestAny`: the newest instant of any status, then the status.
const newestAny = { ...GOOD, cur: (pc) => newest(pc.events.filter((e) => e.t <= pc.row.u)).filter((e) => e.to === pc.row.status) };
for (const [name, given] of [["保留選擇推的 1 毫秒撞上另一台的事件", { push: 1 }], ["舊版改位置時推後資料列、沒留事件", { bump: true }], ["檔案少了幾則事件", { lose: true }]])
  for (const [which, rule] of [["規則", GOOD], ["先取最後時刻再看狀態", newestAny]]) { const { bad, why } = run(rule, given); console.log(`界線 ${name}｜${which}：${bad} 組 ${JSON.stringify(why)}`); }
if (good.bad) process.exitCode = 1;
```
