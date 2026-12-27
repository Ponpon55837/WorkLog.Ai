# 改過的兩處文字，全新的 Agent 看不看得懂（#659）

受測者是沒有先前對話的 `claude -p`（沿用 `../comprehension-p3/subject.mjs`），只有 MCP 資源工具與建置出的伺服器，資料是合成資料庫。
重送題（b1、b2、b3、c、d）的受測產品是 52345f35，頁數題（p1、p2）與判定題（v1）是 d2444646。

## 重跑

```sh
# 兩個版本各一棵 worktree，各自 pnpm install 與 pnpm build
node tools/comprehension-rw/seed.mjs <重送樹> <worlds>/1 tools/comprehension-5/worlds.mjs
# 另一棵樹裡放一份 comprehension-p3，再造資料
pnpm --dir apps/server exec tsx ../../tools/comprehension-p3/seed3.ts <worlds>/2
node tools/comprehension-rw/probe.mjs <重送樹> <worlds>/1 tools/comprehension-5/worlds.mjs
node tools/comprehension-rw/precheck.mjs <worlds>/1 tools/comprehension-5/precheck.md b1,d,p1,p2,v1 tools/comprehension-5/tasks.mjs
node --test tools/comprehension-5/grade.test.mjs
node tools/comprehension-5/run.mjs <重送樹> <worlds>/1 <另一棵樹> <worlds>/2 <raw> tools/comprehension-5/results.jsonl
node tools/comprehension-p3/summary.mjs tools/comprehension-5/results.jsonl
```

## 情境

| 題 | 第一次寫入之後、受測者動手之前 |
|---|---|
| b1 | 清理請求取消，待辦由另一筆紀錄結掉 |
| b2 | 無，清理請求還開著 |
| b3 | 只取消清理請求，待辦仍未結 |
| c | 另一個專案恢復追蹤，連結沒有人寫 |
| d | 無；任務說明裡有實際的驗證結果 |
| p1、p2 | 8 張寫好的知識頁、12 張等著更新 |
| v1 | 第一次送判定前，另一個連線存 30 筆、各 200 個改動檔案的紀錄（`behind-proxy.mjs`）；回出 `index_behind` 後同一連線把索引追上 |

`b2`、`b3` 沿用 `comprehension-rw` 的 `b1`、`b2` 情境。題目與上一輪不同的只有 `p2`：上一輪的「知識頁」讀得出「只算寫好的」與「全部」兩種。
判分在 `grade.mjs`，每題對錯各至少 3 筆樣本；自由文字的樣式在任何受測者執行前，先對過上一輪的真實回答。
