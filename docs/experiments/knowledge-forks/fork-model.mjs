// #722: two computers, short histories, every order. Rows are what the product stores; `log` is the truth: what the
// users did and which decisions each computer has heard of. The rule under test reads rows only.
const MAX_IDS = 4;
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const start = () => ({ n: 1, t: 1, c: [0, 1].map(() => ({ rows: { p: { sup: null, on: true, t: 0 } }, acks: [], log: [], view: {}, hid: {} })) });
const clone = (s) => JSON.parse(JSON.stringify(s));
const above = (rows, id) => {
  const out = [];
  for (const [k, r] of Object.entries(rows)) if (r.sup === id) out.push(k, ...above(rows, k));
  return out;
};
const behind = (rows) => Object.keys(rows).filter((id) => rows[id].on && above(rows, id).some((k) => rows[k].on));

export const RULE = {
  members: (rows, p) => Object.keys(rows).filter((id) => rows[id].sup === p && rows[id].on).sort(),
  settled: (acks, p, now) => acks.some((a) => a.p === p && now.every((id) => a.set.includes(id))),
  least: 2,
  checksSeen: true,
  carriesAcks: true,
  storeAck: (acks, ack) => [...acks, ack],
  combineArchives: true,
  annotates: (members, id) => members.filter((m) => m !== id),
  importTail: undefined,
  truth: (w) => directTruth(w),
};
/** The decided rule: a replacement counts while it, or anything that replaced it, is active. */
export const BRANCH_RULE = {
  ...RULE,
  members: (rows, p) => Object.keys(rows).filter((id) => rows[id].sup === p && [id, ...above(rows, id)].some((k) => rows[k].on)).sort(),
  truth: (w) => branchTruth(w),
  // What the user sees and sends is the set of active rules; what is stored is the set of branches.
  accepts: (rows, p, seen) => same(seen, tips(rows, p)),
  stores: (rows, p) => BRANCH_RULE.members(rows, p),
  reminderValue: (rows, p) => tips(rows, p),
};
/** The active rules under p, one or more on a branch: what the screen lists. */
export const tips = (rows, p) => [...new Set(above(rows, p))].filter((k) => rows[k].on).sort();
export const openForks = (rule, w) =>
  Object.keys(w.rows).flatMap((p) => {
    const now = rule.members(w.rows, p);
    return now.length >= rule.least && !rule.settled(w.acks, p, now) ? [{ p, now }] : [];
  });
/** Truth of the wider rule: walk up from every active item and note through which direct replacement it reaches p. */
export const branchTruth = (w) => {
  const through = {};
  for (const [id, r] of Object.entries(w.rows)) {
    if (!r.on) continue;
    let at = id;
    while (w.rows[at].sup) { (through[w.rows[at].sup] ??= new Set()).add(at); at = w.rows[at].sup; }
  }
  return Object.keys(w.rows).flatMap((p) => {
    const now = [...(through[p] ?? [])].sort();
    if (now.length < 2) return [];
    return w.log.some((d) => d.p === p && now.filter((id) => !d.seen.includes(id)).length === 0) ? [] : [{ p, now }];
  });
};
const directTruth = (w) => {
  const out = [];
  for (const p of Object.keys(w.rows)) {
    let on = [];
    for (const [id, r] of Object.entries(w.rows)) if (r.sup === p && r.on) on.push(id);
    on.sort();
    let pairs = 0;
    for (const a of on) for (const b of on) if (a < b) pairs += 1;
    const heard = w.log.some((d) => d.p === p && on.filter((id) => !d.seen.includes(id)).length === 0);
    if (pairs > 0 && !heard) out.push({ p, now: on });
  }
  return out;
};
/** The wider reading: a branch counts while anything on it is active. */
const liveBranches = (w, p) =>
  Object.keys(w.rows).filter((id) => w.rows[id].sup === p && [id, ...above(w.rows, id)].some((k) => w.rows[k].on));

function archive(w, id, t) { w.rows[id] = { ...w.rows[id], on: false, t }; }
function tidy(w) { for (const id of behind(w.rows)) archive(w, id, w.rows[id].t + 0.5); }
function carry(rule, from, to) {
  for (const [id, r] of Object.entries(from.rows)) if (!to.rows[id] || r.t > to.rows[id].t) to.rows[id] = { ...r };
  tidy(to);
  rule.importTail?.(to);
  const key = (a) => JSON.stringify(a);
  if (rule.carriesAcks) for (const a of from.acks) if (!to.acks.some((b) => key(a) === key(b))) to.acks.push(a);
  for (const d of from.log) if (!to.log.some((e) => key(d) === key(e))) to.log.push(d);
}

