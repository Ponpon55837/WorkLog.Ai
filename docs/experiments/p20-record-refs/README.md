# record_refs 引用投影：盤點與獨立驗收素材（#659 P2-5）

只有測試素材，沒有改產品。第一輪起點 `03ad2e7f`，第二輪起點 `831d6fb2`；Node v24.24.0、linux x64。

要驗的不變式：設 F 是目前的事實列，T(F) 是直接從 F 算出的引用集合，R 是投影表。任何事實變更順序之後，待處理歸零時 `R = T(F)`（六欄主鍵與 project_id 都相同）；而且對每個目標 d，`refsTo(d)` 各頁串起來等於 `{e ∈ T(F) | e.dst = d}`，明細、總數、成員集合一致。

## 唯一規則

`T(F) = ⋃ { f(r) | r 是擁有者列 }`，而且每條邊的 `(src_type, src_id)` 就是 r。f 只讀 r 那一列。

因此投影的維護只有一種做法：某一列新增、修改、刪除時記下 `(表, id)`，再把 `(src_type, id)` 的邊整組換成 f(現在那一列)；列不在了就是空集合。刪除標記只需要 id，別的表怎麼變都不必重算。

- 連結：`src_type = 'session_link'`、`src_id` 是連結 id，兩端各一條邊。`link_from_related`／`link_from_continues` 指向起點（`session_id`），`link_to_related`／`link_to_continues` 指向另一端（`related_session_id`）。
- `project_id` 只在擁有者那一列有這個欄位時才存，否則 NULL（連結、全專案報告），要用時在讀取時接。
- slot 是段落序號（頁面 `"0"`、報告 `"risks:0"`）；前面插入一段時序號會移動。分頁鍵是 `(role, src_type, src_id)`，slot 收在項目裡。
- 不建 `dst_seen_version`：沒有事實供應它。
- 議題的身分是 `(project_id, #N)`，只讀 `outstanding_items.text`；`refsTo` 查議題時要帶 `projectId`。別的儲存庫的同號會誤中，只影響「可能相關」的提示，是已知限制。
- 三個第二輪的角色：`cleanup_evidence`（整理提案依據，擁有者是依據列）、`item_closer`（項目結案者，擁有者是事件列；只算 `source = 'agent'` 且 `to_status` 不是 `pending` 的事件）、`knowledge_confirmer`（知識確認者，擁有者是知識列）。其餘五個缺口沒有讀者在問，列為排除。

### 邊代表什麼，讀取時要補什麼

規則成立的條件是每個角色的意思只用那一列就說得完。以下問題要靠別的列，只能在讀取時接，不能寫進邊：

| 問題 | 為什麼一列答不出 | 最小反例 |
| --- | --- | --- |
| 現在的結案者 | 事件列只說「那一次是誰結的」；目前狀態在項目列、最後一次在別的事件列 | A 結案 → 網頁重開 → B 結案：A、B 兩條 `item_closer` 都在，產品的 `closedBy` 只看 B |
| 這份依據現在擋不擋永久刪除 | 待審在提案列、取消在請求列、「依據不是項目自己的來源」在請求項目列 | 提案已接受的依據列照樣有 `cleanup_evidence` 邊 |
| 連結屬於哪個專案、是否跨專案 | 兩端的專案在 Session 列 | alpha 的 a、beta 的 d，`d → a`：邊的 project_id 是 NULL、`crossProject` 是 false；依 `(project_id, dst_type, role)` 查某專案查不到任何連結 |
| 目標還在不在、有沒有作廢 | 目標列 | 既有行為，`refsTo` 的 `target` |

「只算現在的結案者」如果硬寫進 f，就得在項目或事件改變時重標同一項目的所有事件（錯版 27），規則不再成立。

### 標記的前提

規則只保證 f；標記漏掉仍會留下舊邊。實測：對 `session_links` 做 `INSERT OR REPLACE`（撞到唯一鍵、換了 id）時，SQLite 在 `recursive_triggers` 關閉下不觸發刪除觸發器，舊 id 的兩條邊留著。產品目前沒有對任何擁有者表做 `REPLACE`（`git grep -nE "(INSERT OR REPLACE|REPLACE INTO) +(session_links|knowledge|report_summaries|outstanding_items)\b" -- packages apps` 沒有結果）；接正式投影時不能開始這麼做。

## 怎麼跑

先 `pnpm install --frozen-lockfile && pnpm build`。結束碼：0 沒有差異、1 有差異、2 沒有差異但有「未涵蓋」的步驟。

