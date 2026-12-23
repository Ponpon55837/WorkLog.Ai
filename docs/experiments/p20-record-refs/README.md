# record_refs 引用投影：盤點與獨立驗收素材（#659 P2-5）

只有測試素材，沒有改產品。起點 `03ad2e7f`，Node v24.24.0、SQLite 3.54.1、linux x64。

要驗的不變式：設 F 是目前的事實列，T(F) 是直接從 F 算出的引用集合，R 是投影表。任何事實變更順序之後，待處理歸零時 `R = T(F)`（六欄主鍵與 project_id 都相同）；而且對每個目標 d，`refsTo(d)` 各頁串起來等於 `{e ∈ T(F) | e.dst = d}`，明細、總數、成員集合一致。

## 怎麼跑

先 `pnpm install --frozen-lockfile && pnpm build`。結束碼：0 沒有差異、1 有差異、2 沒有差異但有「未涵蓋」的步驟。

| 指令 | 證明什麼 | 耗時 |
| --- | --- | --- |
| `node docs/experiments/p20-record-refs/run-inventory.mjs` | 正式 schema 的每一欄都判過一次；判為「不是引用」的欄位在實際資料裡沒有出現任何紀錄的 id；寫入點的行號真的有那個寫入。加 `--table` 印出下面的表 | 1 秒 |
| `node docs/experiments/p20-record-refs/run-cases.mjs` | 21 個案例，每一步都和真值比，最後再和手寫的邊比（也驗真值本身） | 2 秒 |
| `node docs/experiments/p20-record-refs/run-sequences.mjs` | 24 個種子、各 120 步的隨機順序，含做到一半的推導與翻頁途中寫入 | 11 秒 |
| `node docs/experiments/p20-record-refs/run-mutants.mjs --part 1/3`（2/3、3/3 可同時跑） | 20 個錯版都變紅，對照組不變紅 | 各約 30 秒 |
| `node docs/experiments/p20-record-refs/run-current-readers.mjs` | 產品現在的讀者少答什麼 | 1 秒 |

## 檔案

| 檔案 | 內容 |
| --- | --- |
| `world.mjs` | 用現有產品的 store 寫事實；`raw`、`moveSession`、`reverseFeedback` 用 SQL，造的是只有匯入、舊版或損壞才會有的狀態 |
| `truth.mjs` | 真值：從事實列用一般迴圈算出邊與 `refsTo` 的答案，不呼叫任何產品推導 |
| `reference-driver.mjs` | 參考模型：TEMP 觸發器標記擁有者，`step` 用 SQL 重算那個擁有者。議題號碼借用產品的 `issueSpansIn`（從 dist 子檔案匯入，套件入口沒有匯出）；真值那邊另寫 |
| `check.mjs` | 比對邊與每個目標在三種頁面大小下的 `refsTo` |
| `cases.mjs`、`sequences.mjs` | 案例與隨機順序 |
| `inventory.mjs` | 每一欄的判斷 |

## 接上正式投影

1. 新增 `<名字>-driver.mjs`，匯出 `Driver`：`static open()`、`world`、`writeFact(fact)`、`step(limit)`、`snapshot()`、`refsTo({ dstType, dstId, limit, cursor })`、`close()`。`world` 直接用 `new World()`，投影讀它的 `world.db`。
2. `step` 回 `{ outcome, pending }`，`snapshot` 回 `{ outcome, pending, edges }`；做不到的回 `{ outcome: "unsupported" }`，會列為未涵蓋。
3. 跑 `run-cases.mjs --driver <名字>` 與 `run-sequences.mjs --driver <名字>`，腳本都不用改。
4. 段落的 slot 這裡用序號（頁面 `"0"`、報告 `"risks:0"`）。正式版若用別的鍵，只要改 `truth.mjs` 與 `cases.mjs` 的那一段。

## 真值的規則

