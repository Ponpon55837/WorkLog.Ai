// 2 and 4. Every history of a few computers, by state, for one item and two Sessions (S1 finished before S2).
//   node run-model.mjs <rule> <operations of A,B,C> [random <seed> <histories>]     e.g. node run-model.mjs seen 2,2,2
// An operation: S1/S2 reported applied or contradicted, a confirmation, S1/S2 voided or restored, the latest
// confirmation withdrawn. Taking another computer's file costs nothing and can happen at any point.
//
// A node holds the events themselves, each with the set of events its computer had met. The TRUTH is folded from those
// sets alone. The RULE reads only its rows. Two nodes are one state when rows, folded facts and operations left agree,
// up to renaming the computers.
const [rule = "seen", given = "2,2", mode, seed = 1, histories = 0] = process.argv.slice(2);
const limits = given.split(",").map(Number);
const M = limits.length;
const NAMES = ["S1 applied", "S2 applied", "S1 contradicted", "S2 contradicted", "confirm", "S1 void/restore", "S2 void/restore", "withdraw"];
const [CONFIRM, WITHDRAW] = [4, 7];
const perms = (list) => (list.length < 2 ? [list] : list.flatMap((x, i) => perms([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));
const ORDERS = perms([...Array(M).keys()]);

// --- the truth, from events: { op, by, past (bitmask of events met before), of (the confirmation withdrawn) }
const voidIn = (events, mask, s) => {
  let toggles = -1;
  events.forEach(({ op }, i) => mask & (1 << i) && op === 5 + s && (toggles = i));
  return toggles < 0 ? false : events[toggles].to;
};
const contradictedIn = (events, mask, s) => events.some(({ op }, i) => mask & (1 << i) && op === 2 + s) && !voidIn(events, mask, s);
function truth(events, mask) {
  const undone = new Set(events.filter(({ op }, i) => mask & (1 << i) && op === WITHDRAW).map(({ of }) => of));
  const open = [0, 1].filter((s) => {
    if (!contradictedIn(events, mask, s)) return false;
    if (events.some(({ op, past }, i) => mask & (1 << i) && op === CONFIRM && !undone.has(i) && contradictedIn(events, past, s))) return false;
    // Session against Session: the completion times, as decided.
    return ![0, 1].some((t) => t >= s && events.some(({ op }, i) => mask & (1 << i) && op === t) && !voidIn(events, mask, t) && !contradictedIn(events, mask, t));
  });
  return open.length ? open.at(-1) + 1 : 0;
}

// --- the rows of one computer: reports (4 bits), void per Session [time, value], confirmations id -> { seen, undone }, extra
const empty = () => ({ reports: 0, voids: [[-1, false], [-1, false]], confirms: new Map(), extra: [99, 99], seq: new Map() });
const valid = (rows, s) => Boolean(rows.reports & (4 << s)) && !rows.voids[s][1];
const live = (rows) => [...rows.confirms].filter(([, { undone }]) => !undone);
const next = (rows) => Math.max(0, ...rows.seq.values()) + 1;
function write(rows, i, op) {
  const out = { ...rows, voids: [...rows.voids], confirms: new Map(rows.confirms), extra: [...rows.extra], seq: new Map(rows.seq) };
  if (op < 4) (out.reports |= 1 << op), rule === "audit sequence" && out.seq.set(`r${op}`, next(rows));
  else if (op === CONFIRM) {
    let seen = [0, 1].filter((s) => valid(rows, s));
    if (rule === "delta") seen = seen.filter((s) => !live(rows).some(([, c]) => c.seen.includes(s)));
    if (rule === "void counts as seen") seen = [0, 1].filter((s) => rows.reports & (4 << s));
    if (rule === "pointer" || rule === "first pointer and later") for (const s of seen) out.extra[s] = Math.min(out.extra[s], i);
    if (rule === "latest pointer") for (const s of seen) out.extra[s] = out.extra[s] === 99 ? i : Math.max(out.extra[s], i);
    out.confirms.set(i, { seen, undone: false });
    if (rule === "audit sequence") out.seq.set(`c${i}`, next(rows));
  } else if (op < WITHDRAW) out.voids[op - 5] = [i, !rows.voids[op - 5][1]];
  else out.confirms.set(live(rows).at(-1)[0], { ...live(rows).at(-1)[1], undone: true });
  return out;
}
function merge(a, b) {
  const confirms = new Map(a.confirms);
  for (const [id, c] of b.confirms) confirms.set(id, { seen: c.seen, undone: c.undone || (confirms.get(id)?.undone ?? false) });
  const pointer = (x, y) => (x === 99 ? y : y === 99 ? x : rule === "latest pointer" ? Math.max(x, y) : Math.min(x, y));
  return {
    reports: a.reports | b.reports,
    voids: [0, 1].map((s) => (a.voids[s][0] >= b.voids[s][0] ? a.voids[s] : b.voids[s])),
    confirms: new Map([...confirms].sort(([x], [y]) => x - y)),
    extra: [0, 1].map((s) => pointer(a.extra[s], b.extra[s])),
    seq: new Map([...a.seq, ...[...b.seq].map(([key, n]) => [key, Math.min(n, a.seq.get(key) ?? 99)])].sort(([x], [y]) => (x < y ? -1 : 1))),
  };
}
function answer(rows) {
  const saw = ([id, { seen }], s) => {
    if (rule === "time") return true; // Both Sessions finished before any confirmation.
    if (rule === "audit sequence") return rows.seq.get(`r${2 + s}`) < rows.seq.get(`c${id}`);
    if (rule === "first pointer and later") return rows.extra[s] <= id;
    if (rule.endsWith("pointer")) return rows.extra[s] === id;
    return seen.includes(s);
  };
  const open = [0, 1].filter((s) => valid(rows, s) && !live(rows).some((c) => saw(c, s)) && ![0, 1].some((t) => t >= s && rows.reports & (1 << t) && !rows.voids[t][1] && !valid(rows, t)));
  return open.length ? open.at(-1) + 1 : 0;
}

// --- states
const facts = (events, mask) => {
  const last = (s) => events.findLastIndex(({ op }, i) => mask & (1 << i) && op === 5 + s);
  let bits = 0;
  events.forEach(({ op }, i) => mask & (1 << i) && op < 4 && (bits |= 1 << op));
  return [bits, last(0), last(1)];
};
function keyOf(node) {
  const { events, met, rows, left } = node;
  const confirms = events.flatMap(({ op }, i) => (op === CONFIRM ? [i] : []));
  // Truth and rule facts of each confirmation, in time order; those no computer can use again still hold a place.
  const shared = confirms.map((i) => [0, 1].map((s) => +contradictedIn(events, events[i].past, s)).join("") + (rows.find((r) => r.confirms.has(i)).confirms.get(i).seen.join("") || "-"));
  const ranks = [0, 1].map((s) => [...new Set(rows.map((r) => r.voids[s][0]))].sort((x, y) => x - y));
  const own = rows.map((r, m) => {
    const f = facts(events, met[m]);
    const undone = new Set(events.filter(({ op }, i) => met[m] & (1 << i) && op === WITHDRAW).map(({ of }) => of));
    return [left[m], r.reports, f[0], ...[0, 1].map((s) => `${ranks[s].indexOf(r.voids[s][0])}${+r.voids[s][1]}${+(f[1 + s] === r.voids[s][0])}`), confirms.map((i) => (r.confirms.has(i) ? (r.confirms.get(i).undone ? 2 : 1) : 0) + (met[m] & (1 << i) ? (undone.has(i) ? "u" : "k") : "")).join(""), rule.includes("pointer") ? r.extra.map((x) => (x === 99 ? "-" : confirms.indexOf(x))).join("") : "", rule === "audit sequence" ? [...r.seq].map(([key, n]) => (key[0] === "c" ? `c${confirms.indexOf(+key.slice(1))}` : key) + n).join("") : ""].join(",");
  });
  return `${shared.join()}|${own.toSorted().join("/")}`;
}
const found = { states: 0, wrong: 0, order: 0, first: undefined, asked: 0, missed: 0, extra: 0 };
function test(node) {
  found.states += 1;
  const { events, met, rows } = node;
  for (let m = 0; m < M; m += 1) {
    const [want, has] = [truth(events, met[m]), answer(rows[m])];
    if (want) found.asked += 1;
    if (want === has) continue;
    found.wrong += 1;
    if (want && !has) found.missed += 1;
    else if (!want && has) found.extra += 1;
    const text = path(node).join("  ");
    const cost = path(node).length;
    if (!found.first || cost < found.first.cost) found.first = { cost, text, computer: "ABC"[m], want, has };
  }
  // All merged, in every order and both ways to group three files, and once more: one answer.
  const all = ORDERS.map((order) => order.map((m) => rows[m]));
  const results = new Set(all.flatMap((list) => [list.reduce(merge), list.toReversed().reduce((x, y) => merge(y, x))]).flatMap((one) => [answer(one), answer(merge(one, rows[0]))]));
  const whole = truth(events, met.reduce((x, y) => x | y));
  if (results.size !== 1) found.order += 1;
  if (rule === "seen" && !results.has(whole)) found.wrong += 1;
}
const path = (node) => (node.from ? [...path(node.from), node.word] : []);
// The way back is only needed to print a counterexample; TRACE=1 keeps it for the formula itself, at a cost in memory.
const kept = (node) => (rule !== "seen" || process.env.TRACE ? node : undefined);
function* after(node) {
  const { events, met, rows, left } = node;
  for (let m = 0; m < M; m += 1) {
    if (left[m] > 0)
      for (let op = 0; op < 8; op += 1) {
        const s = op % 2;
        if (op < 4 && (rows[m].reports & (1 << op) || rows[m].voids[s][1])) continue;
        if ((op === 5 || op === 6) && !(rows[m].reports & (5 << (op - 5)))) continue;
        if (op === WITHDRAW && live(rows[m]).length === 0) continue;
        const i = events.length;
        const event = { op, by: m, past: met[m], ...(op === WITHDRAW ? { of: live(rows[m]).at(-1)[0] } : {}), ...(op === 5 || op === 6 ? { to: !voidIn(events, met[m], op - 5) } : {}) };
        yield { from: kept(node), word: `${"ABC"[m]}:${NAMES[op]}`, events: [...events, event], met: met.with(m, met[m] | (1 << i)), rows: rows.with(m, write(rows[m], i, op)), left: left.with(m, left[m] - 1) };
      }
    for (let n = 0; n < M; n += 1)
      if (n !== m && (met[n] & ~met[m]) !== 0) yield { from: kept(node), word: `${"ABC"[n]}>${"ABC"[m]}`, events, met: met.with(m, met[m] | met[n]), rows: rows.with(m, merge(rows[m], rows[n])), left };
  }
}
const root = { events: [], met: Array(M).fill(0), rows: Array.from({ length: M }, empty), left: limits };
const started = performance.now();
let complete = true;
if (mode === "random") {
  let state = Number(seed);
  const random = (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
  complete = false;
  for (let h = 0; h < Number(histories); h += 1)
    for (let node = root, steps = 0; steps < 20; steps += 1) {
      const choices = [...after(node)];
      if (choices.length === 0) break;
      node = choices[random(choices.length)];
      test(node);
    }
} else {
  const { createHash } = await import("node:crypto");
  const known = new Set([keyOf(root)]);
  let level = [root];
  while (level.length > 0) {
    const following = [];
    for (let at = 0; at < level.length; at += 1) {
      const node = level[at];
      level[at] = undefined; // A state is not needed after its successors.
      for (const each of after(node)) {
        const key = createHash("md5").update(keyOf(each)).digest("latin1");
        if (known.has(key)) continue;
        known.add(key);
        test(each);
        following.push(each);
      }
    }
    level = following;
    if (known.size > 9_000_000) {
      complete = false;
      break;
    }
  }
}
console.log(JSON.stringify({ rule, limits: given, exhaustive: complete, ...found, first: undefined, seconds: Math.round((performance.now() - started) / 100) / 10 }));
if (found.first) console.log(`    shortest: ${found.first.text}   computer ${found.first.computer}: should ${found.first.want ? `ask about S${found.first.want}` : "not ask"}, ${found.first.has ? `asks about S${found.first.has}` : "does not ask"}`);
process.exitCode = found.wrong + found.order && rule === "seen" ? 1 : 0;
