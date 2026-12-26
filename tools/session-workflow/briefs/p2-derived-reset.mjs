// Exhaustive model: a running count kept from projected rows, damaged from outside, and what a slice does when it would fall below 0.
//   fact[i] = the Session lists the file; row[i] = its projected row; count = running count; queue = changed facts not taken yet
//   phase: 0 none, 1..N+1 building (owners walked = phase - 1), 9 ready. Rule: below 0 while ready => reset (phase 0) in a transaction
//   of its own, and a reader is told `rebuilding`; below 0 while building => the error, since a rebuild from nothing cannot go below 0 but by a defect.
const N = 4, READY = 9;
const init = { fact: [1, 1, 1, 0], row: [1, 1, 1, 0], count: 3, queue: [0, 0, 0, 0], phase: READY, harm: 1, resets: 0, err: 0, defect: 0 };
const clone = (s) => ({ ...s, fact: [...s.fact], row: [...s.row], queue: [...s.queue] });
function cover(n, i) { const d = n.fact[i] - n.row[i]; n.row[i] = n.fact[i]; n.queue[i] = 0; n.count += d; return n.count - (n.defect && n.phase !== READY ? 9 : 0) >= 0; }
function slice(s, v) {
  const n = clone(s); let good = true;
  if (n.phase === 0) { n.row.fill(0); n.queue.fill(0); n.count = 0; n.phase = 1; }
  if (n.phase === READY) { const i = n.queue.indexOf(1); if (i < 0) return s; good = cover(n, i); }
  else { good = cover(n, n.phase - 1); n.phase = n.phase === N ? READY : n.phase + 1; }
  if (good) return n;
  if (v === "never" || (s.phase !== READY && v !== "always")) return { ...clone(s), err: 1 };
  if (v === "sameTx") { n.phase = 0; n.count = 0; n.row.fill(0); return { ...n, resets: Math.min(s.resets + 1, 3), phase: READY }; }
  return { ...clone(s), phase: 0, resets: Math.min(s.resets + 1, 3) };
}
function next(s, v) {
  const out = [slice(s, v)];
  for (let i = 0; i < N; i++) { const n = clone(s); n.fact[i] ^= 1; n.queue[i] = 1; out.push(n); }
  if (s.harm && s.phase === READY && s.count > 0) out.push({ ...clone(s), count: 0, harm: 0 });
  return out;
}
const key = (s) => JSON.stringify(s), sum = (a) => a.reduce((x, y) => x + y, 0);
function run(v, defect) {
  const start = { ...init, phase: defect ? 0 : READY, defect }; const seen = new Map([[key(start), start]]); let q = [start];
  while (q.length) { const nq = []; for (const s of q) for (const n of next(s, v)) { const k = key(n); if (seen.has(k)) continue; seen.set(k, n);
    if (!defect && n.err) return { b: "a reader or a deletion fails though the facts are whole", states: seen.size };
    if (defect && n.resets) return { b: "a defect in the build resets for ever", states: seen.size };
    nq.push(n); } q = nq; }
  if (!defect) for (let s of seen.values()) { const before = s.resets; let n = 0; while (n++ < 40) { const t = slice(s, v); if (t === s) break; s = t; }
    if (n >= 40) return { b: "slices do not end", states: seen.size }; if (s.resets > before && s.count !== sum(s.fact)) return { b: "after a reset the count is not the facts'", states: seen.size }; }
  return { states: seen.size };
}
const a = run("", 0), b = run("", 1); const bad = [a, b].filter((r) => r.b);
console.log(`窮舉結果：反例 ${bad.length}｜狀態 ${a.states + b.states}${bad.map((r) => " " + r.b)}`);
let red = 0; for (const [v, d, name] of [["never", 0, "照舊只丟錯"], ["always", 1, "建置中也重設"], ["sameTx", 0, "重設後當成已建好"]]) { const r = run(v, d); if (r.b) red++; console.log(`${name}：${r.b ? "紅" : "綠"}（${r.states} 狀態）${r.b ?? ""}`); }
console.log(`錯版：紅 ${red}`);
