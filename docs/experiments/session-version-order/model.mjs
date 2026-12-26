// Which rule ranks two copies of one work record, compared history by history with the start (9938447e).
//   node model.mjs exhaustive [world 0-7] | random [histories] [length] [seed] | twins | rest [histories] [length] [seed]
// Every rule runs the same history in lock step. A history is bad under a rule when a copy that descends from the other
// lost to it (lost, overwritten), a merge kept quiet about it, or the copies stay different and nobody is told.
const RULES = {
  "start 9938447e": { start: true },
  "round 3 (always adopt)": { upg: "ne", side: "mat", adopt: "always", cmp: "rank", resend: true },
  "never adopt": { upg: "ne", side: "mat", adopt: "none", cmp: "rank" },
  "adopt with evidence": { upg: "ne", side: "mat", adopt: "evidence", cmp: "rank" },
  "evidence, clear all": { upg: "all", side: "mat", adopt: "evidence", cmp: "rank" },
  "evidence, side write leaves NULL": { upg: "all", side: "null", adopt: "evidence", cmp: "rank" },
  "evidence, side write keeps bound": { upg: "all", side: "hold", adopt: "evidence", cmp: "rank" },
  "evidence first, as upgraded now": { upg: "ne", side: "null", adopt: "evidence", cmp: "class" },
  "evidence first, stored bound": { upg: "all", side: "mat", adopt: "evidence", cmp: "class" },
  "evidence first": { upg: "all", side: "null", adopt: "evidence", cmp: "class" },
  "evidence first, later bound reported": { upg: "all", side: "null", adopt: "evidence", cmp: "class", lift: true, ask: true },
  "evidence first, merge lifts": { upg: "all", side: "null", adopt: "evidence", cmp: "class", lift: true },
  "no adoption, decisions are content": { upg: "all", side: "null", adopt: "evidence", cmp: "class", lift: true, decisions: true },
  "bounds travel, merge too": { upg: "all", side: "null", adopt: "always", cmp: "class", lift: true, decisions: true, bound: true },
  "chosen: start's rule between bounds": { upg: "all", side: "null", adopt: "evidence", cmp: "class", lift: true, decisions: true, legacy: true },
};
const names = Object.keys(RULES), N = names.length, R = Object.values(RULES);
const rank = (r) => r.cu ?? r.u;
function order(rule, f, l) {
  if (rule.start) return Math.sign(f.u - l.u);
  if (rule.cmp === "class" && (f.cu === null) !== (l.cu === null)) return f.cu === null ? -1 : 1;
  return Math.sign(rank(f) - rank(l));
}
const same = (a, b) => a.c === b.c && a.d === b.d;
// Returns whether the import reported a conflict; `l` is changed in place.
function importRow(rule, file, l, strategy, fileOld, hereOld) {
  if (rule.start || hereOld) {
    if (file.c === l.c && file.u === l.u) return false; // compares every column, the last touch too, but no decision row
    const o = Math.sign(file.u - l.u);
    if (o < 0) return false;
    if (o === 0 || strategy === "merge") return true;
    l.c = file.c; l.d = file.d; l.u = file.u; l.cu = file.cu;
    return false;
  }
  const f = fileOld ? { ...file, cu: null } : file;
  const o = order(rule, f, l), nw = strategy === "nw";
  const adopts = rule.adopt === "always" || (rule.adopt === "evidence" && f.cu !== null);
  const alike = f.c === l.c && (!rule.decisions || f.d === l.d) && (f.cu === null || l.cu === null || f.cu === l.cu);
  const take = () => {
    const cu = rule.side === "mat" && l.u > f.u ? rank(f) : f.cu;
    l.c = f.c; l.d = f.d; l.u = cu === null ? f.u : Math.max(l.u, f.u); l.cu = cu;
  };
  if (rule.lift && !nw && f.c === l.c && f.cu !== null && o > 0) {
    if (f.d !== l.d) return true;
    l.cu = f.cu; l.u = Math.max(l.u, f.u);
    return false;
  }
  if (rule.legacy && f.cu === null && l.cu === null) return importRow(R[0], f, l, strategy, false, false);
  // The last touch of a copy without a content time carried on as a bound, under a merge as well.
  if (rule.bound && !nw && f.c === l.c && f.d === l.d && f.cu === null && l.cu === null && o > 0) { l.u = f.u; return false; }
  if (alike && !(nw && o > 0 && adopts)) return false;
  if (rule.ask && (f.cu === null) !== (l.cu === null) && (f.cu === null ? f.u > l.cu : l.u > f.cu)) return true;
  if (o < 0) return false;
  if (o === 0 || !nw) return true;
  take();
  return false;
}
function own(rule, r, now, old, silent17) {
  if (old) { r.u = now; if (!silent17) r.cu = now; return; }
  if (rule.start) { r.u = now; r.cu = now; return; }
  r.cu = Math.max(now, rank(r) + 1); r.u = now;
}
function beside(rule, r, now, old) {
  if (old || rule.start) { r.u = now; return; }
  if (r.cu === null && rule.side === "hold") return;
  if (r.cu === null && rule.side === "mat") r.cu = r.u;
  r.u = now;
}
function upgrade(rule, r) { if (!rule.start && (rule.upg === "all" || r.cu !== r.u)) r.cu = null; }

