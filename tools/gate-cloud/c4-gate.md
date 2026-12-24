# C4: the Phase 1 closing gate

2026-12-03. This file is the one list for C4. It merges the advisor's re-check after `8232d8e5`
(`plan-recheck-after-8232d8e5.md`, section 2) with the adopted path-search acceptance method
(`c4-path-search-acceptance.md`, kept as the record of the Codex handoff), and applies the lead's decisions of
the same day:

- The four Phase 1 known-violation entries (graph pages, `knowledgePage.versions`) are fixed in Phase 1 and accepted one by one (gate A, after the r4 review).
- `maxEdges`: C4 records the baseline only. The value is derived at the P2-6e acceptance (`phase-2-plan.md`, D2-12).

Phase 1 closes when every item below has its evidence attached to the phase report. An item that cannot pass is
reported as a number and a reason; it is not waived silently.

## Before C4 can start

Steps K-0, K, F4, F3, F5a, C2 must-fixes 4 and 5, and C2 items 4 to 7 are merged.

Also merged, or declined in writing with a reason, before C4 starts:

- **Day totals for an explicit list of dates** (plan F3 should-fix 4, left open by `e6e7c1f8`): a Sessions list page
  that spans more than 366 days shows no day summary today. Scheduled with C2 items 4 to 7.
- **F5a must-fix M1** (`review-f3-f5a.md`): the supplement reads done before the fit are sufficient for every outcome
  of the fit; the deviation note leaves the 1.8 notes.

## Gate A: the four Phase 1 exit gates

Each is accepted on its own, with the probe, scope and threshold it was registered with in
`packages/storage/bench/scale.bench.mjs` and `scale-known-violations.json`. A1 and A2 keep the probe, scope and
threshold they were registered with. A3 and A4 keep the probe call (`listKnowledgePageVersions(<page 0>)`, 50 items)
and the fixture (10, 50 and 200 versions per page at S, M and L); by the lead's decision of 2026-12-04
(`phase1-decisions.md`, decision 2) A3 is judged by work: the case carries a page-linear `READ_BUDGETS` entry at every
tier, and the VM steps of its list statement must not grow with the page's version total. The fixture is not enlarged
to fit the growth formula. The implementer first checks whether each already passes.

| # | Case and gate | Probe (unchanged) | Threshold (unchanged) | Registered cause |
| --- | --- | --- | --- | --- |
| A1 | `graph (first page)`, rows | `getGraph({ projectId: <largest project>, pageSize: GRAPH_PAGE_SIZE })` | rows at L ≤ rows at S × 1.2 + 10 | every graph page reloads Knowledge, Evidence and links (P1-4) |
| A2 | `graph (next page)`, rows | the same call with the first page's `nextCursor` | rows at L ≤ rows at S × 1.2 + 10 | the same (P1-4) |
| A3 | `knowledgePage.versions`, rows | `listKnowledgePageVersions(<page 0>)`, 50 items | rows and bytes within `READ_BUDGETS["knowledgePage.versions"]` at S, M and L; the VM-step test in `tests/storage/knowledge-page-versions.test.ts` passes on Node ≥ 26.8 (first page and cursor page) | the list embedded the page record, whose freshness derivation reads every Session after the coverage point (`toRecords`); version bodies were 10 and 50 of the rows |
| A4 | `knowledgePage.versions`, growth | the same call | unchanged: max(p90 at L, floor) ≤ 3 × max(p90 at S, floor), floor = 2 ms (plan value; p1d: local 0.11 → 0.41 ms passes only with the floor) | the same |

For each of the four: the entry is deleted from `scale-known-violations.json` in the commit that makes it pass; the
report names that commit and gives the S and L numbers before and after. With A3 and A4 the `page.versions` window
(the only `removedIn: 1` registry entry) is removed.

