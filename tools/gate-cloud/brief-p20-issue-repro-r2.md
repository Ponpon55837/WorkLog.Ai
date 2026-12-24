# 任務：七題重現素材照定稿規則更新（#659 P2-0，雲端）

輪次：P2-0 問題重現素材 第 2 輪｜產品改動：無

不變式範圍：全部（#658、#637、#571、#567、#527、#638、#582 每一題的定稿公式，以由事實直接算出的真值判斷）

共用狀態：無（只改實驗素材，沒有兩個寫入者）
欄位讀者：不新增資料庫欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*" -- docs/experiments/p20-issue-repro`。

## 原則與證據
S/redesign/brief-principles.md 的重點：第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼；能刪就刪。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭與 redesign/ 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
依據：S/redesign/ruling-p2-issue-rules.md（裁定）、S/redesign/advice-p2-issue-rules.md（逐題定稿）、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md、S/redesign/research-p2-issue-rules.md；WI 查詢 S/wi-q/f-p2v2.out。
盤點：S/redesign/research-p2-prestart-inventory.md。變動 W2、W6、W8、W9 的處置：都是 Phase 1 出口批次新增的寫入點；本任務只讀結果、不接投影，不受影響，正式接變更佇列時由主會話逐一核對。
補充裁決：獨立真值、手寫預期已覆蓋（docs/experiments/p20-issue-repro 的 truth.mjs 與 cases）；影子比對已覆蓋（同資料夾的 driver）；缺：定稿規則的邊界值與錯版 → 本任務交付。
外部前例裁決：與本任務無關的不重做；增量等於重建已覆蓋（p20-sqlite-diff）。

基準：e43dcda44644f856e8dd4472ae608ef6ecd5be49（分支 claude/p20-issue-repro）
分支：claude/p20-issue-repro-r2，從基準開。資料夾只限 `docs/experiments/p20-issue-repro/`。**不改產品、不提修法。**

## 要改什麼
1. `truth.mjs`：`changedSources` 與 `changedPageSources` 的 `>` 改成 `>=`，並納入作廢／還原事件（照 #567 公式）；`eventsHolding` 對齊五欄；`pagesHolding` 加每頁前 2 段與剩餘數、前 5 頁與剩餘數、排序；補 #638 的 `preview(s)` 與 #637 的 `L`、`take(5, L)`。
2. `cases/567.mjs` 拿掉 `undecided`：作廢後還原要提示。加 `t = T`、只有 `requested_at`、只改關聯三例。
3. `cases/527.mjs`：加「標題與缺口都命中時標示是 gaps」、`listSessionsPage` 入口。
4. `cases/637.mjs`：加「6 筆同時刻，預覽等於清單前五」與錯版「預覽用 session_id 排」；目錄成員同一條式子。
5. `cases/571.mjs`：加錯版「沒查完卻回 0」；加同頁多段算一次、已作廢再問的實際回應（只記錄，不判對錯）。
6. `cases/638.mjs`：沒搜尋字時的預覽排序、1／共 N；`cases/582.mjs`：第 5、6 頁、第 2、3 段、空頁不列。
7. README「還沒決定的產品規則」整段換成定稿公式。
8. 三件開工前要補核的事，實跑後把答案寫進 README：匯入是否保留 `started_at` 與 `content_updated_at` 原值；已作廢再作廢回什麼；`focusedContext` 與真值在固定種子的隨機資料上是否一致（不一致就印最短資料）。
9. 每個新增的斷言在基準上該紅的要以斷言失敗，不是拋例外；每題的錯版仍要全部抓到；控制組全綠。
10. 改完再把資料夾複製到 30d3c955d59b61ec116296dbfa428c51a5af3133（分支 claude/exit-feedback，另開工作樹並建置）跑一次，列出和基準不同的結果。不要把那一版的檔案提交。

## 逐題定稿（規則以本節為準；裡面的程式行號以基準為準重找）
#637 的目錄成員不靠索引次鍵，由各路徑的清單做 k 路合併；素材只驗答案，不驗索引。

## 逐題定稿

