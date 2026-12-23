# 裁定：record_refs（P2-5）八點（主會話自主決定，12-23）

依據：claude/p20-record-refs 90c35598，報告 redesign/cloud/review-p20-record-refs.md。
主會話重跑：案例 21/21、序列 24 種子 0 差異、錯版第 1 組 6 個全對、盤點在起點 03ad2e7f 為 rc 0。第 2、3 組錯版未重跑。
優先序：高於 phase-2-plan.md 3.8 與 P2-5；與 ruling-p20-sqlite-diff.md 第 1 點（owners(P)）一致。

## 唯一規則（第 1、2、4 點同一根因）
`edges = f(擁有者那一列)`，`(src_type, src_id) = 擁有者`。邊的每一欄只能由擁有者那一列算出。
- 關聯的擁有者是 `session_links` 的一列，不是來源 Session。改為 `src_type = 'session_link'`、`src_id = 連結 id`，兩端各一條邊（角色分 from／to，種類 related／continues 照舊）。
  刪除只帶連結 id 就能用主鍵前綴找到 O，佇列標記不必帶兩端 id，也不加擁有者欄位。另一端由讀取時接 `session_links` 取得。
- `project_id` 只在擁有者那一列本身有這個欄位時存，否則 NULL（連結、全專案報告）。Session 換專案不改寫任何邊；要專案就讀取時接。
- 欄位改為可 NULL。

## 其餘
3. slot 用段落序號。分頁鍵 `(role, src_type, src_id)`，slot 收在項目內（一筆來源有上限）。取代 P2-5 步驟 4 的鍵。
5. 拿掉 `dst_seen_version`：沒有事實欄位供應它。Phase 3 有事實時再加，投影可重建。
6. issue 目標的身分是 `(project_id, #N)`，查詢必帶專案。只讀 `outstanding_items.text`（現有唯一讀者 P2-7 c 只需要它）；計畫 3.8 的「and Session text」刪除。別的儲存庫同號會誤中：只影響「可能相關」提示，不影響任何判定，登記為已知限制。
7. 新增角色三個，都有真的在問的讀者：整理提案依據（永久刪除的阻擋）、項目結案者（計畫 P2-5 盤點已點名 resolving Sessions）、知識確認者（作廢影響）。其餘五欄沒有讀者，列排除並寫理由；`review_json` 由 contradicted 回饋回答。
8. 知識頁沒有頂層清單；「引用了清單沒有的」只用於報告。匯入照收，由 refsTo 看得見，不加檢查。

## 收進正式框架時
- 真值與案例的連結邊照上面的 src 改寫；其餘案例不動。
- 盤點的行號核對會隨程式移動變紅（在 f3fe4fba 已紅 5 列以上）：改成核對「檔案內有寫這張表這一欄」，不記行號。
- P2-5 的設計紅隊必須重驗「唯一規則」：連結轉向、刪一端、移除後恢復。

## 第 2 輪素材的裁定（主會話 12-23 10:10，優先於上文同題）
主會話重跑：36 案例、24 組序列、30 錯版、寫入量全部與報告一致。
1. 唯一規則成立：沒有一條邊需要擁有者以外的列。
2. `item_closer` 的意思是「結掉過」，條件 `source='agent' ∧ to_status ≠ 'pending'`，與 outstanding-item-service.ts 的 CLOSED_BY_SQL 對齊。「現在的結案者」由讀取端沿用 CLOSED_BY_SQL，不寫進投影。
3. 連結邊的 `project_id` 是 NULL；要依專案查或判斷跨專案，讀取時接兩端 Session。
4. 依據現在擋不擋刪除，讀取時判斷，不寫進邊。
5. 任何擁有者表不得用 REPLACE 寫入：`recursive_triggers` 關閉時不觸發刪除觸發器，會留下舊邊。目前產品沒有這種寫法；P2-5 要有來源檢查測試擋住。