const LOST = 1, OVER = 2, QUIET = 4, SPLIT = 8, EARLY = 16, FALSE = 32, ASKED = 64, BAD = 15;
const KIND = [[LOST, "lost"], [OVER, "overwritten"], [QUIET, "merge quiet"], [SPLIT, "quiet split"], [EARLY, "earlier of two concurrent wins"], [FALSE, "equal content reported"], [ASKED, "newer wins reported a copy that descends"]];
// A world per rule: rows, what each copy has seen (bits of edits), the true time of its content, flags.
const world = (k) => ({ rows: Array.from({ length: k }, () => ({ c: 0, d: 0, u: 0, cu: 0 })), seen: Array(k).fill(0), at: Array(k).fill(0), flags: 0 });
const copy = (w) => ({ rows: w.rows.map((r) => ({ ...r })), seen: [...w.seen], at: [...w.at], flags: w.flags });
const sup = (a, b) => (a & b) === b;
function deliver(rule, w, x, y, strategy, old) {
  const fx = { ...w.rows[x] }, before = { ...w.rows[y] }, l = w.rows[y], hx = w.seen[x], hy = w.seen[y];
  const conflict = importRow(rule, fx, l, strategy, old[x], old[y]);
  if (same(fx, before)) {
    if (conflict) w.flags |= FALSE; else { w.seen[y] = hx | hy; w.at[y] = Math.max(w.at[x], w.at[y]); }
    return conflict;
  }
  const xs = sup(hx, hy), ys = sup(hy, hx), took = same(l, fx);
  if (conflict && strategy === "nw" && xs !== ys) w.flags |= ASKED;
  if (xs && !ys) { if (!took && !conflict) w.flags |= strategy === "nw" ? LOST : QUIET; }
  else if (ys && !xs) { if (took) w.flags |= OVER; }
  else if (!conflict && strategy === "nw" && took !== w.at[x] > w.at[y]) w.flags |= EARLY;
  if (took) { w.seen[y] = hx; w.at[y] = w.at[x]; }
  return conflict;
}
function settle(rule, w0, old0) {
  const w = copy(w0), k = w.rows.length;
  old0.forEach((o, i) => o && upgrade(rule, w.rows[i]));
  const old = Array(k).fill(false); let told;
  for (let r = 0; r < 3; r++) { told = false; for (let x = 0; x < k; x++) for (let y = 0; y < k; y++) if (x !== y && deliver(rule, w, x, y, "nw", old)) told = true; }
  if (!told && w.rows.some((r) => !same(r, w.rows[0]))) w.flags |= SPLIT;
  return { flags: w.flags, said: w.rows.map((r) => `${r.c}/${r.d}`).join() };
}
const MACHINE_OPS = ["edit", "edit17", "revert", "origin", "resave", "resend", "link"];
function apply(rule, w, op, now, t, bit, old) {
  const { kind, i } = op, r = w.rows[i];
  if (kind === "wait") return;
  if (kind === "upgrade") return upgrade(rule, r);
  if (kind === "nw" || kind === "merge") return void deliver(rule, w, op.x, i, kind, old);
  if (kind === "link") return beside(rule, r, now, old[i]);
  if (kind === "resave" || kind === "resend") {
    const moves = old[i] || rule.start || (kind === "resend" && rule.resend);
    return moves ? own(rule, r, now, old[i]) : beside(rule, r, now, old[i]);
  }
  if (kind === "origin") r.d = bit; else r.c = kind === "revert" ? 0 : bit;
  own(rule, r, now, old[i], kind === "edit17" || op.quiet); w.seen[i] |= bit; w.at[i] = t;
}
function legal(op, s) {
  if (op.kind === "upgrade") return s.old[op.i];
  if (op.kind === "edit17") return s.old[op.i];
  if (op.kind === "nw" || op.kind === "merge") return !(s.old[op.i] && !s.old[op.x]); // 1.7.x refuses a later schema
  if (op.kind === "revert") return s.worlds.every((w) => w.rows[op.i].c !== 0);
  return true;
}
const opsFor = (k, legacy) => [...Array(k).keys()].flatMap((i) => [
  ...MACHINE_OPS.filter((kind) => legacy || kind !== "edit17").map((kind) => ({ kind, i })), ...(legacy ? [{ kind: "upgrade", i }] : []),
  ...[...Array(k).keys()].filter((x) => x !== i).flatMap((x) => [{ kind: "nw", i, x }, { kind: "merge", i, x }])]);
