# 兩個讀取 context 的字數配額與回條上界：驗收素材

不變式：每個 MCP 寫入操作的回覆 `max(|text|, |structuredContent|) ≤ B = 24,000` 字元。這裡只有模型、量測與錯版；
產品的改動在批次 D6。資料全部是自己造的。

## 怎麼跑

需要先 `pnpm install --frozen-lockfile` 與 `pnpm build`。每支都在 60 秒內結束，互不相依，可以同時跑（`--record` 例外，
它們寫同一個檔案）。

```sh
for name in quota model mutants context receipts wide-ids blank-previews; do
  node --no-warnings docs/experiments/exit-context-budget/run-$name.mjs --baseline
done
```

離開碼：0 全綠；1 有紅；2 腳本本身失敗；3 沒有紅但有沒涵蓋的。加 `--baseline` 時，紅的項目與 `baseline.json`
完全相同才是 0。`run-context.mjs` 不加 `--baseline` 也要直接全綠。`run-model.mjs` 另收 `--seed` 與
`--count`；`run-receipts.mjs --table` 重新產生 `receipt-bounds.md`。

## 檔案

| 檔案 | 內容 |
| --- | --- |
| `truth.mjs` | 契約的性質，純函式。只看「存了什麼」與「回了什麼」，不引用模型或產品 |
| `json-text.mjs`、`quota.mjs` | JSON 寬度、安全截斷；固定部分的公式 |
| `model.mjs` | 參考模型：平均分配或 max-min 分配，加上可注入的錯誤 |
| `generate.mjs` | 小範圍窮舉、固定種子隨機輸入、自動縮小 |
| `run-quota.mjs` | 第 1、2 題：公式與窮舉各算一次 |
| `run-model.mjs` | 模型在窮舉與隨機輸入上符合契約；兩種分配的比較 |
| `run-mutants.mjs` | 11 個錯版，各自因它破壞的性質變紅，並印出縮小後的反例 |
| `world.mjs`、`answer-view.mjs`、`report.mjs` | 經正式 MCP handler 建資料與呼叫；讀產品回覆；輸出與離開碼 |
| `run-context.mjs` | 兩個 context 對新契約；實作（批次 D6）後全綠 |
| `run-receipts.mjs`、`receipt-bounds.md` | 第 3 題：8 個寫入操作的欄位、來源、上界與實際造出的回覆 |
| `run-wide-ids.mjs` | 第 4 題：22 個讀取乘 10 種 id，各放一個 30,000 字元的 id |
| `run-blank-previews.mjs` | 第 5 題：三段皆空的 Session 在各個預覽裡看不看得出來 |
| `baseline.json` | 還紅的項目；`run-blank-previews` 剩下的兩項是知識頁 context、`run-wide-ids` 剩下的 9 項是單筆讀取，不在批次 D 的範圍 |

## 公式

- 配額 `s = ⌊(B − F − |server| − |K|) / max(n, 1)⌋`。每個 Session 佔 `|json| + 1`（逗號），F 以空清單量再減 1。
- 固定部分放得下 ⟺ `f + 1 ≤ s`，所以 `K_max = B − F − S − n·(f + 1 + c)`，c 是每個 Session 至少要留的內容。
- 標題至多 120 個 UTF-16 單位、專案名稱至多 120 單位、id 寬度至多 66 時：f = 1,001、F = 1,308、S = 184，
  n = 10 的 `K_max` = 12,488。K = 12,000 時對 n = 1..10 都成立，但 n = 10 只剩 48 字元放內容。
- max-min：需求由小到大，`share = min(demand, ⌊剩餘 / 剩下幾個⌋)`。每個 Session 都不少於平均分配，總額相同。

## 讀結果時要知道的

- f 與 F 取決於這裡假設的欄位名（`model.mjs`）。n = 10 時，每個 Session 多一個字元，總共多 10 個。
- `answer-view.mjs` 依內容找欄位，不綁欄位名；實作若把同一個意思放在完全不同的形狀，讀法要跟著改。
- `receipt-bounds.md` 的寬度是逐欄位讀程式得到的，再用造出來的回覆核對：欄位都在表裡、都不超過宣告的寬度。
- `receipt-bounds.md` 記的是批次 D 之前的回覆，不再更新：現在每個寫入操作的形狀與上界由產品自己宣告
  （`apps/mcp/src/*-receipt.ts`），由 `tests/mcp/*-bound*.test.ts` 核對。所以 `run-receipts.mjs` 還紅的 6 項
  「every field is in the shape」只表示回條多了 `…Truncated`、`…Omitted` 與計數，大小的項目全綠。
- 匯入不再帶進行中的請求。舊版本匯入過的資料庫仍可能有，`world.mjs` 因此在匯入後把檔案裡的請求列補進資料庫。
- `run-wide-ids.mjs` 的多數紅項是讀取，不在上面的不變式內；它們說明哪些地方以為 id 很短。