function* steps(rule, s) {
  for (const i of [0, 1]) {
    const w = s.c[i];
    const next = (name, run) => {
      const after = clone(s);
      after.t += 1;
      run(after.c[i], after);
      return { name: `${"AB"[i]}:${name}`, i, after };
    };
    const ids = Object.keys(w.rows);
    if (s.n <= MAX_IDS)
      for (const id of ids)
        yield next(`replace ${id}`, (x, a) => {
          x.rows[`k${a.n++}`] = { sup: id, on: true, t: a.t };
          for (const b of behind(x.rows)) archive(x, b, a.t);
        });
    for (const id of ids) {
      if (id === "p") continue;
      if (w.rows[id].on) yield next(`archive ${id}`, (x, a) => archive(x, id, a.t));
      else if (!above(w.rows, id).some((k) => w.rows[k].on))
        yield next(`restore ${id}`, (x, a) => {
          x.rows[id] = { ...x.rows[id], on: true, t: a.t };
          for (const b of behind(x.rows)) archive(x, b, a.t);
        });
    }
    for (const { p, now } of rule.truth(w)) {
      yield { ...next(`keep ${p}`, (x) => { x.acks = rule.storeAck(x.acks, { p, set: now }); x.log.push({ p, seen: now }); }), kept: p };
      // The list the user looked at was read before the last member arrived.
      const stale = now.slice(0, -1);
      yield { ...next(`stale keep ${p}`, (x) => { if (!rule.checksSeen) x.acks = rule.storeAck(x.acks, { p, set: now }); }), stale };
      if (s.n <= MAX_IDS)
        yield { ...next(`combine ${p}`, (x, a) => {
          const tips = (id) => [id, ...above(x.rows, id)].filter((k) => x.rows[k].on);
          const [first, ...rest] = now.flatMap(tips);
          if (rule.combineArchives) for (const id of rest) archive(x, id, a.t);
          x.rows[`k${a.n++}`] = { sup: first, on: true, t: a.t };
          for (const b of behind(x.rows)) archive(x, b, a.t);
        }), combined: p };
    }
    if (rule.accepts) {
      for (const { p } of rule.truth(w)) yield next(`look ${p}`, (x) => { x.view[p] = tips(x.rows, p); });
      for (const [p, seen] of Object.entries(w.view)) {
        const now = rule.truth(w).find((f) => f.p === p)?.now;
        if (!now) continue;
        const accepted = rule.accepts(w.rows, p, seen);
        const unseen = tips(w.rows, p).filter((id) => !seen.includes(id));
        yield { ...next(`keep seen ${p}`, (x) => {
          if (!accepted) return;
          x.acks = rule.storeAck(x.acks, { p, set: rule.stores(x.rows, p) });
          // The truth: a branch is decided only when the user saw every active rule on it.
          x.log.push({ p, seen: now.filter((c) => !tips({ ...x.rows, root: x.rows[p] }, c).concat(x.rows[c].on ? [c] : []).some((id) => unseen.includes(id))) });
        }), refused: accepted ? undefined : same(seen, tips(w.rows, p)) };
        yield next(`hide seen ${p}`, (x) => { x.hid[p] = { ids: seen, value: rule.reminderValue(x.rows, p) }; if (!same(seen, tips(x.rows, p))) delete x.hid[p]; });
      }
    }
    const after = clone(s);
    carry(rule, after.c[i], after.c[1 - i]);
    yield { name: `${"AB"[i]}->${"BA"[i]}`, i: 1 - i, after, from: i };
  }
}

const show = (w) => JSON.stringify([Object.entries(w.rows).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, r]) => [id, r.on])]);
function canon(s) {
  const times = [...new Set(s.c.flatMap((w) => Object.values(w.rows).map((r) => r.t)))].sort((a, b) => a - b);
  const set = (list) => [...new Set(list.map((x) => JSON.stringify(x)))].sort();
  return JSON.stringify([s.n, s.c.map((w) => [Object.entries(w.rows).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, r]) => [id, r.sup, r.on, times.indexOf(r.t)]), set(w.acks), set(w.log), Object.entries(w.view).sort(), Object.entries(w.hid).sort()])]);
}

function check(rule, before, step) {
  const w = step.after.c[step.i];
  const was = before.c[step.i];
  const open = openForks(rule, w);
  if (JSON.stringify(open) !== JSON.stringify(rule.truth(w))) return "F1 the fork shown is the fork there is";
  if (step.refused) return "F8 a decision on the list as it is now is accepted";
  if (rule.accepts)
    for (const [p, hid] of Object.entries(w.hid)) {
      const value = rule.reminderValue(w.rows, p);
      const shown = value.some((id) => !hid.value.includes(id));
      if (shown !== tips(w.rows, p).some((id) => !hid.ids.includes(id))) return "F9 a hidden reminder returns exactly when a rule nobody saw is there";
    }
  if (step.kept && open.some((f) => f.p === step.kept)) return "F2 a decision ends the question";
  if (step.combined && open.some((f) => f.p === step.combined)) return "F3 one new rule ends the question";
  for (const f of open)
    for (const id of f.now)
      if (!same(rule.annotates(f.now, id), f.now.filter((x) => x !== id))) return "F4 every member names the others";
  if (step.from !== undefined) {
    const source = step.after.c[step.from];
    for (const [id, r] of Object.entries(was.rows)) {
      if (!r.on || w.rows[id].on) continue;
      const told = source.rows[id] && !source.rows[id].on && source.rows[id].t > r.t;
      if (!told && !above(w.rows, id).some((k) => w.rows[k].on)) return "F5 an import archives neither side of a fork";
    }
    const twice = clone(step.after);
    carry(rule, twice.c[step.from], twice.c[step.i]);
    if (canon(twice) !== canon(step.after)) return "F6 a second import changes nothing";
    carry(rule, twice.c[step.i], twice.c[step.from]);
    carry(rule, twice.c[step.from], twice.c[step.i]);
    if (show(twice.c[0]) !== show(twice.c[1]) || JSON.stringify(openForks(rule, twice.c[0])) !== JSON.stringify(openForks(rule, twice.c[1])))
      return "F7 both computers show the same after both imports";
  }
  return undefined;
}

