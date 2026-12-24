# 紅隊兼原型：檔案歷史與熱點改讀投影、讀者三態的規格（#659，P2-6 a、b、c）

輪次：p26-readers 設計紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審下面這份規格，還沒有產品程式）

共用狀態：無（讀者只讀；試追用框架已審過的變更片，這裡審的是讀者看到的狀態與答案）

基準：81de43ecf52b0fd04c66fb27afb81e0b79e2898d
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-projector-r2（投影框架在 packages/storage/src/projector/，改動佇列在 migration 76）。
素材：claude/p24-session-paths 6208fba3f39332a1e9bb3bc220ea7eb58fcc06a3（docs/experiments/p24-session-paths：兩張表的投影原型、真值、歷史產生器，直接沿用）、claude/p26-file-history（檔案歷史的真值、手寫測資、錯版）、claude/p26-directory-merge（目錄成員合併）。

## 目的
實作前把規格的洞找完。做法：在 p24 的投影原型上，用真的框架與真的 schema 在實驗資料夾寫出這幾個讀者的原型（不進產品清單），另外獨立寫真值（直接從 sessions 算，不共用讀者或推導程式），用隨機歷史比對。原型之後給實作者參考。

## 主會話的裁定（優先於下面規格裡的「建議」「待裁定」字樣）
- M1 採：讀取在交易外試追一次（零等待、有時間上限、只跑變更片、不開始重建）；唯讀連線、已在交易內、不可讀就不做。
- M2 採：`idx_session_paths_key` 不帶 `WHERE key_head = 1`，讀者自己加 `key_head = 1`；`rename_from_path` 欄刪掉。先把 p24 原型改成這樣。
- M3 是成本帳本，不在這輪。
- 舊讀取路徑在各自的提交當下刪，重建期間不走舊路；落後一律 pending。
- 排名索引照式子決定。目錄直接子檔超過 20,000 走期間句的驅動。

## 規格（要打破的主張）

### 式子

