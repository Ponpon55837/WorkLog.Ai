# 回顧報告改版：設計原型

一次性的實驗，不是產品程式。基準是提交 `991cf9776433b480926e1894fa55fd7e266974a1`，資料全部是合成的。實作完成後，以產品程式與產品測試為準。

## 怎麼跑

在 repo 根目錄，先 `pnpm install --frozen-lockfile` 和 `pnpm build`（Node 26.15.1）。輸出寫在這個資料夾的 `*.out` 與 `samples/`。

```sh
D=docs/experiments/report-reads
pnpm exec vitest run $D/cases.test.ts
SEED=1 WORLDS=250 pnpm exec vitest run $D/random.test.ts
pnpm exec vitest run $D/legacy.test.ts
pnpm exec vitest run $D/week.test.ts && pnpm exec vitest run $D/long.test.ts
N=1000 SHAPE=threads pnpm exec vitest run $D/cost.test.ts
node $D/shot.cjs
```

- `SEED` 1–4 各跑 250 組，合計 1,000 組，可以平行跑，每批約 20 秒。
- `week.test.ts` 會先清空 `samples/`，所以排在 `long.test.ts` 前面。
- `SHAPE` 可以是 `threads`、`fan` 或 `chain`。`shot.cjs` 需要 Playwright 與 Chromium。

## 檔案

| 檔案 | 用途 |
| --- | --- |
| `report-works.ts` | 分割檢查、版面判斷、接續鍵、讀取每件工作的現況 |
| `report-works-markdown.ts` | 新版報告的 Markdown，中英文 |
| `legacy-count.ts` | 舊版報告的 Markdown，加上「只留總數」的選項 |
| `synthesis.v5.md` | 新的寫作指南 |
| `cases.test.ts` | 定向反例 F1–F21，部分同時列出原規格的結果 |
| `random.test.ts` | 隨機資料、獨立寫的真值、19 個錯版 |
| `legacy.test.ts` | 1,000 份舊報告乘兩種語言，帶編號版逐位元組相同 |
| `week.ts`、`reports.ts` | 一週的合成資料，以及照新舊指南寫的報告 |
| `week.test.ts`、`long.test.ts` | 產生日、週、月、季的樣張 |
| `cost.test.ts` | 讀取成本 |
| `shot.cjs` | 量最上面一頁的高度並截圖 |
| `samples/` | 產生的樣張；`week-new-*` 是新版，`week-old-*` 是舊版 |

## 結果

- 1,000 組隨機資料、4,762 筆來源：每筆恰好出現一次，狀態與真值一致。
- 19 個錯版在合計 1,000 組中都有抓到。「作廢的紀錄擋住後面的接續」只抓到 2 組，另由 F11 定向補足，移植時要保留 F11。單獨一批可能抓不到它，測試只要求原型本身沒有錯。
- F1–F21 全部通過；舊報告帶編號版逐位元組相同，只留總數的版本沒有編號。
- 新舊兩份樣張的文字都是同一位作者寫的，不能證明實際 Agent 照新指南會寫得更好。
