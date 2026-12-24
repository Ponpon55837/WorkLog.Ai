# 紅隊兼原型：第二份產品投影 record_refs（誰引用了誰）的規格（#659，P2-5）

輪次：p25-record-refs 設計紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審下面這份規格，還沒有產品程式）

共用狀態：無（框架的共用狀態已用模型窮舉並審過；這裡只審推導式與讀法）

基準：81de43ecf52b0fd04c66fb27afb81e0b79e2898d
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-projector-r2（投影框架在 packages/storage/src/projector/，玩具投影在 tests/helpers/projector-toy.ts，改動佇列在 migration 76）。
素材：claude/p20-record-refs（舊列形的真值與案例；列形已改，只借寫入點清單與歷史產生器）。

## 目的
實作前把規格的洞找完。用**真的框架與真的 schema** 在實驗資料夾寫原型投影（不進產品清單），另外獨立寫一份真值（直接從事實表算，不共用推導程式），用隨機歷史比對。原型之後給實作者參考。

## 規格（要打破的主張）


```
收(欄位 c)     ⟺ ∃ P2-7 或第三階段的讀者問「給目標 d，哪些來源經由 c 引用 d」 ∧ c 不是單一 id 欄
                （單一 id 欄 ⟹ 事實表的 B-tree 索引就是反查，交易內精確，沒有落後）
種類由 src_type 決定：knowledge_page → 目標是 Session；report → Session；outstanding_item → 議題
ids(v)         = v 裡 typeof = string ∧ 長度 ≥ 1 的元素（id 不做正規化，位元組相等才相等）；其餘元素略過，skips ∋ invalid_json
issueNumbers(t)= { n : ISSUE_REFERENCE 命中 } ∪ { a..b : ISSUE_RANGE 命中 ∧ a < b ∧ b − a ≤ 50 }      n 以 Number 讀，#0571 = 571
issueKey(p, n) = p ‖ '#' ‖ 十進位(n)             n 只有數字，所以從最後一個 '#' 切回去是單射，專案 id 含 '#' 也不撞

derive(e)：只讀 e 自己那一列
  列不存在                               ⟹ rows = ∅，skips = ∅
  octet_length(輸入欄) > B                ⟹ rows = ∅，skips = {oversized}（不解析）          B = 1,048,576
  JSON 解析失敗、不是陣列                  ⟹ rows = ∅，skips = {invalid_json}；JSON 是 null ⟹ rows = ∅，skips = {json_null}
  knowledge_page ：D = ⋃ 段落 ids(段落.sourceSessionIds)；段落不是物件或該鍵不是陣列 ⟹ 略過該段，skips ∋ invalid_json
  report         ：D = ids(source_session_ids_json)
  outstanding_item：status ≠ 'pending' ⟹ D = ∅；否則 D = { issueKey(project_id, n) : n ∈ issueNumbers(text) }
  |D| > K                                ⟹ rows = ∅，skips = {oversized}                     K = 10,000
  rows = { (e.type, e.id, d) : d ∈ D }；skips 的 projectId = 該列的 project_id（全專案報告是 NULL）

靜止時：record_refs = ⋃ derive(r)，r 走遍三張擁有者表。Session、連結、專案的任何寫入都不改這張表。

頁(X)        = { p : ('knowledge_page', p.id, X) ∈ record_refs }
報告候選(X)   = { r : ('report', r.id, X) ∈ record_refs }；現行與可呈現在讀取時逐份核對，候選的列數不得當答案
項目(P, n)    = { i : ('outstanding_item', i.id, issueKey(P, n)) ∈ record_refs }
讀法          = idx_record_refs_dst 上 (dst_id = ?, src_type = ?) 的一段，依 src_id；分頁鍵 = src_id
完整(型別 t, 範圍 Π) ⟺ 目前(record_refs) ∧ ¬∃ projection_skips(name = 'record_refs' ∧ entity_type = t ∧ (project_id ∈ Π ∨ project_id IS NULL))
K            = ⌊T_unit ÷ c_row⌋ = ⌊150 ms ÷ 15 µs⌋ = 10,000（也等於產品的 REPORT_SOURCE_SESSION_LIMIT）
占比          = 與 advice-p24 同一句：Σ dbstat.pgsize ÷（page_count × page_size），建完、checkpoint 之後量
合計門檻       Σ 投影 ÷（事實 + Σ 投影）≤ 0.2 ⟺ Σ 投影 ≤ 事實 ÷ 4
```

