# Phase 2 設計第二版：紅隊處置（主會話 12-22，優先於 advice-p2-design-v2.md 與 phase-2-plan.md 的對應段落）

來源：S/redesign/rt-p2-v2-design.md（H 0 M 4 L 7，基準 49522ac1）。M1–M4 主會話已重跑 keep／ppi／idx／agg，全部重現。

## 新的不變式（取代原文）
1. 重建列舉：`enumerate(p) = owners(F) ∪ owners(P)`，兩個依擁有者鍵排序的流做有序合併，O(|F|+|P|)。不依賴佇列與回收的正確性。（M1）
2. 重建開始的同一個交易寫 `{stored_version := code_version, state := building, build_cursor := NULL}`；游標有效 ⇔ 游標屬於 stored_version。（M2）
3. 投影的表與索引只由編號 migration 建立與改變；執行期沒有 DDL。（M3；計畫 P2-3 步驟 1 原本就這樣寫）
4. `disabled ⇒ 該投影擁有的表全空`，在停用的交易內重設。（M4）
5. 投影版本升高 ⇒ schema 版本升高（附編號 migration），舊程式由現有 schema 寫入閘門擋下。

## 拿掉（在數萬列沒有好處，只為 200 萬列合成規模存在）
- 執行期建移索引與 `index:<n>` 階段。
- 聚合分片、`agg` 階段與設計 5.2 的式子；重建＝同一條逐擁有者規則跑一遍。
- 較高投影版本的分支（U5 消失；代價寫進發行說明：更新後不能再用舊版開啟）。
- 「還原等情況仍截斷」的例外；`db:redact` 仍先清空。
- `neighbour_voided = 0` 部分索引先不建，欄位保留。
- 維持不用路徑字典。理由改為「少一套生命週期」；「大小一樣」改成「差約 1 MiB 以內」。
保留 `path_stats`（拿掉會讓 200 萬列熱點變成數秒，違反 D2-4）。

## 留給 P2-0 用正式 DDL 比較
- 輸入群組加 walk，對 trigger 直接展開受影響擁有者。判定：展開的單次持鎖在真實規模 ≤ T_unit，且關聯雙向與匯入成本不超過登記值 → 用 trigger，拿掉群組機制；否則用群組。
- 快取與 checkpoint 設定納入重建比較（裁決第二份第二節原本就要求）。

## L
- L1 先用 `octet_length` 擋再解析。L2 `pathExact` 先做 `toWellFormed()`。L3、L4 改正敘述。L5 過渡規則：`search_paths` current ⇔ `search_dirty` 為空。L6 由第 5 條不變式消掉。L7 已由紅隊補上逐列比對。
- P2-6f 回復時要把全部 Session 重新標髒，寫進該步的回復說明。
- 覆蓋標示更正：beads#8782、崩潰恢復改成「由不變式 1–3、5 加測試覆蓋，待實作」；beads#7666 改成「待量測」。

## 完整度（使用者 12-22）
`∃ 被略過的 Session 可能影響答案 ⟹ 不得回報 complete`；依 projection_skips.project_id 判斷範圍，不加機制。

## 必加測試（P2-3）
有超過 K 的 Session 時，檔案歷史、熱點、相關工作各回報不完整；範圍外的專案仍可回報完整；升級時佇列有已刪文件；重建到一半又升版；重建期間另一行程開啟資料庫；停用後永久刪除；6 MB 以上改名清單。

## 裁決題
U1、U2、U3、U4 給使用者（待裁決第 15 項）；U5 由工程決定。
下一步：使用者答覆後更新 phase-2-plan.md，再做 P2-0（A5 之後）。A4、Node 升級、A5 合併後只重查受影響項目。

## 補充（12-22 21:00，來自 P2-0 喚醒與崩潰素材 8647da82）
- 不同程式版本的行程並存：不加規則。每片都要在寫鎖內先過 `SchemaWriteGate.assertCompatible`，加上「投影升版 ⇒ schema 升版」（CI 檢查），舊行程寫不進去。收到 DATABASE_SCHEMA_CHANGED 就停掉排程，不是設 pending 重試。證明：S/repro-p20wake/gated/。
- `pending` 初值 = true：data_version 只能比較同一連線的兩次讀取，剛開啟的行程必須先看一次佇列。
- 片數上界：`S = R·(max(1, ⌈U/B⌉) + h) + Σ_g ⌈W_g/B⌉`，P2-0 用它驗收「會追平且會停」，不用時鐘。
- 推進投影時一律從事實重算，不累加差值；重複套用才只是浪費。

## 關聯順序（12-22 21:20，來自 cloud/review-p20-adjacency.md；主會話核對產品程式後裁定）
- **對外順序不變：連結頁、路徑、圖依 `link_walk_seq`，跨 relation。** 做法是現行 `query/link-candidates.ts` 的多路合併：每個 relation 一段鍵範圍，`UNION ALL … ORDER BY walk_seq`，游標只存 `link_walk_seq`。投影只有三段（parent、child、related），比現在的四段少。成本 ≤ 3·(limit+1) 列，與關聯數無關。主鍵 `(node, relation, link_walk_seq)` 與部分索引都不改；v2 第 6 節「給連結頁」要讀成「每段一個範圍再合併」。不加 `(node, link_walk_seq)` 索引：多一個索引只省常數 3。
- 不得用 `(relation, walk_seq)` 當游標：移除後重連會取回原 walk_seq，但 relation 可變，會重複或漏列。
- 時間線的關聯列改成 `(neighbour_start_key, link_walk_seq)` 是計畫 P2-7(b) 早已定的合約變更（游標第 4 版），不是漏洞。接上素材時，時間線的真值要改用新順序，並另外保留「集合與現行相同」的比對。
- `is_anchor` 定義在計畫 3.10（這一端較舊），所以依賴**兩端**的完成時間與 Session `walk_seq`。「每列只描述對方」只適用 `neighbour_*` 欄。`session_link_inputs` 展開到兩個方向，兩列都會重算，結果正確；Session 的 `walk_seq` 寫入後不變，不進依賴欄位，但推導要讀。