- 只有「這筆引用本身被收回」才沒有邊：`session_links.removed_at`、`knowledge_feedback.reversed_at` 有值。來源整筆作廢、封存、被取代、被拒絕，邊都留著，由讀取時判斷。
- 待處理項目從下一步拿掉後，產品只把它標成 `not_needed`，列還在，所以邊也還在。
- 讀不懂的 JSON 或不是陣列，當作沒有引用；同一欄裡讀得懂的部分照算。同一段落重複引用同一目標只有一條邊。
- 議題號碼一律寫成 `#整數`：`#0571` 等於 `#571`，`#10-#12` 展開成三個（寬度上限 50，和產品一致），`/issues/N` 與 `/pull/N` 也算。

## 設計的漏洞與待決定

沒有改設計，參考模型照下面括號裡的做法才成立。

1. **連結的標記不能只帶那一列的 id。** 最小反例：A→B 有連結 L，永久刪除 B，L 隨外鍵一起消失。佇列裡只有「L」時，邊的主鍵是 (session, A, …, B)，表裡沒有擁有者欄位，找不到該刪哪一條。（參考模型的標記帶刪除前的兩個 Session id；錯版「a deleted link leaves no mark」示範少了這個標記會留下舊邊。）
2. **連結邊的 project_id 來自來源 Session，不在連結那一列。** 最小反例：A→B，A 換專案，連結列沒有變，邊的專案就過期。（參考模型在 Session 的 project_id 改變時標記它的外連結。產品目前沒有任何寫入會改既有 Session 的專案，匯入是在插入時就對應好；要這樣改只能用 SQL。）
3. **slot 用標題當鍵會撞。** 最小反例：產品接受同一頁有「Rules」與「rules」兩段都引用 A；標題正規化成小寫後兩條邊變一條。用序號不會撞，但前面插入一段時序號會移動，所以 slot 不是不可變的鍵。（`refsTo` 依 (role, src_type, src_id) 分頁，slot 收在項目裡。）
4. **project_id 必須可以是 NULL。** 全專案報告的 `report_summaries.project_id` 是 NULL；用 `(project_id, …)` 索引查某專案時也查不到它們。
5. **`dst_seen_version` 目前永遠是 NULL。** 設計的角色裡沒有一個事實列記著目標的版本。有記的是整理提案的依據與整理請求的項目，它們沒有角色；頁面段落的 `sourcedThrough` 是時間基準。
6. **`#N` 沒有儲存庫。** 最小反例：`https://github.com/x/other/issues/571` 與本專案的 `#571` 得到同一個目標；兩個專案各自的 `#571` 也是。查詢時至少要用來源的 project_id 分開。設計也沒有寫 issue 這個角色讀哪些文字；這裡照產品現況只讀 `outstanding_items.text`。
7. **角色不足**：見「缺口」。最該補的是 `outstanding_cleanup_proposal_evidence.session_id`（待審時已經會擋下永久刪除）與 `outstanding_item_events.actor_session_id`、`knowledge.last_confirmed_session_id`（作廢那個 Session 時沒有角色能回答）。
8. 知識頁沒有「頂層清單」這種欄位，只有段落；「段落引用了頂層清單沒有的 Session」只會發生在報告，而且產品寫入時會拒絕；匯入不檢查，實測會照收（段落重複列同一個 Session 也照收，壞掉的 JSON 則會擋下）。

## 引用欄位盤點

從 migration 後的 `sqlite_schema` 列出 493 欄：17 欄有角色、8 欄是缺口、64 欄是引用但應排除、404 欄不是引用（逐欄列在 `inventory.mjs` 的 `NOT_A_REFERENCE`）。資料掃描時 404 欄中有 159 欄有值，其餘只憑 schema 與程式碼判斷。寫入點只記檔名，檔案都在 `packages/storage/src/`；「匯入」指 `project-data-transfer.ts`。

### 有角色（17 欄）