### #658 檔案歷史
- **規則**：一次回應裡的敘述分兩類。
  - 明細（最近 N 筆、注意紀錄、摘要、每筆的未結項數）：傳回 Node 的列數、送回 SQLite 的 ID 數、SQL 次數都只隨頁大小。
  - 統計（總數、各驗證狀態、廣泛變更、有決策、未結項數、首末日期）：在 SQLite 內算完，只回一列。內部步數可隨 `n_path` 線性成長，不可隨專案裡其他路徑成長。
  - 續頁不跑統計敘述（基準的續頁 `fileHistoryPage` 本來就不回 totals）。
- **和計畫對齊**：#659 內文第 285 行、P2-6 a 的「None may grow」留給明細敘述；統計另立一條 `成長比 ≤ 筆數比`。#659 內文 P2-0 那一段已寫「總數與 Session 摘要分開量測」，所以只是把 P2-6 a 的驗收句補上主詞，不是改裁定。
- **為什麼不用存的計數**：`path_stats` 只數 `file_count ≤ 20` 的有效 Session；檔案歷史的統計含廣泛變更、各狀態、決策、未結項，要存就得多一張投影或多五個欄位。索引計數較單純。
- **計畫文字要更正**：P2-6 a 寫「index-only count」。`withDecisions` 與 `pendingItems` 要接別的表，`verification_status`、`file_count` 也不在 `idx_session_paths_path` 裡，所以不是 index-only，是「同一個前綴上的 SQL 內聚合」。要不要加覆蓋欄位，照 3.6 原訂由量測決定。
- **邊界值**：0 筆；剛好一頁；一頁加一筆；同檔名的其他路徑 1,000 與 20,000（統計與明細都不變）；同一路徑 1,000 與 20,000（明細不變、統計 ≤ 20 倍）；注意紀錄全是 passed（最壞情況走完整條路徑，算在統計那一類）。
- **素材**：`cases/658.mjs` 的三個計數不用改；README 那句未決改成上面兩類。

### #637 熱點成員
- **規則**：`M(熱點) = { s：有效 ∧ 專案已追蹤 ∧ file_count ≤ 20 ∧ 在期間內 ∧ 碰過這個檔案（或這個目錄直接底下的檔案）}`，每筆 Session 一次。清單 `L` 依 `(completed_at↓, walk_seq↓)`，預覽是 `take(5, L)`，總數是 `|M|`，也就是熱點列上已顯示的數。
- **研究說對的**：基準的預覽用 `completed_at DESC, session_id`（`hotspot-repository.ts:93`，已核），檔案歷史用 `walk_seq DESC`（`file-history-service.ts:330`，已核）。只加續頁會出現「預覽的第五筆不在清單第一頁」。預覽要一起換。
- **游標**綁專案、路徑鍵、分組方式（檔案／目錄）、第一頁算出的期間起訖兩個瞬間。
- **廣泛變更的列**：`file_count` 不在路徑索引裡，走訪會經過被排除的列。沿用 keyset 既有的工作量上限與 `partial`，不另設機制。
- **目錄**一起做：同一條式子，只差 `path_key` 換 `dir_key`，同一筆 Session 的多列在索引上相鄰，串流時相鄰去重。前提是 M1。
- **邊界值**：5 筆（無續頁）、6 筆；6 筆同一時刻；20 檔計入、21 檔不計入；根目錄 `.`；同一 Session 改同目錄兩檔只算一次；跨午夜續頁期間不動。
- **素材**：加「6 筆同時刻，預覽 = 清單前五」；錯版「預覽用 session_id 排」。