```
Req(6a) = Req(6b) = Req(6c) = {session_paths}        每個讀者檔案裡的常數

可讀(p)   ⟺ 有狀態列 ∧ 存的版本 = 程式版本 ∧ 沒有 entity_type = '' 的 walk
目前(p)   ⟺ 可讀(p) ∧ 沒有其他 walk ∧ 沒有 revision > last_revision 且型別 ∈ entityTypes(p) 的佇列列
落後(p)   ⟺ 可讀(p) ∧ ¬目前(p)
完整(p, Π) ⟺ 目前(p) ∧ ¬∃ projection_skips(name = p ∧ (project_id ∈ Π ∨ project_id IS NULL))      （rt-p24 M2 原句）

試追(Req)      交易外；db.isTransaction ⟹ 不做。對每個 p：可讀 ∧ ¬目前 ⟹ 跑變更片直到 目前 ∨ 用掉 τ_r ∨ busy ∨ 片回 0 單位
               不可讀 ⟹ 不做（重建是掃動的事）；DatabaseSchemaChangedError 吞掉（和今天的 syncIndexForRead 一樣）
               τ_r = 掃動變更片的 budgetMs（同一個常數，P2-10 定值）
狀態(Req, Π)   交易內一句（每個 p 一次）：讀 version、有沒有 '' walk、有沒有其他 walk 或待處理的佇列列；再查略過列
  ∃ p 不可讀                 ⟹ { readable: false, completeness: pending(p, 存的版本 > 程式 ? 'newer_version' : 'rebuilding') }
  否則 ∃ p 落後              ⟹ { readable: true,  completeness: pending(p, 'behind') }
  否則 ∃ p 有範圍內的略過列   ⟹ { readable: true,  completeness: pending(p, 'skipped') }
  否則                       ⟹ { readable: true,  completeness: COMPLETE }
讀者   readable = false ⟹ 不執行任何讀投影表的敘述；回空清單加該 completeness
       readable = true  ⟹ 回投影的列；列出的每筆 Session 在同一快照以事實核對（存在 ∧ voided_at IS NULL ∧ project_id 相符），
                           不符的不列；數字照投影；completeness 合入上面的值。沒有「落後但完整」。
舊路   留 ⟺ 重建期間的答案必須和平時相同 ∧ 重建時間使用者等不了。兩者都不成立（見第 1 題）⟹ 每個讀者的提交當下刪

輸入路徑   rel(q) = 絕對路徑在專案根（或被跟隨的 worktree 根）底下時去掉根；否則原樣
候選(q, key)   = [pathKey(pathExact(rel(q))), 再去掉結尾的 :行號 或 #L…, 再去掉開頭的「專案名/」] 依序，取第一個有列的（每個一次 LIMIT 1 seek）
候選(q, exact) = [pathExact(rel(q))]

6a 成員(key)    = { r ∈ idx_session_paths_key : key_hash = h48(P, k) ∧ key_head = 1 ∧ project_id = P ∧ path_key = k }
6a 成員(exact)  = { r ∈ idx_session_paths_exact : exact_hash = h48(P, x) ∧ project_id = P ∧ path_exact = x }
明細            成員上 (completed_at, session_walk_seq) < 游標，ORDER BY 兩欄 DESC，LIMIT 頁 + 1
統計（只有第一頁）成員上一句聚合，GROUP BY verification_status：COUNT、SUM(file_count > 20)、MIN／MAX(completed_at)、
                SUM(有決策)（接 sessions 主鍵）、SUM(待處理未結項數)（接 idx_outstanding_items_project_status）
拼法（key）      同一個鍵範圍、不加 key_head 條件：GROUP BY path_exact ORDER BY COUNT(*) DESC, path_exact LIMIT 6；只有一種就不回（M2）
注意紀錄         候選數 = Σ統計(failed, not_run) − recent 內的同類筆數；= 0 ⟹ 不跑；> 0 ⟹ 從 recent 最後一筆之後沿同一索引往舊走，
                verification_status IN ('failed','not_run') LIMIT 3
omitted         older = sessions − |recent|；attention = 候選數 − |attention|
提示（#572）     只對當頁列出的 Session：讀它自己的 changed_file_changes_json（3 ≤ octet_length ≤ 262,144 才讀），
                用投影 derive 的同一支改名解析算 { previousPaths, uncertain }；超過上限 ⟹ { omitted: true }
游標             fileHistory.sessions v2，filter = { projectId, mode, path: k 或 x }；位置 = (completed_at 的標準瞬間文字, walk_seq)
                v1 游標 ⟹ invalid_cursor（既有的版本檢查）；游標不綁投影的版本或重建次數（位置是事實的欄位）
成本             明細步數與 n_path 無關；統計 ≤ 35·n_path + 500；續頁不跑統計、拼法、注意紀錄

6b 排名(Π)      對每個已追蹤專案 p ∈ Π：path_stats WHERE project_id = p ORDER BY session_count DESC, failed_count DESC,
                last_changed_at DESC, path_key ASC LIMIT N；各專案的 N 列在 JS 合併取前 N（再以 project_id ASC 決勝）
   預覽          每條上榜路徑一次 idx_session_paths_narrow seek：ORDER BY completed_at DESC, session_walk_seq DESC LIMIT 5（#637）
   顯示路徑      預覽第一列的 path_exact（目錄分組取它的目錄部分）
   步數          不建排名索引 = 10·P_Π + c；建 = 12·N·|Π| + c
   建排名索引 ⟺ 10·P_L > 1.25·(10·P_S + c) + 500 ⟺ 約 P_L > 1.25·P_S + 50      （P_x = bench 第 x 層範圍內的 path_stats 列數；growth 閘門原式）
hints           30 天數字 = 每條路徑在 idx_session_paths_narrow 上 completed_at ≥ since 的聚合（COUNT、failed、not_run）
                totalSessions = idx_session_paths_key 上 key_head = 1 ∧ role = 'changed' 的 COUNT（和 6a 的 sessions 差在不含只有改名舊端的列）

6c 期間(Π, [a, b), 分組)   sessions 經 idx_sessions_project_voided_completed 取 [a, b) 內有效的 Session，
                各自經主鍵讀 session_paths 的列，過濾 符合(r)（key_head = 1 ∧ role = 'changed' ∧ file_count ≤ 20），
                檔案：GROUP BY (project_id, path_key)；目錄：先 DISTINCT (project_id, dir(path_key), session_id) 再 GROUP BY
                dir(k) = k 最後一個 '/' 之前；沒有 '/' ⟹ '.'（現行 rtrim 式子，換成 path_key）
   步數          ≤ 60·R + c，R = 期間內 Session 的 session_paths 列數；回 Node 的列 = N·5
   全期 × 目錄   同一句，[a, b) 取全域；全期 × 檔案才走 6b
成員清單（#637） 檔案：6b 預覽的同一句加游標與期間 [a, b)。
                目錄：子檔 P = path_stats 主鍵上 dir 的直接子檔（跳過子目錄；數到 P_max + 1 就停）
                |P| ≤ P_max = 20,000 ⟹ 單一 seek 敘述的 heap 合併，相鄰同 Session 去重；一頁 ≤ 26·|P| + 26·20·(頁 + 1) 步
                |P| > P_max          ⟹ 6c 期間句的驅動（依 Session 由新到舊），每筆查有沒有落在目錄內的符合列；用既有的工作量上限，可續讀
                兩種做法的游標相同：(completed_at, walk_seq)，綁 { projectId, groupBy, 鍵, a, b }；不回總數（熱點列上已有）
```



