// 比較兩種重建規則：事實一改就把重建游標歸零（ruling-p2-rebuild 第 1 條照字面），
// 對上「變更留在佇列、列舉完再追平」（計畫 3.4 Full build）。
// 一片處理 B 個擁有者或 B 筆佇列列；每 G 片有 1 筆改事實。窮舉 N、B、G 與第一筆寫入落在哪一片。
// 判準：寫入一直不停時，重建會不會在 LIMIT 片內走到「最新」。LIMIT 遠大於 N/B 加佇列所需的片數。
const LIMIT = 2000;
let cases = 0;
const stuck = { reset: [], queue: [] };
for (const N of [4, 8, 16, 32, 64])
  for (const B of [1, 2, 4])
    for (const G of [2, 3, 5, 9, 17, 33])
      for (let phase = 0; phase < G; phase++) {
        cases++;
        for (const rule of ["reset", "queue"]) {
          let cur = 0, queue = 0, ready = false, n = 0;
          for (; n < LIMIT && !ready; n++) {
            if (n % G === phase) rule === "reset" ? (cur = 0) : queue++;
            if (cur < N) cur += B;
            else queue = Math.max(0, queue - B);
            ready = cur >= N && queue === 0;
          }
          if (!ready) stuck[rule].push([N, B, G, phase]);
        }
      }
const [n, b, g] = stuck.reset[0] ?? [];
console.log(`窮舉結果：反例 ${stuck.queue.length}｜狀態 ${cases}`);
console.log(`錯版：紅 ${stuck.reset.length ? 1 : 0}`);
console.log(`走完：N、B、G 與寫入落點的所有組合，每組最多 ${LIMIT} 片（沒有層數）`);
console.log(`正版＝變更留在佇列：追不上 ${stuck.queue.length} 組；錯版＝事實一改游標歸零：追不上 ${stuck.reset.length} 組，最小例 ${n} 個擁有者、每片 ${b} 個、每 ${g} 片 1 筆寫入`);
process.exitCode = stuck.queue.length ? 1 : 0;