| 表.欄位 | 內容形狀 | 寫入點 | 現在的讀者 | src_type / role / slot | 擁有者 | 備註 |
| --- | --- | --- | --- | --- | --- | --- |
| `knowledge.session_id` | 純 id，刪除時 SET NULL | knowledge-service.ts；匯入 | Session 詳情、countKnowledgeBySession、圖譜 | knowledge / source / '' | knowledge |  |
| `knowledge.supersedes_id` | 純 id，無外鍵 | knowledge-service.ts；匯入 | 取代鏈、時間線 | knowledge / supersedes / '' | knowledge | dst_type=knowledge；目標不存在時仍留著 |
| `knowledge_pages.sections_json` | JSON 內巢狀：[].sourceSessionIds[] | knowledge-page-service.ts；匯入 | pagesCitingSessions、頁面的來源核對 | knowledge_page / section_source / 段落序號 | knowledge_pages | 同欄的 sourcedThrough 是時間基準，不是 id 也不是目標版本 |
| `report_summaries.source_session_ids_json` | JSON 陣列 | report-synthesis-service.ts；匯入 | 呈現資格、專案刪除 | report / summary_source / '' | report_summaries |  |
| `report_summaries.themes_json` | JSON 內巢狀：[].sourceSessionIds[] | report-synthesis-service.ts | 報告呈現（檢查在頂層清單內） | report / section_source / themes:序號 | report_summaries |  |
| `report_summaries.highlights_json` | JSON 內巢狀：[].sourceSessionIds[] | report-synthesis-service.ts | 報告呈現（檢查在頂層清單內） | report / section_source / highlights:序號 | report_summaries |  |
| `report_summaries.verification_json` | JSON 內巢狀：[].sourceSessionIds[] | report-synthesis-service.ts | 報告呈現（檢查在頂層清單內） | report / section_source / verification:序號 | report_summaries |  |
| `report_summaries.comparison_json` | JSON 內巢狀：[].sourceSessionIds[] | report-synthesis-service.ts | 報告呈現（檢查在頂層清單內） | report / section_source / comparison:序號 | report_summaries |  |
| `report_summaries.risks_json` | JSON 內巢狀：[].sourceSessionIds[] | report-synthesis-service.ts | 報告呈現（檢查在頂層清單內） | report / section_source / risks:序號 | report_summaries |  |
| `report_summaries.decisions_json` | JSON 內巢狀：[].sourceSessionIds[] | report-synthesis-service.ts | 報告呈現（檢查在頂層清單內） | report / section_source / decisions:序號 | report_summaries |  |
| `report_summaries.next_steps_json` | JSON 內巢狀：[].sourceSessionIds[] | report-synthesis-service.ts | 報告呈現（檢查在頂層清單內） | report / section_source / next_steps:序號 | report_summaries |  |
| `knowledge_candidates.session_id` | 純 id，刪除時 SET NULL | knowledge-candidates.ts | 候選清單 | candidate / candidate_source / '' | knowledge_candidates |  |
| `knowledge_feedback.session_id` | 純 id，隨 Session 刪除 | knowledge-service.ts | 知識可信度 | feedback / feedback_evidence / '' | knowledge_feedback | reversed_at 有值就不是引用 |
| `session_links.related_session_id` | 純 id，隨 Session 刪除 | session-record-service.ts | listSessionLinks | session / link_related、link_continues / '' | session_links | removed_at 有值就不是引用 |
| `session_links.session_id` | 純 id，隨 Session 刪除 | session-record-service.ts | listSessionLinks | （上一列的 src_id） | session_links | 邊的來源端；這一端的專案決定 project_id |
| `outstanding_items.source_session_id` | 純 id，隨 Session 刪除 | outstanding-item-service.ts；匯入 | 待處理清單 | outstanding_item / source / '' | outstanding_items |  |
| `outstanding_items.text` | 文字內的號碼 | outstanding-item-service.ts；匯入 | 同議題提示（outstanding-item-relevance.ts） | outstanding_item / issue / '' | outstanding_items | dst_type=issue |

### 缺口（8 欄）

