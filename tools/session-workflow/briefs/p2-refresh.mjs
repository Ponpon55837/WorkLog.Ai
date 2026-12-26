// Model: an answer that said "being built" is asked again once the projection has caught up. Two screens, one server.
// P = pending answers given so far; told[i] = the P screen i has been told of. Poll: connected i with told[i] < P and settled -> "changed".
const VARIANTS = {
  right: {},
  "one flag for all screens": { shared: true },
  "a new screen starts at the current count": { toldAtConnect: true },
  "only an answer already shown is asked again": { shownOnly: true },
  "told before the projection has caught up": { early: true },
  "edge between two polls instead of the count": { edge: true },
  "the count is reset when the first screen connects": { resetAtStart: true },
};
const N = 2, WRITES = 2, READS = 5;
const init = () => ({ s: 1, w: 0, P: 0, flag: 0, lastRev: 0, lastS: 1, c: Array.from({ length: N }, () => ({ view: "none", fly: "", conn: 0, told: 0, want: 1, r: 0 })) });
const key = (x) => JSON.stringify(x), copy = (x) => JSON.parse(key(x));
function invalidate(c, v) { if (v.shownOnly) { if (c.view === "pending" && !c.fly) c.want = 1; } else { c.want = 1; c.fly = ""; } }
function start(x, i) { const c = x.c[i]; c.want = 0; c.fly = x.s ? "complete" : "pending"; if (!x.s) { x.P++; x.flag = 1; } }
function poll(x, v) {
  if (!x.c.some((c) => c.conn)) return;
  if (x.lastRev !== x.w) { x.lastRev = x.w; for (const c of x.c) if (c.conn) invalidate(c, {}); x.lastS = x.s; return; }
  const ready = v.early || x.s;
  if (v.edge) { if (x.s && !x.lastS) for (const c of x.c) if (c.conn) invalidate(c, v); }
  else if (v.shared) { if (x.flag && ready) { x.flag = 0; for (const c of x.c) if (c.conn) invalidate(c, v); } }
  else for (const c of x.c) if (c.conn && c.told < x.P && ready) { c.told = x.P; invalidate(c, v); }
  x.lastS = x.s;
}
function connect(x, i, v) {
  if (!x.c.some((c) => c.conn)) { x.lastRev = x.w; x.lastS = x.s; if (v.resetAtStart) { x.P = 0; for (const c of x.c) c.told = 0; } }
  x.c[i].conn = 1; x.c[i].told = v.toldAtConnect ? x.P : 0;
}
function next(x, v) {
  const out = [], go = (f) => { const y = copy(x); f(y); out.push(y); };
  if (x.w < WRITES) go((y) => { y.w++; y.s = 0; });
  if (!x.s) go((y) => { y.s = 1; });
  go((y) => poll(y, v));
  x.c.forEach((c, i) => {
    if (!c.conn) go((y) => connect(y, i, v));
    if (c.want && !c.fly && c.r < READS) go((y) => { y.c[i].r++; start(y, i); });
    if (c.fly) go((y) => { y.c[i].view = y.c[i].fly; y.c[i].fly = ""; });
  });
  return out;
}
// Nothing more is written: the projection catches up, everyone is connected, polls and reads go on. No screen may stay pending.
function stuck(x0, v) {
  const x = copy(x0); x.s = 1; x.c.forEach((c, i) => c.conn || connect(x, i, v));
  let extra = 0;
  for (let k = 0; k < 6; k++) { poll(x, v); x.c.forEach((c, i) => { if (c.fly) { c.view = c.fly; c.fly = ""; } if (c.want) { if (k > 3) extra++; start(x, i); c.view = c.fly; c.fly = ""; } }); }
  return x.c.some((c) => c.view === "pending") ? "stuck" : extra ? "never quiet" : "";
}
// While the projection is behind and nothing is written, polls after the one that tells the write ask nothing again.
function vain(x0, v) {
  if (x0.s) return "";
  const x = copy(x0); poll(x, v);
  for (let k = 0; k < 3; k++) { x.c.forEach((c, i) => { if (c.want) { start(x, i); c.view = c.fly; c.fly = ""; } }); poll(x, v); if (x.c.some((c) => c.conn && c.want)) return "asks in vain"; }
  return "";
}
let bad = 0;
for (const [name, v] of Object.entries(VARIANTS)) {
  const seen = new Set(), queue = [init()]; let found = 0, first; seen.add(key(queue[0]));
  while (queue.length && seen.size < 400_000) { const x = queue.pop(); const why = stuck(x, v) || vain(x, v); if (why) { found++; first ??= why + " " + key(x); }
    if (found && name !== "right") break;
    for (const y of next(x, v)) { const k = key(y); if (!seen.has(k)) { seen.add(k); queue.push(y); } } }
  console.log(`${name}: 反例 ${found}（${seen.size} states${queue.length && name === "right" ? "，未走完" : ""}）${first ? " " + first.slice(0, 150) : ""}`);
  if ((name === "right") !== (found === 0)) bad = 1;
}
process.exit(bad);
