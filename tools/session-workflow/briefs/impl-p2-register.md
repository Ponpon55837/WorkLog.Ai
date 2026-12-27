# 任務書：第二階段登記新數字，跑最後整輪（#659，雲端，同一個會話接續）

輪次：p2-dedup 登記 第 1 輪｜產品改動：無
不變式範圍：單點（登記檔與 CURRENT_PHASE；產品檔差異必須是空的）
共用狀態：無（只改登記檔、測試期望與階段常數）
先前 WI：S/wi-q/q-p2reg-ctx.out、S/wi-q/q-p2reg-rec.out、S/wi-q/q-p2reg-kn.out
前例研究：S/redesign/research-p2-prior.md；顧問：S/redesign/advice-p2-register.md
Agent 看得到的回應：不變
分支：claude/p2-dedup 接著做。S/ 開頭的檔案你讀不到，需要的都在本檔。

## 白話
使用者已經核准了哪些登記數字可以換成新的。把核准的寫進登記檔，沒核准的不動，然後把階段推進到 3，跑完全部檢查。

## 核准範圍（只有這些；多一筆都不行）
使用者 12-27 核准：「7 件都照表更新」。核准的就是下面這份明細的數字，加上 12-26 已核准的「`finalizeSession (call)` 相關待辦 4 筆改掛第三階段」。
- 「現在」「大型」「中型」等欄箭頭右邊的值是核准值。明細由 a1b02bf39 到 3ab8c6e63 的產品量得，產品相同。
- 重跑的實測和核准值不同：停下回報，不寫。
- 標「到期 3」的更新登記值，階段照舊是 3；兩個新對照案例登記到第三階段。
- 還沒跑完的計時照跑；若有任何讀取比改前慢超過 10% 且超過 1 毫秒，單獨重量一次再列出來，由統籌先告訴使用者。


### 1. 讀取成本改用式子檢查
共 20 句，步數 = 每一種東西的數量 × 固定幾步 + 固定。

| 讀取 | 句子 | 式子 |
|---|---|---|
| graph (first page) | links | 6·sessions + 15·links + 8·droppedLinks + 39 |
| graph (first page) | evidence | 6·sessions + 4·evidence + 23 |
| graph (first page) | sessions | 3·sessions + 19 |
| graph (first page) | knowledge | 3·knowledge + 18 |
| graph (path search) | Sessions of the file | 40·sessions + 2·mergedSessions + 6·otherSpellings + 45 |
| fileHistory (hot file) | totals of the file | 78·sessions + 1·undecidedSessions + 3·pendingItems + -1·capitalSessions + 17·statuses + 43 |
| fileHistory (hot file) | spellings of the file | 25·sessions + -1·capitalSessions + 21·spellings + 39 |
| fileHistory (hot file) | rules that may apply | 35·applicableRules + 35·sameNameRules + 12·pathParts + 82 |
| hotspots (date range) | changes of the range | 38·changes + 12·leftOutChanges + 1·unpassedChanges + 10·sessions + 23·files + 9·listedFiles + 4·rankChanges + 18·projects + 38 |
| hotspots (date range) | newest Sessions of a listed file | 32·listedFiles + 22·previews + 2·shortFiles + 0 |
| hotspots (date range) | titles of the shown Sessions | 14·previewedSessions + 11 |
| sessions.list (query) | matches | 10·matches + 7·voidedMatches + 14 |
| sessions.list (query) | the first page | 22·weekMatches + 7·weekVoided + 22·pageMatches + 4·pageChanges + 59 |
| relatedWork | Sessions that share a file | 48·sharedFiles + 20·sessions + 41·files + 62 |
| recall | ranked texts | 50·sessionTexts + 52·knowledgeTexts + 26 |
| recall | matches of a word | 3·listedMatches + 9·listedWords + 0 |
| recall | number of matches of a word | 2·wordMatches + 12·words + 0 |
| recall | feedback of the ranked Knowledge | 8·knowledge + 25·feedback + 1·contradictions + 5·withdrawnFeedback + 16·knowledgeWithFeedback + 30 |
| recall (same text) | copies of the texts found | 18·copies + 5·texts + 16 |
| recall (largest documents) | the matched column | 16·shownDocuments + 0 |

### 2. 規模登記（S 沒有不符）

