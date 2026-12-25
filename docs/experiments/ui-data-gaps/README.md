# 新介面還缺的五項後端資料：設計

基準 `f85c0ac2eeec9fa261becf5c5742f6f51a109599`。這裡只有設計、補丁與量測，沒有改產品檔。

| 題 | 結論 | 補丁 |
|---|---|---|
| 1 待處理清單列出知識候選 | 不改後端：前端合併兩個現有讀取 | `q1-inbox-composition.patch`（只有測試） |
| 2 看決策時存成知識 | 不改後端：用現有兩個寫入 | `q2-decision-to-knowledge.patch`（只有測試） |
| 3 最近八期依驗證堆疊 | 不改後端：時間軸第一頁已有每日四個數 | `q3-trend-periods.patch`（只有測試）；`q3-optional-timeline-verification.patch` 要裁定 |
| 4 常改的檔案 | 改：`q`、`passedCount`、`partialCount`、`partiallyVerified`、`change` | `q4-hotspots.patch` |
| 5 還沒驗的那件事 | 改：`owed` 多一種 `gap`，成員列多 `partiallyVerified` | `q5-thread-gaps.patch` |

六份補丁互相獨立，每份都能單獨 `git apply` 在基準上。沒有新表、新索引、新投影。

## 1. 今天：知識候選

**要不要做**：不改後端。候選有自己的讀取與接受／拒絕入口，前端把兩份清單排在一起即可。
把候選加進 `ATTENTION_KINDS` 會多出第二個「等你決定」的定義，而且 `attention_preferences.kind` 的 CHECK 不收它，要改資料庫結構。

**式子**

- `A` = `GET /api/attention`；`C` = `GET /api/knowledge/candidates` 第一頁的 `total`（沿用現有條件：狀態 `proposed`、專案 `tracked`）。
- 今天頁＝左側「今天」：`(A.total ?? A.minimumTotal) − A.suppressedCount + C`。
- 「待確認」分頁＝左側「知識」：`A.groups[decision].total + A.groups[knowledge].total + C`。

| 數字 | 決策 | 過時的知識 | 知識候選 | 未結項、驗證等其他種類 | 已延後或隱藏的 |
|---|---|---|---|---|---|
| 今天、左側「今天」 | 算 | 算 | 算 | 算（未結項每專案一列） | 不算 |
| 「待確認」、左側「知識」 | 算 | 算 | 算 | 不算 | 算（事情還沒決定） |

兩個數字不同時，差別只有這兩個原因：種類範圍、已延後的那幾筆。畫面要寫出「另有 n 筆已延後」。

- 排序：候選放在 `reason: "pending"`（決策）的位置，用 `createdAt` 比新舊。
- 接受／拒絕：`POST /api/knowledge/candidates/:id/decision`。成功後兩個數字各減一。
- 來源工作作廢：候選仍列著，接受會回 `skipped_source_voided`，只能拒絕。畫面要顯示這個結果，不能當成功。
- 專案暫停：兩個讀取都不列。
- 任一讀取失敗：那一種顯示「讀不到」，數字前加「至少」。`groups[knowledge].total` 是 `null`（還沒查完）時也加「至少」。

**前端怎麼接**：左側導覽在每一頁本來就送「全部專案、`limit: 1`」的候選請求（`work-knowledge-pending.ts`）。
把這一個請求改成 `limit: 50`，今天頁與導覽共用同一份答案。不要另開一個請求：兩個請求是兩個時間點，數字可能對不上。

**限制**

- 候選不能延後或隱藏，要改資料庫結構才行。
- `suppressedCount` 只數查閱範圍內的提醒。一種提醒多到超過查閱範圍時，範圍外已延後的仍會算進今天的數字。
- 待處理與候選是兩個請求，中間有寫入時會差一筆，下一次更新就一致。

## 2. 看決策時存成知識

**要不要做**：不改後端。現有入口能帶入決策全文與來源工作。

1. 全文：待處理的標題只有前 500 字，決策最長 4,000 字。用 `GET /api/sessions/:sessionId` 的 `decisions`，以 `id = sourceId` 取 `text`。
2. 同一個回應的 `session.voided` 有值時，不開表單。後端兩個寫入都不擋作廢的來源。
3. 開表單時產生一次 `idempotencyKey`。重送得到同一筆知識，不會多一筆。
4. 新增知識時帶 `sessionId` 與內文，再用 `reviewStatus: "promoted"` 加 `knowledgeId` 標記決策。
5. 第二步失敗時，知識已經存好，決策還在清單上；重試第二步即可。