| 表.欄位 | 內容形狀 | 寫入點 | 現在的讀者 | 擁有者 | 說明 |
| --- | --- | --- | --- | --- | --- |
| `knowledge.last_confirmed_session_id` | 純 id，無外鍵 | knowledge-service.ts | 知識可信度、審查指紋 | knowledge | 「哪個 Session 確認了這條知識」；作廢它時沒有角色能回答 |
| `knowledge.review_json` | JSON 內巢狀：sessionId | knowledge-service.ts | 待核對提示 | knowledge | 被哪個 Session 反駁；與同一次的 contradicted 回饋重疊，可由回饋列回答，建議確認後改列排除 |
| `knowledge_feedback.knowledge_id` | 純 id，隨知識刪除 | knowledge-service.ts | 知識可信度 | knowledge_feedback | 回饋的對象；feedback_evidence 只有 Session 那一端，查不到「誰回饋了這條知識」 |
| `knowledge_candidates.knowledge_id` | 純 id，刪除時 SET NULL | knowledge-candidates.ts；agent-review-service.ts | 候選清單 | knowledge_candidates | 候選被接受成哪條知識 |
| `knowledge_candidates.overlaps_json` | JSON 內巢狀：[]{type,id} | knowledge-candidates.ts | 候選審查 | knowledge_candidates | 指向知識或另一個候選；設計的 dst_type 沒有 candidate |
| `session_decisions.knowledge_id` | 純 id | session-decision-service.ts；agent-review-service.ts | 決策清單 | session_decisions | 決策整理成哪條知識；src_type 也沒有 decision |
| `outstanding_item_events.actor_session_id` | 純 id，無外鍵 | outstanding-item-service.ts；outstanding-cleanup-service.ts；匯入 | closedBy、結案紀錄 | outstanding_item_events | 哪個 Session 結掉這個項目；作廢它時沒有角色能回答 |
| `outstanding_cleanup_proposal_evidence.session_id` | 純 id | outstanding-cleanup-service.ts | 整理提案、永久刪除的阻擋條件 | outstanding_cleanup_proposal_evidence | 提案的依據；待審時產品已用它擋下永久刪除，是現在就有後果的引用 |

### 排除（64 欄）

