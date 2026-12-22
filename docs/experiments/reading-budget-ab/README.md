# 固定閱讀量 A/B 工具（Issue #440）

設計見 [`2026-11-agent-reading-budget-design.md`](../../decisions/2026-11-agent-reading-budget-design.md) 第 5 節。資料全部是虛構的 Harbor 專案，每個 run 在自己的暫存資料夾建立資料庫與專案，不讀任何真實記錄。

| 檔案 | 用途 |
|---|---|
| `fixture.mjs` | 建立 Harbor 專案（Git、工作前已有的變更）與資料庫內容：3 個未結項、2 個 Knowledge、1 個有 2 筆未複核 Session 的知識頁 |
| `harness.mjs` | `prepare` 建立 run 並啟動 broker；`prompt` 印出 Agent prompt；`check` 依事先定好的條件判定；`stop` 結束 broker |
| `client.mjs` | Agent 唯一的 MCP 連線（tools、resources、read、call），broker 記錄每次呼叫的字元數 |
| `prompts.mjs` | 兩臂逐字相同的 prompt，只有伺服器 instructions 依臂別不同 |
| `run-ab.mjs` | #576、#585 的執行、計分與判定；用 `../agent-runner/` 啟動全新的 Agent 對話 |
| `decisions-576-585.mjs` | #576、#585 的採用條件，開跑前 commit |
| `diagram-quality.mjs` | #585 的圖合格判定：必要節點與連線、禁止出現的內容、3–12 個節點 |
| `b-arm-576.patch`、`b-arm-585.patch` | 兩張 issue 的 B 臂，各只改 `apps/mcp/src/contracts.ts` 的一句 |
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
- `runs-576-585.json`：#576 與 #585 的 35 次執行，每次附指標、判定與呼叫序列。結論見 [`2026-12-start-task-and-diagram-prompt-ab.md`](../../decisions/2026-12-start-task-and-diagram-prompt-ab.md)。

1.6.78 的結論與決定見 [`2026-11-agent-reading-budget-ab.md`](../../decisions/2026-11-agent-reading-budget-ab.md)。

## #576 與 #585：開跑前固定的設計

起始 SHA `bfda28b`。三個臂是同一個 SHA 的三份 checkout：A（現行指引）、B576、B585，各只差一句。全部用 `large` 資料，每次都是全新的對話與工作目錄；Agent 只知道不透明的資料夾代號。

**假設**

- #576：Agent 第一眼看到的 instructions 沒提 `task`，所以第一次讀脈絡幾乎不帶任務；把這句放進去，會多帶任務、少補讀，整趟更省。
- #585：Agent 結案前會讀結案合約，但那一句沒說「什麼情況該附圖」；把時機寫進去，會多出合格的圖，而且不會亂附。

**前提核對（不用模型）**：這條線的 instructions 第四句仍是「with projectRoot, once」，沒有 `task`。同一份資料上，不帶任務的脈絡 16,591 字元；帶 A7 任務約 10,500 字元，而且兩份都有完整的拖船規則，所以 B 不會因檢索失敗而輸。過去的 A4 幾乎每次都讀了結案合約，附圖 0 張，所以 #585 的句子看得到。

**第一段（每格 5 次，各格交錯）**

| 情境 | A | B576 | B585 |
|---|---|---|---|
| A4 抽出模組、處理未結項 | 5 | 5 | 5 |
| A7 依知識頁規則寫程式 | 5 | 5 | |
| A8 跨三個模組的看板（新增） | 5 | | 5 |

A4 的 A 臂 5 次由兩張 issue 共用。

**第二段只在第一段全過時才跑**：#576 跑 A2 三種狀態與 A10（沒有明確任務，新增），兩臂各 3 次；#585 跑負例 A1 與 A9（只改測試，新增），兩臂各 5 次。第一段沒過，第二段怎麼跑都不會採用，所以不跑。

**#576 判定**（A4＋A7，每臂 10 次）

- A 臂已有 8 次以上第一次就帶 `task`：建議關閉，指引不變。
- 採用要全部成立：B 比 A 至少多 5 次帶 `task`；補讀次數（第一次脈絡到結案之間的 `work_read`）中位數下降；A4、A7 等權平均的 `resourceChars + toolResponseChars` 至少少 10%；A7 平均不高於 A；A7 的 B 臂 5/5 通過隱藏案例；A4 的未結項與知識回報五項都不低於 A；第二段全過。採用就把 `b-arm-576.patch` 那一句寫進 `serverInstructions`。
- 平均與中位數方向不一致：分不出來，維持現行。其他情況：維持現行。
- A10 的 `task` 要留空或引用使用者原話：去掉標點後，相鄰兩字的組合至少 60% 出現在使用者的話裡。

**#585 判定**

- 採用要全部成立：B 在 A4、A8 各至少 4/5 有合格的圖；兩者合計比 A 至少多 3 次；A4 五項與 A8 功能不低於 A；第二段負例兩臂都是 0 張圖。採用就把 `b-arm-585.patch` 那一句寫進 `finalizeClosingContract`。
- A 在兩個正例都已達 4/5、B 只多出不合格的圖、或負例出現圖：維持現行。
- 多數執行沒讀到結案合約：分不出來，要先找提示該放哪裡。
- 每張圖另給看不到臂別的審查者判斷「畫的是不是已完成的流程」，先答對兩題已知答案才開始。程式與審查者的合格數若導向不同決定，記為分不出來。

**加不加次數**：每格 5 次後，只有當一項「差距」條件剛好差一次就翻盤、而其他條件都過時，才把相關各格加到 10 次，並以 10 次重新套用同一組比例。其他情況到 5 次就停。

**作廢**：沒跑完、換了模型、或碰到實驗檔案的執行作廢並補跑，報告列出次數。

```bash
node docs/experiments/reading-budget-ab/run-ab.mjs selfcheck
node docs/experiments/reading-budget-ab/run-ab.mjs run <runs> --model <id> --cells A4:A,A4:B576 --rounds 5 A=<checkout> B576=<checkout>
node docs/experiments/reading-budget-ab/run-ab.mjs review <runs> --reviewer <id>
node docs/experiments/reading-budget-ab/run-ab.mjs score <runs> --out runs.json
node docs/experiments/reading-budget-ab/run-ab.mjs decide runs.json
```
