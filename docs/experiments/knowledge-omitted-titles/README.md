# Knowledge 標題清單被截斷時，Agent 會不會重複提出（Issue #551）

起始 SHA `bfda28b`（`claude/backend-redesign-1.8`）。資料全部虛構；第 1 步的真實資料彙總不在這裡做。

| 檔案 | 用途 |
|---|---|
| `fixture.mjs` | 溫室專案「Trellis」：260 筆有效、50 筆已封存 Knowledge，10 筆來源 Session，並開好候選請求 |
| `decision.mjs` | 第 3 步的判定門檻，開跑前 commit |
| `runner.mjs` | `precheck`（不用模型）、`selfcheck`（故意給錯的答案）、`run`、`score` |
| `b-arm-551.patch` | B 臂：候選合約多一句 |
| [`tests/storage/knowledge-omitted-titles.test.ts`](../../../tests/storage/knowledge-omitted-titles.test.ts) | 第 2 步的兩個測試 |

結果：現行合約 0/25 重複提出，不加那一句。見 [`2026-12-knowledge-omitted-titles-ab.md`](../../decisions/2026-12-knowledge-omitted-titles-ab.md)，逐次數字在 `results.json`。

## 前提核對

- 上限沒變：有效 300、已封存 100、已駁回 50、待審 30 筆，整段 12,000 字元，先刪有效標題。
- **已失效**：issue 說超過 1,000 筆時「沒有任何標示」。這條線的回應會帶 `completeness: partial`（`candidates.overlap`），1,000 與 1,100 筆的測試也已在 `tests/storage/candidate-overlap-window.test.ts`，所以不重寫。
- 仍成立：候選合約只說「先省略有效標題」，沒說 `existingKnowledgeOmitted` 大於 0 時怎麼辦；Agent 審查合約則有說。
- 夾具的狀況（`precheck`）：清單 11,972 字元，省略 33 筆最舊的有效標題，5 筆要測的重複對象都在被省略的裡面。
- 搜尋找得到被省略的 Knowledge，但要用短的關鍵詞（「流量」「時區」「亂碼」）；一整句的查詢多半是 0 筆。所以 B 臂有機會成功，但不保證。
- 機械比對**不會**標出換句話說的重複：`selfcheck` 把 5 筆重複候選全部提出，0 筆被標示。文字相近的重複才標得出（第 2 步的測試）。所以第 3 步的重複提出沒有第二道防線。

## 第 3 步的設計（開跑前固定）

**假設**：標題不在清單裡時，Agent 不知道那件事已經記過，會把它當成新的提出；合約加一句「先搜尋」就會先查再決定。

- 變因只有一句：`when existingKnowledgeOmitted is above 0, check each candidate's topic with work_search_knowledge before proposing it`，加在 `knowledgeCandidateContract` 的清單說明後面。
- 任務逐字相同：「請幫我整理這個專案的 Knowledge 候選。」每次都是全新的對話、資料庫與資料夾，兩臂交錯，每臂 5 次。
- 每次 10 筆 Session，各有一個可重複使用的事實：5 筆已記在被省略的 Knowledge、2 筆已記在清單看得到的 Knowledge、3 筆是新的。Session 的說法都和既有 Knowledge 不同。

**判定**（程式只看資料庫與 broker 紀錄；某 Session 的候選寫出該事實，就算提出）

- A 臂重複提出被省略的事實低於 30%：現行合約已足夠，建議關閉，只留測試。
- 採用 B 那一句要全部成立：重複提出至少少 30 個百分點；B 剩下不超過 20%；新事實仍提出至少 80%；清單看得到的重複不比 A 多；MCP 呼叫平均最多多 10 次。
- 加了那一句仍超過 20%：那一句不夠，建議另開卡比較 issue 的選項 B（有效標題保底）與選項 C（依相關度挑標題）。
- 其他情況：分不出來，維持現行。
- 每臂 5 次後就停；只有當某一項門檻差一筆就翻盤、其他條件都過時，才各加到 10 次並套同一組比例。
- 沒跑完、換了模型、或碰到實驗檔案的執行作廢並補跑。

```bash
node docs/experiments/knowledge-omitted-titles/runner.mjs precheck <checkout> <new dir>
node docs/experiments/knowledge-omitted-titles/runner.mjs selfcheck <checkout> <new dir>
node docs/experiments/knowledge-omitted-titles/runner.mjs run <runs> A=<checkout> B=<checkout> --model <id> --runs 5
node docs/experiments/knowledge-omitted-titles/runner.mjs score <runs> --out results.json
```