| 表.欄位 | 內容形狀 | 寫入點 | 現在的讀者 | 理由 |
| --- | --- | --- | --- | --- |
| `knowledge.references_json` | JSON 陣列，自由文字 | knowledge-service.ts | 知識內容 | 人寫的檔案或網址，沒有 id 形狀；若要收議題號碼，設計須先寫明 |
| `knowledge_candidates.references_json` | JSON 陣列，自由文字 | knowledge-candidates.ts | 候選內容 | 同上 |
| `evidence.reference` | 自由文字 | store.ts | Session 詳情 | 檔案、commit 或網址；若要收議題號碼，設計須先寫明 |
| `knowledge_pages.checked_through_session_id` | 純 id，刪除時 SET NULL | knowledge-page-service.ts | 新 Session 數 | 讀到哪裡的位置游標，不是內容依據 |
| `knowledge_pages.covered_through_session_id` | 純 id，無外鍵 | knowledge-page-service.ts | 新 Session 數 | 讀到哪裡的位置游標，不是內容依據 |
| `knowledge_page_versions.page_id` | 純 id | knowledge-page-service.ts | 版本清單 | 頁面自己的歷史列 |
| `knowledge_page_versions.sections_json` | JSON 內巢狀：[].sourceSessionIds[] | knowledge-page-service.ts | 版本比對 | 歷史版本：算進來就會把已更正的引用當成現在的（錯版 6） |
| `knowledge_audit.knowledge_id` | 純 id | knowledge-service.ts | 知識歷史 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `knowledge_audit.before_json` | JSON 內巢狀 | knowledge-service.ts | 知識歷史、撤回確認 | 歷史版本：算進來就會把已更正的引用當成現在的（錯版 6） |
| `knowledge_audit.after_json` | JSON 內巢狀 | knowledge-service.ts | 知識歷史 | 歷史版本：算進來就會把已更正的引用當成現在的（錯版 6） |
| `report_synthesis_requests.source_session_ids_json` | JSON 陣列 | report-synthesis-service.ts | 整理請求、待注意清單 | 凍結的整理輸入：請求當時選了哪些，不是結論的依據；完成後由成品自己的引用回答 |
| `knowledge_candidate_requests.source_session_ids_json` | JSON 陣列 | knowledge-candidates.ts | 整理請求、候選積壓 | 凍結的整理輸入：請求當時選了哪些，不是結論的依據；完成後由成品自己的引用回答 |
| `metadata_backfill_requests.source_session_ids_json` | JSON 陣列 | metadata-backfill-service.ts | 回填請求 | 凍結的整理輸入：請求當時選了哪些，不是結論的依據；完成後由成品自己的引用回答 |
| `report_summaries.request_id` | 純 id | report-synthesis-service.ts | 整理請求 | 成品到請求的來歷，請求不是設計的目標 |
| `report_summary_replacements.replaced_id` | 純 id | report-synthesis-service.ts | 目前版本 | 報告對報告的版本鏈；設計沒有 dst_type=report，也沒有人問 |
| `report_summary_replacements.replaced_by_id` | 純 id | report-synthesis-service.ts | 目前版本 | 同上 |
| `report_presentations.summary_id` | 純 id | report-presentation-service.ts | 報告呈現 | 報告自己的呈現列；state_json 只有段落鍵 |
| `knowledge_candidates.request_id` | 純 id | knowledge-candidates.ts | 整理請求 | 成品到請求的來歷 |
| `knowledge_candidates.review_request_id` | 純 id | agent-review-service.ts | 審查請求 | 成品到請求的來歷 |
| `session_decisions.session_id` | 純 id，隨 Session 刪除 | session-decision-service.ts | Session 詳情 | Session 自己的子列（隨它串聯刪除），是組成部分，不是引用 |
| `session_decisions.review_request_id` | 純 id | agent-review-service.ts | 審查請求 | 成品到請求的來歷 |
| `outstanding_item_events.item_id` | 純 id | outstanding-item-service.ts | 結案紀錄 | 項目自己的歷史列 |
| `outstanding_item_events.cleanup_request_id` | 純 id | outstanding-cleanup-service.ts | 結案紀錄 | 來歷 |
| `outstanding_item_events.cleanup_proposal_id` | 純 id | outstanding-cleanup-service.ts | 結案紀錄 | 來歷 |
| `agent_review_request_items.item_id` | 純 id（種類看 item_kind） | agent-review-service.ts | 審查請求 | 凍結的整理輸入：請求當時選了哪些，不是結論的依據；完成後由成品自己的引用回答 |
| `agent_review_request_items.source_session_id` | 純 id | agent-review-service.ts | 審查請求 | 凍結的整理輸入：請求當時選了哪些，不是結論的依據；完成後由成品自己的引用回答；由項目自己的來源複製 |
| `agent_review_request_items.knowledge_id` | 純 id | agent-review-service.ts | 審查結果 | 審查產生的知識；成品自己記著 |
| `agent_review_request_items.request_id` | 純 id | agent-review-service.ts | 審查請求 | 請求自己的列 |
| `agent_review_request_items.submission_id` | 純 id | agent-review-service.ts | 審查請求 | 請求自己的列 |
| `agent_review_submissions.request_id` | 純 id | agent-review-service.ts | 重送判斷 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `agent_review_submissions.results_json` | JSON 內巢狀 | agent-review-service.ts | 重送時回同一答案 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `agent_review_requests.completion_pages_json` | JSON 陣列（slug、標題） | agent-review-service.ts | 完成摘要 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `outstanding_cleanup_request_items.item_id` | 純 id | outstanding-cleanup-service.ts | 整理請求 | 凍結的整理輸入：請求當時選了哪些，不是結論的依據；完成後由成品自己的引用回答 |
| `outstanding_cleanup_request_items.source_session_id` | 純 id | outstanding-cleanup-service.ts | 整理請求 | 凍結的整理輸入：請求當時選了哪些，不是結論的依據；完成後由成品自己的引用回答；由項目自己的來源複製 |
| `outstanding_cleanup_request_items.text` | 文字內的號碼 | outstanding-cleanup-service.ts | 整理請求 | 凍結的整理輸入：請求當時選了哪些，不是結論的依據；完成後由成品自己的引用回答；是 outstanding_items.text 的複本 |
| `outstanding_cleanup_request_items.request_id` | 純 id | outstanding-cleanup-service.ts | 整理請求 | 請求自己的列 |
| `outstanding_cleanup_request_items.examined_submission_id` | 純 id | outstanding-cleanup-service.ts | 整理請求 | 請求自己的列 |
| `outstanding_cleanup_proposals.request_id` | 純 id | outstanding-cleanup-service.ts | 整理提案 | 請求自己的列 |
| `outstanding_cleanup_proposals.request_item_id` | 純 id | outstanding-cleanup-service.ts | 整理提案 | 請求自己的列 |
| `outstanding_cleanup_proposals.submission_id` | 純 id | outstanding-cleanup-service.ts | 整理提案 | 請求自己的列 |
| `outstanding_cleanup_proposal_evidence.proposal_id` | 純 id | outstanding-cleanup-service.ts | 整理提案 | 提案自己的列 |
| `outstanding_cleanup_submissions.request_id` | 純 id | outstanding-cleanup-service.ts | 重送判斷 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `agent_read_audit.session_ids_json` | JSON 陣列 | agent-read-audit-service.ts | 讀取紀錄 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `agent_read_audit.knowledge_ids_json` | JSON 陣列 | agent-read-audit-service.ts | 讀取紀錄 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `agent_read_audit_records.audit_id` | 純 id | agent-read-audit-service.ts | 讀取紀錄 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `agent_read_audit_records.record_id` | 純 id（種類看 record_type） | agent-read-audit-service.ts | getAgentReadsForRecord | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `void_audit.target_id` | 純 id（種類看 target_type） | session-record-service.ts | 作廢歷史 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `void_audit.session_id` | 純 id | session-record-service.ts | 作廢歷史 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `session_deletion_audit.session_id` | 純 id | session-deletion-service.ts | 刪除稽核 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `knowledge_page_deletion_audit.page_id` | 純 id | knowledge-page-deletion-service.ts | 刪除稽核 | 稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少 |
| `attention_preferences.source_id` | 純 id（種類看 kind） | attention-service.ts | 待注意清單 | 使用者的稍後提醒設定，不是引用 |
| `evidence.session_id` | 純 id，隨 Session 刪除 | store.ts | Session 詳情 | Session 自己的子列（隨它串聯刪除），是組成部分，不是引用 |
| `raw_snapshots.session_id` | 純 id，隨 Session 刪除 | store.ts | Session 詳情 | Session 自己的子列（隨它串聯刪除），是組成部分，不是引用 |
| `session_diagrams.session_id` | 純 id，隨 Session 刪除 | diagram-service.ts | Session 詳情 | Session 自己的子列（隨它串聯刪除），是組成部分，不是引用 |
| `session_summary_updates.session_id` | 純 id，隨 Session 刪除 | session-record-service.ts | Session 詳情 | Session 自己的子列（隨它串聯刪除），是組成部分，不是引用 |
| `session_verification_updates.session_id` | 純 id，隨 Session 刪除 | session-record-service.ts | Session 詳情 | Session 自己的子列（隨它串聯刪除），是組成部分，不是引用 |
| `session_work_summary_updates.session_id` | 純 id，隨 Session 刪除 | session-record-service.ts | Session 詳情 | Session 自己的子列（隨它串聯刪除），是組成部分，不是引用 |
| `work_events.session_id` | 純 id，隨 Session 刪除 | server-facts.ts | Session 詳情 | Session 自己的子列（隨它串聯刪除），是組成部分，不是引用 |
| `work_events.details_json` | JSON，自由內容 | server-facts.ts | Session 詳情 | 工作歷史事件的附註；下面的資料掃描沒有在裡面看到 id |
| `related_work_paths.doc_id` | 純 id | related-work-service.ts | 相關工作 | 可重建的衍生資料，由別的事實算出；再推導一次就重複 |
| `related_work_dirty.session_id` | 純 id | 觸發器 | 相關工作 | 工作佇列的項目，處理完就沒有意義 |
| `search_chunks.doc_id` | 純 id | search-repository.ts | 搜尋 | 可重建的衍生資料，由別的事實算出；再推導一次就重複 |
| `search_paths.doc_id` | 純 id | search-repository.ts | 搜尋 | 可重建的衍生資料，由別的事實算出；再推導一次就重複 |
| `search_dirty.doc_id` | 純 id | 觸發器 | 搜尋索引 | 工作佇列的項目，處理完就沒有意義 |

