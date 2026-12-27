# 同一次結案重送時的回答，全新的 Agent 看不看得懂（#659）

受測產品是 164f2d76，對照是改之前的 fe076f58。受測者是沒有先前對話的 `claude -p`（沿用
`../comprehension-p3/subject.mjs`），只有 MCP 資源工具與建置出的伺服器，資料是合成資料庫。

## 重跑

```sh
# 兩個版本各一棵 worktree，各自 pnpm install 與 pnpm build
node tools/comprehension-rw/seed.mjs <新版樹> <worlds>/1
node tools/comprehension-rw/seed.mjs <舊版樹> <worlds>/2
node tools/comprehension-rw/probe.mjs <新版樹> <worlds>/1     # 重送實際會收到什麼
node --test tools/comprehension-rw/grade.test.mjs
node tools/comprehension-rw/run.mjs pilot <新版樹> <舊版樹> <worlds>/1 <worlds>/2 <raw> <results.jsonl>
node tools/comprehension-rw/run.mjs rest  <新版樹> <舊版樹> <worlds>/1 <worlds>/2 <raw> <results.jsonl>
node tools/comprehension-p3/summary.mjs tools/comprehension-rw/results.jsonl
node tools/comprehension-rw/report.mjs tools/comprehension-rw/results.jsonl
```

`precheck.mjs` 讓一個不知情、沒有工具的模型讀題目，找有兩種讀法的字句（`precheck.md`）。

## 情境

每個情境的第一次結案由建置出的 MCP 伺服器寫入（f 例外，由受測者第一次送），受測者重送的是同一組參數。

| 題 | 第一次結案 | 之後、重送之前 |
|---|---|---|
| a | 一般結案 | 無 |
| b1 | 要結掉的待辦被整理請求保護 | 請求取消，待辦由另一筆紀錄結掉 |
| b2 | 同 b1 | 只取消請求，待辦仍未結 |
| c | 要接續的紀錄屬於暫停中的專案，連結沒寫成 | 專案恢復追蹤，連結補上 |
| d | 驗證是 `not_run`，任務說明裡寫了實際結果 | 無 |
| e | 3 個改動檔案沒有變更類型 | 無 |
| f | 受測者第一次送；待辦被整理請求保護 | — |

題目與判分在 `tasks.mjs`、`grade.mjs`。
