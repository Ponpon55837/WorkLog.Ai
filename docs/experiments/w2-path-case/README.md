# 同一路徑的兩種大小寫（#592）：設計原型

基準 `6132d54d`。產品已有 `match: "exact"` 與 `spellings`（`a50d875f`）。這裡驗證它，並試一條補上的規則：`exact` 的回應也說出它沒有算進去的拼法。

```text
k         = pathKey(p)，x = pathExact(p)
S(k)      = 專案內未作廢 Session 記錄過、鍵為 k 的拼法
A         = {x}（exact）或 ∅（key）
members   = 有任一拼法 ∈ S(k) 的 Session（key）；有拼法 x 的 Session（exact）
spellings = |S(k) ∪ A| > 1 且 S(k) ≠ ∅ 時給 S(k)，否則不給
對每個列出的 s：spellings[s].sessions = exact(s).totals.sessions
```

不加欄位、表、索引或設定。拼法只是紀錄：可能是兩個檔案、只改大小寫的改名，或同一檔案的不同寫法，回應不下判斷。

| 檔案 | 內容 |
| --- | --- |
| `truth.mjs` | 只由 `sessions` 與 `outstanding_items` 算出的真值，路徑函式用 `p26-file-history/truth.mjs` 的 |
| `prototype.mjs` | 建置好的產品讀取器加上 4 處取代；每處必須剛好出現一次 |
| `world.mjs`、`histories.mjs`、`check.mjs` | 產品 store、6 組手寫案例與隨機歷史、比對 |
| `run-repro.mjs` | issue 的表，經 MCP 讀現行產品，並列設計的回答 |
| `run-random.mjs` | 設計對真值；`--today` 改測現行產品，只容許 `exact` 不說拼法 |
| `run-mutants.mjs` | 19 個錯版，每個都要被找到 |
| `run-cost.mjs` | 1,000 與 20,000 筆的成本 |

```sh
pnpm build
node docs/experiments/w2-path-case/run-repro.mjs
node docs/experiments/w2-path-case/run-random.mjs            # --from N --count N --today
node docs/experiments/w2-path-case/run-mutants.mjs           # --shard 1/4
node docs/experiments/w2-path-case/run-cost.mjs
```

產品採用這條規則後，`prototype.mjs` 會因取代處不存在而停下，這時改用 `readerWith([])`。