```sql
CREATE TABLE record_refs (
  src_type TEXT NOT NULL CHECK (src_type IN ('knowledge_page', 'report', 'outstanding_item')),  -- 擁有者的佇列型別，原字串
  src_id   TEXT NOT NULL,                                                                        -- 擁有者的 id
  dst_id   TEXT NOT NULL,                             -- Session id，或 issueKey(專案, 號碼)；是哪一種由 src_type 決定
  PRIMARY KEY (src_type, src_id, dst_id)
) WITHOUT ROWID;
CREATE INDEX idx_record_refs_dst ON record_refs(dst_id, src_type, src_id);
```

投影定義：`name "record_refs"`、`entityTypes ["knowledge_page", "report", "outstanding_item"]`、`tables ["record_refs"]`、`aggregates []`、`sourceKeys` 三個型別都是 `[{ type: "src_type", id: "src_id" }]`、沒有 `expand`、沒有 `onDifference`。`enumerate` 依序走三張表，各自 `id` 升冪 keyset，位置是 `<表序號>:<id>`。


**1 引用清冊。** 20 個有角色的欄位（盤點來自 p20 素材 README，寫入點同該表；反查索引用 `git grep "CREATE.*INDEX"` 對基準的 database-schema.ts 核過）。

| # | 表.欄位 | 今天怎麼反查 | P2-7／第三階段的反查讀者 | 收？ |
|---|---|---|---|---|
| 1 | `knowledge.session_id` | `idx_knowledge_session_active` | 無新讀者 | 不收 |
| 2 | `knowledge.supersedes_id` | `idx_knowledge_supersedes` | 無 | 不收 |
| 3 | `knowledge_pages.sections_json` 的 `sourceSessionIds` | `pagesCitingSessions` 讀專案全部頁再解析 | 7a-1、7a-2（頁）、`page_freshness` 展開、由檔案找頁 | **收** |
| 4 | `report_summaries.source_session_ids_json` | 專案刪除用 `json_each` 掃全部報告 | 7a-2（報告） | **收**（超過 20% 時第一個刪） |
| 5–11 | 報告七個段落欄的 `sourceSessionIds` | 無 | 無。呈現時要求段落來源 ⊆ 頂層清單（report-presentation-service.ts `base`），不在清單內的報告本來就不能呈現；#567 讀報告自己那一列 | 不收 |
| 12 | `knowledge_candidates.session_id` | 沒有索引，也沒有反查 | 無（通用的「誰引用」頁不做） | 不收 |
| 13 | `knowledge_feedback.session_id` | `idx_knowledge_feedback_session_occurred` | 第三階段的可信度讀回饋表 | 不收 |
| 14–15 | `session_links` 兩端 | `idx_session_links_from_walk`、`_to_walk` | 7b 讀 `session_adjacency` | 不收 |
| 16 | `outstanding_items.source_session_id` | `idx_outstanding_items_session` | 7c 的來源候選走 `idx_outstanding_items_project_status` | 不收 |
| 17 | `outstanding_items.text` 裡的議題號碼 | 2,000 筆窗口內逐筆跑正規式 | 7c | **收**（只收 `pending`） |
| 18 | `knowledge.last_confirmed_session_id` | 沒有索引；永久刪除時 `UPDATE … WHERE last_confirmed_session_id = ?` | 無。第三階段把確認回填成回饋列（ruling-p3-derived-gaps 第 2 點） | 不收 |
| 19 | `outstanding_item_events.actor_session_id` | `idx_outstanding_item_events_actor` | `closedBy` 已用這個索引 | 不收 |
| 20 | `outstanding_cleanup_proposal_evidence.session_id` | `idx_outstanding_cleanup_evidence_session` | 已裁定不換（reader-scope 第 3 節） | 不收 |