| 讀取 | 檢查 | 中型 | 大型 | 到期 | 怎麼處理 |
|---|---|---|---|---|---|
| sessions.list (query) | growth／executions | 3 → 8 | 3 → 8 | 2 | 由式子接手，舊登記退場 |
| sessions.list (query) | growth／vmSteps | 6477052 → 35180 | 32368453 → 168138 | 2 | 由式子接手，舊登記退場 |
| sessions.list (query) | rows／rows | 通過（S 53／M 61），要退役 | 16397 → 76 | 2 | 由式子接手，舊登記退場 |
| graph (first page) | growth／executions | 29 → 31 | 29 → 31 | 2 | 由式子接手，舊登記退場 |
| graph (first page) | growth／vmSteps | 601035 → 72393 | 2574827 → 355689 | 2 | 由式子接手，舊登記退場 |
| graph (first page) | aggregated／aggregatedRows | 24251 → 6106 | 50523 → 30522 | 3 | 更新登記值 |
| graph (path search) | growth／(退役) | 通過（statements 18/18、vmSteps S 8496／M 8989） | 通過（L 9793） | 2 | 退場 |
| graph (path search) | aggregated／(退役) | 通過（S 984／M 1009） | 通過（L 1021） | 3 | 退場 |
| graph (path search) | rows／rows | — | 27 → 32 | 2 | 由式子接手，舊登記退場 |
| fileHistory (hot file) | growth／executions | 11 → 12 | 12 → 13 | 2 | 由式子接手，舊登記退場 |
| fileHistory (hot file) | growth／vmSteps | 147912 → 130881 | 647649 → 665261 | 2 | 由式子接手，舊登記退場 |
| fileHistory (hot file) | rows／rows | 1020 → 110 | 2022 → 504 | 2 | 由式子接手，舊登記退場 |
| fileHistory (cold file) | growth／(退役) | 通過（statements 11/11、vmSteps 712/713） | 通過（同左） | 2 | 退場 |
| fileHistory (cold file) | rows／(退役) | 通過（9/9） | 通過（9/9） | 2 | 退場 |
| hotspots (all time) | growth／(退役) | 通過（statements 25/25、vmSteps S 6604／M 7002） | 通過（L 8272） | 2 | 退場 |
| hotspots (all time) | rows／(退役) | 通過（S 221／M 223） | 通過（L 228） | 3 | 退場 |
| hotspots (date range) | growth／vmSteps | 486113 → 497409 | 2307646 → 2358764 | 2 | 由式子接手，舊登記退場 |
| hotspots (date range) | rows／rows | 7782 → 7771 | 32902 → 32860 | 2 | 由式子接手，舊登記退場 |
| attention | growth／executions | 235 → 233 | 257 → 255 | 3 | 更新登記值 |
| attention | rows／rows | 12688 → 12686 | 20936 → 20934 | 3 | 更新登記值 |
| getContext (task) | growth／executions | 215 → 216 | 535 → 536 | 3 | 更新登記值 |
| getContext (task) | growth／vmSteps | 3943709 → 4133627 | 89027570 → 89508577 | 3 | 更新登記值 |
| getContext (task) | rows／rows | 24267 → 24187 | 111380 → 113818 | 3 | 更新登記值 |
| recall | growth／executions | 31 → 32 | 31 → 32 | 2 | 由式子接手，舊登記退場 |
| recall | growth／vmSteps | 394160 → 497052 | 1915906 → 2428384 | 2 | 由式子接手，舊登記退場 |
| recall | rows／rows | 24083 → 24067 | 118915 → 118867 | 2 | 由式子接手，舊登記退場 |
| relatedWork | growth／executions | 7 → 8 | 9 → 8 | 2 | 由式子接手，舊登記退場 |
| relatedWork | growth／vmSteps | 117741 → 115020 | 195777 → 246110 | 2 | 由式子接手，舊登記退場 |
| relatedWork | rows／rows | 2558 → 1554 | 4288 → 3483 | 2 | 由式子接手，舊登記退場 |
| report (year) | growth／vmSteps | 7944631 → 8052171 | 36439222 → 36975472 | 3 | 更新登記值 |
| report (year) | rows／rows | 67337 → 67321 | 196432 → 196387 | 3 | 更新登記值 |
| finalizeSession (call): Knowledge to review | growth／vmSteps | 58020 → 29529 | 115489 → 144523 | 3 | 更新登記值 |
| finalizeSession (call): Knowledge to review | rows／rows | 1005 → 490 | 2001 → 2451 | 3 | 更新登記值 |
| …: Sessions since confirmation | growth／vmSteps | — | 1300555 → 1386817 | 3 | 更新登記值 |
| …: Sessions since confirmation | rows／rows | — | 18377 → 19391 | 3 | 更新登記值 |
| recall (same text)【新項目】 | aggregated／aggregatedRows（S 93663） | 無 → 232037 | 無 → 969904 | - | 新登記，第三階段處理 |
| recall (largest documents)【新項目】 | aggregated／aggregatedRows（S 97263） | 無 → 235637 | 無 → 973504 | - | 新登記，第三階段處理 |

### 3. 平常操作的工作量（本次影響的 77 列，漲跌拆成兩段）