可能含 `#N`、但設計沒說要不要讀的文字：`sessions.title`、`sessions.summary`、`sessions.work_summary_json`、`session_decisions.text`、`knowledge.title`、`knowledge.body`、`knowledge_pages.sections_json` 的內文、`evidence.reference`。

## 現在的讀者少答什麼

同一組測資，14 筆引用指向 Session A（`run-current-readers.mjs`）：

| 問題 | 產品現在 | 真值 | 差異 |
| --- | --- | --- | --- |
| 作廢前的影響預覽 | 沒有；作廢視窗只有固定說明與理由欄（`RecordVoidDialog.vue`） | 14 筆 | 9 筆沒有任何讀者說得出來：候選、回饋、待處理項目、4 份報告（其中兩份各有兩種角色） |
| `pagesCitingSessions` | 1 張知識頁，不說是哪一段；只看同專案的知識頁 | 1 張、2 個段落 | 少段落；不含報告 |
| #571：作廢會影響哪些頁與報告 | 作廢後才看得出：1 頁變成待核對，3 份報告不能呈現 | 作廢前就能列出這 4 個 | 報告完全沒有預告。真值多出 1 份原本就不能呈現的報告，#571 要用呈現資格濾掉 |
| #567：來源更正後要複查哪些段落 | 報告照常呈現，沒有提示 | 3 份各有 1 個段落，另有 1 份只到報告層（3 份之中有 1 份本來就不能呈現） | 全部沒有答 |
| 永久刪除 A 之後 | 知識頁仍查得到；報告沒有讀者 | 7 筆留著 | 報告的 6 筆沒有答 |