| 指令 | 證明什麼 | 耗時 |
| --- | --- | --- |
| `node docs/experiments/p20-record-refs/run-inventory.mjs` | 正式 schema 的每一欄都判過一次；判為「不是引用」的欄位在實際資料裡沒有出現任何紀錄的 id；列出的寫入檔真的寫那張表。加 `--table` 印出下面的表 | 1 秒 |
| `node docs/experiments/p20-record-refs/run-cases.mjs` | 36 個案例，每一步都和真值比，最後再和手寫的邊比（也驗真值本身）；標 `frozen` 的步驟還要求投影一列都沒寫 | 2 秒 |
| `node docs/experiments/p20-record-refs/run-sequences.mjs` | 24 個種子、各 120 步的隨機順序，含做到一半的推導與翻頁途中寫入 | 8 秒 |
| `node docs/experiments/p20-record-refs/run-mutants.mjs --part 1/4`（到 4/4，可同時跑） | 30 個錯版都因它破壞的性質變紅，對照組不變紅 | 各約 30 秒 |
| `node docs/experiments/p20-record-refs/run-writes.mjs` | 一次寫入在投影上寫、刪幾列，和第一輪的規則並列（第一輪的參考模型從 git 讀） | 2 秒 |
| `node docs/experiments/p20-record-refs/run-current-readers.mjs` | 產品現在的讀者少答什麼 | 1 秒 |

## 檔案

| 檔案 | 內容 |
| --- | --- |
| `world.mjs` | 用現有產品的 store 寫事實；`raw`、`moveSession`、`rewireLink`、`reverseFeedback` 用 SQL，造的是只有匯入、舊版或損壞才會有的狀態 |
| `truth.mjs` | 真值：從事實列用一般迴圈算出邊與 `refsTo` 的答案，不呼叫任何產品推導或投影 |
| `reference-driver.mjs` | 參考模型：TEMP 觸發器標記列，`step` 用 SQL 重算那一列。議題號碼借用產品的 `issueSpansIn`（從 dist 子檔案匯入，套件入口沒有匯出）；真值那邊另寫 |
| `check.mjs` | 比對邊與每個目標在三種頁面大小下的 `refsTo`；漏或重複是 `refsTo`，只有順序不同是 `refsTo order` |
| `cases.mjs`、`sequences.mjs` | 案例與隨機順序 |
| `inventory.mjs` | 每一欄的判斷 |

## 接上正式投影

1. 新增 `<名字>-driver.mjs`，匯出 `Driver`：`static open()`、`world`、`writeFact(fact)`、`step(limit)`、`snapshot()`、`refsTo({ dstType, dstId, projectId, limit, cursor })`、`close()`，選配 `writes()`（累計寫入與刪除列數，`frozen` 步驟用）。`world` 直接用 `new World()`，投影讀它的 `world.db`。
2. `step` 回 `{ outcome, pending }`，`snapshot` 回 `{ outcome, pending, edges }`；做不到的回 `{ outcome: "unsupported" }`，會列為未涵蓋。
3. 跑 `run-cases.mjs --driver <名字>` 與 `run-sequences.mjs --driver <名字>`，腳本都不用改。

## 真值的其他約定

- 只有「這筆引用本身被收回」才沒有邊：`session_links.removed_at`、`knowledge_feedback.reversed_at` 有值。來源整筆作廢、封存、被取代、被拒絕，邊都留著，由讀取時判斷。
- 待處理項目從下一步拿掉後，產品只把它標成 `not_needed`，列還在，所以邊也還在。網頁編輯時事件也記著 Session，但產品不把它算成那個 Session 結的（`CLOSED_BY_SQL`），所以沒有 `item_closer`。
- 讀不懂的 JSON 或不是陣列，當作沒有引用；同一欄裡讀得懂的部分照算。同一段落重複引用同一目標只有一條邊。
- 議題號碼一律寫成 `#整數`：`#0571` 等於 `#571`，`#10-#12` 展開成三個（寬度上限 50，和產品一致），`/issues/N` 與 `/pull/N` 也算。
- 知識頁沒有「頂層清單」，只有段落；報告段落引用頂層清單沒有的 Session、同段重複列同一個 Session，匯入會照收，`refsTo` 看得見，不另加檢查。

## 寫入量

`run-writes.mjs` 實測。「寫」是參考模型實際寫、刪的列（它把動到的擁有者整組換掉）；「變」是任何寫法都躲不掉的下限，即前後兩個邊集合的差。

| 寫入 | 第一輪規則：寫 | 第一輪規則：變 | 現在的規則：寫 | 現在的規則：變 |
| --- | --- | --- | --- | --- |
| finalize：兩個下一步，其中一個含議題號碼 | +3 -0 | +3 -0 | +3 -0 | +3 -0 |
| finalize 並接續 b、套用一條知識、結一個項目 | +8 -3 | +5 -0 | +11 -3 | +8 -0 |
| 移除一條連結 | +0 -1 | +0 -1 | +0 -2 | +0 -2 |
| 刪除 Session（2 個項目、進出連結各一、1 條知識、1 個頁面段落） | +0 -6 | +0 -6 | +0 -8 | +0 -8 |

差額：每條連結由 1 列變 2 列；第二列的 +3 裡，連結多 1、確認者 1、結案者 1。

## 引用欄位盤點