| 操作 | 量什麼 | 原登記 | 前一版 | 現在 | 前一版就有的變動 | 這次省空間的變動 |
|---|---|---|---|---|---|---|
| report Agent context budget | vmSteps | 805,338 | 805,346 | 818,412 | +0.0% | +1.6% |
| report Agent context budget | lockVmSteps | 805,338 | 805,346 | 818,412 | +0.0% | +1.6% |
| report Agent context budget | bytes | 385,278 | 385,278 | 384,823 | 0% | -0.1% |
| getReport week | bytes | 113,364 | 113,364 | 113,091 | 0% | -0.2% |
| getReport (in-progress verification) | bytes | 59,404 | 59,404 | 59,131 | 0% | -0.5% |
| getReport month | bytes | 242,516 | 242,516 | 242,061 | 0% | -0.2% |
| getReport year | vmSteps | 1,494,448 | 1,494,461 | 1,520,246 | +0.0% | +1.7% |
| getReport year | bytes | 347,549 | 347,549 | 347,094 | 0% | -0.1% |
| first read after 5,000 dirty documents | executions | 75,380 | 120,561 | 115,551 | +59.9% | -4.2% |
| first read after 5,000 dirty documents | rows | 96,100 | 161,820 | 116,100 | +68.4% | -28.3% |
| first read after 5,000 dirty documents | bytes | 13,454,895 | 16,015,832 | 7,983,588 | +19.0% | -50.2% |
| first read after 5,000 dirty documents | vmSteps | 2,446,110 | 4,256,868 | 3,307,970 | +74.0% | -22.3% |
| first read after 5,000 dirty documents | changes | 35,975 | 108,381 | 91,451 | +201.3% | -15.6% |
| first read after 5,000 dirty documents | lockExecutions | 75,231 | 120,341 | 115,331 | +60.0% | -4.2% |
| first read after 5,000 dirty documents | lockVmSteps | 2,439,188 | 4,254,093 | 3,305,180 | +74.4% | -22.3% |
| getContext (related pending items) | rows | 27,960 | 27,940 | 27,964 | -0.1% | +0.1% |
| getContext (related pending items) | bytes | 1,993,572 | 1,988,392 | 1,779,551 | -0.3% | -10.5% |
| getContext (related pending items) | vmSteps | 1,184,281 | 1,184,020 | 1,244,329 | -0.0% | +5.1% |
| getContext (paths, appliesTo-matched Knowledge) | bytes | 2,205,436 | 2,205,567 | 1,966,967 | +0.0% | -10.8% |
| getContext (paths, appliesTo-matched Knowledge) | vmSteps | 1,186,336 | 1,186,961 | 1,263,258 | +0.1% | +6.4% |
| getContext (task only, no inference) | executions | 134 | 131 | 132 | -2.2% | +0.8% |
| getContext (task only, no inference) | rows | 24,827 | 24,824 | 24,844 | -0.0% | +0.1% |
| getContext (task only, no inference) | bytes | 1,970,527 | 1,970,380 | 1,721,870 | -0.0% | -12.6% |
| getContext (task only, no inference) | vmSteps | 1,168,100 | 1,168,156 | 1,232,803 | +0.0% | +5.5% |
| getContext (task only, inferred-path Knowledge) | rows | 24,888 | 24,887 | 24,907 | -0.0% | +0.1% |
| getContext (task only, inferred-path Knowledge) | bytes | 1,981,267 | 1,981,184 | 1,732,674 | -0.0% | -12.5% |
| getContext (task only, inferred-path Knowledge) | vmSteps | 1,169,455 | 1,170,213 | 1,235,376 | +0.1% | +5.6% |
| weighted appliesTo scan (2,000 Knowledge x 10 globs, 100 files) | vmSteps | 32,273 | 158,748 | 160,399 | +391.9% | +1.0% |
| finalizeSession (changed files, Knowledge review) | executions | 34 | 138 | 141 | +305.9% | +2.2% |
| finalizeSession (changed files, Knowledge review) | rows | 5,815 | 5,890 | 5,880 | +1.3% | -0.2% |
| finalizeSession (changed files, Knowledge review) | bytes | 609,673 | 612,100 | 611,691 | +0.4% | -0.1% |
| finalizeSession (changed files, Knowledge review) | vmSteps | 249,049 | 254,159 | 254,679 | +2.1% | +0.2% |
| finalizeSession (changed files, Knowledge review) | changes | 10 | 72 | 54 | +620.0% | -25.0% |
| finalizeSession (changed files, Knowledge review) | lockExecutions | 12 | 109 | 112 | +808.3% | +2.8% |
| finalizeSession (changed files, Knowledge review) | lockVmSteps | 1,740 | 6,376 | 6,763 | +266.4% | +6.1% |
| search | executions | 68 | 68 | 69 | 0% | +1.5% |
| search | bytes | 114,644 | 114,400 | 115,389 | -0.2% | +0.9% |
| search | vmSteps | 34,121 | 34,198 | 42,260 | +0.2% | +23.6% |
| recall (month range) | executions | 26 | 26 | 27 | 0% | +3.8% |
| recall (month range) | bytes | 120,568 | 120,324 | 120,489 | -0.2% | +0.1% |
| recall (month range) | vmSteps | 83,137 | 83,238 | 91,452 | +0.1% | +9.9% |
| recall (synonym expansion) | executions | 11 | 11 | 12 | 0% | +9.1% |
| recall (synonym expansion) | bytes | 630 | 386 | 553 | -38.7% | +43.3% |
| recall (synonym expansion) | vmSteps | 255 | 277 | 342 | +8.6% | +23.5% |
| recall (20 Knowledge hits with staleness) | executions | 82 | 82 | 83 | 0% | +1.2% |
| recall (20 Knowledge hits with staleness) | rows | 11,316 | 11,316 | 11,346 | 0% | +0.3% |
| recall (20 Knowledge hits with staleness) | bytes | 834,765 | 834,658 | 705,091 | -0.0% | -15.5% |
| recall (20 Knowledge hits with staleness) | vmSteps | 205,240 | 205,300 | 240,157 | +0.0% | +17.0% |
| recall (paths, appliesTo) | executions | 33 | 36 | 37 | +9.1% | +2.8% |
| recall (paths, appliesTo) | bytes | 685,437 | 685,120 | 685,748 | -0.0% | +0.1% |
| recall (paths, appliesTo) | vmSteps | 107,286 | 107,976 | 124,618 | +0.6% | +15.4% |
| recall evaluator (snapshot + MCP recall/context) | executions | 316 | 321 | 323 | +1.6% | +0.6% |
| recall evaluator (snapshot + MCP recall/context) | bytes | 2,371,852 | 2,371,768 | 2,212,084 | -0.0% | -6.7% |
| recall evaluator (snapshot + MCP recall/context) | vmSteps | 3,818,811 | 3,873,292 | 3,295,917 | +1.4% | -14.9% |
| searchKnowledgeForAgent (relaxed fallback) | bytes | 636,368 | 636,051 | 634,357 | -0.0% | -0.3% |
| searchKnowledgeForAgent (relaxed fallback) | vmSteps | 300,669 | 301,165 | 317,125 | +0.2% | +5.3% |
| getGraph | vmSteps | 196,031 | 20,500 | 19,827 | -89.5% | -3.3% |
| getGraph (default first page) | vmSteps | 196,031 | 20,500 | 19,827 | -89.5% | -3.3% |
| getGraph (with derived) | vmSteps | 196,031 | 20,500 | 19,827 | -89.5% | -3.3% |
| getGraphPath (500 nodes) | executions | 12 | 15 | 18 | +25.0% | +20.0% |
| getGraphPath (500 nodes) | rows | 64 | 67 | 69 | +4.7% | +3.0% |
| getGraphPath (500 nodes) | bytes | 3,404 | 6,486 | 7,398 | +90.5% | +14.1% |
| getGraphPath (500 nodes) | vmSteps | 60,971 | 9,593 | 12,268 | -84.3% | +27.9% |
| getHotspots (files) | vmSteps | 3,206 | 5,445 | 6,934 | +69.8% | +27.3% |
| getHotspots (files) | bytes | 19,241 | 19,006 | 17,124 | -1.2% | -9.9% |
| getHotspots (directories, month) | vmSteps | 104,635 | 104,648 | 117,351 | +0.0% | +12.1% |
| getHotspots (directories, month) | bytes | 24,045 | 24,045 | 22,148 | 0% | -7.9% |
| getHotspotSessions (busiest file, second page) | vmSteps | 787 | 792 | 1,042 | +0.6% | +31.6% |
| getHotspotSessions (busiest file, second page) | bytes | 4,611 | 4,611 | 4,036 | 0% | -12.5% |
| getFileHistory (3 paths) | bytes | 8,851 | 8,655 | 8,889 | -2.2% | +2.7% |
| getFileHistory (3 paths) | vmSteps | 31,327 | 31,443 | 35,910 | +0.4% | +14.2% |
| appliesTo stored entries (2 MB entry, distinct 1,000-char entries) | appliesToUnits | 19,999,068 | 163,993,579 | 35,998,411 | +720.0% | -78.0% |
| getRelatedWork (file overlap) | bytes | 32,114 | 9,524 | 4,988 | -70.3% | -47.6% |
| getRelatedWork (file overlap) | vmSteps | 15,990 | 10,229 | 13,518 | -36.0% | +32.2% |
| listSessionsPage (query) | rows | 737 | 46 | 54 | -93.8% | +17.4% |
| listSessionsPage (query) | vmSteps | 878,783 | 11,183 | 9,125 | -98.7% | -18.4% |
| listSessionsPage (query, no match) | vmSteps | 997,882 | 204 | 203 | -100.0% | -0.5% |