專案在中途暫停時，第一步回 `skipped`，什麼都不寫。

## 3. 報告「趨勢」

**要不要做**：不改後端。`ActivityDay` 只有筆數，但時間軸第一頁的 `totals.days` 每天有 `sessions`、`passed`、`partial`、`failed`。

**式子**（每期把期內各日相加）

- 通過＝`passed − partial`；通過但有缺口＝`partial`；沒過＝`failed`；沒有驗證＝`sessions − passed − failed`。
- 最後一期是今天所在的那一期。用 `limit: 1` 讀，只取 `totals`。
- 時間軸一次最長 366 天：日、週、月各一個請求，季最多 2 個，年最多 8 個。
- 某期沒有工作：高度 0。作廢與暫停專案不算。某個請求失敗：那幾期標「讀不到」，不要畫成 0。

**選做補丁**：時間軸自己寫了一份驗證判斷，沒有用 `SESSION_VERIFICATION_SQL`。
合法資料下兩份答案相同；期間內只要有一筆讀不懂的 `verification_json`，整個時間軸會丟 `malformed JSON`。
補丁改用唯一的定義。代價：bench 的 `getTimeline`（month）84,516→90,469 步（+7%），（year）272,356→319,531 步（+17%）；bytes 各少約 3,400 與 4,000。

## 4. 常改的檔案

**要不要做**：要。四類、變更種類與檔名搜尋都在資料庫裡，但回應沒有，前端只拿到前 100 名，也無法自己搜。

**欄位**

