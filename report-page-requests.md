# 知識頁更新請求 第一輪回報

#654 已修好：有更新請求的知識頁，不論排在第幾張都列在待處理清單。產品分支 `claude/page-requests`，基準 `0c1a802c`。
兩件事需要裁定才算收案：任務書的「成本與總頁數無關」只有請求讀取做到（最新 200 張的既有查詢仍隨總頁數成長，本次沒改）；窗口外的請求頁即使來源也需要核對，仍顯示「已要求更新」。三個 bench 在基準上就是紅的，本次沒有更新任何登記值。資料全部是合成資料。

## 提交
- `4abee55b4200c5c517f38476fe68696ee1f8a7e4`：List every Knowledge page with an update request in the waiting list (#654)

改動：
- `packages/storage/src/knowledge-page-service.ts`：`attentionPages` 加上 `requestedPages`；窗口外的頁只在顯示中或被藏起來時才讀整列。
- `packages/storage/src/schema-migrations.ts`（併入遷移 78）與 `database-schema.ts`：部分索引 `idx_knowledge_pages_update_requested(project_id, id, update_requested_at) WHERE update_requested_at IS NOT NULL`。
- `query/window-registry.ts` 的說明；CHANGELOG 與 `docs/releases/1.8.0-notes.md` 各一則中英文。
- 測試：新增 `tests/storage/attention-page-requests.test.ts`（7 個）；`session-list-plans.test.ts` 的索引對照表加一列；`tests/helpers/schema-migration-fixture.ts` 退回遷移 78 時一併丟掉索引。

索引由誰維護：寫入、匯入時 SQLite 自動維護；升級由遷移 78 建立；已經跑過舊版遷移 78 的資料庫，或索引被丟掉的檔案，開啟時由 `NAMED_READ_INDEXES` 補回（`session-list-plans.test.ts` 逐個丟掉再重開，全量測試通過）。

## 修前紅與修後綠
指令：`pnpm exec vitest run --root . --config packages/storage/vitest.config.ts tests/storage/attention-page-requests`

修前（基準程式加新測試，當時 6 個）：`Tests 5 failed | 1 passed`。
- 199 張較新頁：通過。200 張：`expected [] to deeply equal [ 'old-request' ]`。
- 分頁：`to have a length of 250 but got 200`。
- 隨機資料第 0 輪：少了請求頁。

修後：`Tests 7 passed (7)`。

| 檢查 | 結果 |
| --- | --- |
| `pnpm build` / `typecheck` / `lint` / `format:check` / `check-unused-exports` | 全部 0 |
| storage `test:coverage` | 439 檔、6291 通過、38 略過、1 預期失敗；行 97.49% |
| server `test:coverage` | 108 檔通過、1 略過；1310 通過、15 略過 |
| mcp `test:coverage` | 89 檔、1059 通過、2 略過 |
| storage `test`，TMPDIR 53 字元 | 6319 通過、2 失敗（見下） |
| 新測試在 Node 24.24.0 | 通過（本機即此版本） |

TMPDIR 那 2 個失敗在 `tests/storage/reminder-seen-records.test.ts`「a comparison that runs out of budget」（`expected [] to have a length of 40`）。同一個 TMPDIR 單跑該檔，基準與本分支都是 `2 failed | 38 passed`；預設 TMPDIR 兩邊都是 40 通過。與本次改動無關，未查原因。

## 兩種查詢寫法與索引的實測
20,000 張頁、10 個專案、每頁 8 KB 內文，SQLite 3.54.1（Node 內建）。讀取量是新連線執行一次時 `/proc/self/io` 的 `rchar` 差值；回傳大小是結果列 JSON 的大小。

全部專案（讀取 KB／時間 ms；括號是回傳列數與 KB）：

| 寫法 | 0 筆請求 | 200 筆 | 2,000 筆 |
| --- | --- | --- | --- |
| 兩句：請求句，不加索引 | 82,436／21.8 | 83,236／21.1（200，25） | 90,436／25.3（2000，255） |
| 兩句：`(project_id, id)` 部分索引 | 8／0.0 | 1,804／0.19 | 16,256／5.7 |
| 兩句：`(project_id, id, update_requested_at)` 部分索引（採用） | 8／0.0 | 1,008／0.16 | 8,304／3.2 |
| 兩句：議題建議的 `(update_requested_at DESC, id DESC)` | 4／0.0 | 1,008／0.18 | 8,284／3.5 |
| 一句：視窗函數同時取 200 張與請求 | 559,641／270 | 559,646／270（398，3228） | 559,688／284（2180，17702） |
| 既有的最新 200 張查詢（兩句寫法都另外要跑） | 168,729／56.6（200，1618） | 168,727／55.4 | 168,705／56.6 |

單一專案（讀取 KB）：不加索引 8,272；採用索引 8～12；議題建議的索引 1,008（200 筆）、8,284（2,000 筆），因為要讀過所有專案的請求。1 筆請求時，採用索引讀 20 KB、回傳 1 列。

查詢計畫（採用寫法）：全部專案 `SEARCH p USING COVERING INDEX idx_projects_status_id (status=?) | SEARCH k USING INDEX (project_id=?)`；單一專案只差 `(status=? AND id=?)`。沒有暫存排序。

整個 `getAttention({kind:"knowledge_page", pageSize:50})`，基準 → 改後：

| 請求數 | 全部專案：列出數 | 讀取 KB | 中位 ms | 單一專案讀取 KB | 中位 ms |
| --- | --- | --- | --- | --- | --- |
| 0 | 0 → 0 | 170,186 → 170,222 | 78 → 79 | 20,384 → 20,384 | 15 → 15 |
| 1 | 0 → 1 | 170,222 → 170,254 | 80 → 85 | 20,384 → 20,388 | 15 → 15 |
| 200 | 0 → 200 | 170,226 → 171,518 | 86 → 91 | 20,380 → 20,392 | 15 → 16 |
| 2,000 | 0 → 2000 | 170,220 → 178,460 | 88 → 109 | 20,378 → 20,731 | 16 → 23 |

整個呼叫的讀取量主要是最新 200 張那一句（要排序全部追蹤頁），改前改後相同。內文只讀：預算內的 200 張（原本就讀）、窗口外正在顯示的那一頁（最多 50，一頁一次按鍵查詢）、以及被藏起來或延後的。

## 登記值差異表
只列基準與改後不同的格子。三個指令在基準與改後都以非 0 結束。

| 量測 | 項目 | 基準 | 改後 | 登記值 |
| --- | --- | --- | --- | --- |
| read-paths `--work` | `getAttention (mixed sources)` executions | 36 | 37 | 32 |
| read-paths `--work` | `recall evaluator` rows | 32,839 | 32,840 | 32,835 |
| read-paths `--work` | `recall evaluator` bytes | 2,372,976 | 2,373,163 | 2,371,852 |
| scale S | `attention` statements | 77 | 78 | — |
| scale M | `attention` executions | 91 | 92 | 235（低於上限，要求登記） |
| equivalence W,S | 沒有不同（兩邊都是 mismatched 3、forbidden 0、errors 0） | | | |

+1 次執行是新增的請求查詢。`recall evaluator` 多 1 列、187 bytes，推定是結構清單多了一個索引物件（大小吻合，未逐句確認）。

基準本來就紅的部分：read-paths 有多個案例 `vmSteps in the ledger but not measured`（本環境量不到 VM 步數），以及多個登記值不符；scale 有 14 個已知違規現在通過、`attention` 上限待登記、66/240 項未判定。

## 錯版表
每個錯版只改一處，跑新測試加 `attention.test.ts`。全部轉紅。

| 錯版 | 失敗數 | 抓到它的測試 |
| --- | --- | --- |
| 請求也套 200 上限 | 1 | 分頁超過窗口 |
| 忘了追蹤條件 | 2 | 未追蹤專案、隨機資料 |
| 沒去重 | 4 | 199／200 邊界、同頁一次、隨機資料 |
| `partial` 拿掉 | 3 | 200 邊界、隱藏延後、隨機資料 |
| 請求處理後仍留著（快取請求結果） | 2 | 處理後消失、隨機資料 |
| 隱藏的請求照樣顯示（窗口外的頁沒讀事實） | 2 | 隱藏延後、同頁一次 |
| 窗口外請求不列（即基準行為） | 6 | 多個 |
| 窗口外頁的修訂值算漏 | 1 | 同頁一次 |

第一次跑時「請求也套 200 上限」沒有紅：250 筆請求有 200 筆本來就在窗口內。已把分頁測試改成 250 筆全在窗口外。

## 四問
**根因**：`attentionPages()` 先以 `updated_at` 截到 200 張，之後才判斷 `updateRequestedAt`。該條件是存下的欄位，卻排在截斷之後。修法是請求另外先篩再取。

**同類**：見下節。

**公式**：`列出的候選 = {已追蹤且有更新請求的頁} ∪ 最新 200 張`，依頁 ID 去重；`partial ⟺ 追蹤頁數 > 200`。任務書的成本式 `O(請求數 + 200)` 只有請求那一句成立；最新 200 張那一句是 `O(追蹤頁數)`，改前就是如此。

**有沒有為了過關動測試**：沒有放寬任何斷言、上限或登記值。
- 查詢契約測試曾因我新增一句 `SELECT k.*` 而紅（`selectStar rose from 3 to 4`）。改的是產品程式（改用既有的 `findPage`），允許清單沒動。
- `session-list-plans.test.ts` 加一列是新索引的必要登記；migration fixture 加 `DROP INDEX` 是讓退版真的退掉。
- 新測試在開發中改過：非法的專案狀態值、交易巢狀、型別錯誤（動作名 `restore`），以及上述分頁案例加嚴。

## 同類
「先截斷再用已存欄位篩」。以 `LIMIT`／`slice` 文字搜尋 `packages/storage/src` 後抽讀，不是完整清查；只列不修。

| 位置 | 會不會漏 |
| --- | --- |
| `context-recall-service.ts` 約 1321–1368：召回取 20 筆（各類型混合）後才按 `type` 分 Knowledge 與 Session | 可能：某一類型可被另一類擠掉。這是排名截斷，不是待辦清單 |
| `context-recall-service.ts` 約 2078–2116：近期決定取 N 個 Session 後才丟掉空字串決定 | 只有存了空白決定時會少給 |

看過且不屬此類：`attention-service.ts` 的 `readRows`、相關待辦候選、`related-work-service.ts` 的路徑清單（條件都在 SQL 截斷前）；`work_get_context` 的知識頁待辦（`pendingForProject`）讀全部頁。

## 主張分級
- 實測過：修前紅、修後綠、錯版、查詢與整段呼叫的讀取量、三個 bench 的差異、基準的 TMPDIR 失敗。
- 由程式推得、有測試佐證：同一頁只提醒一次；窗口內外的 `sourceRevision` 相同。
- 推定：`recall evaluator` 的 +1 列來自新索引。
- 只是搜尋與抽讀：同類清單。

## 反例嘗試
- 320 輪隨機資料（3 個專案、隨機追蹤狀態、總數含 195–224、相同時間、單一或全部專案）對照「讀全部頁再篩」：請求頁集合、數量、`partial`、`available`、`examined` 都相同。隨機頁都是空頁，所以這一項不涵蓋來源核對與新 Session。
- 同一頁先有來源作廢再請求更新：窗口內顯示 `review`、窗口外顯示 `requested`，各一次，`sourceRevision` 相同，Agent 端同樣列出。
- 窗口外的請求隱藏、延後、復原；隱藏後換一次請求時間會再出現。

## 與前例的差異
- 前例（佇列的部分索引、先篩合格再套上限）照做。
- 議題建議的索引鍵是 `(update_requested_at DESC, id DESC)`。這裡以 `project_id` 開頭並帶上請求時間：單一專案不必讀別的專案的請求，且請求時間在內文之後的欄位，放進索引就不用走過內文的溢位頁。排序仍由清單層統一做。
- 驗收要求三處一致：清單與徽章數同源；Agent 端原本就讀全部頁。差別是 Agent 端能看出窗口外頁需要核對，清單只說「已要求更新」。

## 前例搜尋紀錄
本輪沒有另外搜尋網路。依據是任務書與 #654 列出的資料（SQLite partial index 文件、議題引用的佇列實作），我沒有重新開啟核對。任務書指向的 `S/` 檔案讀不到。

## 未查
- 瀏覽器或桌面 App 沒有實際操作；沒跑 e2e。
- Windows、macOS 沒跑。
- VM 步數量不到。
- 最新 200 張查詢的成本沒有改善方案的實測。
- 大量請求頁同時被隱藏時的讀取量沒量（會讀每個被藏頁的整列，與原本對窗口內頁的行為一樣）。
- TMPDIR 那 2 個基準失敗的原因。