### 4. 其餘明細（新案例、退場的 30 列、過期的 74 列、答案比對）

新案例，要新增

鍵為 `finalizeSession (changed files, no Knowledge waiting)`。登記檔和基準都沒有，由 fix2 第 1 項新增。

| 欄位 | 登記值 | 實測 |
|---|---|---|
| executions | 無 | 36 |
| rows | 無 | 3,317 |
| bytes | 無 | 345,483 |
| vmSteps | 無 | 172,235 |
| changes | 無 | 9 |
| appliesToUnits | 無 | 72,036 |
| ftsSegments | 無 | 14 |
| lockTransactions | 無 | 1 |
| lockExecutions | 無 | 11 |
| lockVmSteps | 無 | 1,708 |

#### 1c. 測試資料指紋

| 鍵 | 欄位 | 登記值 | 實測 | 基準 | 原因 |
|---|---|---|---|---|---|
| (fixture) | hash | `95eb9fba0010f3fa638e1f3c811864ad` | `b355c3ebbad5608a5eb0c06f20790630` | `c1415d7f96437d3632d3211969624695` | 基準已漂移；衍生表改變後再變一次 |

#### 1d. 登記有、實測沒有的 30 列，要退場

下列 10 個鍵的登記值都是 `lockTransactions` 2、`lockExecutions` 5、`lockVmSteps` 85。實測都不取寫入鎖，基準也一樣。

- getContext (large report source request)
- getAttention (mixed sources)
- getContext
- getContext with knowledge backlog (cold token)
- getContext with knowledge backlog (warm token)
- getContext (project with pages)
- getContext (related pending items)
- getContext (paths, appliesTo-matched Knowledge)
- getContext (task only, no inference)
- getContext (task only, inferred-path Knowledge)

