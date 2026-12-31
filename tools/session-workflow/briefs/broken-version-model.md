# 模型：broken-version

規則模型：無新規則（這是設計與審查的原文，規則由任務書與處置定）
例外：無

```js
// A row whose version cannot be read (#659, 12-31): what a write, an import, a mask and an export make of it.
//   unreadable(v) <=> parseVersionVector(v) is undefined: `bad` is no JSON, `odd` is JSON that is no version ([], {}, null)
//   unreadable(v) => author(database) := a new code, then v := {author: 1}     (write, drawing, import, mask)
//   an export stores nothing: unreadable(v) => the file's copy says {a code of its own: 1}, and the row here stays
// Two to four computers, one row, files that may be old. Import: take, keep or ask, as `standingOf` and `verdictOf` do.
// Truth, apart from every rule: `knows`, the edits and the choices a copy was made knowing. Lost = a copy goes, or a file
// is passed over, without a question, though the other side did not know everything it was made knowing.
let seed = 1; const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
let code = 0, ev = 0; const fresh = () => `n${(code += 1)}`;
const unreadable = (v) => typeof v === "string", first = (k) => k[0] === "~";
const join = (a, b) => { const o = { ...a }; for (const k in b) o[k] = Math.max(o[k] ?? 0, b[k]); return o; };
const inc = (v, au) => ({ ...v, [au]: (v[au] ?? 0) + 1 });
function standing(file, here) {
  if (unreadable(file) || unreadable(here)) return "unknown";
  const own = (a, b) => Object.keys(a).some((k) => first(k) && !(k in b));
  const settled = Object.keys(file).some((k) => first(k) && k in here) && !(own(file, here) && own(here, file));
  const more = (a, b) => Object.keys(a).some((k) => a[k] > (b[k] ?? 0) && !(settled && first(k)));
  const [f, h] = [more(file, here), more(here, file)];
  return f === h ? "ask" : f ? "newer" : "older";
}
// Each gives the readable version an unreadable row goes on from, and may change the computer's author.
const renew = (pc) => { pc.au = fresh(); return { [pc.au]: 1 }; };
const again = (pc) => ({ [pc.au]: 1 }), once = () => ({ [fresh()]: 1 });
const validOnly = (pc) => (pc.vv === "bad" ? renew(pc) : again(pc));
const newCode = () => ({ [fresh()]: 1 });
const GOOD = { write: renew, draw: renew, mask: renew, merge: renew, file: newCode };
const RULES = {
  "基準 現在的產品": { write: (pc) => (pc.vv === "bad" ? undefined : again(pc)), draw: (pc) => (pc.vv === "bad" ? undefined : again(pc)), mask: again, merge: () => ({}), file: () => undefined },
  "錯版 新代碼只用一次，作者不換": { ...GOOD, write: once, draw: once, mask: once, merge: once },
  "錯版 只看是不是JSON": { ...GOOD, write: validOnly, draw: validOnly },
  "錯版 匯入合併不換作者": { ...GOOD, merge: () => ({}) },
  "錯版 只改圖或決定的寫入不換作者": { ...GOOD, draw: again },
  "錯版 遮蔽不換作者": { ...GOOD, mask: again },
  "錯版 匯出用現在的作者從一數": { ...GOOD, file: again },
  "錯版 匯出不寫版本，讓對方照內容補第一碼": { ...GOOD, file: (pc) => ({ [`~${pc.c}`]: 1 }) },
  規則: GOOD,
};
const holds = (one, other) => [...other].every((e) => one.has(e)), all = (a, b) => new Set([...a, ...b]);
const seen = { repaired: 0, asked: 0, filed: 0, refused: 0, both: 0 };
function write(pc, how) {
  const from = unreadable(pc.vv) ? how(pc) : inc(pc.vv, pc.au);
  if (from) Object.assign(pc, { c: (ev += 1), knows: new Set([...pc.knows, ev]), vv: from });
}
/** One import; true when something is lost without a question. */
function pull(to, file, rule, answer, addsOnly) {
  const broken = unreadable(to.vv), held = () => (unreadable(to.vv) ? rule.merge(to) : to.vv);
  if (to.c === file.c) { if (rule === GOOD && broken) seen.repaired += 1; const vv = join(held(), file.vv); Object.assign(to, { vv, knows: all(to.knows, file.knows) }); return false; }
  const says = standing(file.vv, to.vv);
  if (says === "older") return !holds(to.knows, file.knows);
  if (says === "newer") {
    if (addsOnly) return false;
    const lost = !holds(file.knows, to.knows);
    Object.assign(to, { c: file.c, knows: new Set(file.knows), vv: join(to.vv, file.vv) }); return lost;
  }
  if (rule === GOOD) { seen.asked += 1; if (broken && answer !== "none") seen.repaired += 1; }
  if (answer === "none") return false;
  const vv = inc(join(held(), file.vv), to.au);
  Object.assign(to, { c: answer === "file" ? file.c : to.c, knows: all(to.knows, file.knows).add((ev += 1)), vv }); return false;
}
const N = 60000, bad = Object.fromEntries(Object.keys(RULES).map((k) => [k, 0]));
for (let i = 0; i < N; i += 1) for (const [name, rule] of Object.entries(RULES)) {
  seed = i * 7919 + 1; code = 0; ev = 0; let wrong = false, kinds = new Set();
  const start = rnd(2) ? { m: 1 } : { "~0": 1 };
  const pcs = Array.from({ length: 2 + rnd(3) }, (_, n) => ({ name: "ABCD"[n], au: "ABCD"[n], c: 0, knows: new Set(), vv: start }));
  const files = [];
  const exported = (pc) => {
    const vv = unreadable(pc.vv) ? rule.file({ ...pc }) : pc.vv;
    if (rule === GOOD && unreadable(pc.vv)) seen.filed += 1;
    if (name.startsWith("基準") && !vv) seen.refused += 1;
    return vv && { from: pc.name, c: pc.c, knows: new Set(pc.knows), vv };
  };
  const take = (pc, file, answer, addsOnly) => { if (file && file.from !== pc.name) wrong = pull(pc, file, rule, answer, addsOnly) || wrong; };
  for (let s = 0, n = 6 + rnd(14); s < n; s += 1) { const pc = pcs[rnd(pcs.length)], what = rnd(12);
    if (what < 3) write(pc, rule.write);
    else if (what === 3) write(pc, rule.draw);
    else if (what === 4 || what === 5) { pc.vv = rnd(2) ? "bad" : "odd"; kinds.add(pc.vv); }
    else if (what === 6) { // A mask is nobody's change: it counts none and takes the first codes away.
      if (unreadable(pc.vv)) pc.vv = rule.mask(pc);
      else { const own = Object.entries(pc.vv).filter(([k]) => !first(k)); pc.vv = own.length ? Object.fromEntries(own) : { [pc.au]: 1 }; } }
    else if (what === 7) { const f = exported(pc); if (f) files.push(f); }
    else take(pc, files.length && rnd(3) === 0 ? files[rnd(files.length)] : exported(pcs[rnd(pcs.length)]), ["file", "local", "none"][rnd(3)], rnd(4) === 0); }
  for (let r = 0; r < 3; r += 1) for (const a of pcs) for (const b of pcs) if (a !== b) take(a, exported(b), "file", false);
  if (rule === GOOD && kinds.size === 2) seen.both += 1;
  if (wrong) bad[name] += 1;
}
console.log(`隨機 ${N}`); console.log(`遺失 ${bad.規則}`);
console.log(`走到：兩種損壞都有 ${seen.both} 段，匯入時修復 ${seen.repaired} 次，從壞的列匯出 ${seen.filed} 次，問 ${seen.asked} 次；現在的產品匯不出去 ${seen.refused} 次`);
for (const [k, n] of Object.entries(bad)) if (k !== "規則") { console.log(`${k} ${n > 0 ? "紅" : "綠"}`); console.log(`  （遺失 ${n}）`); }
```