| 欄位 | 意思 | 什麼時候沒有 |
|---|---|---|
| `q`（查詢） | 路徑的子字串，不分大小寫，`\` 當 `/`，`%` 與 `_` 照字面 | 選填；要同時帶 `from`，否則 400 |
| `passedCount` | 通過且沒有缺口 | 沒帶日期也沒帶 `q` 時 |
| `partialCount` | 通過但有缺口 | 同上 |
| `recentSessions[].partiallyVerified` | 那一筆通過但有缺口 | 不是這種時 |
| `recentSessions[].change` | `added`／`modified`／`deleted`／`renamed` | 資料夾列、沒有記錄、清單超過 65,536 位元組 |

**式子**：沒有驗證＝`sessionCount − passedCount − partialCount − failedCount`。
畫面的 A／M／D／R 是 `recentSessions[0]?.change`；沒有就不畫字母。
變更種類依序比對：同一個拼法、只差大小寫的拼法、被改名走的舊名（算 `renamed`）。

- 全期間沒有四類：全期間讀的是 `path_stats`，裡面沒有這兩個數；要有就得加欄位並重建，或每次讀完整歷史。建議畫面預設帶期間。
- 路徑用現有投影與 `pathKey` 正規化，搜尋在計數前過濾，不會比同期間不搜尋多讀。
- 作廢、暫停、改動超過 20 個檔案的工作：照現有規則不算。索引落後時沿用現有的 `completeness: "pending"`；
  這時每筆的狀態是當下的，全期間的次數仍是索引的，兩者可能暫時不同。
- 上限：同一路徑 2^21（約 209 萬）筆以內計數正確。

**改到一個既有測試**：`answer-snapshot.test.ts` 登記「每個欄位隨版本怎麼變」。
`getHotspotSessions` 的 `verificationStatus` 以前取自索引，現在取自工作紀錄，所以從「固定」改登記為「相鄰版本不同」；`partiallyVerified` 是新登記。
答案必須等於同一版本真值的檢查沒有動，而且不改登記也已通過。

## 5. 脈絡「還沒驗」

**要不要做**：要。缺口文字在 `verification_json` 裡，脈絡的回應沒有，前端得逐筆打開工作才拿得到。

**式子**：`owed` 多一種 `kind: "gap"`，`text` 是沒驗的那件事。只列最新一筆的缺口，因為較早的可能已由後來的人補驗。
同一筆內的順序是 `verification`、`gap`、`decision`、`outstanding`。

- `verification` 那一種的 `text` 仍是狀態值（`failed`、`not_run`、`in_progress`），由前端翻成文字。
- `verification` 為 `failed` 又有缺口時，兩種都列。
- 沒有缺口：不列。沒有提供驗證：不列（資料裡沒有寫出哪件事）。
- 作廢的不顯示，最新一筆是未作廢的最新一筆。專案暫停：沿用 404。
- `atLeast: true`（一次讀不完）時不列缺口：不知道哪一筆是最新的，數字保持下限。
- 成員列多 `partiallyVerified: true`；`layer`、展開與收起的規則不變。
- `owed` 的件數會含缺口，前端如果依種類顯示件數，要認得新的 `gap`。

## 部分驗證：還有哪些回應會顯示成「通過」

六值定義在回應裡的寫法沿用時間軸：`verificationStatus: "passed"` 加 `partiallyVerified: true`，讀的人取
`partiallyVerified ? "partial" : verificationStatus`。q4 的 `HotspotSession` 與 q5 的 `ThreadMember` 都由 `SESSION_VERIFICATION_SQL` 算出這兩個欄位，沒有多查詢。

不把 `verificationStatus` 直接改成會出現 `"partial"`：`HotspotList.vue:77` 與 `HotspotSessionsPanel.vue:77` 用它查
`verificationStatus[…]` 對照表，表裡沒有 `partial`，舊畫面會拿到 `undefined`；時間軸也已經是分開的兩欄。

以下由讀程式碼得知，沒有逐一實跑。

| 回應 | 現況 | 誰會看到 | 要做的 |
|---|---|---|---|
| `HotspotSession`（熱點列、單檔清單） | 只有原始狀態 | 關聯頁 | q4 已補欄位；前端兩處改讀 |
| `ThreadMember`（脈絡） | 只有原始狀態 | 脈絡 | q5 已補欄位；前端改讀 |
| 關聯圖的工作節點 `metadata.verification`（`graph-builder.ts:636`、`graph-path-search.ts:380`、`:449`） | 只有原始狀態 | 關聯圖（`useGraph.ts:238`、`:255`）與 MCP | 後端要補；整份 JSON 已經讀進來，不多查詢 |
| `TimelineSession` | 已有 `partiallyVerified` | 時間軸長條、清單、每日堆疊（`GraphTimelineBox.vue:371`、`:651`、`:709`，`timeline-layout.ts:126`） | 只改前端：現在四處都沒有讀它 |
| `MetadataBackfillItem` | 同一列已有完整 `verification`（含缺口） | 補資料清單（`MetadataBackfillSection.vue:188`） | 只改前端：改用 `sessionVerificationVisual(item)` |
| `SessionDigest`、`ReportSourcePreview`、`OutstandingCleanupSession` | 只有原始狀態 | 只有 Agent（MCP），網頁不讀 | 後端可由已讀進來的 JSON 補；會動到 MCP 的回應長度上限，另開一題 |
| `FileHistorySessionDigest` 與 `FileHistoryTotals.verification` | 取自路徑投影，投影沒有缺口 | 只有 Agent（MCP） | 每筆可從工作紀錄補；總計要多讀每筆的 `verification_json` 或在投影加欄位，另開一題 |

沒有問題的：工作清單、工作詳情、活動紀錄與複製的 Markdown（都用 `sessionVerificationVisual`）；報表總計（有 `passedWithGaps`）；
時間軸每日合計（有 `partial`）；匯入交接的預覽（解析器不產生缺口）。

## 量測

`read-paths.bench.mjs 5000 --work --check`。改前 115 個案例全過（exit 0）。套用 q4 與 q5 後 exit 1，下列是全部的變動；`executions` 與 `rows` 在每個案例都沒變。

| 案例 | executions | rows | bytes 前→後 | vmSteps 前→後 |
|---|---|---|---|---|
| getHotspots（files） | 26 | 236 | 19,241→19,377 | 3,206→4,954 |
| getHotspots（directories, month） | 25 | 214 | 24,045→23,983 | 104,635→114,140 |
| getHotspotSessions | 6 | 45 | 4,611→4,644 | 787→1,174 |
| listThreads | 508 | 458 | 59,142 不變 | 24,428→25,471 |
| getThread、listThreadOwed、listThreadSegment（各） | 65 | 94 | 11,679 不變 | 4,661→4,944 |
| getReport week | 27 | 663 | 113,364→113,394 | 162,357→164,865 |
| getReport（in-progress） | 30 | 355 | 59,404→59,434 | 87,094→88,510 |
| getReport month | 27 | 1,466 | 242,516→242,566 | 329,214→339,436 |
| getReport year | 27 | 5,108 | 347,549→347,599 | 1,494,448→1,580,290 |
| report Agent context budget | 41 | 3,222 | 385,278→385,328 | 805,338→848,545 |

`getHotspots（directories, month）` 的 `result` 雜湊也變了，因為多了兩個欄位。報表會變是因為它的風險區讀同一份熱點，答案沒有變。

熱點隨歷史筆數（vmSteps，每人每筆 5 個檔案）：

| 筆數 | 檔案（期間）前→後 | 資料夾（期間）前→後 |
|---|---|---|
| 200 | 62,723→64,235 | 101,202→102,825 |
| 1,000 | 216,599→223,951 | 444,002→450,425 |
| 4,000 | 789,599→817,951（+3.6%） | 1,729,502→1,753,925（+1.4%） |

前端組合的讀取（`measure/composed-reads.test.ts`）：

| 讀取 | 1,000 筆 | 5,000 筆 | 20,000 筆 |
|---|---|---|---|
| 候選 `limit: 1`，有寫入之後（導覽現在的讀取） | 113,215 | 565,215 | 2,260,215 |
| 候選 `limit: 50`，有寫入之後（共用後） | 113,730 | 565,730 | 2,260,730 |
| 候選 `limit: 50`，之後沒有寫入 | 657 | 657 | 657 |
| 待處理（不變） | 7,655 | 35,655 | 140,655 |
| 單筆工作詳情（第 2 題） | 291 | 291 | 291 |
| 時間軸一年、`limit: 1`（第 3 題） | 59,519 | 231,519 | 876,519 |
| 工作熱度一年（現在的趨勢） | 29,411 | 53,411 | 143,411 |

- 第 1 題：10 筆候選時共用後只多 515 步，與歷史筆數無關。候選讀取本身會掃過所有未整理的工作（`backlog`），這是現有成本，不是這次加的。
- 第 3 題：改用時間軸比現在的工作熱度貴，20,000 筆時約 6 倍。兩者都隨期間內的筆數變大。

## 測試結果

- 六份補丁各自單獨套在基準上，對應的測試都通過。
- 五份補丁一起套（不含選做）時跑過 storage 全套：462 個檔案、6,273 項，失敗 3 項。
  - 2 項是上面說的 `answer-snapshot.test.ts` 登記。
  - 1 項是新程式多寫了一個 `SELECT *`，已改成寫出欄位，白名單沒有動。
  - 修正後重跑這兩個檔案與熱點、脈絡、五題的測試，全部通過；沒有再跑一次全套。
- core、schema、shared、server、mcp 的全套測試通過（在 `SELECT *` 那個修正之前跑的）。
- 30 個改壞的版本全部變紅。第 1、2 題與第 3 題前三個改的是測試裡的前端模型，因為這三題沒有產品改動；實作前端時要把同樣的例子搬過去。
- 選做補丁的測試在基準上是紅的（`malformed JSON`）。

合併 q4 時還要處理：`work-baseline.json` 要重新登記；`equivalence` 與 `scale` 兩套比對也有熱點案例，這次沒有跑。

## 對其他讀者的影響

- REST 文件：q4 改兩列、q5 改一段，都在補丁裡。
- MCP：沒有熱點、脈絡、待處理的工具。MCP 的報表經風險區讀熱點，答案不變、成本如上。
- 匯出與備份：沒有新的表或欄位，不受影響。
- 桌面 App：沒有讀待處理數字；它的通知只有服務修復與舊版設定，不受影響。
- 已延後或隱藏的提醒：待處理的程式沒有動，`sourceRevision` 不變。

## 重跑

```sh
git apply docs/experiments/ui-data-gaps/q*.patch
npx vitest run --root . --config packages/storage/vitest.config.ts tests/storage/ui- tests/storage/hotspot tests/storage/thread tests/storage/timeline tests/storage/answer-snapshot
python3 docs/experiments/ui-data-gaps/measure/mutants.py   # 五題的補丁都要先套上；逐一改壞，每一個都要變紅
```

`measure/mutants.py` 的結果在 `measure/mutants.txt`，bench 的輸出在 `measure/bench-before.txt`、`measure/bench-after.txt` 與加上選做補丁的 `measure/bench-after-with-optional.txt`。