#### 1e. 只是登記值過期的 74 列（原因全部是「舊」）

同一個鍵的欄位併成一列。

| 鍵 | 欄位 登記值→實測 |
|---|---|
| getRelatedWork (file overlap) | executions 5→8；rows 347→186 |
| listSessionsPage (query) | executions 3→8；bytes 37,571→13,271 |
| listSessionsPage (query, no match) | executions 1→7；rows 0→4；bytes 0→80 |
| first read after 5,000 dirty documents | lockTransactions 40→60 |
| requestKnowledgeCandidates selection | lockExecutions 6→7 |
| weighted appliesTo scan (2,000 Knowledge x 10 globs, 100 files) | executions 6→8；rows 2,018→2,020；bytes 577,359→577,423 |
| finalizeSession (changed files, Knowledge review) | lockTransactions 1→2；appliesToUnits 3,921,688→3,920,485 |
| finalizeSession (related pending reminder) | changes 10→9 |
| finalizeSession (knowledge page reminder) | changes 10→9 |
| MCP guarded finalize (schema check) | changes 10→9 |
| search | rows 803→802 |
| recall (month range) | rows 8,965→8,964 |
| recall (paths, appliesTo) | rows 5,172→5,173；appliesToUnits 6,418,798→6,417,096 |
| recall evaluator (snapshot + MCP recall/context) | rows 32,835→32,853；appliesToUnits 12,951,561→12,950,035；lockTransactions 4→2；lockExecutions 45→41 |
| searchKnowledgeForAgent (relaxed fallback) | executions 34→37；rows 38,215→38,216；appliesToUnits 6,347,821→6,346,271 |
| getGraph | executions 48→50；rows 109→111；bytes 13,084→13,148 |
| getGraph (default first page) | executions 48→50；rows 109→111；bytes 13,084→13,148 |
| getGraph (with derived) | executions 48→50；rows 109→111；bytes 13,084→13,148 |
| getGraph (10-Knowledge project beside 30,000 Knowledge, first page) | executions 21→23；bytes 2,617→2,657 |
| getGraph (200 tracked projects, 600 Knowledge citing no Session, first page) | executions 616→618；bytes 108,443→108,483 |
| compareBackup (5,000 Sessions) | rows 10,180→10,186；bytes 504,150→504,198 |
| getFileHistory (3 paths) | executions 20→21；rows 77→76；appliesToUnits 35,144→33,290 |
| agentReview (500 pending decisions: snapshot, first context page) | lockExecutions 523→524 |
| agentReview (200 possibly stale Knowledge: snapshot, first context page) | lockExecutions 228→229 |
| knowledgeToReview (200 candidates, 5,000 later Sessions) | executions 2→5；rows 203→204；bytes 28,842→28,645；appliesToUnits 167,355→165,817 |
| getHotspots (files) | executions 26→25；rows 236→216 |
| getAttention (mixed sources) | executions 32→29；rows 5,599→5,596；bytes 544,703→544,663 |
| getContext | executions 54→51；rows 6,025→6,022；bytes 593,814→593,774 |
| getContext (large report source request) | executions 58→55；rows 7,595→7,592；bytes 933,036→932,996 |
| getContext with knowledge backlog (cold token) | executions 58→55；rows 7,596→7,593；bytes 933,108→933,068 |
| getContext with knowledge backlog (warm token) | executions 58→55；rows 7,596→7,593；bytes 933,108→933,068 |
| getContext (project with pages) | executions 58→55；rows 7,595→7,592；bytes 933,036→932,996 |
| getContext (related pending items) | appliesToUnits 6,567,860→6,539,399 |
| getContext (paths, appliesTo-matched Knowledge) | rows 16,054→16,053 |

### 5. 新舊答案比對

#### 6a. 次數（`expected-differences.json`）

基準用同一個比對程式量，12 列都和本次相同。

| 級／鍵 | 欄位 | 登記值 | 實測 | 原因 |
|---|---|---|---|---|
| W／knowledge.appliesTo (file history) | old_dropped | 0 | 1 | 找到舊版漏掉的那一筆 |
| W／knowledge.appliesTo (file history) | marker_added | 1 | 0 | 同上 |
| W／knowledge.appliesTo (file history) | both_missed | 1 | 0 | 同上 |
| W／knowledge.appliesTo (recall) | old_dropped | 0 | 1 | 同上 |
| W／knowledge.appliesTo (recall) | fact_corrected | 0 | 1 | 同上 |
| W／knowledge.appliesTo (recall) | marker_added | 1 | 0 | 同上 |
| W／knowledge.appliesTo (recall) | both_missed | 1 | 0 | 同上 |
| W／knowledge.appliesTo (getContext) | old_dropped | 0 | 1 | 同上 |
| W／knowledge.appliesTo (getContext) | fact_corrected | 0 | 1 | 同上 |
| W／knowledge.appliesTo (getContext) | marker_added | 1 | 0 | 同上 |
| W／knowledge.appliesTo (getContext) | both_missed | 1 | 0 | 同上 |
| S／getContext (paths) | budget_moved | 0 | 1 | 專案路徑固定為 128 字元後少列一筆，省略數多一，已驗證 |

#### 6b. 內容摘要（`body-differences.json`）