### #571 作廢前的影響
- **定義域**：`預覽(X) 有答案 ⟺ 作廢(X) 會被接受`。X 已作廢或專案未追蹤時，回作廢本身會回的結果，不列清單。研究建議的「還原後可恢復 N 份」是還原的影響預覽，題目沒要，不做。
- **頁**：`頁(X) = { p：p.project = X.project ∧ version > 0 ∧ 現行段落引用 X }`，同頁一次，附章節。總數精確（引用 X 的邊數有限，逐列核對專案）。
- **報告**：`報告(X) = { r：現行 ∧ 引用 X ∧ r 可呈現 }`。X 有效時「可呈現」等於「其他來源全部有效且專案可讀」，所以式子不必看 X 的狀態，預覽打開期間 X 被別人作廢也不會答錯。
- **報告的數量不能用索引計數**：引用 X 的邊包含不能呈現的報告，數出來就洩漏了它們的存在，違反 #659 內文第 287 行。P2-7 a 的「exact totals from an index count」只適用於頁；報告的 N 是逐份核對過的數量。
- **說法兩態**：

| 狀態 | 說法 |
|---|---|
| 查完 | 「N 份」；只有這時能說 0 |
| 沒查完（投影整理中、達工作量上限、讀取失敗） | 「目前找到至少 N 份」，後面接原因 |

  研究分三態；我併成兩態加原因，因為使用者能做的事一樣。失敗不可說成整理中，這點保留在原因文字。
- **邊界值**：0；一頁加一筆；同頁多段算一次；舊版引用、現行版沒有不列；同時引用 X 與另一筆已作廢來源的報告不列也不計數；全專案報告引用 A 與暫停專案的 B；取消後零寫入。
- **素材**：`impactOf` 不用改；加「沒查完時不得回 0」的錯版。

### #567 報告來源異動
- **規則**：
  - `T = request.started_at ?? request.requested_at`
  - `t(s) = s.content_updated_at ?? s.updated_at`
  - `異動(s) ⟺ t(s) ≥ T ∨ ∃ void_audit e：e.target = s ∧ e.occurred_at ≥ T`
  - 區塊標記：`標(b) ⟺ b.sourceSessionIds ∩ 異動 ≠ ∅`；報告層每筆來源只算一次。
- **不宣稱內容不同**：報告只存來源 ID，沒有當時的內容（已核 `report_summaries` 欄位）。草案的「內容等價」沒有東西可比，研究的 A→B→A 反例也成立。所以文字只說「有異動，請複查」。
- **作廢後還原、內容沒變：要提示，不必問使用者**。三個依據都在既有行為與資料裡：知識頁對同一件事已有 `source_restored_after_save`，而且用的就是 `void_audit` 的 `>=`（已核）；題目的建議方向寫明要比對「作廢／還原事件」，驗收也點名這個案例；`void_audit` 與它的索引已存在，不加欄位。原因文字和內容更新分開寫（「曾作廢後還原」），數量仍是每筆來源一次。不提示的話，同一筆來源在知識頁有警告、在報告沒有。
- **只要兩態，不需要「無法確認」**：`request_id` 是 NOT NULL 外鍵，`requested_at` 是 NOT NULL（已核 `schema-migrations.ts:870`、`database-schema.ts:98`），所以 T 一定存在。只有 `requested_at` 時起點較早，只會多報、不會漏報。文字跟著起點走：「整理開始後」或「提出整理後」。研究把後者叫「無法確認」，我不採，因為它其實確定「請求後有異動」。
- **等號算異動**：同一毫秒分不出先後。知識頁已用 `>=`（`knowledge-page-service.ts` 的 `source.content_updated_at >= baseline`，已核）。`truth.mjs` 的 `changedSources` 與 `changedPageSources` 都用 `>`，要改成 `>=`。
- **什麼算內容**：沿用 `touchSession({ content })` 的既有區分（已核 `session-record-service.ts:582`），不另訂清單。標題、檔案算；只改關聯不算。
- **成本**：一句 SQL 走來源清單，逐筆主鍵查 `sessions`、用 `idx_void_audit_session` 查事件，只回有異動的列。不需要 `record_refs`，所以不必等 P2-5。
- **匯出**：標題下一行，前後各一個空行；沒有異動時一個字都不加（`cases/567.mjs` 的控制組靠這個）。
- **邊界值**：`t = T`；只有 `requested_at`；Agent 讀第一頁後更正；存檔後更正；只改關聯；作廢後還原；2、201、10,000 筆來源；新版本用自己的 T。