#### 1 讀者三態與舊路

- **介面**（`packages/storage/src/projector/read-gate.ts`，新檔）：`catchUpForRead(db, names)` 與 `projectionReadState(db, names, projectIds)`；回傳值如式子。每個讀者入口的形狀固定為「試追 → `runReadTransaction`（狀態 → 讀）」。基準的檔案歷史與熱點都沒有包在讀交易裡（file-history-service.ts `get`、store.ts `getHotspots`），這次要包，否則「同一個快照」不成立。
- **`Completeness` 的 `pending`**：改成 `{ state: "pending"; projection: string; reason: "rebuilding" | "behind" | "skipped" | "newer_version"; nextCursor?: string }`。基準沒有任何產品程式產生這一型（`git grep 'state: "pending"'` 只有 agent-setup 的無關物件），現在改不花代價。`nextCursor` 給續頁用：一頁同時「還有下一頁」和「落後」時兩件事都要說；不可讀的續頁回原游標，Agent 稍後原樣重試。`combineCompleteness` 遇到 pending 原樣回傳，游標不會掉。
- **每一態看到什麼**：

  | 態 | Agent（MCP） | 網頁 |
  |---|---|---|
  | 目前且沒有略過 | 沒有 `completeness`（既有的 `omitWhenComplete`） | 照常 |
  | 落後 | 資料加 `pending/behind` | 清單照顯示，加一行「更新中」；每 T 重取到不是 pending 為止 |
  | 有略過 | 資料加 `pending/skipped` | 清單加一行「有紀錄無法整理，數字可能偏少」，指向 doctor；不自動重取 |
  | 重建中 | 空清單加 `pending/rebuilding` | 「整理中」，不顯示舊列也不顯示「沒有資料」；每 T 重取 |
  | 版本較新 | 空清單加 `pending/newer_version` | 「請更新 App」；不自動重取 |

  網頁的重取只看回應裡的 reason，不需要伺服器的進度計數（ruling-p23-lifecycle 的「通知」可以繼續不做）。
- **不採「落後但只減少列時仍報完整」**：`session_paths` 的作廢是 Session 型別的佇列列，套用前統計數字還含它，總數就不精確；專案暫停不是這個投影的輸入，本來就在讀取時接 `projects`，不會造成落後。所以對這個投影，P2-a 那條「只移除列的改變可精確排除」沒有適用的情形。留下的只有安全面：列出的 Session 逐筆以事實核對，作廢的不顯示。
- **舊路當下刪**。判斷（式子的兩個條件）：
  - 答案不同：新舊路徑規則在素材 30 個向量裡有 13 個不同（advice-p2-reader-scope 第 2 節），游標也不通用。重建時走舊路等於答案在兩套規則之間跳。
  - 存的版本較高：舊版程式碰到新資料庫，本來就被 schema 閘門擋寫；讀取回「請更新」，不該回舊規則的答案。
  - L 規模（40 萬列約 26 秒，advice-p24 第 5 題）會看到較久的「整理中」，只報告。