`refsTo` 只給候選集合：#571 要再套「目前版本」與「現在可呈現」，#567 要再套更正時間。

## 裁定（12-23，P2-5 實作時照這裡，不照上面括號裡的參考做法）

唯一規則：`edges = f(擁有者那一列)`，而且 `(src_type, src_id)` 就是擁有者。

1. 第 1、2、4 點同一個根因。關聯改由 `session_link` 擁有，`src_id` 是連結的 id，兩端各一條邊；刪除標記只帶連結 id 就找得到舊邊。`project_id` 只在擁有者那一列有這個欄位時才存，否則 NULL，要用時在讀取時接。接正式投影時，`truth.mjs` 與 `cases.mjs` 的連結邊照這條改寫，並重驗連結轉向、刪一端、移除後恢復。
2. 第 3 點：slot 用段落序號，分頁鍵是 `(role, src_type, src_id)`。
3. 第 5 點：不建 `dst_seen_version`，沒有事實供應它。
4. 第 6 點：議題的身分是 `(project_id, #N)`，只讀 `outstanding_items.text`。別的儲存庫的同號會誤中，只影響「可能相關」的提示，是已知限制。
5. 第 7 點：新增三個角色：整理提案依據、項目結案者、知識確認者。其餘五欄沒有讀者在問，列為排除。
6. 第 8 點：不加檢查，由 `refsTo` 看得見。
