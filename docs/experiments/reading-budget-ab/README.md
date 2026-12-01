# 固定閱讀量 A/B 工具（Issue #440）

設計見 [`2026-11-agent-reading-budget-design.md`](../../decisions/2026-11-agent-reading-budget-design.md) 第 5 節。資料全部是虛構的 Harbor 專案，每個 run 在自己的暫存資料夾建立資料庫與專案，不讀任何真實記錄。

| 檔案 | 用途 |
|---|---|
| `fixture.mjs` | 建立 Harbor 專案（Git、工作前已有的變更）與資料庫內容：3 個未結項、2 個 Knowledge、1 個有 2 筆未複核 Session 的知識頁 |
| `harness.mjs` | `prepare` 建立 run 並啟動 broker；`prompt` 印出 Agent prompt；`check` 依事先定好的條件判定；`stop` 結束 broker |
| `client.mjs` | Agent 唯一的 MCP 連線（tools、resources、read、call），broker 記錄每次呼叫的字元數 |
| `prompts.mjs` | 兩臂逐字相同的 prompt，只有伺服器 instructions 依臂別不同 |
| `b-arm-566.patch` | #566 的 B 臂原型：沒有焦點時，知識頁只留 `slug`／`title`／`status`／`needsReview`，近期決策改為每個 Session 一筆（`sessionId`、`sessionTitle`、`completedAt`、`count`）。套在另一份 checkout 上再 build，不是產品程式 |

broker 在整個 run 期間保持同一條 MCP stdio 連線，所以伺服器看到的是一段 Agent 對話（開始時間觀察、未回報的 Knowledge 都依此計算）。A5 在 Agent 第一次讀知識頁之後插入另一位寫入者：一筆新完成的 Session 與一次段落更新，讓 Agent 的 reviewToken 過期。A6 擋下所有 resource 讀取，Agent 只看得到 instructions、tools/list 與工具回應。

#566 另外用 `prepare` 的第六個參數 `large` 加入虛構的大量資料（`fixture.mjs` 的 `seedHarborBulk`：14 筆各有 3 條決策的 Session、10 筆 Knowledge、3 個多段落知識頁），讓沒有焦點的 context 撞上預算。A7 情境的答案（拖船指派規則）只寫在 `port-rules` 知識頁的段落裡；`check` 用隱藏案例執行 Agent 寫的 `src/tug.mjs`。採用條件 `DECISION_566` 在執行前寫進 `harness.mjs`，`decide` 依它判定。

```bash
node docs/experiments/reading-budget-ab/harness.mjs prepare A1 1 <arm checkout> <new run dir>
node docs/experiments/reading-budget-ab/harness.mjs prompt <run dir>
node docs/experiments/reading-budget-ab/harness.mjs check <run dir>
node docs/experiments/reading-budget-ab/harness.mjs stop <run dir>
node docs/experiments/reading-budget-ab/harness.mjs decide <results.json>
```

## 結果檔

- `runs-1.6.78.json`：第一輪，A1 與 A2。A2 在兩臂都沒通過「先確認追蹤再看資料夾」，因此停下。
- `runs-1.6.78-review.json`：複檢輪。A2 以同一個模型比較 instructions 的前後措辭（0/3 → 3/3），並補跑 A3–A6 兩臂各三次；A6 的記錄情境在驗證錯誤改為指出子欄位後再跑三次。

- `runs-566.json`：#566 有損精簡的 A/B，A4 與新增的 A7 在 large fixture 上兩臂各三次，附每次的 MCP 呼叫序列。結論見 [`2026-12-context-lossy-ab.md`](../../decisions/2026-12-context-lossy-ab.md)。

1.6.78 的結論與決定見 [`2026-11-agent-reading-budget-ab.md`](../../decisions/2026-11-agent-reading-budget-ab.md)。