- P2-r 的驗收表照用，把「legacy answer or pending」改成「pending 且沒有投影列」。

#### 2 6a 檔案歷史

- **兩種模式**：`match?: "key" | "exact"`，預設 `key`（MCP 參數名照 advice-p2-reader-scope 第 6 節留給任務書；我建議 `match`）。`exact` 只比 `path_exact`，不做候選退讓。
- **輸入的候選**：素材裁定「存的值不去行號後綴與專案名前綴」，讀取端範圍第 3 項裁定「由讀取端對輸入處理」。兩者合起來就是式子裡的候選序列：先照字面，查不到才退。檔名真的叫 `notes/2026:12` 時照字面先命中（素材的測資 `a file name that ends in :12`）。
- **第一頁**的敘述：候選 seek（≤ 3）、明細 1、統計 1、拼法 1（key）、注意紀錄 0 或 1、當頁 Session 的標題與摘要 1（順便帶改名清單）、未結項 2。和筆數無關的固定次數；知識的 appliesTo 掃描不變。
- **續頁**：只有明細、標題、未結項。
- **精確總數**：統計那一句的 COUNT，不用 `path_stats`（它只數符合的列，而且沒有 `exact`）。
- **`rename_from_path` 沒有讀者**：提示要能回多個來源與「不確定」（真值 `hintOf`），一欄放不下，最後還是要讀當頁 Session 的改名清單；既然要讀，單一來源也從同一處算，才只有一條規則。建議 P2-4 刪這一欄（ruling-p24 第 2 點的同一個判準：寫不出讀它的查詢）。不刪不影響 6a，只多占空間。`change_kind`、`rename_to_path` 同樣寫不出讀者，維持不加。
- **成員含只有改名舊端的列**（`role = 'rename'`）：真值如此；`broadChanges` 用 `file_count > 20`。

#### 3 6b 全期熱點

- 不建排名索引的實測：1,000／10,000／100,000 條路徑是 10,467／100,691／1,000,935 步；建了是 250 步（`cost.out`）。今天 L 是 1.28 億步。
- **寬 Session**：`符合` 已排除，排名、計數、預覽、成員清單都不含；檔案歷史照列並計入 `broadChanges`。只被寬 Session 改過的路徑不會上榜（和今天 `weight >= 1` 相同）。
- 回應加 `completeness`（`HotspotResult` 的 hotspots 分支）。讀者：REST `/api/insights/hotspots`、網頁 `stores/hotspots.ts` 與 `GraphHotspotsBox.vue`；MCP 沒有熱點工具。

#### 4 6c 期間、目錄分組、成員

- 沒有以時間開頭的路徑索引，所以期間由 `sessions` 的（專案、作廢、完成時間）索引帶出。實測 2,000／20,000／200,000 列：檔案 12.3 萬／99 萬／787 萬步（不用 DISTINCT，`key_head = 1` 已保證一筆 Session 一個鍵一列），目錄 11.9 萬／115 萬／1,145 萬步（`cost2.out`）。
- **全期的目錄分組不能用 `path_stats`**：同一筆 Session 改同目錄兩檔只算一次，檔案計數相加會重複算。它走期間句、範圍取全域，成本隨全部列數成長；今天也是全掃，scale 沒有這一格的案例。要不成長就得加一張目錄統計表，本輪不建議（沒有違規項要求它），寫成限制。
- **成員清單不回總數**：素材的結論是精確總數比分頁先撞上限（100 萬列 1–2.3 秒）。#637 的規則是「總數 = 熱點列上已顯示的數」，清單不必再算一次。
- **門檻**：合併的成本只有 `|P|` 一項會大；重複那一項因為只讀符合的列（一筆 Session 在目錄內最多 20 列）有上界。所以素材的「`|P|` + 重複 > 20,000」簡化成 `|P| > 20,000`。超過時的做法不需要新索引，就是期間句的驅動。若主會話認為超過 2 萬個直接子檔的目錄太罕見，可以改成回 `partial`（work_budget）列為限制，少一條路徑；我傾向留，因為它和期間聚合是同一句驅動。