A3 and A4 close the version list. The freshness derivation itself still grows with history; it stays registered under
`knowledgePages.list` and `knowledgePage.context` (Phase 3, #620) and is not claimed here.

**Kept separate, not part of C4** (C4 only records their current numbers so Phase 2 has a "before"):

| Case and gate | Phase | Accepted at |
| --- | --- | --- |
| `graph (first page)`, growth | 2 | P2-6 (d): the distinct file count comes from `session_paths` |
| `graph (next page)`, growth | 2 | P2-6 (d) |
| `graph (path search)`, growth | 2 | P2-6 (e) step 1 |
| `graph (path search)`, rows, L only | 2 | P2-6 (e) step 1, separately from the growth entry |

A fix for A1 or A2 must not be reported as closing the two graph growth entries, and the reverse.

## Gate B: the r6 and r7 regressions

Rebuilt 2026-12-04 (impl-gateb.md) from the last verdict of r7c to r7n. The ms-integer wording of r7 is withdrawn (r7n: stored times are fixed-width canonical text, UTC years 0000 to 9999; a 1.7 time before year 0000 stops the upgrade and is repaired, never converted). Each test was run; "passing at commit" is the commit where it was seen to pass (earlier commits are the fix commits of the old table). Rows marked `partial` or `-` have unproven parts, listed in impl-gateb.md. Table text is Traditional Chinese, as in the report.

| # | 契約（一行） | 測試檔：名稱 | 通過的 commit |
| --- | --- | --- | --- |
| B1 | 完成於 `0050-06-15…` 與 `0000-01-01…` 的 Session 可寫入、匯出、由同版本匯入，值不變 | `tests/redesign/fixed/review-r6-instants.test.ts`：「review r6 K: Sessions completed in years 0050 and 0000…」 | `4f5d7043` |
| B2 | `.1239Z` 在 schema 54 升級與匯入檔得到同一個存值 `.123Z`；年 −1 形式（`-000001-12-31T23:00:00.000Z`）兩條路徑同樣以同一行拒絕、不移動（r7n 撤回「存成該時刻」與毫秒整數敘述） | 同檔：「review r6 K: an upgrade and an import store the same value for .1239…」 | `4f5d7043` |
| B3 | 無法讀取的 `completed_at`：升級停下、列出該列、不遺失資料；游標不可能停在寫不出游標的列 | 同檔：「…an upgrade meeting a stored time it cannot keep stops…」；`tests/storage/keyset.test.ts`：「never puts text in a cursor」 | `4f5d7043` |
| B3a | 1.7.9 經 MCP finalize 存下三組輸入的六個文字，`work_events.occurred_at` 同形 | 無（見未證明項目） | — |
| B3b | 該資料庫 46 → 57：在預檢停下、0 份備份、檔案位元組不變、4 個不同文字以 `outside:before` 列出 | `tests/storage/stored-times.test.ts`：「stops in the preflight with no backup and no byte changed, listing each text by class」 | `4f5d7043` |
| B3c | 同檔再加 `2026-02-30…` 與 `+010000-…`：一張清單三個類別（before、after、unreadable），訊息不同，無寫入者宣稱 | 同檔：「names three classes in one list… (B3c)」 | `4f5d7043` |
| B3d | 給四個不同讀值後升級完成：存值相異且依序、Session 1 時長非零、衍生副本等於 Session；`--as` 超出範圍被拒 | 同檔：「db:repair-instants (B3d)」→「takes one reading per text for every column…」 | `4f5d7043` |
| B4 | 同一份資料「原地升級」與「匯入新庫」：存值相同、每個 keyset 清單順序相同、重新匯出相同（含年 0000） | 無整組測試（B2 測試只比對一個欄位；見未證明項目） | — |
| B5 | SQL 辨識器與核心解析器在語料上一致；對凍結的 1.7 寫入驗證，所有接受的文字讀出為舊時刻截斷毫秒；所有配對的順序與差一致；匯出再匯入回到同一時刻 | `tests/schema/instant-contract.test.ts`：「B5: every text 1.7 accepted…」；`tests/core/instant.test.ts`：「B18: is true exactly when readInstant(x) gives x back…」、「gives every value it returns back unchanged, and text order is time order」 | `4f5d7043` |
| B6 | 經真實匯入的 A→B、B→A、A→C：A 的 context 列出 B、C 且 `complete`；跨來源（continues／related）列 parent B 與 related C | `tests/redesign/fixed/review-r6-supplements.test.ts`：兩個「review r6 F5a: …」 | `9cbda3b3`；`4f5d7043` 重跑通過 |
| B7 | 兩組資料在 fit 省略或忘記 B 或 C 時，結果等於 fit 之後的讀取；每一實體列計入 `examined` | `tests/storage/context-recall-supplements.test.ts`：「B7: with the neighbour's second row, a fit that omits the %s neighbour…」 | `9cbda3b3`；`4f5d7043` |
| B8 | Timeline limit 1 走訪中另一交易新增 N：REST 依文件契約，Web 累積結果等於變更事件後的重讀 | `tests/storage/timeline-live.test.ts`（B8 列）；`tests/web/stores/timeline-pages.test.ts`：「B8 (Web): the server's change event starts the pages over」 | `161561ed`；`4f5d7043` |
| B9 | 還原的 Session、被更正完成時間的 Session 同上 | `tests/storage/timeline-live.test.ts`（B9 兩列） | `161561ed`；`4f5d7043` |
| B10 | Web 一次動作＝一個請求；空頁說明並可繼續；40 個空頁；只有連結列的頁算進度；取消不前進游標 | `tests/web/stores/timeline-pages.test.ts`：「B10: one action is one request」 | `161561ed`；`4f5d7043` |
| B11 | 別名（`asia/taipei`／`Asia/Taipei`、Kolkata／Calcutta）合併為一個目前摘要；日曆分區不同（Denver／Phoenix）分開 | `tests/storage/report-versions.test.ts`：「merges zone aliases and keeps apart zones whose calendars differ」 | `4f5d7043` |
| B12 | 無時區的 format-1 摘要：重啟換 `TZ` 後同一查詢得同一摘要、無寫入；任何報告讀取不呼叫主機時區函式；沒有日曆的開放請求在資料庫層被拒 | `report-versions.test.ts`：「reads a 1.7 file…」、「refuses an open request without a calendar at the database (B12)」、「reads a request's stored calendar…」。**`TZ` 重啟的情境沒有測試**（見未證明項目） | `4f5d7043`（部分） |
| B13 | 版本不會在「見過它的較晚發佈」存在時仍是 current；head 函式規則；`unreplaced` 的步數在 2,500 與 5,000 版本的 chain、star、cycle、dense-20 與經過已刪除 ID 的形狀都恰好是 `2 × (節點數 + 邊數)`，本體以指紋釘住（改動須重新推導步數）；head 讀取（`reportGroupUnreplaced`）以讀取探針斷言 2 次執行、列數＝版本數＋紀錄數、無排序、五欄索引 SEARCH（#678，取代 < 100 ms）；records 表無外鍵、觸發器、id 規則；刪除成本與 records 不變；匯入衝突規則；1.7 轉換；`cycle.mjs`；`INSERT OR REPLACE` 突變 | `report-versions.test.ts`：describe「the head function」、「report_summary_replacements」、「publish, delete and import (B13, B17, B26)」；`report-versions-upgrade.test.ts`：「turns one flagged older version into records…」、「compares legacy versions as SQL does…」 | `4f5d7043` |
| B14 | 兩個時區 100 → 1,000 筆摘要匯入：寫入交易內 VM 步數不比列數長得快；沒有陳述式決定贏家；現行清單讀取不隨群組數成長 | 現行清單那一半：`report-versions.test.ts` describe「the current-only list reads by the page (F2)」。**匯入 VM 步數那一半沒有測試** | `4f5d7043`（部分） |
| B15 | 一個 UTC 摘要加 21 個 Taipei 摘要：UTC 檢視者得到 UTC 摘要與其群組最新請求；其他群組的 pending 不阻擋 | `report-versions.test.ts`：「gives the viewer's group's open request… (B15)」 | `4f5d7043` |
| B16 | 1,000 個 pending 項目：續頁最多讀 (一層文字顯示的最大項數) 列；`pendingItemsOmitted` 為精確餘數 | `tests/redesign/fixed/review-r7-outstanding-items.test.ts`：「review r7 B16: …reads at most two item rows」 | `be369626`；`4f5d7043` |
| B17 | 請求 R1 發佈一次；R1、R2 後重送 R1 的摘要：`duplicate`、R2 維持 current；刪除後回「已不存在」；兩行程同送只一份 | `report-versions.test.ts`：「publishes once per request… (B17)」 | `4f5d7043`（兩行程併發只由「兩連線」的 retry 測試間接涵蓋，見備註） |
| B18 | 每個存時間欄位在資料庫層拒絕非標準固定寬度文字或範圍外的值（純 SQL）；寫入邊界以範圍拒絕 `0000-01-01T00:00:00+01:00`、`9999-12-31T23:59:59-14:00`；`''` 只存在於 coverage 欄 | `stored-times.test.ts`：describe「the definition of the stored times (B18)」；`instant-contract.test.ts`：兩個 (B18) 測試；`instant.test.ts`：四個 B18 測試 | `4f5d7043` |
| B19 | 已存 `''` 的 `sourced_through`：升級停下並列出、檔案被列檢查拒絕；辨識器不用任何 SQLite 日期函式（r7n 後毫秒算術的敘述撤回） | `stored-times.test.ts`：「lists the empty text where it is no stored value…」（B3b、B3c、B19）；`instant.test.ts`：「uses no SQLite date function…」。**「測試走訪預備陳述式，沒有日期函式作用於存時間」沒有測試** | `4f5d7043`（部分） |
| B20 | 1.7 資料庫停下且匯出被同一份分類清單拒絕；修復後升級庫與其新匯出的匯入值相等；較長小數與時差的文字匯入後存成截斷的時刻，重新匯出相同（r7n 撤回「存成 `-1`、整數毫秒」的敘述） | `stored-times.test.ts`：describe「import and export of stored times (B20)」兩個測試。**修復後升級庫與匯入相等那一段沒有測試** | `4f5d7043`（部分） |
| B21 | 同一冪等鍵：陳述相同回第一筆；不同期間、範圍、專案或日曆為 `idempotency_conflict` | `report-versions.test.ts`：「compares a reused idempotency key with what the input states (B21)」 | `4f5d7043` |
| B22 | 帶檢視者時區標籤但 key 不同的摘要不算檢視者的 current，列出其標籤，不改寫；`[1, 2]`、`1e3` 等形式匯入為同一存文字；日起點與日期差超過 24 小時被拒 | `report-versions.test.ts`：「does not take a version for the viewer's because of its zone label… (B22)」；`tests/schema/project-data-transfer.test.ts`（日曆列檢查）。數字形式那一段未逐項核對 | `4f5d7043`（部分） |
| B23 | 範圍與其請求不符的摘要列匯入被拒並點名；發佈從請求列寫入範圍 | 無（見未證明項目） | — |
| B24 | 時區函式被改成會丟錯：context 讀取、來源清單、已存請求的發佈仍成功 | `report-versions.test.ts`：「reads a request's stored calendar: no zone rule is consulted after it was created」（涵蓋 context 讀取與發佈；**來源清單未涵蓋**） | `4f5d7043`（部分） |
| B25 | 升級是檔案的函式：兩個 `TZ` 值得到相等表；1.7 備份匯入它自己升級後的庫：0 衝突、0 變更；每個 1.7 current 仍顯示「時區未記錄」 | 無（升級測試只用 `TZ=America/Denver`，且沒有匯入自己備份的測試） | — |
| B26 | 任何版本可刪（current、鏈中、頂端）；空群組可重新合成；刪除與合併兩種順序；永久刪專案：records 隨之移除、全域群組 record 位元組不變、掃描無殘留 | `report-versions.test.ts`：「deletes any version: chain p1…」、「keeps cross-group records byte-equal through deletes…」；`tests/storage/project-deletion.test.ts`：「removes the project's report records, keeps a global group's record…」；`project-data-coverage.test.ts` | `4f5d7043` |
| B27 | Denver pending、Phoenix completed 仍顯示 Denver；全專案範圍與未記錄群組可找到；所有群組消費者走 `REPORT_GROUP_COLUMNS` | `report-versions.test.ts`：「shows the Denver pending request in attention… (B27)」、「names no other spelling of the group…」 | `4f5d7043` |
| B28 | 只含存時刻的資料庫上 migration 57 不改任何列、戳記、版本、統計或結構，報告為空；只改拼寫並計數、第二次不變 | `stored-times.test.ts`：describe「migration 57 on a database holding only stored instants (B28)」 | `4f5d7043` |
| B29 | 凍結的 1.7.9 預檢與檢視陳述式讀得懂 1.8 資料庫；1.8 寫的維護紀錄 1.7.9 讀得到 | 無（見未證明項目） | — |
| B30 | K3：隱藏的 attention 項目、開放的清理請求、開放的審查請求這三個已存雜湊，升級前後不變（標準時間）；非標準時間改變一次且被回報 | 無（見未證明項目） | — |
| B31 | 1.7 token `{at}`、(T, ID) token、`{at: ""}` 被接受，不可讀的 `at` 為無效 token；1.7 coverage 狀態只改拼寫 | `stored-times.test.ts`：describe「Knowledge page coverage across the upgrade (B31)」兩個測試 | `4f5d7043` |
| B32 | 升級時間與空間契約：分段紀錄、T 超過 `readyMs` 一半擋 1.8.0、M2 結尾分類一致、空間預檢 | `tests/storage/upgrade-space.test.ts`；`tests/desktop-core/startup-recovery.test.ts`（B32 S-2）、`operations-recovery.test.ts`；`stored-times.test.ts`：「derived index copies… (B32 S-1, F-1)」。L 規模的升級時間是 CI Scale L 的量測，不是這些單元測試 | `66cce13f`、`e694cf07`、`c3ca86a4`；`4f5d7043` 單元測試通過 |
| B33 | 隨機相異毫秒時刻 a、b：兩者都讀為 instant 時存文字相異且比較順序同 a、b；沒有輸入讀成別的時刻 | `tests/core/instant.test.ts`：「B33: distinct instants read as instants…」 | `4f5d7043` |

Tracked as Phase 2 design and acceptance, **not** part of C4 (`phase-2-plan.md` 3.4, 3.10, P2-0 step 6 and 8, P2-10
step 2a): the anchor index and its same-instant case; `pending` becoming current with no fact write; a walk that
unrelated updates do not reset; the oldest wait kept in `first_revision`; the two query-scope groups (other project; after the range's end), which must pass before the timeline's candidate budget is removed (the r7 review verified a synthetic prototype of the version 4 index; P2-10 repeats it on the real projection); the four file-history cost cases of P2-6 (a) (first page, continuation, deep page, same-basename noise).

## The other gates

### 1. Scale run

- S, M, L on the CI runner.
- Zero known-violation entries tagged Phase 1 (gate A).
- Every entry removed during Phase 1 is listed with the commit that removed it.
- The entries that stay are listed with their phase and the task that removes them.
- **finalize write transaction at L (advice-ext-p20 §3.1 item 5), characterized 2026-12-08: outcome (c), the 50 ms
  gate stays as it is.** The 102/118 ms p90 (run 47347843155, `874961ee`) is a rare COMMIT fsync stall on the runner's
  disk, not finalize work and not an automatic checkpoint: about 120 CI L runs show it twice at L and five times at S
  (median 3 ms), once at `40fec88a` early in Phase 1; local paired L runs of base `2fb14061` and head `1e44fa33`
  (2 rounds, alternating, 40 samples each) never exceed 19 ms; no checkpoint falls inside the 15 timed samples at S or L;
  a concurrent bulk writer turns the COMMIT p90 into 104-304 ms with the body unchanged, and an independent process
  taking the write lock waits at least as long as each slow COMMIT. Head does more work than base per finalize: +1 row
  (stamp trigger), +1.1 % VM steps, +29 % WAL bytes (`sessions` 8 -> 14 indexes), median about 1.3x; known cause, not the
  tail. The bench now records five segments, rows, WAL frames and checkpoint per sample (`impl-ftail.md`). A move to a
  paired ratio gate is a separate issue for the lead.
  **Superseded 2026-12-09 by stream D3 (`impl-d3.md`, `cef42d7c`): the gate is now work, not milliseconds.** The
  transaction's rows (`total_changes`) and VM steps must equal S's at the largest tier: rows(N) = rows(S),
  steps(N) = c(input) + 0 x depth(N) (a seek or an insert is one VM step at any B-tree depth), compared exactly
  (`finalizeWorkGrowth`); the p90 is printed only and the re-measure is gone. Before: S 10,851 and M 33,381 VM steps
  (a scan of `outstanding_item_events` for the Session's own transitions, no index on `actor_session_id`); migration 63
  adds `idx_outstanding_item_events_actor`. After, CI runs 48187290705 (Scale bench) on `cef42d7c`: S, M and L all
  29 rows and 3,307 VM steps; L transaction p90 5.92 ms, WAL frames 33-47. Not in this gate: the work after the commit,
  L about 16.4 s per finalize (M about 0.4 s, S about 0.05 s). It is owned by Phase 3 `page_freshness` (659 body
  line 300, the #672 red-team measurement); statfree task C splits the whole call by statement into scale cases and
  registers each growing one (redesign/impl-sfC.md).

### 2. Path search (F2): the baseline for Phase 2

C4 can complete this gate before gate A is closed: it fixes the query sets and records numbers; it does not depend on the graph page or page-version fixes.

Statement being accepted: F2 implements the contract "prove the shortest path, or say it was not proven". The file →
Sessions lookup at L still has a known scan cost; it is checked again with the same query set after P2-6e replaces
it with an index. The F2 correctness fix and the P2-6e scan-cost improvement are accepted separately.

Reference run 47046510104 (`bed4d3e9`), graph (path search), S → L: p90 3.45 → 94.03 ms (about 27.3×; the gate is
3×); rows 10 → 27 with 12 statements in both; file → Sessions scans 981 and 19,601 live Sessions for 2 and 19
matches. Both exceptions are registered until P2-6e.

**a. A fixed query set at L.** Seed, endpoints, scope and budget are fixed and committed. It contains:

- project → file;
- file → file inside a large project;
- Session → Session with a low-degree and with a high-degree endpoint;
- a pair known to be disconnected;
- `includeDerived` as its own group, reported separately.

The partial rate uses the number of distinct queries as its denominator. Reruns are for latency only.

**b. A held-out set**, defined and committed now with the same recipe and a different seed. Nobody tunes on it. It is
used once, at the P2-6e acceptance, to validate the derived budget.

**c. Proof quality and work, reported together.** Per group:

- counts of: proven shortest, proven no path, partial with a path, partial not found, timeout;
- every shortest and no-path verdict checked against a known distance or an independent search;
  **wrong `complete` answers must be zero**;
- partial reasons split into: candidate budget, file scan, both;
- candidates, scans, SQL rows returned, p90;
- latency for all requests and for the complete subset, next to the completion rate.

**d. `pnpm run test:path-search-mutants` passes**, and the deterministic mid-level-cut case is in the suite.

**e. `maxEdges`.** C4 records this baseline with the current values (candidates 1,000, file scan 20,000). The registry
entry `graph.pathSearch` says: kept, value provisional, derived at the P2-6e acceptance. No sweep at C4. In Phase 1
the server keeps deciding the budget; it is not a request input.

What happens after C4 with this baseline is in `phase-2-plan.md`, P2-6 (e), in two steps accepted separately. Step 1:
the same set before and after with the same budget, with the path-identity, rename and edge-symmetry cases, and the
growth and L rows exceptions removed separately. Step 2, only after step 1: the sweep and the derivation of
`maxEdges` on the fixed set, validated once on the held-out set.

### 3. Rows read are rows returned (VM-step bench)

- The bench runs in the Linux CI job.
- Covered statements: the links page, the `related` read, the `parents` read, the `children` read if F3 added it, and
  the path-search candidate statements.
- First page and continuation are recorded apart.
- Axis fixtures: ineligible links ahead of a live one; hit degree. The measured steps must not grow with either.

### 4. Stamps and migrations (step K)

**a. Trigger matrix**, generated from the list of stamped tables (nine, with `outstanding_items`), one row per table
and case:

| Case | Counter | Stamps | Business triggers (search, related work, `change_seq`) |
| --- | --- | --- | --- |
| first `INSERT` | +1 | `walk_seq` set (and `change_seq` where the table has it) | the insert ones fire once; no update one fires |
| pure stamp (the trigger's own write; the migration backfill) | 0 | set | none fires |
| `INSERT … ON CONFLICT DO UPDATE` that updates an existing row | +1 | `walk_seq` unchanged | fire once |
| business-column `UPDATE` | +1 | `walk_seq` unchanged | fire once |
| business-column `UPDATE` of a row whose `walk_seq` is still null | +1 | `walk_seq` stays null | **fire once** (the r4 case) |
| an `UPDATE` that sets a stamp column together with another column | aborted | — | — |
| `INSERT` that supplies a stamp; change of a set `walk_seq`; set to null | aborted | — | — |

A schema test reads `sqlite_master`: every `AFTER UPDATE` trigger on a stamped table carries the derived predicate,
and the "written alone" guard lists every non-stamp column of the table as it is in the final schema.

**b. Upgrade fixture with work that is really pending.** Before the migration the fixture holds entries in
`search_dirty` and `related_work_dirty`. After it: the two sets are equal to the sets before (the backfill adds no
entry and removes none), and no Knowledge row's `change_seq` moved because of the backfill.

**c. Time from the migration through the first open** at the K-0 data size (L): the 31.4 s search rebuild and the
13.2 s related-work rebuild measured in K-0 are gone. Import of the bundle and a re-send with no change, at the same
size, re-run and compared with the K-0 numbers.

**d. The real copy** (`VACUUM INTO`). For each of 47, 48, 50, 51, 52, 53, 54, the migration of step K, and any index
migration of F3:

- time, against the 30 s migration lock limit, with a second process waiting;
- how far `data_revision` moved, and that it never went down (C2 must-fix 3);
- rows rewritten by the canonical-instant normalization;
- rows in `search_dirty` and `related_work_dirty` before and after, and the reindex time that follows;
- the stamp invariants afterwards: `walk_seq` unique and not null on every stamped table, `data_revision ≥
  MAX(walk_seq)`, `change_seq` as specified.

Plus one upgrade from the last released build, end to end.

### 5. Fresh database on Windows

Every migration from 1 runs on an empty database on the Windows runner. Startup time recorded.

### 6. Backup worker

The out-of-memory case: the worker's stderr is captured and attached to the report.

### 7. Cursor contract

- The computed maximum cursor length holds for every keyset spec (test over all specs, longest legal values).
- The `id` key kind and the fixed length cap are gone.
- Every writer of a resume cursor asserts strict progress: keyset lists through `resumeCursor`, the graph offset
  cursor, the links cursor, the timeline cursor, the `work_recall` cursor.
- The Web stops on an equal cursor (shared helper test).
- The caller test for display and walk specs: no screen presents a walk-ordered list as "recent".

### 8. Old export files

A format-1 export with offset times and second-precision times: imports, pages correctly through every keyset list,
and a second import of the same file is a no-op (the content comparison uses normalized instants).

### 9. Import cost

Import of the S bundle with the stamp triggers on, recorded as the baseline for Phase 2 (P2-10, A2.12).

### 10. Response sizes

The MCP response-size table in characters and bytes, including the high-degree recall cases and the context case
that was 85 characters over. The context fit counts the final served text once (F5a); the interim re-trim is gone.

### 11. Recall

The recall evaluation and the flow test of MF1-c: recall without `related`, then the links page, reaches every
linked Session.

### 12. Equivalence

W, S, M with zero forbidden differences. The aggregate-only run on the real copy.

### 13. Three platforms

The WAL stress test on Linux, macOS and Windows. Gates unchanged.

### 14. Completeness and the registry

- The window registry reconciles with the code and with `architecture.md`; no `removedIn: 1` entry is left.
- Every `removedIn: 2` entry names the Phase 2 task that removes it: `graph.pathSearch.scan` (P2-6e),
  `graph.pathDerived` (P2-6d), `context.supplementLinks` (P2-7b through `session_adjacency`).
- The legacy-flag agreement test covers those three windows and `alsoUnresumable`.
- The meter rule table and the sequence table are in `architecture.md`; the reconciliation test fails for a
  `ReadMeter` created outside the three listed forms.
- The MCP completeness text says that a page can be empty and still carry a cursor, and says per window what an
  Agent can do.

### 15. Reproductions

Every review reproduction is under `fixed/`. Whatever is still under `tests/redesign/open/` (today: `issue-630`,
`issue-647`) is listed with its phase.

### 16. Notes for 1.8

Every behaviour change of Phase 1, including: the two-part link order; short and empty pages with a cursor; recall
without `related`; reversal tokens and their conflicts; what a partial path means; arrival order on walk lists after
an import; and the precise deletion statement: no deletion markers in exports, local deletion memory for Sessions and
Knowledge pages, what it does not cover.

## Not part of C4

- The `maxEdges` sweep and derivation (P2-6 (e) step 2).
- Removing the two path-search known violations (P2-6 (e) step 1) and the two graph page growth violations (P2-6 (d)).
- Anything that depends on `session_adjacency` (Phase 2, D2-10).