### #527 缺口命中
- **規則**：
  - 每條缺口是一個 chunk，欄位 `gaps`，權重等於 `workSummary`（題目的對照組就是把同一句寫進 `workSummary.verification`；使用者不必複寫兩欄）。
  - `gaps 命中 ⟹ matchedIn[0] = gaps ∧ excerpt 取自缺口`。排序鍵從「強度」改成「（是不是 gaps，強度）」。
- **為什麼這樣就夠**：`work_search` 只回 `matchedIn[0]`（`context-recall-service.ts:759`，已核），`work_recall` 留前 4 個（`apps/mcp/src/server.ts` 的 `RECALL_MATCHED_IN_LIMIT = 4`，已核）。缺口排第一，兩邊都截不掉。研究另外要在摘錄前加「未驗證範圍」字樣；有了欄位標示就不必再改摘錄文字與字數預算。
- **同類入口**：Session 清單的文字搜尋是另一套 `instr` SQL（`session-repository.ts:822–836`，已核，不含缺口），命令選單用它。要一起加，並把 `verification_json` 算進那一段的位元組上限。這正是 P2-8 `SEARCH_FIELDS` 涵蓋測試要擋的事。
- **草案理由更正**：基準沒有 `SEARCH_FIELDS`（已核），它是 P2-8 才有的名稱。
- **邊界值**：`gaps` 為 `[]`、沒填、非陣列；同詞也在標題（一筆、標 gaps）；清空後舊詞搜不到；作廢、永久刪除、匯入；遮罩後的文字。
- **素材**：`cases/527.mjs` 加「標題與缺口都命中時標示是 gaps」、加 `listSessionsPage` 入口。
- **退場條件照題目**：retrieval-quality 退步就先拿掉權重，再退就只留清單搜尋與標示。

### #638 報告來源證據
- **規則**：`E_s = { e：type ∈ {verification, note, closing} }`，一個集合，三個入口共用。
  - 有搜尋字：`evidence = filter(q, build(E_s 全部))`。也就是把「先選一筆再比對」改成「先比對再選」，比對那一段不動。
  - 沒搜尋字：每筆 Session 一筆 `preview(s) = argmax_{e∈E_s}(origin ≠ 'server', type = verification, occurred_at, id)`，並帶 `N_s = |E_s|`；`N_s > 1` 時顯示「1／共 N 筆」。
- **研究的反例成立，而且今天就有**：伺服器在開工時寫 `note`（`start-source.ts:39`、`segment-base.ts:35`，已核），時間最早，所以基準的「第一筆」常常就是伺服器的制式句子。改成最新，又會被「標題已更新。」（`session-record-service.ts:1165`，已核）蓋掉。
- **為什麼要「驗證優先」**：Agent 沒給時間的事件全部共用存檔時間（`insertEvent` 的 `event.occurredAt ?? fallbackOccurredAt`，已核），事件 ID 是隨機 UUID。同一次存檔的事件只比時間等於隨機挑。
- **我和研究不同的地方**：研究把伺服器事件從預覽與 N 都排除，全是伺服器事件時不顯示。我把它放進排序鍵的第一位：一個集合、N 沒有兩種算法、也沒有「全是伺服器事件」這個分支。
- **邊界值**：0 筆（沒有事件項）；1 筆（不寫共 N）；全部同時刻；只有伺服器事件；搜尋字只命中 Session 標題。
- **素材要對齊一件事**：既有比對看 `label、detail、reference、sessionTitle、projectName` 五欄。有搜尋字時，標題命中的 Session 會列出它全部事件；`truth.mjs` 的 `eventsHolding` 只看 `summary`。隨機比對若產生標題含搜尋字的資料會不一致，真值要照五欄寫，或情境避開。
- **已知限制**：匯入的列 origin 是 `unverified`，分不出原本是不是伺服器寫的，預覽可能選到。

