// 專案慣例標記的匯入。標記是人對「這條規則的這份內文」的決定；每台最多 5 條。
//   可收(k)  <=> 這台沒表示過 ∨ 這台只因名額被撤回
//   帶入(k)  <=> 可收 ∧ 檔案標著 ∧ 匯入後內文 = 檔案的內文 ∧ 匯入後可當慣例；由舊到新補到 5 為止，這台的不讓位
//   留著(k)  <=> 這台標著 ∧ 匯入後可當慣例 ∧（內文沒變 ∨ 檔案的新內文也標著：人對那份內文也說過）
// 真值另外記：said[k] = 這台的人最後對 k 說的話（標、取消、沒說過）；標記是給哪份內文的。
// 遺失 = 檔案有標、這台沒說過、內文相同、有位置，卻沒帶入；或這台的人說過的被改掉；或標到檔案沒標的內文；或超過 5 條。
let s = 20261230; const rnd = (n) => ((s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0), Math.floor((s / 2 ** 32) * n));
const CAP = 5, KEYS = 8; const marked = (m) => m.filter((r) => r.mark?.t !== undefined).length;
const mk = () => Array.from({ length: KEYS }, () => ({ text: 0, ok: true, mark: null, said: null }));
const open = (r) => r.mark === null || r.mark.cap === true;
const rule = { can: open, text: true, cap: true, kept: "both" };
const versions = { "基準 只留這台的": { ...rule, can: () => false }, "錯版 取消過的也收": { ...rule, can: (r) => r.mark?.t === undefined },
  "錯版 換了內文就撤，不看檔案也標著": { ...rule, kept: "same" }, "錯版 換了內文也一律留": { ...rule, kept: "always" }, "錯版 不看內文": { ...rule, text: false }, "錯版 不看名額": { ...rule, cap: false }, "錯版 檔案蓋過這台": { ...rule, can: () => true }, "錯版 因名額撤回的不再補": { ...rule, can: (r) => r.mark === null } };
function bring(here, file, v) { const out = here.map((r) => ({ ...r })); const add = [];
  file.forEach((f, k) => { const r = out[k]; if (f.newer) { const other = r.text !== f.text; r.text = f.text; r.ok = f.ok;
      if (other && r.mark?.t !== undefined && v.kept !== "always" && !(v.kept === "both" && f.mark?.t !== undefined)) r.mark = { sys: true }; }
    if (!r.ok && r.mark?.t !== undefined) r.mark = { sys: true };
    if (v.can(r) && f.mark?.t !== undefined && r.ok && (!v.text || r.text === f.text)) add.push(k); });
  add.sort((a, b) => file[a].mark.t - file[b].mark.t || a - b);
  for (const k of add) if (!v.cap || marked(out) < CAP) out[k].mark = { t: file[k].mark.t, of: file[k].text }; return out; }
function wrong(here, file, out) { if (marked(out) > CAP) return true;
  return out.some((r, k) => { const h = here[k], f = file[k], is = r.mark?.t !== undefined, fm = f.mark?.t !== undefined;
    if (h.said === "off" && is) return true;
    const alike = r.text === h.text;
    if (is && h.mark?.t !== undefined && !alike && !fm) return true;
    if (h.said === "on" && r.ok && (alike || fm) && h.mark?.t !== undefined && (!is || r.mark.t !== h.mark.t)) return true;
    if (is && h.mark?.t === undefined && r.text !== f.text) return true;
    return h.said === null && fm && r.ok && r.text === f.text && !is && marked(out) < CAP; }); }
const N = 40000; let lost = 0, again = 0, apart = 0; const bad = {};
for (let i = 0; i < N; i++) { const m = [mk(), mk()]; let t = 1;
  for (let j = 0, n = 4 + rnd(24); j < n; j++) { const a = m[rnd(2)], k = rnd(KEYS), r = a[k];
    switch (rnd(6)) {
      case 0: case 1: case 2: if (r.ok && r.mark?.t === undefined && marked(a) < CAP) { r.mark = { t: t++, of: r.text }; r.said = "on"; } break;
      case 3: if (r.mark?.t !== undefined) { r.mark = { user: true }; r.said = "off"; } break;
      case 4: r.text = t++; break;
      case 5: if (r.mark === null && rnd(3) === 0) r.mark = { cap: true }; } }
  const file = m[1].map((r) => ({ ...r, newer: rnd(2) === 1 })); const out = bring(m[0], file, rule);
  if (wrong(m[0], file, out)) lost++;
  for (const [k, v] of Object.entries(versions)) if (wrong(m[0], file, bring(m[0], file, v))) bad[k] = (bad[k] ?? 0) + 1;
  if (JSON.stringify(bring(out, file, rule)) !== JSON.stringify(out)) again++;
  // 只各自標過、都沒取消、內文相同、總數不超過 5：互相匯入後兩台的標記相同
  const plain = m.map((a) => a.map((r) => ({ ...r, text: 0, ok: true, mark: r.mark?.t === undefined ? null : r.mark, said: r.mark?.t === undefined ? null : "on" })));
  if (new Set(plain.flatMap((a) => a.flatMap((r, k) => (r.mark ? [k] : [])))).size <= CAP) { const keys = (a) => a.map((r) => !!r.mark).join();
    const same = plain.map((a) => a.map((r) => ({ ...r, newer: false }))); if (keys(bring(plain[0], same[1], rule)) !== keys(bring(plain[1], same[0], rule))) apart++; } }
console.log(`隨機 ${N}\n遺失 ${lost}`); for (const k of Object.keys(versions)) console.log(`${k} ${bad[k] ? "紅" : "綠"}`);
console.log(`再匯一次會變 ${again}；互匯後兩台不同 ${apart}`); process.exit(lost || again || apart ? 1 : 0);
