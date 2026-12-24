# 研究：第二階段每一個讀取端要換掉什麼，先列成施工圖

輪次：p2-reader-map 讀取端施工圖 第 1 輪｜產品改動：無

不變式範圍：全部（P2-6 a–g、P2-7 a–d、P2-8 的每一個讀取端）

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-feedback。

欄位讀者：本輪不改欄位；引用程式時用 git grep 附位置，含 SELECT * 的查詢要另外標出。

目的：讓實作者開工時就知道每一步會動到哪些檔、會紅哪些測試與帳本，不必邊做邊找。**不設計投影、不寫產品程式、不改計畫**；查到和計畫不合的地方列出來。

## 要回答
1. 每一步（下面計畫表的每一列）一張施工卡：入口函式與檔案行號；它現在的 SQL；誰呼叫它（store 方法、REST、MCP、背景、匯出、報告）；回應欄位中靠這段 SQL 算的有哪些；排序與游標現況。
2. 每一步會影響的檢查：工作量帳本（packages/storage/bench/work-baseline.json 的項目名）、scale 已知違規與 READ_BUDGETS 項目、等價案例、WINDOW_REGISTRY、query-contract 與 not-read-window 清單、cross-join-naming、answer-snapshot、直接讀原始碼的測試、直接寫 `search_paths`／`related_work_paths` 的測試。寫出檔名與項目名。
3. 每一步轉換完可以刪掉的程式、索引、表、常數；哪些還有別的使用者，刪不掉。
4. **重疊矩陣**：步驟 × 檔案。哪兩步會改同一個檔、同一個函式、同一份帳本。據此回答：P2-6 與 P2-7 能不能由兩條雲端線並行、帳本由主會話登記；不能的話卡在哪幾個檔，先做哪一個小搬移就能並行。
5. 每一步的使用者可見行為有哪些現有測試守住，缺哪些（寫情境與手算的答案，不必實作）。
6. 計畫文字和基準不合的地方：函式改名、檔案搬走、已在第一階段做完、數字過時。

以 git grep 為準，不靠記憶；每個「沒有其他使用者」都要附指令，並先用一個已知存在的字確認指令找得到東西。

前例：沿用 S/redesign/research-prior-art-gaps.md，不做新的外部研究。

## 計畫原文（和基準不合就以基準為準並列出；其他裁定：P2-6 a 的「None may grow」只管明細，統計另立一條；目錄成員由各路徑清單做 k 路合併，不加目錄索引；報告只給核對過的數量，不用索引計數）
### P2-6 Convert the path readers

Order chosen so that each step removes a known violation and can be reviewed alone. For each: reader reads the projection when `ready`; otherwise the legacy path (D2-2); completeness through `projectionCompleteness`; equivalence case switched to the new path; ledger entry with exact W counts; scale known-violation entry removed.