### #582 命令選單搜知識頁
- **成員**：已追蹤專案、`version > 0` 的頁；頁名含搜尋字，或 `focusedContext(p, q)` 有段落。頁內讀取和命令選單用同一支比對，選單點進去看到的段落就是頁內讀取會給的段落。
- **排序**：`(頁名命中↓, 最高段落分數↓, updated_at↓, id)`。分數就是 `focusedContext` 已算的命中詞數。
- **草案的前提不成立**（已核）：命令選單兩個查詢都是 `pageSize: 5`，Knowledge 依 `updated_at DESC, walk_seq DESC`（`knowledge-repository.ts:334`），沒有相關度可沿用。上限 5 可以沿用，排序要新訂。
- **上限**：5 頁、每頁 2 段（題目寫的）；超過寫「還有 N 頁／N 段」。讀取時每頁都比對過，N 是精確的。
- **空頁不列**：題目寫「現行頁名」，`truth.mjs` 已排除 `version = 0`。每個專案都有同名的預設頁（`DEFAULT_PAGES`，已核），列進來會用同一個頁名佔滿 5 格。草案與研究都要列，我不採；真值也因此不用改。
- **引用已作廢來源的頁**：照列，帶既有的 `needsReview`。只對回傳的 5 頁算。
- **怎麼讀（M2）**：建議讀取時掃現行頁，宣告在 `READ_BUDGETS`，沿用 Session 清單搜尋的位元組上限與 `partial`。一頁正文上限 8,000 字、12 段（`knowledge-page-limits.ts`，已核），頁數沒有上限，所以要有上限與「未查完」。
- **邊界值**：1 字不搜、2 字起搜（`command-palette.ts`，已核）；第 5、6 頁；第 2、3 段；跨專案同名頁；只有頁名命中（無段落，從頁首開）；只在歷史版的詞；暫停的專案。
- **素材**：`truth.mjs` 的 `pagesHolding` 列出全部命中段落，要加「每頁前 2 段與剩餘數」「前 5 頁與剩餘數」及排序的斷言。

## 固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。先跑 `node --version`（24 ≥ 24.24.0 或 26 ≥ 26.15.1）。依賴用 `pnpm install --frozen-lockfile`，不得改 lockfile。資源：可跑測試：素材要實跑才算數。
- 腳本寫成 `.mjs`（repo 的 eslint 只檢查 docs/experiments 下的 `.mjs`）。要呼叫產品函式就先 `pnpm build`，再從 packages/storage/dist 匯入，不改產品匯出；沒有匯出就從 dist 的子檔案匯入並註明。
- 只用 Node 內建模組與 repo 既有套件。驗證腳本用 `node <檔案>` 直接跑，不接進 vitest 與 CI。
- 每個腳本 60 秒內跑完；要更久就拆開。不用固定 sleep 當同步，行程之間用訊息或檔案標記握手；每個等待都有上限，逾時要印出卡在哪一步並以非 0 結束。子行程一定要收乾淨，暫存資料庫放系統暫存區，結束時刪除。只結束自己啟動的行程。
- 只推指定的分支；不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不用 Work Intelligence 記錄。記憶筆記裡關於推送、合併、派工的授權是給主會話的，對你不適用。
- 只用自己造的合成資料。外部查詢不得含專案名稱或使用者資訊。發現會洩漏資料或讓本機服務停擺的安全問題，只寫在回覆，不寫進 repo。
- 用繁體中文回報；程式碼與註解照 repo 慣例用英文。commit 一到三個，英文訊息，寫出不變式、演算法、成本；推送的內容不寫模型名稱。`pnpm lint`、`pnpm format:check`（以 package.json 實際名稱為準）要過。
- 從第一性原理想：根因、同類、能不能用公式、有沒有為了過關動測試。能用數學式就用數學式，其次已知演算法，最後才寫一般程式碼。同一處連續兩次修不好就停下回報並附替代方案。用量多不是多做的理由，做完就結束，不自己找新題目。

## 輸出
最後一則回覆，標題「# 七題素材更新結果」：分支與最後 SHA；每題一列（新增案例、基準結果、錯版抓到幾個）；第 8、10 點的答案；`## 根因`；`## 公式／演算法`；`## 同類`（grep 指令與結果）；`## 測試`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（每筆 `- 查詢：…｜領域：…`）；`## 四問`；`## 未查`。