「無」表示要新增一條。只有 6 列 `rv` 是本次造成的，其餘 20 列基準的摘要與本次相同。

| 級／鍵 | 路徑 | 登記摘要 | 實測摘要 | 原因 |
|---|---|---|---|---|
| W／knowledge.appliesTo (file history) | `[].completeness` | `f09302f9ec373aa33597a0d44a06c53ddbe70222ecd11cbdc498e0bbd54bb401` | `716193832abe04d9558f66530974a361cfdd8cb639d91ea625c3453976d5a345` | 找到舊版漏掉的那一筆 |
| W／knowledge.appliesTo (file history) | `[].knowledge[]` | 無 | `367aa90a46fbba57da50ac92cb135163b6ea7843385c121d53b8e218c22e8af3` | 同上 |
| W／knowledge.appliesTo (recall) | `[].completeness` | `f09302f9ec373aa33597a0d44a06c53ddbe70222ecd11cbdc498e0bbd54bb401` | `716193832abe04d9558f66530974a361cfdd8cb639d91ea625c3453976d5a345` | 同上 |
| W／knowledge.appliesTo (recall) | `[].confidence` | 無 | `06f125c3852a70cb0a2b977e5e1a73ea9289fb9490226ef4f9a5040e370006c9` | 同上 |
| W／knowledge.appliesTo (recall) | `[].hits[]` | 無 | `b232cb67eff9077ca8fb4619f013d7d848b05136f17792d66085cedd72ccf80d` | 同上 |
| W／knowledge.appliesTo (recall) | `[].knowledgeConfidence` | 無 | `ff1a51955995272fb5825f27693d09f961c9df5bebef39200140782ff676c5af` | 同上 |
| W／knowledge.appliesTo (getContext) | `[].completeness` | `f09302f9ec373aa33597a0d44a06c53ddbe70222ecd11cbdc498e0bbd54bb401` | `716193832abe04d9558f66530974a361cfdd8cb639d91ea625c3453976d5a345` | 同上 |
| W／knowledge.appliesTo (getContext) | `[].relevant.confidence` | 無 | `9a697109643d08884415f9ad5410660583be4da2592b73d435bb712e0bbcff23` | 同上 |
| W／knowledge.appliesTo (getContext) | `[].relevant.knowledgeConfidence` | 無 | `73fc335594de2739b63241cc77b73c7ddccfb54bf32b0acaff6ea25b0b3d0083` | 同上 |
| W／knowledge.appliesTo (getContext) | `[].relevant.knowledge[]` | 無 | `86e5eff9faee59e4728f3548e7d7b0e1539091d1ec62275b82af8aa3292071fc` | 同上 |
| W、S、M／relatedWork（3 列） | `[].coverage.postingLimit` | 無 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` | 回應不再有這個欄位 |
| W／getKnowledgePageContext、同名 (review only)（2 列） | `[].reviewToken.payload.rv` | `1a824f79740e397a6e4e0d7411644c22ade959c096bd611d2454f585f6352bfa` | `1a5058df65b7fcd74f3673e79e603193c60d3aaab3668d7f325daa9d5a77355f` | **本次**：遷移 77 給每個專案編號，修訂號多跳 |
| S／同上兩鍵（2 列） | `[].reviewToken.payload.rv` | `ac89bdc087427f299805288106c7810ace82f7a0ba6a8ba153c18594a6df4542` | `644152986ea81073cf6dbea9c5c7fd684d40d5af516d9c8b357548c6c6ccdefa` | **本次**：同上 |
| M／同上兩鍵（2 列） | `[].reviewToken.payload.rv` | `f097c311b9fda1e51d9b4947baf8c61c593660d42eb0b19b245836e3ec396b45` | `9478a6d3ee541c70807159137d5e5d1a33358150f0d80151f32d77400ef2906e` | **本次**：同上 |
| S／getContext (paths) | `[].omitted[]` | `a1227c13b73c2edae39c8e9db046c7c81a629df71dc6f8b5c7b75c26676908d4` | `57dcf188a9a3fc06befb69c6dec47e543b8c1268ce641b1723b2bc9a9d9c424e` | 路徑固定為 128 字元，預算收掉的項目不同 |
| S／getContext (paths) | `[].relevant.sessions[]` | 無 | `6a3b202de519f651e2a3a10e6518e031855a301ad679e7329052425a1015a6f5` | 同上 |
| S／getContext (paths) | `[].relevant.sessions[].matchedPaths[]` | `79eaff5192e0c9a15887cd666bbe36664c14b5d86b64a269c5770b0e9f8662ce` | 不再有差異 | 登記要刪除 |
| S／getContext (task) | `[].omitted[]` | `2b49c7c7113b7066c41fd2a8ddd114626f8d52c444ffcd52248f4b4630c26e10` | `b102c3cd800c4d163196829a0a20fece6ea1f08cd45d0a5dee3da8965bf4b203` | 路徑固定為 128 字元 |
| S／getContext (task, a week after the last candidate request) | `[].omitted[]` | `8df8089ea7657597529c05ca65314a4690a40e6623a9740f00e5248fa9123443` | `bc912edee17de091d1d4c2e7fe8f3be5f5735c6b0b734458e39e0943ed40744c` | 同上 |
| S／getContext (task, a week after the last candidate request) | `[].pendingOutstandingItemsOmitted` | `96e7f8228c6086f81a921fc21cec2d32100c201af9a57d04188993425bf4bfeb` | `2fc7a832f8bad160d160a78309055554a966b78833d785cd28200f8ad229042f` | 同上 |
| S／getContext (task, a week after the last candidate request) | `[].pendingOutstandingItems[]` | `89e8c52e66d7e1f5cde29a244b3e96afe43606fd48fa28d0fb5b7546273f4cff` | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` | 同上；欄位還在，但這份測試資料下列出 0 筆 |

