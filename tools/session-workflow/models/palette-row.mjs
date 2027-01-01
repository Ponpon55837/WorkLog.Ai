// 搜尋選單：選好一列之後清單變了，按 Enter 開的要嘛是同一節，要嘛什麼都不開（01-01，claude/test-guards-2 找到的 B）。
// 列的名字 key(節)＝標題在頁內唯一 ? (頁, 標題) : (頁, 版本, 位置)；選過的 key 還在 ⟹ 那一列；不在 ⟹ 沒有選任何列。
// 判對錯不看 key：每一節有自己的 uid。同標題且前後都唯一＝同一節（和 locateKnowledgePageSection 同一個定義）。
let seed = 1; const rnd = (n) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0), (seed >>> 8) % n);
const N = 60_000, HEADS = ["A", "B", "C", "D"]; let uid = 0;
const section = () => ({ uid: ++uid, h: HEADS[rnd(4)] });
const unique = (p, s) => p.list.filter((x) => x.h === s.h).length === 1;
const rules = {
  現在: { key: (p, s, i) => `${i}`, gone: "first" },
  正確: { key: (p, s, i) => (unique(p, s) ? `h${s.h}` : `v${p.v}-${i}`), gone: "none" },
  選過的不見就退回第一列: { key: (p, s, i) => (unique(p, s) ? `h${s.h}` : `v${p.v}-${i}`), gone: "first" },
  標題重複也只用標題: { key: (p, s) => `h${s.h}`, gone: "none" },
  標題重複用第幾個: { key: (p, s, i) => `h${s.h}-${p.list.slice(0, i).filter((x) => x.h === s.h).length}`, gone: "none" },
  標題重複不帶版本: { key: (p, s, i) => (unique(p, s) ? `h${s.h}` : `${i}`), gone: "none" },
};
const edit = (p) => {
  const list = [...p.list], i = rnd(list.length + 1), k = rnd(4);
  if (k === 0) list.splice(i, 0, section());
  else if (k === 1 && list.length > 1) list.splice(i % list.length, 1);
  else if (k === 2 && list.length > 1) { const a = i % list.length, b = rnd(list.length); [list[a], list[b]] = [list[b], list[a]]; }
  else if (list.length) { const a = i % list.length; list[a] = { ...list[a], h: HEADS[rnd(4)] }; }
  return { v: p.v + 1, list };
};
const wrong = Object.fromEntries(Object.keys(rules).map((r) => [r, 0])); let lostChoice = 0;
for (let n = 0; n < N; n += 1) {
  const before = { v: 1, list: Array.from({ length: 1 + rnd(4) }, section) }, at = rnd(before.list.length), chosen = before.list[at];
  let after = before; for (let e = rnd(3); e >= 0; e -= 1) after = edit(after);
  for (const [name, { key, gone }] of Object.entries(rules)) {
    const k = key(before, chosen, at), found = after.list.findIndex((s, i) => key(after, s, i) === k);
    const opened = found >= 0 ? after.list[found] : gone === "first" ? after.list[0] : undefined;
    const same = opened && (opened.uid === chosen.uid || (opened.h === chosen.h && unique(before, chosen) && unique(after, opened)));
    if (opened && !same) wrong[name] += 1;
    // 標題前後都唯一的節還在，就一定要留著選取：不能靠「都不選」過關。
    const kept = after.list.find((s) => s.uid === chosen.uid && s.h === chosen.h);
    if (name === "正確" && kept && unique(before, chosen) && unique(after, kept) && !opened) lostChoice += 1;
  }
}
console.log(`隨機 ${N}`); console.log(`遺失 ${wrong.正確 + lostChoice}`);
for (const [name, bad] of Object.entries(wrong)) if (name !== "正確") console.log(`${name === "現在" ? "基準" : "錯版"} ${name} ${bad ? "紅" : "綠"}`);