從 migration 後的 `sqlite_schema` 列出 493 欄：20 欄有角色、69 欄是引用但應排除、404 欄不是引用（逐欄列在 `inventory.mjs` 的 `NOT_A_REFERENCE`）。資料掃描時 404 欄中有 176 欄有值，其餘只憑 schema 與程式碼判斷。寫入點只記檔名，檔案都在 `packages/storage/src/`；「匯入」指 `project-data-transfer.ts`。

### 有角色（20 欄）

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
| `session_links.related_session_id` | 純 id，隨 Session 刪除 | session-record-service.ts | listSessionLinks | session_link / link_to_related、link_to_continues / '' | session_links | removed_at 有值就不是引用；project_id 為 NULL |
| `session_links.session_id` | 純 id，隨 Session 刪除 | session-record-service.ts | listSessionLinks | session_link / link_from_related、link_from_continues / '' | session_links | removed_at 有值就不是引用；project_id 為 NULL |
| `outstanding_items.source_session_id` | 純 id，隨 Session 刪除 | outstanding-item-service.ts；匯入 | 待處理清單 | outstanding_item / source / '' | outstanding_items |  |
| `outstanding_items.text` | 文字內的號碼 | outstanding-item-service.ts；匯入 | 同議題提示（outstanding-item-relevance.ts） | outstanding_item / issue / '' | outstanding_items | dst_type=issue |
| `knowledge.last_confirmed_session_id` | 純 id，無外鍵 | knowledge-service.ts | 知識可信度、審查指紋 | knowledge / knowledge_confirmer / '' | knowledge | 最後一個確認它的 Session |
| `outstanding_item_events.actor_session_id` | 純 id，無外鍵 | outstanding-item-service.ts；outstanding-cleanup-service.ts；匯入 | closedBy、結案紀錄 | item_event / item_closer / '' | outstanding_item_events | 只算 source='agent' 且 to_status 非 pending 的事件；意思是「結掉過」，不是「現在的結案者」 |
| `outstanding_cleanup_proposal_evidence.session_id` | 純 id，隨 Session 刪除 | outstanding-cleanup-service.ts | 整理提案、永久刪除的阻擋條件 | cleanup_evidence / cleanup_evidence / '' | outstanding_cleanup_proposal_evidence | 提案是否待審在別的列，讀取時判斷 |

### 排除（69 欄）

| 表.欄位 | 內容形狀 | 寫入點 | 現在的讀者 | 理由 |
| --- | --- | --- | --- | --- |
| `knowledge.review_json` | JSON 內巢狀：sessionId | knowledge-service.ts | 待核對提示 | 沒有讀者在問它（#659 P2-5 裁定） |
| `knowledge_feedback.knowledge_id` | 純 id，隨知識刪除 | knowledge-service.ts | 知識可信度 | 沒有讀者在問它（#659 P2-5 裁定） |
| `knowledge_candidates.knowledge_id` | 純 id，刪除時 SET NULL | knowledge-candidates.ts；agent-review-service.ts | 候選清單 | 沒有讀者在問它（#659 P2-5 裁定） |
| `knowledge_candidates.overlaps_json` | JSON 內巢狀：[]{type,id} | knowledge-candidates.ts | 候選審查 | 沒有讀者在問它（#659 P2-5 裁定） |
| `session_decisions.knowledge_id` | 純 id | session-decision-service.ts；agent-review-service.ts | 決策清單 | 沒有讀者在問它（#659 P2-5 裁定） |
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

也可能含 `#N`、但依裁定不讀的文字（議題只讀 `outstanding_items.text`）：`sessions.title`、`sessions.summary`、`sessions.work_summary_json`、`session_decisions.text`、`knowledge.title`、`knowledge.body`、`knowledge_pages.sections_json` 的內文、`evidence.reference`。

## 現在的讀者少答什麼

同一組測資，15 筆引用指向 Session A（`run-current-readers.mjs`）：

| 問題 | 產品現在 | 真值 | 差異 |
| --- | --- | --- | --- |
| 作廢前的影響預覽 | 沒有；作廢視窗只有固定說明與理由欄（`RecordVoidDialog.vue`） | 15 筆 | 9 筆沒有任何讀者說得出來：候選、回饋、待處理項目、4 份報告（其中兩份各有兩種角色） |
| `pagesCitingSessions` | 1 張知識頁，不說是哪一段；只看同專案的知識頁 | 1 張、2 個段落 | 少段落；不含報告 |
| #571：作廢會影響哪些頁與報告 | 作廢後才看得出：1 頁變成待核對，3 份報告不能呈現 | 作廢前就能列出這 4 個 | 報告完全沒有預告。真值多出 1 份原本就不能呈現的報告，#571 要用呈現資格濾掉 |
| #567：來源更正後要複查哪些段落 | 報告照常呈現，沒有提示 | 3 份各有 1 個段落，另有 1 份只到報告層（3 份之中有 1 份本來就不能呈現） | 全部沒有答 |
| 永久刪除 A 之後 | 知識頁仍查得到；報告沒有讀者 | 7 筆留著 | 報告的 6 筆沒有答 |

`refsTo` 只給候選集合：#571 要再套「目前版本」與「現在可呈現」，#567 要再套更正時間。