/** Two decisions about two different pairs of three replacements: too long a way for a search from nothing. */
export const TWO_DECISIONS = ["A:replace p", "A:replace p", "A:keep p", "A:replace p", "A:archive k1", "A:keep p"];
/** The user has the list open: what every stale answer starts from. */
export const LOOKED = ["A:replace p", "A:replace p", "A:look p"];
export function explore(rule, depth, stopAtFirst = false, way0 = []) {
  let from = start();
  for (const name of way0) from = [...steps(rule, from)].find((x) => x.name === name).after;
  let level = [{ s: from, path: way0.length ? ["(two decisions)"] : [] }];
  const seen = new Set([canon(level[0].s)]);
  const failures = new Map();
  let edges = 0, forked = 0, hidden = 0, hiddenExample;
  for (let d = 0; d < depth; d += 1) {
    const next = [];
    for (const { s, path } of level)
      for (const step of steps(rule, s)) {
        edges += 1;
        const way = [...path, step.name];
        const bad = check(rule, s, step);
        if (bad) {
          if (!failures.has(bad)) failures.set(bad, way);
          if (stopAtFirst) return { states: seen.size, edges, failures };
        }
        const key = canon(step.after);
        if (seen.has(key)) continue;
        seen.add(key);
        if (step.after.c.some((w) => rule.truth(w).length)) forked += 1;
        // Told apart from the rule decided for #722: a fork whose branch went on, so its direct member is archived.
        const gap = step.after.c.some((w) => Object.keys(w.rows).some((p) => liveBranches(w, p).length >= 2 && RULE.members(w.rows, p).length < 2));
        if (gap) { hidden += 1; hiddenExample ??= way; }
        next.push({ s: step.after, path: way });
      }
    level = next;
  }
  return { states: seen.size, edges, failures, forked, hidden, hiddenExample };
}

const latest = (rows, ids) => ids.reduce((a, b) => (rows[a].t >= rows[b].t ? a : b));
export const WRONG = {
  "the older replacement is archived by time on import": { importTail: (w) => { for (const p of Object.keys(w.rows)) { const m = RULE.members(w.rows, p); if (m.length > 1) for (const id of m) if (id !== latest(w.rows, m)) archive(w, id, w.rows[id].t + 0.5); } } },
  "any decision settles the fork for good": { settled: (acks, p) => acks.some((a) => a.p === p) },
  "decisions are added up into one set": { settled: (acks, p, now) => now.every((id) => acks.some((a) => a.p === p && a.set.includes(id))) },
  "a pair decided anywhere settles that pair": { settled: (acks, p, now) => now.every((x) => now.every((y) => acks.some((a) => a.p === p && a.set.includes(x) && a.set.includes(y)))) },
  "the set must be equal, not contained": { settled: (acks, p, now) => acks.some((a) => a.p === p && same(a.set, now)) },
  "archived replacements count": { members: (rows, p) => Object.keys(rows).filter((id) => rows[id].sup === p).sort() },
  "a fork needs three": { least: 3 },
  "decisions stay on this computer": { carriesAcks: false },
  "only the last decision is kept": { storeAck: (acks, ack) => [...acks.filter((a) => a.p !== ack.p), ack] },
  "a decision on an old list is stored for the new one": { checksSeen: false },
  "the new rule replaces one side only": { combineArchives: false },
  "only the newest member is told": { annotates: (members, id) => (id === members.at(-1) ? members.filter((m) => m !== id) : []) },
  "the list sent is compared by branch (M1)": { accepts: (rows, p, seen) => same([...new Set(BRANCH_RULE.members(rows, p).filter((c) => [c, ...above(rows, c)].some((k) => seen.includes(k))))].sort(), BRANCH_RULE.members(rows, p)) },
  "any list sent is accepted": { accepts: () => true },
  "the reminder's value is the branches (M1)": { reminderValue: (rows, p) => BRANCH_RULE.members(rows, p) },
  "the decision stores the active rules, not the branches": { stores: (rows, p) => tips(rows, p) },
  "no decision is ever accepted": { accepts: () => false },
};