- 與 ruling-p20-record-refs 第 7 點（新增三個角色）不同：那三欄的理由是「有讀者在問」，但問的讀者都已有事實表索引（19、20），或讀者後來沒排進任何一張卡（18）。讀取端範圍的處置比它晚，以較晚的為準。
- 投影可重建：之後真的出現新讀者，加一種 `src_type` 是升版加重建，不必現在先存。
- 未結項只收 `pending`：7c 只找待處理的。結案的項目會一直累積，收了就得在讀取時逐列跳過，成本隨歷史成長。狀態在擁有者自己那一列，不違反唯一規則。


### 每個索引對應的查詢

| 索引 | 查詢 |
|---|---|
| 主鍵 | 框架：`WHERE (src_type = ? AND src_id = ?) ORDER BY src_type, src_id, dst_id` |
| `idx_record_refs_dst` | 7a-1 `pagesCitingSessions`：每個 Session id 一次 `dst_id = ? AND src_type = 'knowledge_page'`，再接 `knowledge_pages` 主鍵過濾專案與 `version > 0`。7a-2：同一句（頁），以及 `src_type = 'report'`（候選）。7c：`dst_id = issueKey(P, n) AND src_type = 'outstanding_item' AND src_id > 游標 ORDER BY src_id LIMIT 上限+1`。第三階段：`page_freshness` 的展開與「由檔案找頁」的第二段連接。全部是覆蓋索引，不回表（實測查詢計畫 `COVERING INDEX idx_record_refs_dst (dst_id=? AND src_type=?)`） |


## 入口對照表

| 動作 | `record_refs` | 經由 |
|---|---|---|
| 知識頁存檔、部分段落更新、還原舊版、匯入 | 單一規則，只寫有變的（頁, Session） | `knowledge_page` 佇列列 |
| 知識頁只改更新請求、進度位置、標題 | 0 寫入 | 同上，差分為空 |
| 知識頁永久刪除 | 該頁的列全刪，同一交易 | `delete` 佇列列，走 P2-4 的永久刪除入口；不得裸刪 |
| 報告存檔（新的一份） | 單一規則 | `report` 佇列列 |
| 報告被新版取代 | 不動（現行與否讀取時接） | — |
| 報告隨請求或專案刪除 | 該報告的列全刪 | 連帶刪除觸發的 `delete` 佇列列（必測） |
| finalize 建立下一步、項目改文字 | 該項目的議題列 | `outstanding_item` 佇列列 |
| 項目結案、標不需要、整理提案套用 | 該項目的列全刪 | 同上（derive = ∅） |
| 項目重開 | 重新寫入 | 同上 |
| Session 作廢、還原、更正、改完成時間、改專案 | 不動 | Session 不是這個投影的型別 |
| Session 永久刪除 | 連帶刪掉的項目各自清掉，同一交易；頁與報告裡留著的 id 不動（事實也留著） | 項目的 `delete` 佇列列 |
| 刪專案 | 頁與項目連帶刪；報告的 `project_id` 變 NULL，列不變 | trigger |
| 匯入、handoff 匯入（來源或目標誰先到都一樣） | 單一規則 | 佇列 |
| 還原備份（換檔） | 清空並設為待建 | ruling-p2-prestart M6 |
| `db:redact` | 清空並設為待建（議題號碼來自文字） | M5，同一交易 |
| `projections rebuild`、升版 | 重設後由 walk 重建 | `resetProjection`、`begin` |
| 存的版本較高 | 不寫；永久刪除丟錯退回 | ruling-p23-lifecycle 第 5 項 |
| 專案改名、暫停、根搬移 | 不動 | — |


## 規格的邊界與錯版
**derive**
- 只讀擁有者那一列；不接任何別的表。值都是字串，和 SQLite 讀回來的型別相同。
- 一個擁有者內 `dst_id` 不重複（先去重再比 K）。
- 不丟錯：壞資料都走 skips；先看 `octet_length` 再解析，JSON 在 JS 解析。
- 不對 id 做 trim、轉小寫或任何正規化。

