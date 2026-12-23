# 紅隊：b3 設計（請求表的合併、收斂、引用，加上舊資料的取代鏈）

輪次：b3 設計紅隊 第 1 輪｜產品改動：無

本輪不屬 Phase 2–4。

資源：可跑測試：設計要在既有素材與真實結構上驗證。在雲端自己的容器裡執行，每支腳本 ≤60 秒，一次最多兩支。Node 用官方 v26.15.1。

基準：5e2295b5ba17aea5adfc2dc8134e19727255891a（分支 claude/exit-requests-final；產品程式與 a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6 相同）。取代鏈素材在 0e60394e390553939df9e7ca674cf7df8665da85（分支 claude/exit-upgrade-writes）。

不變式範圍：全部（五張請求表的每一個寫入與匯入入口、每一個指向請求的外鍵、supersedes_id 的每一條鏈）

## 退一步
先判斷每一節該留、該縮小，或該拿掉；原則是不疊床架屋。特別看：第 1 節的「整列文字」與「狀態順序」是否都需要；第 4 節三個使用處能不能更少；第 5 節能不能由外鍵宣告直接推出而不列表。若認為方向錯了，直接寫「停止」與理由。

## 審查對象
本檔末尾的「設計全文」。它是六次裁定的合併版，請獨立讀程式，不要假設合併時沒有漏或互相矛盾。

## 已有的素材（引用即可，不重做）
`docs/experiments/exit-open-requests/README.md`、`docs/experiments/exit-request-revival/README.md`、`docs/experiments/exit-upgrade-writes/README.md`：模型、錯版、產品案例、外鍵清單、讀寫點表。

## 要打破的主張
1. **合併版沒有內部矛盾**：逐節兩兩對照。例如第 2 節「不帶進行中」遇到第 4 節「由子列推回完成」、第 1 節 `merge` 不改既有列、第 5 節 CASCADE 列跟著走時，三條規則的先後是否唯一。
2. **migration 順序**：補完成 → 收斂 → 索引 → 取代鏈，任一步前後對調會不會壞；途中失敗會不會留下半套；對 schema 31–46 的升級樣本是否都成立。
3. **唯一索引**：專案刪除（SET NULL 或 CASCADE）、全域請求、審查與清理既有的索引，是否會因新規則撞到 UNIQUE。
4. **所有寫入點**：自己重新搜尋，不沿用素材的表再核對。特別找會把列寫回進行中、直接改 project_id、或刪除請求的地方，以及匯入以外的還原與交接。
5. **預覽等於實際**：planDigest 在第 2、4、5 節之後是否仍唯一；過期計畫是否零寫入；同一檔再匯入一次是否零寫入。
6. **引用補上**：與版本秩、`changes()`、注意清單指紋的互動，補引用算不算「內容改變」。
7. **取代鏈 migration**：封存一筆已被引用、待結或有回饋的項目時，其他表的衍生狀態是否一致；FTS 與觸發器是否同步。
8. **commit 切分**：每個 commit 單獨停住時產品是否一致，並提出更好的切法。
9. **會紅的測試名單**（必做）：逐支列出，分「契約變更（依據）」與「不該紅」，含工作量帳本、升級樣本、匯入測試。

## 必須重用
盤點：S/redesign/research-exit-batch-inventory.md。前例：S/redesign/research-exit-backfill-requests-r2.md 與素材 README 的前例紀錄（LWW-element、join-semilattice、SQLite partial index）。盤點變動 RANK-tables、KEY-hash、KEY-retry、CHAIN-check、STOP-codes 的處置：都是已完成批次造成的變動，讀現在的程式即可。

## 原則與證據
- 照 S/redesign/brief-principles.md：第一性原理、不疊床架屋；能用公式就用公式，其次已知演算法，最後才是一般程式碼。四問：根因、同類、公式、有沒有動測試。
- 高、中風險要附最小反例、SHA、違反的契約、重現指令，以及該修在哪一層；先試著推翻自己的發現。毫秒級窗口只列為限制。
- 讀不到本機路徑（S/…）是正常的，必要內容都在本檔與儲存庫裡。
- 只用合成資料。不改產品、測試、基準；不推送、不留言、不開 PR、不派子代理、不建立其他工作階段。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆放完整報告，繁體中文，標題 `# b3 設計紅隊 第 1 輪`。開頭要有獨立一行「設計結論：H <n> M <n>」。依序含：發現（每項附反例與修在哪一層）、可以拿掉的機制、會紅的測試名單、給實作者的清單（檔案:行、寫入點）、`## 根因`、`## 公式與演算法`、`## 同類搜尋`（附 grep 指令）、`## 四問`、`## 主張分級`（實測／讀碼／推論）、`## 反例嘗試`、`## 與前例的差異`、`## 前例搜尋紀錄`（格式 `- 查詢：…｜領域：…`）、`## 未查`。