### 6. 新登記：衍生資料的大小與欄位

新增一個檢查：衍生資料多一張表、多一個欄位、或變大超過容許範圍，就會失敗，以免又重複存。

| 表或索引 | S | M | L |
|---|---|---|---|
| graph_file_totals | 4,096 | 4,096 | 4,096 |
| idx_knowledge_applies_key | 110,592 | 417,792 | 2,199,552 |
| idx_path_stats_rank | 3,805,184 | 10,059,776 | 19,705,856 |
| idx_record_changes_reclaim | 4,096 | 4,096 | 4,096 |
| idx_record_changes_revision | 421,888 | 1,646,592 | 8,265,728 |
| idx_search_raw_chunks_hash | 4,096 | 4,096 | 4,096 |
| idx_session_paths_key | 2,793,472 | 11,694,080 | 59,953,152 |
| idx_session_paths_spelling | 4,096 | 4,096 | 4,096 |
| knowledge_applies | 110,592 | 434,176 | 2,220,032 |
| path_stats | 3,043,328 | 7,958,528 | 15,572,992 |
| projection_skips | 4,096 | 4,096 | 4,096 |
| projection_state | 4,096 | 4,096 | 4,096 |
| projection_walks | 4,096 | 4,096 | 4,096 |
| record_changes | 532,480 | 2,007,040 | 9,818,112 |
| search_documents | 1,945,600 | 7,733,248 | 38,621,184 |
| search_fts_config | 4,096 | 4,096 | 4,096 |
| search_fts_data | 1,929,216 | 7,684,096 | 38,461,440 |
| search_fts_docsize | 610,304 | 2,568,192 | 13,377,536 |
| search_fts_idx | 4,096 | 16,384 | 20,480 |
| search_path_refs | 2,125,824 | 8,781,824 | 44,179,456 |
| search_paths | 2,961,408 | 7,696,384 | 14,995,456 |
| search_raw_chunks | 4,096 | 4,096 | 4,096 |
| session_path_sets | 139,264 | 569,344 | 2,932,736 |
| session_paths | 6,471,680 | 26,849,280 | 138,706,944 |
| session_text_fts_config | 4,096 | 4,096 | 4,096 |
| session_text_fts_data | 10,260,480 | 38,952,960 | 187,809,792 |
| session_text_fts_docsize | 98,304 | 389,120 | 1,982,464 |
| session_text_fts_idx | 24,576 | 40,960 | 69,632 |
| session_texts | 167,936 | 647,168 | 3,264,512 |
| sqlite_autoindex_search_documents_1 | 167,936 | 667,648 | 3,346,432 |
| **合計（位元組）** | **37,765,120** | **136,855,552** | **605,544,448** |

其他清單：`scale-cases.json` 新增兩個對照案例（recall (same text)、recall (largest documents)）；`not-read-window-constants.json` 刪除兩個已不存在的常數。

### 7. 大型資料 5 組的原因

| 讀取 | 原因 | 哪時候變的 |
|---|---|---|
| getContext (task) 列 111,380 → 113,818 | 適用路徑的 Knowledge 不再只看最新 2,000 則，多讀 2,416 列；摘錄改成回讀原文 21 列 | 前一版 +2,417，這次 +21 |
| Sessions since confirmation 18,377 → 19,391 | 同一個改動，候選含更舊的 Knowledge，2,001 → 2,451 則 | 前一版 |
| relatedWork 步數 185,252 → 246,110 | 改走共用索引，列數相同 | 這次 |
| fileHistory (hot file) 步數 596,608 → 665,261 | 改走共用索引，列數相同 | 這次 |
| graph (path search) 列 30 → 32 | 專案編號多查 2 次 | 這次 |

做法：同一份 L 級合成資料，在改動前後的提交各量一次，逐句比對。前兩項在 c442a0c19（前一版）與原登記值完全相同，在 01b694371 就變成現在的值。「最早確認時間前移」是讀程式得到的推論，沒有另外量。


## 怎麼寫
1. 只用登記檔自己的工具寫（`scale-compare.mjs --record-ceilings`、`test:work` 的更新參數），每一筆是帶理由與 #659 的新事件，不手改舊事件。理由照實寫「前一版就有的變動」或「這次的變動」，兩段都有就兩段都寫。
2. 由公式接手的 17 列與退場的 6 列用墓碑事件；`finalizeSession (call)` 的相關待辦 4 筆改掛第三階段（使用者 12-26 核准）。
3. 寫完把每一個實測值和核准表逐一比對：核准值 = 寫入值 = 重跑的實測值，三個都相等才算完。不相等就停下來回報，不要改核准值。
4. 最後一個提交才把 `CURRENT_PHASE` 改成 3，並更新 `docs/testing.md` 裡「目前是 1」那句。改完 `phaseEnded` 若指出還有第 1、2 階段到期的項目，列出來，不要自己改掛。