| Step | Reader | From → to | Closes / removes |
| --- | --- | --- | --- |
| a | File history (hot, cold), including totals | `search_paths` + per-call scans → `session_paths` keyset in the cursor's own order (MF5: `(completed_at, walk_seq)`), so the index is `(project_id, path_key, completed_at DESC, session_walk_seq DESC)` over the rows the list shows; totals by an index-only count on the same prefix. **Acceptance (r7), four cases measured separately, VM steps with a fixed limit of 2:** first page; continuation on a hot path at 1,000 and 20,000 Sessions (today about 83 thousand → 1.48 million); a deep page; 10 exact matches with 1,000 and 20,000 other paths of the same basename (today about 5,900 → 101,000). None may grow between the two sizes, and the joined pages equal a reference list | #658, #637; `fileHistory` violations |
| b | Hotspots all time | full aggregation → `path_stats` ranked read (per project, merged) | #658; `hotspots (all time)` violation (15 s at L today) |
| c | Hotspots date range and directory grouping | Session-driven join over `search_paths` → range aggregation over `session_paths` (D2-5) | `hotspots (date range)` violation, or a measured, stated remainder |
| d | Graph: file nodes, changed-file edges, co-change, and the bounded graph of `includeDerived` | `json_each` over `changed_files_json` → `session_paths`; paging is already keyset since Phase 1 (graph cursor version 3, #649; Sessions anchor the page, links via the shared batched reader); this step replaces only the file-node and co-change reads; no row count that grows with the project; derived (co-change) edges for a path search come from `session_paths` ranges instead of a graph of the newest 200 Sessions | #592, #572; graph growth violations; `graph.sessionsPerProject` and `graph.pathDerived` windows removed |
| e | Graph path search | **Keep the Phase 1 F2 search** (bidirectional, level-synchronous, the proof rule, the `partial` shape, its tests and `test:path-search-mutants`). Replace only the candidate sources: file → Sessions becomes a `session_paths` range counted on the candidate meter; Session ↔ Session becomes `session_adjacency`. Delete `maxScannedSessions`, the scan cost accounting and the window `graph.pathSearch.scan`. **`graph.pathSearch` (`maxEdges`) is kept**; its value is derived here (D2-12) | #616 root fix stays fixed; `graph.pathSearch.scan` window removed; the two path-search known violations (growth, rows at L) removed separately |
| f | Related work postings | `related_work_paths` (≤ 20-file Sessions only, window 1,000) → `session_paths` with `file_count <= BROAD_SESSION_FILES`; continuation by keyset | `relatedWork.postings`, `search.continuation` windows |
| g | Later-change lookups used by staleness | per-call index build → index seeks on `session_paths` (the staleness *state* stays read-time until Phase 3; only its input source changes) | item 2 of the audit; keeps Phase 3 small No count of Sessions is taken from `session_paths` or `record_refs`: a Session without files or references has no row there. Case Z2 is the regression. |

**Both modes (#592).** The four cases are measured for `key` and for `exact`, plus: 10 Sessions of a rare spelling with 1,000 and 20,000 Sessions of the other spelling. Regression list: `advice-ext-p20.md` 2.4.

For (c) the truth query and the reader both take the zone offset as an input (G1): the reader's public input stays a calendar date, and the layer that turns it into two instants is the one place that knows the zone.

Acceptance per step: equivalence W/S/M zero forbidden, exact ledger counts; rows at L inside the step's `READ_BUDGETS` entry; `p90(L) ≤ 3 × max(p90(S), 2 ms)`; no regression elsewhere (`scale-compare.mjs`).

Additional acceptance for (e), in two steps that are accepted separately. The baseline and both query sets come from `c4-gate.md` (item 2).

**Step 1 — the reverse lookup, with the budget unchanged** (candidates 1,000), same endpoints, same scope, same data, same seed:

1. Answers, proof coverage and cost before (the C4 baseline) and after. Report the five outcome counts, the partial reasons, candidates, SQL rows, p90, and latency for all requests and for the complete subset.
2. Wrong `complete` answers: zero, against the independent search. `pnpm run test:path-search-mutants` passes.
3. **Path identity.** Today's file → Sessions lookup compares the raw path for equality (`graph-path-search.ts`, the file reverse lookup); `session_paths` is keyed by `path_key` (D2-6). Cases added to W with exact counts in the ledger:
   - two Sessions that changed the same file spelled with different case, and with different separators: they meet at one file node after the conversion; before it they did not. This is a `path_key` ledger class, not a regression;
   - a rename: a Session that records the old and the new path. State which file nodes it is an edge of, and prove it is the same set in both directions.
4. **Edge symmetry**, as a property test over W: for every Session `s` and file `f`, `f` is in "files of `s`" exactly when `s` is in "Sessions of `f`", and both sides name the file node by the same key. A bidirectional search is only correct if the two frontiers can meet on one node identity.
5. Remove the growth exception and the L rows exception separately; for each, confirm answer and proof quality hold. If a case got faster by returning `partial` earlier, report the change in completion rate.

**Step 2 — the budget, only after step 1 is accepted:**

6. On the fixed set, sweep a few values of `maxEdges` and measure how many more answers each proves and at what cost (candidates, rows, p90). `session_adjacency` removes invalid candidates, but the valid edges of a high-degree node still count against the budget, so the high-degree group is reported on its own.
7. Choose the value from that curve. If the budget is rarely hit at the current value, that is the derivation and the value stays.
8. Validate the chosen value **once** on the held-out set. The held-out set is not used to choose it (the r4 review says "calibrate on the held-out set"; calibrating there would leave nothing to validate with).
9. Record the derivation in the registry entry of `graph.pathSearch`. The budget stays a server decision, not a request input.

### P2-7 Convert the reference readers

| Step | Reader | Change | Closes |
| --- | --- | --- | --- |
| a | "Who cites this Session / Knowledge" and the void impact preview | scans of JSON columns → `refsTo` pages with exact totals from an index count | #571, #567 |
| b | Session links in graph, timeline, links page and context supplements | The shared relation-keyed reader of Phase 1 reads `session_adjacency` (P2-5A) instead of `session_links` plus read-time checks. One definition of direction and of validity. **Not** through `record_refs` roles: they have no walk order and keep invalid targets. For the timeline, a Session's link rows are the anchor range of 3.10 with the request's scope in its key, in `(neighbour_start_key, link_walk_seq)` order: the `timeline.stream` cursor becomes version 4 | #651 follow-up; `context.supplementLinks` window; the links page's `work_budget` pages; the timeline's passed-over `related` links |
| c | Related outstanding items at finalize (A2.6) | 2,000-row window + JS scoring → candidates from `outstanding_items.source_session_id → session_paths` (shared paths) and shared `issue` references in `record_refs`, then the existing scoring on that bounded set | `outstanding.relatedPending` window; item 18 |
| d | Page/report source lists (item 8) | the top-level source list becomes derived from `record_refs`; the save-time check stays | — No count of Sessions is taken from `session_paths` or `record_refs`: a Session without files or references has no row there. Case Z2 is the regression. |

Step (c) changes which items are found (the old SQL prefilter dropped rows — audit item 18). Its ledger entry is `old_dropped` with a truth query that scores **all** pending items by brute force; the exact W count is fixed in P2-0.

### P2-8 Search on the framework; Session text search

1. `search` projection replaces `syncIndex`; `search_dirty` triggers removed; `SEARCH_FIELDS` and its coverage test (#527, #638, #582). Equivalence: `recall`, `relatedWork`, `knowledge.search.compact`, `sessions.list (query)` equal, with ledger entries only for fields that were not indexed before (each with its issue).
2. A token-rule or field change is now a `version` bump of the projection (G5a). The test: bump the version in a scratch build, open the database, the projection rebuilds and the old build beside it stops writing it (G5c, two builds through the base-ref mechanism).
3. Recall's path ranking moves from `search_paths` Session rows to `session_paths`, last, behind its own equivalence case and `pnpm test:retrieval-quality` (hit@5 and MRR not lower than base).
4. **Conditional (A2.7)**: only if the Phase 1 bench case "Sessions list with a query that matches nothing" grows more than 3× from S to L. Then: an FTS5 trigram projection over Session title and summary (`session_text_fts`, `tokenize = 'trigram'`), used to find candidates for queries of three or more characters, with the existing `instr` check kept as the final filter on the candidate rows only; shorter queries keep the scan under its caps and report `partial` when capped (A1.3). The ledger must show zero `new_dropped` against the substring truth — substring semantics are the reason FTS was rejected before. If the case does not grow, this step is skipped and the notes say so with the numbers.

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p2-prestart.md、S/redesign/ruling-p2-issue-rules.md、S/redesign/advice-p2-design-v2.md、S/redesign/advice-p2-design-v2-disposition.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md、S/redesign/plan-p2-dispatch.md；盤點 S/redesign/research-p2-prestart-inventory.md，其中變動 W2、W6、W8、W9 的處置：都是第一階段新增的寫入點，本任務只看讀取端，不受影響；工作記錄查詢 S/wi-q/s-p2map.out。
補充裁決逐項：增量等於重建、崩潰後續做、獨立真值已覆蓋（docs/experiments 的 p20-sqlite-diff、p20-cold-replay、p20-wake-crash、p20-issue-repro）；缺：無，本任務只盤點現況。外部前例裁決與本任務無關的不重做。

## 資源與固定規則
- 資源：可跑測試：需要時跑單一測試檔確認它守住什麼；`pnpm install --frozen-lockfile` 後 `pnpm build`；不跑整套。不改任何追蹤中的檔案。總計 90 分鐘內。
- 不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 外部查詢只用通用技術詞，不含這個專案的名稱或使用者資訊。只用合成資料。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。
- 發現會洩漏資料的安全問題，只寫在回覆，不寫進任何會公開的地方。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端研究 p2-reader-map」：先一段白話結論與總表；逐步施工卡；重疊矩陣；缺的測試清單；現況清單放在一個 ```inv 區塊，每列 `<代號>\t<輸出行數>\t<在儲存庫根目錄執行的指令>`（不得寫死提交編號，不要用 wc 或 grep -c 結尾）；`## 和計畫不合的地方`（要主會話裁定的，附建議）；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`（寫沿用）；`## 前例搜尋紀錄`（寫沿用）；`## 四問`；`## 未查`。