#### 5 和今天答案的差異

**修正**（今天是錯的）
1. 鍵做 NFC：`café` 兩種寫法合成一個（素材實測今天只查到 1 筆）。
2. 只記在改名清單的舊端查得到（2 筆讀取）。
3. 熱點預覽的順序改成 `(completed_at, walk_seq)`，和清單一致（#637；今天用 `session_id`）。
4. 一筆 Session 超過 K = 2,000 條路徑時標不完整，不再靜靜算進去或漏掉。
5. 熱點顯示的拼法取最新一筆符合列的存檔拼法；今天取最新一筆 Session 清單裡小寫相同的最後一個。
6. `//` 併成一個。

**登記成等值差異**（規則不同，不算錯）
1. 存檔值裡的 `:12`、`#L7` 不再去掉（輸入端仍會退讓）。
2. 存檔值開頭的專案名或絕對根不再去掉。
3. 存檔值首尾空白不 trim。
4. `broadChanges` 與 20 檔界線改用 `file_count`（清單的字串元素數，含重複）。
5. 檔案歷史游標 v1 作廢。
6. `hints.totalSessions` 不含只有改名舊端的列（和今天相同），但鍵規則跟著 1–3 變。
7. 熱點的目錄鍵由 `path_key` 算，NFC 後的鍵可能和今天的小寫路徑不同字。
8. 回應多了 `completeness`（熱點）、`spellings`、提示、`match`。
9. 寫入後讀取：採 M1 時相同；不採時最多晚 T + 一片。

**要告訴使用者**（發行說明）
1. 升級後第一次開啟與還原備份後，熱點與檔案歷史會短暫顯示「整理中」。
2. 檔案歷史可以指定只看某一種拼法，並會列出被合併的拼法與改名前的路徑。
3. 帶行號或專案名前綴存下來的舊紀錄，用乾淨路徑查不到了（素材第 5 點已接受）。
4. 超過 2,000 個檔案的 Session 不進檔案歷史與熱點，畫面會標示。
5. 升級前拿到的檔案歷史游標要重新查第一頁。

#### 6 成本與帳本

實測（`node （主會話檔案）cost.mjs`，Node 26.15.1，合成資料，`cost.out`）：

| 讀取 | 1,000 筆 | 20,000 筆 | 門檻 |
|---|---|---|---|
| 6a key 首頁／續頁／深頁（另有同檔名路徑 1,000／20,000 條） | 126／137／137 | 126／137／137 | 兩個規模步數相等 |
| 同上，索引不帶 `key_head`（M2） | 139／150／150 | 139／150／150 | 同上 |
| 6a exact，少見拼法 10 筆對另一種 1,000／20,000 筆 | 102 | 102 | 同上 |
| 6a 統計 | 31,371 | 620,371 | ≤ 35·n_path + 500 |
| 6a 拼法（M2） | 18,251 | 360,251 | 併進統計的同一類 |
| 6a 注意紀錄最壞（整條都沒有） | 10,116 | 200,116 | 候選數 = 0 時不跑，所以只在真的有候選時發生 |

今天的對照（計畫 P2-6 a）：續頁 8.3 萬 → 148 萬步，exact 5,900 → 101,000 步。



### 入口對照表