## 驗收：最後整輪（同一個 SHA）
| 項目 | 條件 |
|---|---|
| storage、server、mcp、desktop-core、web、schema、scripts 全套 | Node 24.24.0 與 26.15.1 各一次 |
| `pnpm check` 裡的每一步、build、typecheck、lint、整潔關卡、未使用匯出 | 全過 |
| `test:coverage`（storage 與其餘，Node 24.24.0、非管理者） | 門檻通過 |
| `test:work`（冷啟動）、scale S／M／L 的規則 | 全過；L 只做一次 |
| 新舊答案比對 | 不允許的差異 0 |
| 壓力測試、升級測試 | 全過 |
大的套件分開背景跑，先跑會擋其他的；同一檢查同一 SHA 最多重跑一次，紅了先查原因。

## 四問（寫進報告）
根因、同類（附 grep 指令）、能否改成公式、有沒有為了過關動測試。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。Node 26.15.1 從 nodejs.org 下載（核對 SHASUMS256.txt）。淺層複製先 `git fetch --unshallow`。先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。長指令放背景。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只推自己的分支，一般推送，不改寫已推的提交。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。S/ 開頭的檔案你讀不到，需要的都在本檔。
- 提交說明英文一句話開頭，結尾兩行固定為 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交裡不寫模型名稱（執行環境若自動加了，提交前換掉）。
- 登記檔（各種 baseline、known-violations）的數值不改；會變的列成表交回，由使用者核准。

## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# 第二階段登記與整輪 回報」：結論與最後提交完整 SHA；驗收輸出；「## 四問」「## 同類」「## 規則層級」「## 主張分級」（實測／讀碼／前例／推論）「## 反例嘗試」「## 前例搜尋紀錄」「## 與前例的差異」「## 未查」「## 程式碼品質」。完成或卡住時用 send_message 通知派工會話一句話。

## 原則與證據
## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。

整潔關卡（收件時由程式檢查）：分支數 = 1 + 判斷的個數。改到或新增的函式，分支超過 15 而且比基準多就退回；要加功能，先把那個函式依職責拆開再加，拆開和加功能分成兩個提交。報告附上改到的函式改前改後的分支數與行數。不可以為了過關把一段程式切成沒有意義的小函式：每個拆出來的函式都要能用一句話說明它負責什麼。

## 程式碼品質（和功能一樣是驗收條件）

使用者原話：「派出的平行也要讓他們做好程式碼品質，不是只有寫好數學式、演算法、功能能用就叫做好」。

1. **一個函式只負責一件事**，能用一句話說明。新增或改到的函式以 15 個分支為上限（分支數 = 1 + 判斷的個數）；原本就超過的，這次改完不能更多，改到的檔案「超過 15 的部分加總」也不能增加。新規則要有自己的家（資料表的一列、一個階段），不是在最近的大函式再加一個 `if`。要在很長的函式裡加東西，先把它依職責拆開（一個只搬移、不改行為的提交），再加功能（另一個提交）。
2. **一種事情只有一種寫法**。動手前先找現成的函式、元件、查詢建構方式並沿用；同一段邏輯出現第二次就收成一份，不要複製改兩個字。
3. **放在對的地方**：照該資料夾既有的分層與檔案順序（repo 的 `.claude/skills/` 有後端、前端、程式排列的慣例，先讀對應的那幾份）。不要把新功能塞進已經超過 1,000 行的檔案，除非它本來就屬於那裡的職責。
4. **用框架與語言的正規做法**：Vue 用元件、props、插槽，不從父元件改子元件的樣式，不手動改畫面節點；TypeScript 不用 `any`、不用 `as unknown as` 蓋過型別；SQL 一律綁定參數。非得繞過時，寫明為什麼沒有正規做法，並在報告列出。
5. **沒用到的就刪**：被取代的程式、欄位、文字、測試一起刪，不留相容層。
6. **名稱說得出用途**；註解只寫程式看不出來的原因，數學式寫在它對應的函式上。推導過程與審查經過寫在報告，不寫進程式；連續 8 行以上的註解要在報告說明。
7. 不可以為了過關把一段程式切成沒有意義的小函式。判斷方法：拆完之後，下一條同類的規則有沒有明確的地方放。
8. 拆既有的函式要先證明行為不變：新舊並排跑差異 0，而且逐條植入錯誤都要變紅（只用隨機資料不夠，曾經 52 萬列差異 0 卻抓不到植入的錯）。比對走公開入口，不為拆分改測試。

整潔關卡：交回前自己跑，把輸出貼在報告（`<ts home>` 是裝了 typescript 的 repo 根目錄）：
```
git fetch origin claude/exit-gate-scripts && git show FETCH_HEAD:tools/session-workflow/tidy-check.mjs > /tmp/tidy-check.mjs
node /tmp/tidy-check.mjs <repo> <基準> <最後提交> <ts home>
```
有「變差」就先處理；確實不能拆的逐一說明理由。有「說明」的項目逐一說明。報告多一節「## 程式碼品質」：上面八點各一句，加上改到的函式改前改後的分支數與行數、淨增減行數。