const said = (op) => (op.x === undefined ? `${op.kind}@${op.i}` : `${op.x}>${op.i} ${op.kind}`);
function step(s, op, skew) {
  const t = 100 * s.n, now = t + skew[op.i], bit = 1 << s.edits, old = [...s.old];
  const worlds = s.worlds.map((w, j) => { const next = copy(w); apply(R[j], next, op, now, t, bit, s.old); return next; });
  if (op.kind === "upgrade") old[op.i] = false;
  return { worlds, old, n: s.n + 1, edits: s.edits + (["edit", "edit17", "revert", "origin"].includes(op.kind) ? 1 : 0), log: [...s.log, said(op)] };
}
const fresh = (k, legacy) => ({ worlds: R.map(() => world(k)), old: Array(k).fill(legacy), n: 1, edits: 1, log: [] });
const tally = () => names.map(() => ({ bad: 0, only: 0, endsApart: 0, stepOnly: 0, early: 0, earlyOnly: 0, kinds: {}, saved: 0, savedKinds: {}, sample: "" }));
function judge(T, s) {
  const step = s.worlds.map((w) => w.flags), end = s.worlds.map((w, j) => settle(R[j], w, s.old)), start = end[0].flags;
  for (let j = 0; j < N; j++) {
    const e = end[j].flags, S = T[j];
    if (e & BAD) S.bad++;
    if ((step[j] & BAD && !(step[0] & BAD)) ) S.stepOnly++;
    if ((e & BAD && !(start & BAD)) || (step[j] & BAD && !(step[0] & BAD))) {
      S.only++; if (end[j].said !== end[0].said) S.endsApart++;
      if (!S.sample || s.log.length < S.len) { S.sample = s.log.join(" → "); S.len = s.log.length; }
    }
    if (start & BAD && !(e & BAD)) { S.saved++; for (const [bit, name] of KIND) if (start & bit & BAD) S.savedKinds[name] = (S.savedKinds[name] ?? 0) + 1; }
    if (e & EARLY) S.early++;
    if (e & EARLY && !(start & EARLY)) { S.earlyOnly++; S.earlySample ??= s.log.join(" → "); }
    for (const [bit, name] of KIND) if (e & bit) S.kinds[name] = (S.kinds[name] ?? 0) + 1;
  }
}
function print(title, T, count) {
  console.log(`\n## ${title}: ${count} histories`);
  for (let j = 0; j < N; j++) {
    const S = T[j];
    console.log(`${names[j].padEnd(37)} bad ${String(S.bad).padStart(8)} | not in start ${String(S.only).padStart(7)} (ends apart from start ${S.endsApart}) | earlier wins ${S.early} (not in start ${S.earlyOnly}) | ${JSON.stringify(S.kinds)} | good here, bad in start ${S.saved} ${JSON.stringify(S.savedKinds)}`);
    if (S.only) console.log(`    shortest: ${S.sample}`);
    if (process.env.EARLY && S.earlyOnly) console.log(`    earlier: ${S.earlySample}`);
  }
}
const [mode = "exhaustive", many = "400000", length = "14", seed = "20260"] = process.argv.slice(2);
if (mode === "exhaustive") {
  // The worlds are independent: `exhaustive 3` runs the fourth alone, so that eight processes can share the work.
  const WORLDS = [
    ["two, all new, clocks right", 2, 5, [0, 0], false], ["two, all new, one clock slow", 2, 5, [0, -250], false],
    ["three, all new, clocks right", 3, 4, [0, 0, 0], false], ["three, all new, clocks off", 3, 4, [0, -250, 130], false],
    ["two, from 1.7, clocks right", 2, 5, [0, 0], true], ["two, from 1.7, one clock slow", 2, 5, [0, -250], true],
    ["three, from 1.7, clocks right", 3, 4, [0, 0, 0], true], ["three, from 1.7, clocks off", 3, 4, [0, -250, 130], true],
  ];
  for (const [title, k, depth, skew, legacy] of process.argv[3] === undefined ? WORLDS : [WORLDS[+process.argv[3]]]) {
    const T = tally(), ops = opsFor(k, legacy); let count = 0;
    (function walk(s) {
      if (s.log.length) { count++; judge(T, s); }
      if (s.log.length === depth) return;
      for (const op of ops) if (legal(op, s)) walk(step(s, op, skew));
    })(fresh(k, legacy));
    print(title, T, count);
  }
} else if (mode === "rest") {
  // Every history that is bad under the chosen rule alone: what came before its first failing import.
  const C = names.findIndex((name) => name.startsWith("chosen:"));
  let a = +seed | 0; const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const out = { rest: 0, bothWithoutTime: 0, apart: [], kinds: {} };
  for (const off of [false, true]) {
    const ops = opsFor(3, true);
    for (let h = 0; h < +many; h++) {
      const skew = off ? [0, 0, 0].map(() => Math.round((rnd() - 0.5) * 800)) : [0, 0, 0], log = [];
      let s = fresh(3, true); const len = 4 + Math.floor(rnd() * (+length - 3));
      while (s.log.length < len) { const op = ops[Math.floor(rnd() * ops.length)]; if (legal(op, s)) { s = step(s, op, skew); log.push(op); } }
      const [start, chosen] = [settle(R[0], s.worlds[0], s.old), settle(R[C], s.worlds[C], s.old)];
      if (start.flags & BAD || !(chosen.flags & BAD)) continue;
      out.rest++;
      s.old.forEach((o, i) => o && log.push({ kind: "upgrade", i }));
      for (let n = 0; n < 3; n++) for (let x = 0; x < 3; x++) for (let i = 0; i < 3; i++) if (x !== i) log.push({ kind: "nw", x, i });
      const states = [fresh(3, true)]; for (const op of log) states.push(step(states.at(-1), op, skew));
      const k = states.findIndex((state) => state.worlds[C].flags & BAD) - 1, failing = log[k], before = states[k];
      const text = log.slice(0, len).map(said).join(" → ") + ` ⇒ ${said(failing)}`;
      const kind = KIND.filter(([bit]) => bit & BAD & states[k + 1].worlds[C].flags).map(([, name]) => name).join("+"); out.kinds[kind] = (out.kinds[kind] ?? 0) + 1;
      if (start.said !== chosen.said) out.apart.push({ skew, history: log.slice(0, len).map(said).join(" → "), start: start.said, chosen: chosen.said });
      if ([failing.x, failing.i].every((i) => before.old[i] || before.worlds[C].rows[i].cu === null)) out.bothWithoutTime++;
      // The copy that should have stayed or come: does it hold a text it had left before (an edit undone), or its latest one?
      const w = before.worlds[C], over = states[k + 1].worlds[C].flags & OVER & ~w.flags, right = over ? failing.i : failing.x;
      const { c, d } = w.rows[right], cause = w.seen[right] > 2 * Math.max(c, d) - 1 && Math.max(c, d) * 2 <= w.seen[right] ? "undone" : "touched only";
      const group = (out[cause] ??= { histories: 0, shortest: "", length: 99 }); group.histories++;
      if (len < group.length) { group.length = len; group.shortest = text; }
    }
  }
  console.log(JSON.stringify(out, null, 1));
} else if (mode === "twins") {
  // `quiet`: some 1.7.x edits leave content_updated_at alone, and 1.6.86 has no such column.
  // Two histories that leave three upgraded computers with the same rows, and ask the opposite of the third one.
  const run = (log) => log.reduce((s, op) => step(s, op, [0, 0, 0]), fresh(3, true));
  const upgrades = [0, 1, 2].map((i) => ({ kind: "upgrade", i })), sent = [{ kind: "nw", x: 0, i: 2 }, { kind: "nw", x: 1, i: 2 }];
  const twins = {
    "computer 0 only linked": [{ kind: "edit", i: 1 }, { kind: "nw", x: 0, i: 1 }, { kind: "link", i: 0 }],
    "computer 0 took the edit and undid it": [{ kind: "edit", i: 1 }, { kind: "nw", x: 1, i: 0 }, { kind: "revert", i: 0, quiet: true }],
  };
  for (const [title, log] of Object.entries(twins)) {
    const before = run([...log, ...upgrades]), after = run([...log, ...upgrades, ...sent]);
    console.log(`\n## ${title}: ${after.log.join(" → ")}`);
    for (let j = 0; j < N; j++) if (R[j].start || R[j].decisions || R[j].legacy) {
      const w = after.worlds[j];
      console.log(`${names[j].padEnd(37)} rows ${JSON.stringify(before.worlds[j].rows)} | third ends with ${w.rows[2].c === 0 ? "the first text" : "the edit"} | ${w.flags & BAD ? "wrong" : "right"}`);
    }
  }
} else {
  let a = +seed | 0; const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  for (const off of [false, true]) {
    const T = tally(), ops = opsFor(3, true);
    for (let h = 0; h < +many; h++) {
      const skew = off ? [0, 0, 0].map(() => Math.round((rnd() - 0.5) * 800)) : [0, 0, 0];
      let s = fresh(3, true); const len = 4 + Math.floor(rnd() * (+length - 3));
      while (s.log.length < len) { const op = ops[Math.floor(rnd() * ops.length)]; if (legal(op, s)) s = step(s, op, skew); }
      judge(T, s);
    }
    print(`random, three from 1.7, up to ${length} steps, clocks ${off ? "off" : "right"}`, T, +many);
  }
}