| 入口 | 位置（基準） | 讀什麼 | 不可讀時 | 階段 |
|---|---|---|---|---|
| MCP `work_get_file_history` | apps/mcp/src/server.ts:1390 → `store.getFileHistory` | `session_paths`（key、exact 索引） | `files: []` 或 `items: []` 加 pending | c1 |
| REST `/api/insights/hotspots` | apps/server/src/routes/insights.ts:82 → `store.getHotspots` | 全期檔案：`path_stats` + narrow；其餘：sessions → `session_paths` 主鍵 | `items: []` 加 pending | c2、c3 |
| 網頁熱點框 | apps/web/src/stores/hotspots.ts、GraphHotspotsBox.vue、HotspotList.vue | 上一列的回應 | 「整理中」 | c2 |
| MCP `work_get_context`、REST 同名 | context-recall-service.ts:1374 → `store.hotspotHints` | narrow 索引（30 天）、key 索引（總數） | 不回 hints，回應的 completeness 合入 pending | c2 |
| 報告（REST、網頁） | store.ts:1576 `getReport` → `withHotspotRisks` | 期間句（檔案分組，N = 報告上限） | 不加熱點風險，報告的 completeness 合入 pending | c3 |
| 報告來源（MCP） | store.ts:1629 `getReportSources`（只有第一頁） | 同上 | 同上 | c3 |
| 熱點成員（新） | 新 REST 路由與網頁清單 | narrow 索引；目錄另讀 `path_stats` 主鍵 | 空頁加 pending（帶原游標） | c4 |
| bench 與等值 | scale.bench.mjs:355–368、read-paths.bench.mjs:2055、equivalence/cases.mjs:649、690 | 同產品入口 | 量測前先追平，斷言 completeness 是完整 | 各提交 |

`SELECT *`：`packages/storage/src` 有 21 行（rep-p26-directory-merge、rep-p26-path-baseline 都數過），沒有一行讀這兩張投影表；框架的 `sliceOf` 依 `PRAGMA table_info` 讀欄。刪 `rename_from_path` 不影響任何 `SELECT *`。

#### 每個讀者讀哪些欄與索引

| 讀者 | 索引 | 讀的欄 |
|---|---|---|
| 6a key 明細、統計、注意紀錄 | `idx_session_paths_key` | `key_hash`、`key_head`、`project_id`、`path_key`、`session_id`、`completed_at`、`session_walk_seq`、`verification_status`、`file_count` |
| 6a 拼法 | 同上（M2 後） | 加 `path_exact` |
| 6a exact | `idx_session_paths_exact` | `exact_hash`、`project_id`、`path_exact` 與上列的值欄 |
| 6b 排名 | `path_stats` 主鍵（或排名索引） | 四個值欄、`path_key` |
| 6b 預覽、hints 30 天、檔案成員 | `idx_session_paths_narrow` | `session_id`、`completed_at`、`session_walk_seq`、`verification_status`、`path_exact` |
| hints 總數 | `idx_session_paths_key` | `role` |
| 6c 期間 | `idx_sessions_project_voided_completed`、`session_paths` 主鍵 | `key_head`、`role`、`file_count`、`path_key`、`verification_status`、`completed_at` |
| 目錄成員 | `path_stats` 主鍵、narrow | `path_key` |

沒有讀者的欄：`rename_from_path`（建議刪）；`confirmed` 等 6f。



### 給實作者的邊界清單

**先做**
- 查 `WorkReport`、`getContext` 回應放 completeness 的欄位；數 bench 在 S、M、L 的 `path_stats` 列數，代進排名索引的式子。
- 每個入口：試追在交易外，狀態與所有讀取在同一個 `runReadTransaction`。

**必測（後面是抓它的錯版）**
- 四種狀態各一：沒有狀態列、版本較低、版本較高、有 `''` walk ⟹ 不執行讀投影的敘述（用敘述計數斷言）、回 pending ← 「重建中回殘缺的列」「版本較高當成目前」。
- 落後：佇列有一筆未套用的作廢 ⟹ 該 Session 不列出、回應是 pending ← 「落後仍報完整」「不核對事實」。
- 略過列在本專案、在別的專案、`project_id` 是 NULL ← 「略過讓所有專案不完整」「NULL 查不到」。
- 試追：寫入後立刻讀是完整的；別的連線握著寫鎖時讀取不等待、回 pending；讀交易內呼叫不丟錯 ← 「試追會等鎖」「試追開始重建」。
- 6a：接上素材的 driver，20 組測資、序列、18 個錯版照跑；`unsupported` 清空。
- 明細步數在 1,000 與 20,000 筆相等；統計 ≤ 35·n_path + 500；續頁不跑統計（敘述計數）← 「續頁重算總數」「游標用位移」。
- 候選序列：`a.ts:12` 存成檔名時照字面命中；只有 `a.ts` 時退讓命中；`exact` 不退讓 ← 「一律去後綴」。
- 游標：v1、別的模式、別的路徑、別的專案都回 `invalid_cursor`；重建前拿的 v2 游標重建後照用。
- 6b：六筆同刻時預覽 = 成員清單前五；20 檔計入、21 檔不計入；兩個專案同路徑同計數的順序（#657）← 「預覽用 session_id」「寬 Session 進統計」。
- 6c：同一筆 Session 改同目錄兩檔算一次；根目錄 `.`；`src/sub`、`src/sub0.ts`、`srcx/`；跨時區的期間邊界 ← 「目錄用 path_stats 相加」「不跳子目錄」。
- 成員：素材的 12 個錯版；`|P| = 20,000` 與 20,001 兩種做法逐頁相同；翻頁中換做法游標照用。
- 掃描：三個讀者檔案不再出現 `search_paths`、`normalizePath`；`Req` 常數等於敘述裡的投影表擁有者（P2-r）。

