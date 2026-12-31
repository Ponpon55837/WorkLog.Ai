# search-fold 裁定：命中時先看標題與內文，清單形狀單純就不拆（#659）

規則模型：無新規則（答案不變，只改先看哪裡；下面的程式同時是比對與量測）
例外：無

3fdc80848 的兩個較慢情境不接受，因為避得掉：
1. 一個字詞在標題、內文這類純文字欄就找到時，不需要看清單。
2. 清單欄折疊後的原文沒有這個字，清單就沒有它；有這個字、字裡沒有 `" [ ] , \`、而且整欄符合「只有字串、沒有反斜線」的單純寫法時，直接算命中，不拆。只有其餘情形才拆清單逐值比。舊資料的 null、數字、壞掉的 JSON、\uXXXX 都落到「其餘」，答案和現在相同。
3. 折疊、形狀檢查、拆清單每欄每筆最多各做一次（用到才做）。

合成資料、4,000 筆，下面的程式在 Node 26 量到（毫秒）：全部命中 6.8–10 → 0.4–0.6；architecture 7.2 → 3.0；沒命中 3.7 → 3.7；長清單 8 詞全中 29 → 17；40 萬組隨機（含半形引號、反斜線、\uXXXX、null、數字、巢狀、壞 JSON、U+2028、İ）答案不同 0。

做法照 `next`；計量（每筆、每詞各計一次、遇到第一個沒命中即停）的定義不變。接受的兩個答案差別照回報：非字串值不再被搜到；半個代理字元不再用 � 找到。這兩點寫進 CHANGELOG。

驗收：
- [ ] 回報表的情境重量一次；和改動前相比，一般大小的都不慢於改動前，長清單逐項寫出差多少
- [ ] 隨機比對的產品測試補上：單純形狀、有空白的 JSON、null、數字、巢狀、壞 JSON
- [ ] 植入錯版重跑，另加兩種：形狀檢查漏掉非字串值、字裡含逗號仍走捷徑；都要紅
- [ ] 受影響測試兩個 Node；整套儲存層在最後提交跑一次；登記只列差異

中途更正：派工會話送的訊息只會排隊，不會打斷你正在跑的回合。每次提交之後、每次要跑整套之前，都先呼叫一次 ReadNotifications。報告開頭寫任務書版本（這份檔案所在的提交編號 40 碼）。

```js
const fold = (s) => s.toLowerCase(); const parse = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };
const PLAIN = /^\[(?:"[^"\\]*"(?:,"[^"\\]*")*)?\]$/, MARK = /["\[\],\\]/;
const now = (terms, texts, cols) => { const st = cols; const esc = st.some((c) => c.includes("\\")); const w = esc ? st : st.map(fold); if (!esc && terms.some((t) => !w.some((x) => x.includes(t)))) return 0; const v = w.flatMap((c, i) => (i < texts ? c : parse(c))); const f = esc ? v.map(fold) : v; return terms.every((t) => f.some((x) => x.includes(t))) ? 1 : 0; };
// h(t) = in a text column, or in a list column: read as written when its shape proves values stand as they are, else in its values
const next = (terms, texts, cols) => { const folded = [], values = [], plain = []; const at = (i) => (folded[i] ??= fold(cols[i]));
  return terms.every((t) => { for (let i = 0; i < cols.length; i++) { if (i < texts) { if (at(i).includes(t)) return true; continue; }
    const c = cols[i]; if (c.length < 3) continue; const esc = c.includes("\\"); if (!esc && !at(i).includes(t)) continue;
    if (!esc && !MARK.test(t) && (plain[i] ??= PLAIN.test(c))) return true; if ((values[i] ??= parse(c).map(fold)).some((x) => x.includes(t))) return true; } return false; }) ? 1 : 0; };
const W = ["storage", "Architecture", "index", "read", "cursor", "page", "版本", "合併"]; const r = (n) => Math.floor(Math.random() * n);
const rows = Array.from({ length: 4000 }, (_, i) => [`Storage note ${i} ${W[r(8)]}`, Array.from({ length: 60 }, () => W[r(8)]).join(" "), JSON.stringify([W[r(8)], "tag" + i]), JSON.stringify([`packages/storage/src/file${i}.ts`]), JSON.stringify([`src/${W[r(8)]}/**`])]);
const long = Array.from({ length: 200 }, (_, i) => ["t" + i, "b", JSON.stringify(Array.from({ length: 30 }, (_, k) => ("w" + k + "x").repeat(330))), "[]", "[]"]);
const time = (f, a, t) => { let best = 1e9; for (let k = 0; k < 15; k++) { const s = performance.now(); let n = 0; for (const c of a) n += f(t, 2, c); best = Math.min(best, performance.now() - s); } return best.toFixed(2); };
for (const [n, a, t] of [["全部命中 storage", rows, ["storage"]], ["architecture", rows, ["architecture"]], ["沒命中", rows, ["zqx"]], ["長清單 8 詞沒命中", long, Array.from({ length: 8 }, (_, i) => "zq" + i)], ["長清單 8 詞全中", long, Array.from({ length: 8 }, (_, i) => `w${i}xw${i}`)]]) console.log(n, "現在", time(now, a, t), "改後", time(next, a, t), "ms");
let bad = 0; const A = ['a', 'B', '"', '\\', ',', '[', ']', '1', 'n', 'İ', ' ', '\u2028', 'null']; const str = () => Array.from({ length: r(4) }, () => A[r(A.length)]).join("");
const list = () => { const v = JSON.stringify(Array.from({ length: r(4) }, () => (r(6) ? str() : [1, null, { a: "b" }, ["a"]][r(4)]))); return [v, v, v.replace(/,/g, ", "), v.slice(0, -1), "", v.replace("a", "\\u0061")][r(6)]; };
for (let k = 0; k < 400000; k++) { const t = Array.from({ length: 1 + r(3) }, () => fold(str()) || "a"), c = [str(), str(), list(), list(), list()]; if (now(t, 2, c) !== next(t, 2, c)) { if (bad++ < 3) console.log(t, c, now(t, 2, c), next(t, 2, c)); } } console.log("不同", bad);
```