**必測（每項後面是抓它的錯版）**
- 增量 = 重建，兩個時區，隨機歷史含三種擁有者的增、改、刪 ← 「更正後舊列殘留」「只加不刪」。
- 頁把引用由 Q 改成 R，再刪 Q；來源先匯入、目標後匯入；目標永久刪除後再匯入 ← 「目標刪除時刪列」「目標不存在就不寫列」。
- 同頁兩段引用同一筆 Session：一列 ← 「每段一列」。
- 頁與報告同 id：兩者的列互不影響 ← 「擁有者不帶型別」。
- 項目 pending → completed → 重開：列消失再回來 ← 「不看狀態」「結案後留列」。
- `#0571` 與 `#571` 同一個鍵；`#10-#12` 三列；首尾相差 51 的範圍不展開；`/issues/N` 與 `/pull/N` 算 ← 「號碼照原寫法」「範圍只取兩端」。
- 兩個專案同號：兩個不同的鍵 ← 「議題跨專案查」。
- K 與 K+1；位元組剛好 B 與 B+1；超量的報告不影響頁的完整度 ← 「截前 K 列」「完整度不分型別」。
- 壞 JSON、JSON null、物件當陣列、元素不是字串、空字串 id：各自的 skip，別的擁有者不受影響。
- Session 作廢、還原、更正、永久刪除：這張表 0 寫入（永久刪除只清連帶刪掉的項目）。
- 只改頁的更新請求、只改項目的位置：0 寫入；整個歷史重播兩次，第二次 0 寫入。
- 連帶刪除（刪專案、刪報告請求）之後等於重建；原始碼掃描：`DELETE FROM record_refs` 只出現在框架的重設；三張擁有者表沒有 `REPLACE` 寫法。
- 三句讀取的查詢計畫都是 `idx_record_refs_dst` 的一段、沒有過濾項。
- 清空的前提：這張表沒有 DELETE trigger、不被外鍵參照。


## 必做
1. 原型照規格寫。規格沒講清楚、要自己猜的地方逐條列出你的猜法：那就是規格的洞。
2. 清冊：獨立重做一次「哪些欄位存了另一筆紀錄的 id 或號碼」，和表對照；對每個「不收」實際找一次有沒有產品讀者需要反查而沒有索引。
3. 隨機歷史至少五萬步，走產品自己的寫入入口（知識頁存檔與部分段落更新、報告存檔與取代、finalize 帶下一步、項目結案與重開、整理提案、永久刪除 Session／頁／專案／報告請求、匯入時來源先到目標後到），混入直接寫 SQL 的壞資料；插入重設、升版、殺掉重開。每次「目前」成立時表等於真值。
4. 三個讀者的查詢實際寫出來，和今天的產品答案逐筆比對（引用某 Session 的頁、作廢影響、提到某議題的未結項）；答案不同的，說明是規格錯還是今天的產品錯。`EXPLAIN` 只用該索引；VM 步數在 1,000 與 20,000 筆不相關資料之間不成長。
5. 議題號碼：跨專案同號、範圍寫法、前導零、程式碼區塊裡的 `#`、網址形式、超長文字；和今天的比對函式一致。
6. 大小與成本：合成資料每列位元組（dbstat）、10,000 個來源的報告一片時間、finalize 多出的語句與步數。
7. 錯版：規格列的每個錯版實際改壞，確認有歷史會變紅。

## 已定案，不當成發現
目標狀態一律讀取時判斷；沒有 slot、role；`session_links` 不進這張表；沒有讀者前不得發行；別的儲存庫同號會誤中（已知限制）；壞資料讓該型別標不完整；第三階段的展開讀法另外處理；毫秒級時間窗。

## 必讀清單
packages/storage/src/projector/{projector,maintenance}.ts；packages/storage/src/change-map.ts；migration 76；outstanding-item-relevance.ts、knowledge-page-service.ts、report-presentation-service.ts、session-deletion-service.ts；素材分支的 README。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（projector、projector-concurrency 測試，玩具投影）：增量 = 重建、P → Q → R、重建中斷；缺：本檔全部。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 90 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔；只推 `docs/experiments/p25-record-refs/` 到自己的分支 `claude/p25-record-refs`（不推別的分支、不開 PR）、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。原型、真值與歷史產生器放進那個資料夾，附 README（指令、SHA、限制）；commit 訊息不寫模型名稱。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 p25 規格」：第一行「H <n> M <n> L <n>」與結論（規格可以實作／改哪一條後可以實作／停止並改設計）；每個發現的主張、位置、重現指令、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
