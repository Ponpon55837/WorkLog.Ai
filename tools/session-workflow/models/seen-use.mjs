// 待複查：沒看過反駁的「用過」不可以結清它。
//   待複查(k) <=> 有一個有效反駁 d，沒有任何有效的確認看過 d
//   看過：人的確認、Agent 的審查記下當時讀到的反駁；工作回報「用過」一律記空集合；升級前的回報沒有記，照升級前看時間（不早於 d）。
// 真值另外記：每個寫入者真的讀過哪些反駁（Agent 用過時可能讀過也可能沒有）。遺失＝沒有人讀過 d，卻不再待複查。
let s = 20261230; const rnd = (n) => ((s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0), Math.floor((s / 2 ** 32) * n));
const live = (l) => l.filter((e) => !e.void); const against = (l) => live(l).filter((e) => e.kind === "against");
const doubt = (l, settles) => against(l).some((d) => !live(l).some((e) => e.kind !== "against" && settles(e, d)));
const rule = (e, d) => (e.seen === null ? e.t >= d.t : e.seen.has(d.id));
const none = new Set(); const versions = {
  "基準 用過看時間": (e, d) => (e.seen === null || e.kind === "use" ? e.t >= d.t : e.seen.has(d.id)),
  "錯版 任何確認都結清": () => true,
  "錯版 人確認看時間": (e, d) => (e.seen === null || e.kind === "person" ? e.t >= d.t : e.seen.has(d.id)),
  "錯版 升級後的用過當成升級前": (e, d) => (e.kind === "use" || e.seen === null ? e.t >= d.t : e.seen.has(d.id)) };
const N = 60000; let lost = 0, stuck = 0, order = 0, old = 0; const bad = {};
for (let i = 0; i < N; i++) { const l = []; const upgrade = rnd(3); const n = 2 + rnd(6);
  for (let id = 0; id < n; id++) { const t = rnd(6), before = id < upgrade; const read = new Set(against(l).filter(() => rnd(2)).map((e) => e.id));
    const kind = ["against", "use", "use", "person", "review"][rnd(5)];
    l.push(kind === "against" ? { id, kind, t } : { id, kind, t, reads: read, seen: before ? null : kind === "use" ? none : read });
    if (rnd(5) === 0) { const e = l[rnd(l.length)]; e.void = !e.void; } }
  // 沒有人讀過、也不是升級前結清的反駁
  const open = against(l).some((d) => !live(l).some((e) => e.kind !== "against" && (e.reads.has(d.id) || (e.seen === null && e.t >= d.t))));
  if (open && !doubt(l, rule)) lost++; for (const [k, f] of Object.entries(versions)) if (open && !doubt(l, f)) bad[k] = (bad[k] ?? 0) + 1;
  if (doubt([...l].sort(() => rnd(3) - 1), rule) !== doubt(l, rule)) order++;
  const all = new Set(against(l).map((e) => e.id)); if (doubt([...l, { id: 99, kind: "review", t: 0, seen: all }], rule)) stuck++;
  const legacy = l.filter((e) => e.kind === "against" || e.seen === null); if (doubt(legacy, rule) !== doubt(legacy, versions["基準 用過看時間"])) old++; }
console.log(`隨機 ${N}\n遺失 ${lost}`); for (const k of Object.keys(versions)) console.log(`${k} ${bad[k] ? "紅" : "綠"}`);
console.log(`順序不同 ${order}；審查後仍卡住 ${stuck}；升級前的答案變了 ${old}`); process.exit(lost || stuck || order || old ? 1 : 0);