**不做**
- 舊路退路、兩代表、排名索引（式子成立才建）、目錄統計表、日桶表、成員清單的總數、伺服器端的進度通知、落後時的精確再過濾、為「試追完到開讀交易之間別人剛好寫入」加機制（回 pending 即可）。



## 必做
1. 原型照規格寫。凡是規格沒講清楚、要自己猜的地方，逐條列出你的猜法：那就是規格的洞。
2. 隨機歷史至少五萬步，走產品自己的寫入入口（finalize、更正、作廢、還原、永久刪除、匯入、專案暫停與恢復），隨機讓投影停在目前、落後、重建中、有略過、版本較高五種狀態再讀。斷言：回報完整 ⟹ 答案等於真值；不完整時不得列出已作廢或已刪除的 Session；不可讀時沒有執行任何讀投影表的敘述。
3. 分頁：檔案歷史（兩種模式）、檔案成員、目錄成員逐頁接起來等於真值，沒有重複、沒有遺漏；頁與頁之間插入寫入、重建、作廢；六筆同刻。
4. 試追：別的行程握著寫鎖時讀取不等待；時間上限到了就停並回 pending；兩個連線同時試追；讀交易內呼叫不丟錯。
5. 成本：明細在 1,000 與 20,000 筆步數相等；其他句子對照規格裡的上限式。量產品現行讀者在同一份資料的步數與時間，列成對照（這是要給使用者看的加速證據）。
6. 規格的每個錯版實際改壞，確認會變紅。
7. 特別懷疑：注意紀錄從 recent 最後一筆往舊走時同刻的邊界；統計與明細在續頁不一致；候選退讓選到「只有作廢紀錄」的字面路徑；`exact` 與 `key` 的游標互用；全期檔案熱點在多專案合併時的決勝；期間界線用毫秒整數與文字瞬間的差；目錄兩種驅動在 20,000 與 20,001 的切換；提示讀當頁 JSON 時與投影推導的規則是否同一支。

## 已定案，不當成發現
大小寫不同的兩個檔案共用一個 key；存檔值裡的行號與專案名前綴不去掉；超過 2,000 個檔案的 Session 不列入並標不完整；20 檔以上的 Session 不進熱點；全期目錄分組的成本隨資料成長；統計隨該路徑的筆數線性；毫秒級時間窗。

## 必讀清單
packages/storage/src/projector/{projector,maintenance}.ts；packages/storage/src/store.ts 的 syncIndexForRead 與它的呼叫處；file-history-service.ts；熱點的服務與查詢；packages/storage/src/query/ 的游標與分頁；素材三個分支的 README。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（projector、projector-concurrency 測試；p24 原型）：增量 = 重建、重建中斷、版本並存；缺：讀者在每一種狀態的答案（本檔全部）。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 90 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔；只推 `docs/experiments/p26-readers/` 到自己的分支 `claude/p26-readers`（不推別的分支、不開 PR）、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。原型、真值與歷史產生器放進那個資料夾，附 README（指令、SHA、限制）；commit 訊息不寫模型名稱。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 p26 讀者規格」：第一行「H <n> M <n> L <n>」與結論（規格可以實作／改哪一條後可以實作／停止並改設計）；每個發現的主張、位置、重現指令、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