---
# 設計全文

這份把六次裁定收成一份，是實作與審查的唯一依據。名詞：`進行中的列` = 層 0 的列；`範圍` = 專案（`COALESCE(project_id, 0)`）。
五張表：回補 metadata_backfill_requests、審查 agent_review_requests、清理 outstanding_cleanup_requests、候選 knowledge_candidate_requests、報告 report_synthesis_requests。

## 1. 合併：全序上的 max，一個函式
- `鍵(r) = (層, 秩, 狀態順序, 整列文字)`；`秩 = max(requested_at, started_at, completed_at)`；`merge(a, b) = 鍵較大者`。
- 層：`進行中 < {failed, cancelled} < completed`。審查與候選的 failed 會用同一個 id 重開，所以它們的 failed 屬於進行中。清理舊檔的 awaiting_review 也是進行中，算計畫之前就先改寫。
- 已完成的不會變成未完成。兩邊都完成時，請求列是其中一份副本，候選與摘要的列取聯集。
- `merge` 策略不改既有列（第 4 節的補完成除外）；雙向匯入後終止列相同，只對 `newer-wins` 成立。

## 2. 匯入不帶進行中的列
- 對方進行中的請求不帶，不論本機有沒有那一筆。預覽回報未帶入的數量，預覽等於實際寫入，並納入 planDigest。

## 3. 每個範圍最多一筆進行中
- 部分唯一索引，鍵 `COALESCE(project_id, 0)`，狀態寫常值。候選含 pending、processing、failed。適用的表：回補、審查、清理、候選。報告沒有這個約定。
- 升級收斂：先跑既有逾時處理，再做第 4 節的補完成，最後每個範圍留最新建立（requested_at, id）的一筆，其餘寫成終止：回補 failed、候選 cancelled，completed_at = NULL，固定原因。
- 專案請求的 requestId 只能寫入同專案的 Session，交易內比對；不符的項目回 not_found，其餘照做。

## 4. 補完成：由子列推回，一個函式
- `完成(r) = 狀態是 completed ∨ 有候選或摘要列 ∨（審查：有項目且每項都有結論）`。
- completed_at：已有值且狀態不是 cancelled 就保留，否則取 max(子列 created_at)，審查取 max(項目結論時間)。candidate_count = 候選列數。
- 三個使用處：升級收斂前、讀入匯出檔時、匯入寫入候選或摘要之後的請求（與策略無關，算 planDigest 前就列入計畫）。

## 5. 引用請求的列：依外鍵的 ON DELETE 決定
- SET NULL（session_decisions、knowledge_candidates 的 review_request_id）：`ref' = 可用(row.ref) ? row.ref : (同一個裁決(本機, row) ? 本機.ref : NULL)`。`可用(x)` = 在本機或這次會寫入。`同一個裁決` = 狀態、裁決時間、reviewed_by、knowledge_id 都相同。同一個裁決內只會由空變有；引用不參與新舊比較。
- CASCADE（審查與清理的提交、項目、提案、證據，以及 outstanding_item_events.cleanup_request_id）：跟著請求走；請求不帶就不帶，算進未帶入數量，不算衝突。

## 6. 舊資料的取代鏈（同一批的 migration）
- 不變式：一條鏈最多一筆有效。對同專案，封存「能從另一筆不在環上的有效項目，沿 supersedes_id 走到」的有效項目。規則與 knowledge-service.ts 的 `supersededKnowledge` 相同，migration 用遞迴 SQL，另有測試證明兩者選出相同集合。
- 分岔兩筆都留；單獨的環不動；環外有效項目取代環上一筆時，走得到的整個環封存（out→c、a→c、b→a、c→b ⇒ {a, b, c}）。封存推進版本秩，沿用既有原因代碼。

## 7. commit 切分（提案，請一併審查）
1. 合併函式與計畫：第 1、2 節與預覽。
2. 引用與補完成在匯入端：第 4 節後兩處與第 5 節。
3. migration：補完成 → 收斂 → 唯一索引 → 取代鏈；第 3 節的 requestId 範圍。
限制：每個 commit 單獨停住時，五張表與引用都必須一致。

## 已知限制
- 兩台各自重試同一筆報告會得到兩個 id。報告 failed 是終止，一台逾時會關掉另一台還在做的同一筆，那邊按重試。
- complete:true 提早完成的審查被弄回進行中後推不回來；沒交出候選就完成的候選請求也看不出來。
- 清理請求完成前來源電腦就停用時，另一台少一筆狀態事件。
- 本機改過同一筆裁決的其他欄位時，引用要來回三次才補上。
