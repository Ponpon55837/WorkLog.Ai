# 盤點 d：Agent 回條與讀取的大小上限、交易失敗的回報

## 結論

盤點結論：H 0 M 7

- 基準：46426db49341716bbc571c5b36b3b9981e178332
- 沒有找到資料錯誤或遺失。設計的方向成立：配額式、裁切規則、巢狀交易在兩支模型裡都走完，0 個反例。這是把 M1–M4、M6、M7 的修正加進去之後的結果；把設計原文的規則換回去，各自都會變紅。M5 沒放進模型，由測試重現。
- 最需要先補的是 **M1**：`work_get_metadata_backfill_context` 只要一個 Session 有 100 個檔案，回覆就是 28,357 字元，超過 24,000，而且沒有標記。這用正常寫入就會發生，不需要手改匯入檔。`work_get_agent_review_context` 同因。
- 第二是 **M2**：c1 做完後，REST 批次在磁碟滿時會說「這次寫入沒有保存；已保存的資料沒有變更」，但前面的項目其實已經存了。
- 契約字數是實作的硬限制：finalize 契約剩 5、knowledge 指南剩 0、core skill 剩 13。

| 編號 | 一句話 | 補在哪一步 |
|---|---|---|
| M1 | 分頁的第一列一定放進去，所以一列太寬時整頁超過 B，沒有標記 | D0 |
| M2 | REST 批次中途遇到環境錯誤：前面已存，訊息說沒有變更 | c1 |
| M3 | REST 回補：迴圈後讀剩下的項目失敗，呼叫丟錯但全部已存 | c1 |
| M4 | 候選 context：匯入的摘要沒有 `outcomes` 時，決策整段消失，沒有標記 | D6 |
| M5 | 匯入交接檔：同一檔的兩種寫法，其中一個位置沒有結果 | D4 |
| M6 | 儲存後的提醒查詢失敗，看起來和「沒有提醒」一樣 | D0 |
| M7 | 回條在提交後才組，組回條丟錯會變成「失敗但已存」 | D0–D5 |

## 入口對照表

「不變式」與「模型」兩欄是第 2、3 節的逐列結果。模型欄的一甲、一乙、二、三是 `quota.mjs` 的四個系統，其他名稱是 `nested.mjs` 的流程。

### 甲、每個 MCP 操作的輸出

入口都在 `apps/mcp/src/server.ts`。寫入操作的外層交易由派發器的 `withCompatibleSchema` 開；**輸出一律在提交後才組**，所以「同一個交易」指存下的寫入，不含回覆。B＝24,000。

| 行 | 操作（MCP） | 判斷用什麼（寬度由哪裡限制） | 存下什麼（輸出） | 同一個交易 | 設計涵蓋 | 不變式 | 模型 |
|---|---|---|---|---|---|---|---|
| :847 | `get_project_status` | 固定欄位；專案名稱與路徑只有寫入路徑限制 | 狀態；未註冊時最多 5 個相似專案 | 唯讀 | D0（相似專案裁切） | 設計之後才一致 | 三 |
| :859 | `finalize_session` | 形狀 `boundOf` ≤ 2,000；過寬就不寫 | 回條；提交後才組，提醒查不到就省略 | 寫入是；回覆在提交後 | D0 只抽出形狀 | **不一致** M6、M7 | 三；乙 儲存 |
| :885 | `get_session` | 沒有預算；`view`／`select` 只縮小 | 整筆 Session | 唯讀 | 沒有；D 把「讀全文」都指向它 | 不一致（既有決定：全文就在這裡讀） | 沒放：不在 D 的範圍，也沒有新規則 |
| :902 | `list_outstanding_cleanup_requests` | 分頁：容量 B，每列先量寬度；第一列一定放進去 | 一頁請求 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :937 | `request_outstanding_cleanup` | 專案名稱裁到 160；`projects.id` 匯入沒上限 | 請求；拒絕回覆可到 40,379 | 寫入是；回覆在提交後 | 有，D0、D5 | 設計之後才一致 | 三 |
| :949 | `get_outstanding_cleanup_context` | 分頁：容量 B，每列先量寬度；第一列一定放進去 | 一頁項目與之後的 Session | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :961 | `submit_outstanding_cleanup_proposals` | 項數上限，沒有總寬度 | 每個被拒的項目與證據配對 | 寫入是；回覆在提交後 | 有，D3 | 設計之後才一致 | 三 |
| :976 | `request_agent_review` | `projects.id`、`projects.name`、`failure_reason` 匯入沒上限 | 請求 | 寫入是；回覆在提交後 | 有，D0、D5 | 設計之後才一致 | 三 |
| :988 | `get_agent_review_context` | 分頁：容量 B，每列先量寬度；第一列一定放進去；一個候選可有 30 個 1,000 字元的參考 | 一頁項目，`truncated:false` | 寫入是；回覆在提交後 | 只有「無標記空白」（D6）；單列過寬沒寫 | **不一致** M1 | 二 |
| :1001 | `submit_agent_review_verdicts` | 項數上限 | 逐項結果，重複送來的 id | 寫入是；回覆在提交後 | 有，D3 | 設計之後才一致 | 三 |
| :1016 | `list_sessions` | 分頁：容量 B，每列先量寬度；第一列一定放進去 | 一頁摘要 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1062 | `list_outstanding_items` | 分頁：容量 B，每列先量寬度；第一列一定放進去 | 一頁未結項 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1096 | `resolve_outstanding_items` | 項數上限 | 送來的 id 再列一次，含原因 | 寫入是；回覆在提交後 | 有，D3 | 設計之後才一致 | 三 |
| :1111 | `recall` | 筆數與摘錄上限 | 命中清單 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1145 | `search` | 筆數與摘錄上限 110 | 命中清單 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1190 | `get_context` | 各區塊預算，超過就省略並計數 | 專案 context | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1207 | `get_file_history` | 路徑 3、筆數 10，其餘計數 | 每個檔案的歷史 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1222 | `update_session_metadata` | 只有寫入 schema | 合併後的 changedFiles、未知的知識 id | 寫入是；回覆在提交後 | 有，D1 | 設計之後才一致 | 三 |
| :1241 | `update_session_summary` | 只有寫入 schema | 遮蔽改過的摘要 | 寫入是；回覆在提交後 | 有，D1 | 設計之後才一致 | 三 |
| :1257 | `update_session_title` | 寫入上限；`sessions.title` 匯入沒上限 | 新標題與舊標題 | 寫入是；回覆在提交後 | 有，D1 | 設計之後才一致 | 三 |
| :1271 | `update_session_work_summary` | 只有寫入 schema | 遮蔽改過的每一段 | 寫入是；回覆在提交後 | 有，D1 | 設計之後才一致 | 三 |
| :1293 | `void_session` | 沒有 | 整筆 Session | 寫入是；回覆在提交後 | 有，D1 | 設計之後才一致 | 三 |
| :1305 | `link_sessions` | 沒有；隨連結數成長 | 全部連結與標題 | 寫入是；回覆在提交後 | 有，D1 | 設計之後才一致 | 三 |
| :1316 | `void_evidence` | 沒有 | 整筆證據 | 寫入是；回覆在提交後 | 有，D2 | 設計之後才一致 | 三 |
| :1328 | `attach_evidence` | 寫入上限；`evidence.summary` 匯入沒上限 | 證據 | 寫入是；回覆在提交後 | 有，D2 | 設計之後才一致 | 三 |
| :1339 | `attach_diagram` | 只有寫入 schema | 整張圖含原始碼 | 寫入是；回覆在提交後 | 有，D2 | 設計之後才一致 | 三 |
| :1350 | `record_knowledge` | 只有寫入 schema | 整筆知識 | 寫入是；回覆在提交後 | 有，D2 | 設計之後才一致 | 三 |
| :1361 | `search_knowledge` | 分頁：容量 B，每列先量寬度；第一列一定放進去 | 一頁知識 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1399 | `request_knowledge_candidates` | 來源 id 清單、專案名稱、`failure_reason` 匯入沒上限 | 請求 | 寫入是；回覆在提交後 | 有，D5 | 設計之後才一致 | 三 |
| :1411 | `get_knowledge_candidate_context` | 沒有預算；10 個 Session 的全部文字 | 來源 Session、現有知識 | 寫入是；回覆在提交後 | 有，D6；只有部分段落的摘要沒寫 | **不一致** M4 | 一甲、一乙 |
| :1424 | `submit_knowledge_candidates` | 項數上限 | 每個存下的候選 | 寫入是；回覆在提交後 | 有，D3 | 設計之後才一致 | 三 |
| :1436 | `update_knowledge` | 只有寫入 schema | 整筆知識 | 寫入是；回覆在提交後 | 有，D2 | 設計之後才一致 | 三 |
| :1448 | `get_knowledge_history` | 分頁：容量 B，每列先量寬度；第一列一定放進去 | 兩個清單各一頁 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1459 | `request_knowledge_page_update` | 沒有 | 存下的整頁 | 寫入是；回覆在提交後 | 有，D2 | 設計之後才一致 | 三 |
| :1471 | `get_knowledge_page_context` | 頁面大小上限；段落省略時列在 `otherSections` | 頁面、新 Session、`reviewToken` | 唯讀 | 沒有；token 長度交給知識頁任務書（第 9 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1482 | `save_knowledge_page` | 沒有 | 整頁；拒絕時重複未知 id | 寫入是；回覆在提交後 | 有，D2 | 設計之後才一致 | 三 |
| :1500 | `mark_knowledge_page_checked` | `checked_through_session_id` 匯入沒上限 | 頁面狀態 | 寫入是；回覆在提交後 | 有，D2 | 設計之後才一致 | 三 |
| :1513 | `get_graph` | 節點與邊的筆數上限，游標分頁 | 一頁圖 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1524 | `get_graph_path` | 路徑長度與筆數上限 | 一條路徑 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1535 | `get_report` | `view=agent` 有預算；`view=full` 沒有 | 報告 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | `agent` 一致；`full` 不一致（既有決定） | 沒放：不在 D 的範圍，也沒有新規則 |
| :1562 | `export_report` | 沒有預算 | 整份報告文字 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 不一致（既有決定：匯出） | 沒放：不在 D 的範圍，也沒有新規則 |
| :1574 | `request_report_synthesis` | 沒有 | 請求與來源 | 寫入是；回覆在提交後 | 有，D5 | 設計之後才一致 | 三 |
| :1590 | `list_report_synthesis_requests` | 分頁：容量 B，每列先量寬度；第一列一定放進去 | 一頁請求 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1613 | `get_report_context` | `maxCharacters` 可到 60,000；`view=full` 沒有預算 | 來源與證據；少掉的計入 `budgetOmitted` | 寫入是；回覆在提交後 | 有，D6 | 設計之後才一致 | 二 |
| :1641 | `save_report_summary` | 沒有 | 存下的整份摘要 | 寫入是；回覆在提交後 | 有，D5 | 設計之後才一致 | 三 |
| :1656 | `retry_report_synthesis` | 沒有 | 請求 | 寫入是；回覆在提交後 | 有，D5 | 設計之後才一致 | 三 |
| :1669 | `cancel_report_synthesis` | 沒有 | 請求 | 寫入是；回覆在提交後 | 有，D5 | 設計之後才一致 | 三 |
| :1681 | `preview_metadata_backfill` | 分頁：容量 B，每列先量寬度；第一列一定放進去 | 一頁缺口 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1712 | `request_metadata_backfill` | 500 個 id；`projects.*`、`idempotency_key` 匯入沒上限 | 請求 | 寫入是；回覆在提交後 | 有，D5 | 設計之後才一致 | 三 |
| :1724 | `list_metadata_backfill_requests` | 分頁：容量 B，每列先量寬度；第一列一定放進去 | 一頁請求 | 唯讀 | 沒有；極寬 id 列卡不做（處置第 11 點） | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1744 | `get_metadata_backfill_context` | 分頁：容量 B，每列先量寬度；第一列一定放進去；一列帶完整的檔案清單、來源與變更 | 一頁 Session，沒有標記 | 寫入是；回覆在提交後 | D0 只補框架的 `server`；單列過寬沒寫 | **不一致** M1 | 二 |
| :1778 | `apply_metadata_backfill` | 沒有 | 更新後的整筆 Session、剩下的項目 | 寫入是；回覆在提交後 | 有，D4 | 設計之後才一致 | 三 |
| :1797 | `cancel_metadata_backfill` | 同建立請求 | 請求 | 寫入是；回覆在提交後 | 有，D5 | 設計之後才一致 | 三 |
| :1809 | `preview_handoff_import` | 檔案數上限，`truncated` | 預覽清單 | 唯讀 | 沒有 | 一致 | 沒放：不在 D 的範圍，也沒有新規則 |
| :1820 | `import_handoffs` | 沒有 | 匯入的整筆 Session | 寫入是；回覆在提交後 | 有，D4 | 設計之後才一致 | 三 |

### 乙、批次與巢狀寫入、接住錯誤的地方

沒寫目錄的檔案都在 `packages/storage/src/`；`routes/` 在 `apps/server/src/`。

| 入口 | 操作 | 判斷用什麼（原因的來源） | 存下什麼 | 同一個交易 | 設計涵蓋 | 不變式 | 模型 |
|---|---|---|---|---|---|---|---|
| `apps/mcp/src/server.ts` 派發器 :755 | MCP 全部寫入 | 丟出的第一個錯；`failureResponse` 只認得忙碌、唯讀、磁碟滿 | 外層一次提交或全部退回 | 是 | c0（已合併） | 一致 | 全部流程（MCP） |
| 派發器 :777–:807 | MCP，提交後組回條 | 回條、形狀、相似專案查詢丟的錯 | 寫入已提交，呼叫端收到錯誤 | 否 | 沒有寫 | **不一致** M7 | 乙 全部流程「組回條」 |
| `sqlite-transaction.ts:102` | 巢狀寫入 | `lost` 記第一個原因；沒丟就退回保存點 | 失敗那一層零寫入 | 是 | c0 | 一致 | 三層 |
| `store.ts` `importHandoffs` :1335，catch :1415 | 匯入交接檔（MCP `import_handoffs`） | 接住後記 `import_failed` 與錯誤文字 | 其他檔照存；MCP 整批在外層 | MCP 是 | c1、D4 | 設計之後才一致；路徑重複 **不一致** M5 | 匯入（MCP） |
| `routes/backfill.ts:102` | 匯入交接檔（REST） | 同上 | 每檔各自提交 | **否** | c1 有重丟；訊息只在未解問題有一句 | **不一致** M2 | 匯入（store/REST） |
| `metadata-backfill-service.ts` apply，catch :898 | 回補（MCP `apply_metadata_backfill`） | 接住後記 `failures` | 其他筆照存；整批在外層 | MCP 是 | c1、D4 | 設計之後才一致 | 回補（MCP） |
| `routes/backfill.ts:77` | 回補（REST） | 同上 | 每筆各自提交；請求先改成 processing（交易外）；最後讀剩下的項目 | **否** | c1 有重丟；迴圈之後的失敗沒寫 | **不一致** M2、M3 | 回補（store/REST） |
| `metadata-backfill-service.ts` `observeMetadataBackfill` :819 | 回補前的 Git 觀察 | 接住後留到該筆再丟 | 沒有寫入 | 交易之前 | c1 的過濾涵蓋得到 | 一致 | 回補（每筆之前的讀取） |
| `session-record-service.ts:426` | 更新驗證後讀回 | 「updated but could not be loaded」 | 已提交 | **否** | c1 | 設計之後才一致 | 單筆（讀回在交易後） |
| `session-record-service.ts:908` | 更新 metadata 後讀回 | 同上；在回補裡會變成「failed 但已寫入」 | 已提交 | **否**（MCP 是） | c1 | 設計之後才一致 | 單筆（讀回在交易後） |
| `store.ts` 提交後提醒，五個 catch :3050–:3113 | 儲存後的提醒（MCP、REST） | 接住後刪掉那個欄位 | Session 已存；提醒消失、沒有標記 | 提交後 | 沒有寫 | **不一致** M6 | 儲存 |
| `knowledge-page-service.ts:1318、:1430、:1962、:2111` | 知識頁讀回（`findPageById(…)!`） | 頁面剛好被刪，或讀取失敗 | 已提交 | REST 否；MCP 是 | 同類搜尋漏了 `!` 寫法 | 不一致（L1） | 單筆（讀回在交易後） |
| `agent-review-service.ts:606、:633、:1445` | 審查請求讀回（`request(…)!`） | 同上 | 已提交或唯讀 | REST 否；MCP 是 | 同上 | 不一致（L1） | 單筆（讀回在交易後） |
| `knowledge-candidates.ts:508、:592` | 候選讀回（`getRequest(…)!`） | 同上 | 已提交 | MCP 是；沒有 REST 入口 | 同上 | 不一致（L1） | 單筆（讀回在交易後） |
| 回補、候選、審查、報告 context 的認領 | 先把請求改成 processing，再組 context | 組裝丟錯 | store 路徑留下 processing，逾時會回復 | MCP 是 | 沒有寫 | 不一致（L2） | 先認領再組裝 |
| `project-data-transfer.ts:3415` | 專案匯入、升級匯入檔（REST、CLI :745） | 任何一列失敗就丟 | 全部退回；欄位只要求非空字串，沒有寬度上限 | 是 | 不改接受範圍（配額素材後的處置） | 一致（甲的寬度來源） | 三層；寬度在 一甲 |
| `stored-time-hashes.ts:198、:225` | 重算時間雜湊 | 保存點；交易不在就不退回 | 全部退回 | 是 | c0 | 一致 | 三層 |
| `outstanding-cleanup-service.ts:670、:794、:919` | 清理請求、建議、取消 | 寫入前逐項拒絕，沒有接住後繼續 | 全部或零 | 是 | D3 只改輸出 | 一致 | 單筆 |
| `agent-review-service.ts:595–:828、:1828` | 審查請求、判斷、推翻 | 同上 | 全部或零 | 是 | D3 只改輸出 | 一致 | 單筆 |
| `knowledge-service.ts:1258–:1637` | 知識寫入 | 同上 | 全部或零 | 是 | D2 只改輸出 | 一致 | 單筆 |
| `outstanding-item-service.ts:687、:744、:992` | 未結項單筆與批次 | 同上 | 全部或零 | 是 | D3 只改輸出 | 一致 | 單筆 |
| `report-synthesis-service.ts:618–:1423` | 報告請求、保存、重試、取消 | 寫入前拒絕；取消與保存之後再讀一次 | 全部或零 | 寫入是；再讀 REST 否 | D5 只改輸出 | 不一致（L1） | 單筆 |
| `session-deletion-service.ts:95`、`project-deletion-service.ts:437`、`knowledge-page-deletion-service.ts:44` | 永久刪除（REST） | 接住整個交易後重丟 | 全部或零 | 是 | 沒有；不用改 | 一致 | 單筆 |
| `project-location-service.ts:35` | 移動專案（REST） | 接住後換成另一個錯 | 全部或零；原因可能被換掉 | 是 | c0 README 已列 | 一致（原因是已知界線） | 沒放：只換錯誤類別，不繼續執行 |
| `agent-read-audit-service.ts:280、:398` | 讀取紀錄（背景） | 接住後略過 | 只有稽核資料 | 自己一個 | 沒有；不用改 | 一致 | 沒放：不影響操作的回報 |
| `database-initialization.ts:926`、`pre-write-backup.ts:78、:111` | 升級與升級前備份 | 接住後重丟 | 全部或零 | 是 | 沒有；不用改 | 一致 | 沒放：整個交易重丟，等同單筆 |
| `backup.ts:1087、:1393`、`database-redaction.ts:747`、`project-data-export.ts:424` | 備份、還原、遮蔽、匯出（REST、CLI :607、背景） | 自己開交易，不經過共用函式 | 各自檔案；不共用連線 | 自己一個 | 不受 c0、c1 影響 | 一致 | 沒放：不經過 `runImmediateTransaction` |
| `search-repository.ts:443、:473、:509` | 搜尋索引同步（CLI :795、讀取前） | 只接 schema 改變 | 索引可以重建 | 自己一個 | 沒有；不用改 | 一致 | 沒放：衍生資料 |
| `track-cli.ts:149、:150` | CLI 登記與改狀態 | 沒有 catch | 單筆 | 自己一個 | 沒有；不用改 | 一致 | 單筆 |

### 乙之二、REST 寫入路由

REST 沒有外層交易，交易由服務自己開。判斷用什麼＝服務丟的錯，出口在 `apps/server/src/server.ts:435`：忙碌、唯讀、磁碟滿各有固定訊息，其他一律 500。設計對 REST 只有 c1。REST 的回覆不受 B 限制。

| 路由（`apps/server/src/routes/`） | 操作 | 存下什麼 | 同一個交易 | 設計涵蓋 | 不變式 | 模型 |
|---|---|---|---|---|---|---|
| `agent-review.ts:72` POST `/api/agent-review-requests` | createAgentReviewRequest | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `agent-review.ts:101` POST `/api/agent-review-requests/:requestId/cancel` | cancelAgentReviewRequest | 一次寫入，全部或零 | 寫入是；讀回在交易後 | 沒有 | 不一致（L1） | 單筆（store/REST） |
| `agent-review.ts:110` POST `/api/session-decisions/:decisionId/overturn` | overturnDecision | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `agent-review.ts:115` POST `/api/knowledge/candidates/:candidateId/overturn` | overturnCandidate | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `agent-review.ts:133` POST `/api/knowledge/:knowledgeId/overturn` | overturnKnowledge | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `attention.ts:36` PATCH `/api/attention/preferences` | updateAttentionPreference | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `backfill.ts:26` POST `/api/backfill/metadata-requests` | createMetadataBackfillRequest | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `backfill.ts:67` POST `/api/backfill/metadata-requests/:requestId/cancel` | cancelMetadataBackfillRequest | 一次寫入，全部或零 | 寫入是；讀回在交易後 | 沒有 | 不一致（L1） | 單筆（store/REST） |
| `backfill.ts:77` POST `/api/backfill/metadata` | applyMetadataBackfill | 每筆各自提交 | **否** | c1，D4 | **不一致** M2、M3 | 回補（store/REST） |
| `backfill.ts:102` POST `/api/imports/handoffs` | importHandoffs | 每筆各自提交 | **否** | c1，D4 | **不一致** M2、M5 | 匯入（store/REST） |
| `desktop.ts:12` POST `/api/desktop/open-agent-setup` | 不寫資料庫 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `desktop.ts:30` POST `/api/desktop/open-port-settings` | 不寫資料庫 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `desktop.ts:50` POST `/api/desktop/language` | 不寫資料庫 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `knowledge.ts:80` POST `/api/knowledge` | recordKnowledge | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `knowledge.ts:90` PATCH `/api/knowledge/:knowledgeId` | updateKnowledge | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `knowledge.ts:100` PUT `/api/knowledge/:knowledgeId/convention` | setKnowledgeConvention | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `knowledge.ts:158` POST `/api/knowledge/candidate-requests` | requestKnowledgeCandidates | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `knowledge.ts:168` POST `/api/knowledge/candidate-requests/:requestId/cancel` | cancelKnowledgeCandidateRequest | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `knowledge.ts:178` POST `/api/knowledge/candidates/:candidateId/decision` | decideKnowledgeCandidate | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `knowledge.ts:203` PATCH `/api/session-decisions/:decisionId/review` | reviewSessionDecision | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `knowledge.ts:223` POST `/api/knowledge-pages/update-requests` | requestKnowledgePageUpdate | 一次寫入，全部或零 | 寫入是；讀回在交易後 | 沒有 | 不一致（L1） | 單筆（store/REST） |
| `knowledge.ts:257` PATCH `/api/knowledge-pages/:pageId` | updateKnowledgePage | 一次寫入，全部或零 | 寫入是；讀回在交易後 | 沒有 | 不一致（L1） | 單筆（store/REST） |
| `knowledge.ts:266` DELETE `/api/knowledge-pages/:pageId` | deleteKnowledgePage | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `outstanding-cleanup.ts:69` POST `/api/outstanding-cleanup/requests` | createOutstandingCleanupRequest | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `outstanding-cleanup.ts:119` POST `/api/outstanding-cleanup/requests/:requestId/proposals` | submitOutstandingCleanupProposals | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `outstanding-cleanup.ts:129` POST `/api/outstanding-cleanup/requests/:requestId/cancel` | cancelOutstandingCleanupRequest | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `outstanding-items.ts:51` PATCH `/api/outstanding-items/batch` | batchUpdateOutstandingItemStatus | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `outstanding-items.ts:75` PATCH `/api/outstanding-items/:itemId` | updateOutstandingItemStatus | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `projects.ts:161` POST `/api/projects` | addProject | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `projects.ts:171` DELETE `/api/projects/:projectId` | deleteProject | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `projects.ts:172` PATCH `/api/projects/:projectId/location` | updateLocation | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `projects.ts:173` PATCH `/api/projects/:projectId/git-source` | updateGitSource | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `projects.ts:174` PATCH `/api/projects/:projectId` | updateProject | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `report-presentation.ts:70` PATCH `/api/reports/summaries/:summaryId/presentation` | updateReportPresentation | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `reports.ts:70` POST `/api/reports/synthesis-requests` | createReportSynthesisRequest | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `reports.ts:108` POST `/api/reports/synthesis-requests/:requestId/retry` | retryReportSynthesisRequest | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `reports.ts:125` POST `/api/reports/synthesis-requests/:requestId/cancel` | cancelReportSynthesisRequest | 一次寫入，全部或零 | 寫入是；讀回在交易後 | 沒有 | 不一致（L1） | 單筆（store/REST） |
| `reports.ts:167` POST `/api/reports/summaries` | saveReportSummary | 一次寫入，全部或零 | 寫入是；讀回在交易後 | 沒有 | 不一致（L1） | 單筆（store/REST） |
| `reports.ts:177` DELETE `/api/reports/summaries/:summaryId` | deleteReportSummary | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:199` PATCH `/api/sessions/:sessionId/metadata` | updateSessionMetadata | 一次寫入，全部或零 | 寫入是；讀回在交易後 | c1 | 設計之後才一致（c1） | 單筆（store/REST） |
| `sessions.ts:208` DELETE `/api/sessions/:sessionId` | deleteSession | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:210` PUT `/api/sessions/:sessionId/edits` | saveSessionEdits | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:220` PATCH `/api/sessions/:sessionId/title` | updateSessionTitle | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:230` PATCH `/api/sessions/:sessionId/summary` | updateSessionSummary | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:240` PATCH `/api/sessions/:sessionId/work-summary` | updateSessionWorkSummary | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:250` POST `/api/sessions/:sessionId/evidence` | attachEvidence | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:273` POST `/api/sessions/:sessionId/links` | linkSessions | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:274` DELETE `/api/sessions/:sessionId/links` | linkSessions | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:275` DELETE `/api/sessions/:sessionId/links/:relatedSessionId` | linkSessions | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:277` PATCH `/api/sessions/:sessionId/verification` | updateSessionVerification | 一次寫入，全部或零 | 寫入是；讀回在交易後 | c1 | 設計之後才一致（c1） | 單筆（store/REST） |
| `sessions.ts:287` PATCH `/api/sessions/:sessionId/void` | setSessionVoid | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:297` PATCH `/api/evidence/:evidenceId/void` | setEvidenceVoid | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:307` PATCH `/api/diagrams/:diagramId/void` | setDiagramVoid | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 單筆（store/REST） |
| `sessions.ts:317` POST `/api/work/finalize` | finalizeSession | 一次寫入，全部或零 | 是 | 沒有 | **不一致** M6 | 儲存（store/REST） |
| `system.ts:348` POST `/api/system/pick-folder` | 選資料夾 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `system.ts:369` POST `/api/backups` | createBackup | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `system.ts:382` DELETE `/api/backups/:fileName*` | deleteBackup | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `system.ts:383` POST `/api/export` | 匯出 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `system.ts:384` POST `/api/import/preview` | 預覽匯入 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `system.ts:385` POST `/api/import` | importData | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 三層（store/REST） |
| `system.ts:386` POST `/api/import/staged` | 暫存匯入檔 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `system.ts:388` POST `/api/import/staged/:stagingId/preview` | 預覽暫存的匯入 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `system.ts:392` POST `/api/import/staged/:stagingId` | 匯入暫存的檔案 | 一次寫入，全部或零 | 是 | 沒有 | 一致 | 三層（store/REST） |
| `system.ts:393` DELETE `/api/import/staged/:stagingId` | 刪除暫存檔 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |
| `usage.ts:148` POST `/api/usage/scan` | 只寫用量檔 | 檔案或唯讀 | 不適用 | 不用 | 不適用 | 沒放：沒有巢狀或批次寫入 |

### 兩種方法的對帳

- **方法一（由內往外）**：搜尋 `runImmediate…Transaction(`、直接 `BEGIN`／`SAVEPOINT`、每個 `catch`、「could not be loaded」與 `(…)!` 形式的讀回，再往外找呼叫者。
- **方法二（由外往內）**：55 個 `registerStoreTool`、每條會寫入的 REST 路由、CLI 與背景工作，往內追到寫入與輸出。

| 只有哪個方法找到 | 項目 | 原因 |
|---|---|---|
| 方法一 | `backup.ts`、`database-redaction.ts`、`project-data-export.ts` 自己開的交易 | 不經過共用函式，從 MCP 追不到 |
| 方法一 | 回補套用前那一句 `UPDATE … 'processing'` | 不在任何交易函式裡，只搜尋交易函式會漏；改搜 `UPDATE` 才看到（M3） |
| 方法一 | 知識頁、審查、候選的 `(…)!` 讀回 | 設計只搜尋「could not be loaded」（L1） |
| 方法二 | 提交後組回條、補相似專案（M7） | 不碰 SQL，從寫入往外找不到 |
| 方法二 | 所有唯讀操作的寬度，包括審查 context 的參考清單（M1） | 沒有寫入 |
| 方法二 | REST 的批次沒有外層交易（M2） | 從服務看，MCP 與 REST 是同一個函式 |
| 兩者 | 其他寫入入口 | 兩邊一致 |

## 不變式

一次呼叫的回覆 `A`，對資料庫的前後狀態 `S₀`、`S₁`：

```text
|A| ≤ B
A 說失敗            ⟹ S₁ = S₀，原因是第一個真正的原因
A 說成功            ⟹ A 說寫了的都在 S₁
每個送出的項目       恰好一個結果，而且（結果＝成功）⟺（它的寫入在 S₁）
有東西沒顯示        ⟺ A 有標記
```

逐列結果在上面兩張表。摘要：

- **不一致，設計沒有寫到（或只有一句未解問題）**：M1–M7 所在的列。
- **設計之後才一致**：KNOWN_EXCEEDS 的 23 列、8 個匯入後沒有上限的寫入操作、`get_report_context`、兩個交易後讀回。
- **不一致，但是既有決定**：`get_session`、`export_report`、`get_report view=full` 沒有預算。
- **不一致，但只在 REST 遇到讀取失敗時**：標 L1、L2 的列。
- **一致**：其他列。唯讀操作的「一致」不含匯入檔裡的極寬 id，那部分設計已決定列卡不做。

## 模型與結果

| 模型 | 輸出 | 範圍 |
|---|---|---|
| `quota.mjs` | `quota.model.out` | 配額 context、分頁讀取、寫入回條 |
| `nested.mjs` | `nested.model.out` | 六種寫入流程 × MCP 與 store/REST |

`quota.model.out`（約 15 秒，四個系統都走完；最深第 26 層）：

```text
窮舉結果：反例 0｜狀態 124095
錯版：紅 10
```

`nested.model.out`（不到 1 秒，走完，第 18 層）：

```text
窮舉結果：反例 0｜狀態 4604
錯版：紅 5
```

- 主版本不是照抄設計，是**設計加上 M1–M4、M6、M7 的修正**。設計原文的規則另外各跑一次，全部變紅，最小反例寫在輸出檔。
- 判準只比對「存了什麼」和「輸出的 JSON 文字」或「資料庫最後留下什麼」，不讀組裝時的中間值。
- 走完的意思是**這些層級的所有組合**：欄位寬度取 0、1、上限、上限加 1、極寬；n 到 12；批次 3 筆；分頁 5 列。更大的數值沒有窮舉。

模型另外得到三件事：

1. **c1 的重丟讓 c0 的 `lost` 在這些流程裡重複**。只拿掉其中一個，`lost` 那邊仍是綠的；兩個都拿掉才紅。`lost` 仍要留，因為它還保護其他接住錯誤的地方，但單靠 c1 的測試無法證明 c0 有效，兩邊要各自有測試。
2. **c1 會消掉 c0 留下的兩個已知界線**（迴圈內的讀取失去交易時說不出原因），MCP 路徑因此完全一致。
3. **標題 200 的單位必須是 JSON 寬度**。解讀成字元數時，9 個來源、`server` 只有 40 就超過 B。

沒放進模型的列，原因寫在各表的模型欄。M5 是輸入去重的問題，與寬度和交易無關，所以只用測試重現。

## 每一步會改什麼

| 步 | 檔案 | 契約字數 | 會變的測試 | 讓哪個保證暫時失效 |
|---|---|---|---|---|
| c1 | `store.ts`、`metadata-backfill-service.ts`、`session-record-service.ts`；註解與 README 文字 | 不變 | 新增 T7、T8；既有不變 | **REST 今天如實逐筆回報，改成整批錯誤後，前面已存的項目不再出現在回覆**（M2）。同一個 commit 要補 |
| D0 | `receipt-shape.ts`（新）、`finalize-receipt.ts`、`matching-projects.ts`、`server.ts` | `get_project_status` 說明與 `MATCHING_PROJECTS_REASON` 要改；tools/list 剩 444、finalize 契約剩 5 | 設計列「無既有紅」；M1 補在這裡會動 backfill 與審查 context 的測試 | 計數與說明若分開提交，說明會寫著回覆裡沒有的名單 |
| D1 | `session-update-receipt.ts`、`change-status-follow-up.ts`、`server.ts` | core skill 剩 13 | session-update-receipt、next-steps-warnings、adv675-p7-receipt、server | 沒有回送文字後，遮蔽結果只剩位置；`docs/mcp-tools.md` 要同步 |
| D2 | `knowledge-page-receipt.ts`、`knowledge-page-service.ts` | **knowledge 指南剩 0**，加字一定要先刪字 | knowledge-page-receipts、knowledge-staleness-signals、server | 拒絕回覆的 `reviewToken` 要留著，否則重套編輯的步驟斷掉 |
| D3 | 批次回條、`agent-form.ts`、`contracts.ts` | agent-review 指南剩 158 | agent-form、finalize-hints、operation-parameters、finalize-receipt-flows、server | 沒有 |
| D4 | 批次回條、`metadata-backfill-service.ts`、`store.ts` | tools/list 剩 444 | git-outside-write-lock、write-project-recheck、tools-list-budget、server、response-size | 「只重送失敗的」要靠 c1，所以不能排在 c1 前；M5 也在這裡 |
| D5 | 請求回條、`contracts.ts`、`server.ts` | 契約索引剩 256 | server | 沒有 |
| D6 | `knowledge-candidates.ts`、`knowledge-page-service.ts`、schema `index.ts`、`server.ts`、兩份 Skill、`docs/mcp-tools.md` | 固定閱讀剩 39；reading-records 剩 5 | knowledge-candidates、completeness-contract、response-size、report-paging、not-read-window-constants.json | 刪掉 `view` 時，`readWith`、Skill、文件若沒有同一個 commit 改，Agent 會照舊說明送出被拒的參數 |

- 每一步都要同時縮短 `write-receipt-bounds.test.ts` 與 `requests.test.ts` 的 KNOWN_EXCEEDS；整張表最後一個 commit 才刪。
- KNOWN_EXCEEDS 沒有 `get_metadata_backfill_context` 與 `get_agent_review_context`，因為測試的輸入不夠大。**現有測試全綠不代表這兩個在 B 以內。**
- 測試名單取自設計紅隊讀斷言的結果，沒有實際套用 D 的改動來跑。
- 字數是在基準上量的；`tools-list-budget` 與 `agent-reading-budget` 共 17 個測試通過。

## 發現

### M1 分頁讀取：一列太寬，整頁超過 B，沒有標記

- **最小步驟**：存一個 Session，`changedFiles` 100 個、驗證 `not_run`；建立回補請求；讀 `work_get_metadata_backfill_context`。
- **實測**：

  | 檔案數 | 50 | 100 | 150 | 200 | 300 | 500 |
  |---|---:|---:|---:|---:|---:|---:|
  | 回覆字元 | 14,654 | 28,357 | 42,207 | 56,057 | 83,757 | 139,157 |

  審查 context：一個候選有 0／10／20／30 個 1,000 字元的參考，回覆是 1,157／11,186／21,216／31,246，`truncated:false`。匯入的極寬 id 也會讓這兩個操作超過（30,859 與 31,421）。
- **根因**：`keyset.ts:348` 規定第一列一定放進去，分頁才會前進。這條規則需要「任何一列都放得下」，但這兩種列沒有寬度上限：回補的列帶完整的檔案、來源與變更（`toMetadataBackfillItem`），審查的列帶完整的標籤、參考與適用範圍。
- **建議改設計**：D0 的「分頁框架計入 server」後面加一句：「∀ 分頁操作，單列寬度 ≤ B − F − |server|；放不下的列裁切清單，並給總數與標記」。「靜態上界只檢查 `receipt`」改成也檢查 `paged` 的單列。處置第 11 點只排除**純讀取**，這兩個操作會認領請求，不在排除範圍。

### M2 REST 批次：前面已存，訊息說沒有變更

- **最小步驟**：在暫存的 c1 原型上（逐筆 catch 重丟環境類錯誤），用 store 路徑回補三個 Session，讓第二筆遇到磁碟滿。
- **實測**：呼叫丟出 `database or disk is full`，第一筆已經是 `passed`。MCP 路徑三筆都退回，訊息正確。今天沒有 c1，兩條路徑都逐筆如實回報。
- **讀碼**：REST 出口會把這個錯換成「磁碟空間不足，這次寫入沒有保存；已保存的資料沒有變更」。匯入交接檔走同樣的結構。
- **根因**：c1 的重丟假設外層會退回，但 REST 沒有外層交易。設計為了讓 REST 回整批錯誤才加這條，訊息的問題只在未解問題留了一句。
- **建議改設計**：c1 加一句：「REST 的批次也在一個外層交易裡執行，Git 觀察維持在交易前」。這樣兩條路徑是同一個規則，不必再寫「前面的可能已套用」。T8 要加判準：「丟錯時資料庫沒有變」。

### M3 REST 回補：最後一次讀取失敗，全部已存但呼叫丟錯

- **最小步驟**：store 路徑套用回補，讓「把請求標成 completed」那一步失敗（用觸發器拒絕）。
- **實測**：呼叫丟錯；兩筆 Session 都已是 `passed`，請求停在 `processing`。MCP 路徑全部退回。
- **根因**：認領、逐筆寫入、讀剩下的項目是三段各自提交的工作。c1 只處理迴圈裡的 catch。
- **建議改設計**：與 M2 同一句即可，外層交易要包含認領與最後的讀取。

### M4 候選 context：匯入的部分摘要整段消失

- **最小步驟**：匯出專案，把一個 Session 的 `work_summary_json` 改成只有 `decisions` 和 `nextSteps`，再匯入；讀候選 context。
- **實測**：匯入接受並原樣存下；該 Session 只有 id、標題、摘要、完成時間，決策不見，也沒有標記。
- **根因**：`knowledge-candidates.ts` 用「`outcomes` 是陣列」判斷整份摘要能不能用。壞掉的 JSON 走 `catch`，同樣沒有標記。
- **建議改設計**：處置 M4 的「三段總項數 = 0 就給摘要」前面加：「每一段各自讀取；一段不是陣列只算那一段是 0 項。摘要存在但讀不出來時，計入 `truncated`」。

### M5 匯入交接檔：一個送出的位置沒有結果

- **最小步驟**：`importHandoffs` 送 `["a.md", "./a.md"]`。
- **實測**：`selectedCount` 2、匯入 1、略過 0、失敗 0。
- **根因**：路徑正規化後放進 `Set`，重複的直接消失（`store.ts` `importHandoffs`）。
- **建議改設計**：D4 的「代碼 → 位置」加一句：「每個送出的位置恰好出現在一個代碼下；正規化後重複的位置給自己的代碼」。回補已經有對應的 `duplicate_session`。

### M6 儲存後的提醒查不到，看起來和沒有一樣

- **最小步驟**：儲存 Session 時，讓提交後的相關未結項查詢丟錯。
- **實測**：回覆是 `finalized`，只少了 `related`，沒有任何標記。
- **根因**：五個 `catch` 都只刪掉欄位。註解寫明是刻意的，但回覆讓 Agent 分不出「查過，沒有」和「沒查到」。
- **建議改設計**：D0 的形狀加一個固定寬度的欄位：「`remindersNotRead`：查詢失敗的提醒數」。finalize 契約只剩 5 個字元，欄位說明要先刪字。若決定不做，把它寫成已知界線。

### M7 回條在提交後才組，丟錯就變成「失敗但已存」

- **最小步驟**：更新標題，讓組回條的那一步丟錯（測試用代理物件注入）。
- **實測**：`isError: true`，但資料庫已是新標題。
- **今天會不會發生**：沒有找到自然的觸發方式。D 之後機會變大：形狀的 `put` 遇到未知的鍵會丟錯，而 D3、D4 的鍵來自資料裡的代碼。
- **建議改設計**：型別 `receipt | paged` 那一點加：「組回條對任何存得下的資料都不丟錯；不認得的代碼歸到一個固定代碼」。`put` 對程式寫錯的鍵仍可丟錯，但鍵不得直接取自資料。

### L（不擋）

- **L1**：設計找「交易後讀回」時只搜尋「could not be loaded」，漏了 `(…)!` 的寫法（知識頁、審查、候選），以及回補與報告取消、保存之後的再讀。MCP 有外層交易所以沒事。REST 要在提交與讀回之間剛好讀取失敗才會出錯。未實測。c1 的「讀回移進交易」建議一起涵蓋。
- **L2**：回補、候選、審查、報告 context 先認領再組裝。store 路徑組裝失敗時，請求留在 `processing`，逾時會自動回復。
- **L3**：匯入結果不是 `finalized` 時一律記 `import_failed`。設計已知（L7），D4 前要重列代碼。
- **L4**：`exit-context-budget` 的驗收素材有兩支過期：`run-receipts.mjs`（知識頁改用 `reviewToken` 後，舊參數被拒）與 `run-wide-ids.mjs` 的基準。拿來驗收 D 之前要先更新。

## 主張分級

| 主張 | 分級 |
|---|---|
| M1 的全部數字 | 實測（基準上的暫存測試；極寬 id 用既有素材） |
| M2 store 與 MCP 的結果 | 實測（暫時套上 c1 原型，量完還原） |
| M2 的 REST 訊息 | 讀碼（`apps/server/src/server.ts:435`、`sqlite-errors.ts:120`），沒有發出真的 HTTP 請求 |
| M2 匯入交接檔同樣受影響 | 讀碼加模型 |
| M3、M4、M5、M6 | 實測 |
| M7 會變成「失敗但已存」 | 實測（注入）；「D 之後機會變大」是推論 |
| L1、L2 | 讀碼與模型，未實測 |
| 對照表各列的寬度來源 | KNOWN_EXCEEDS 與 `receipt-bounds.md` 的列是既有量測；唯讀操作是讀碼 |
| 契約剩餘字數 | 實測 |
| 每一步會紅的測試 | 前例（設計紅隊讀斷言），未實測 |
| 外層交易包住整個批次可行 | 推論。依據：MCP 已經這樣執行同一個函式 |

## 反例嘗試

- **推翻配額式**：極寬 id、6 倍跳脫、n 從 0 到 12、固定部分極寬，100,800 個組合都沒有反例。
- **推翻「最多 10 個 Session」的必要性**：n ≤ 12 時拿掉上限仍是綠的。它在這個範圍不是安全條件，只有匯入出更多來源時才需要。
- **推翻 max-min**：換成平均分配仍是綠的，和設計「上界相同」的說法一致。它只影響給多少內容。
- **推翻 M1**：確認 100 個檔案不是特例。輸出隨檔案數線性成長，操作允許到 200 個；300 與 500 是為了看趨勢，由 store 直接寫入。
- **推翻 M2**：檢查 REST 是否有外層交易或特別的訊息，兩者都沒有。
- **推翻 M7**：找今天會讓組回條丟錯的真實資料，沒有找到，所以列 M 不列 H，並註明需要注入。
- **推翻模型本身**：兩支共 15 個錯版全紅。過程中一個錯版（只拿掉 `lost`）是綠的，查明是 c1 重複保護，改列對照。

## 四問

1. **根因是什麼？** 兩個。寬度只在寫入路徑限制，讀取端卻假設一列放得下。批次函式假設外面有交易，但只有 MCP 有。
2. **有沒有更簡單的做法？** 有。M2、M3 與 L2 用同一個外層交易解決，不必加新的回報格式。M1 沿用設計已有的裁切與計數，不必加新機制。
3. **哪裡可能還是錯的？** 模型只涵蓋列出的寬度級數與最多 3 筆的批次。唯讀操作的寬度多半是讀碼，沒有逐一造出最寬的資料。
4. **修了會影響誰？** M2 的外層交易會讓 REST 批次持有寫入鎖更久，而且一筆環境錯誤會讓整批重來。MCP 今天已是如此。

## 未查

- 其他使用同一個分頁函式的唯讀操作（未結項、清理 context、知識清單等），單列最寬時會不會超過 B，沒有逐一量。
- 沒有在真的 HTTP 連線上重現 M2 的訊息。
- 沒有量外層交易讓 REST 批次多持有多久的鎖。
- 沒有在 Windows 上跑。
- 沒有跑整套測試；只跑了相關的單檔與既有素材。
- 沒有新查前例；設計文件已足夠。

```inv
mcp-ops	55	grep -nE 'registerStoreTool\("work_' apps/mcp/src/server.ts
mcp-receipt	1	grep -nE '^    receipt:' apps/mcp/src/server.ts
mcp-present	6	grep -nE '^    present:' apps/mcp/src/server.ts
mcp-budget	9	grep -nE 'capacity: (AGENT_ANSWER_CHARACTERS|input\.maxCharacters)' apps/mcp/src/server.ts
tx-calls	69	git grep -nE 'runImmediate(Sql)?Transaction\(' -- 'packages/*/src/*' 'apps/*/src/*'
tx-own	11	git grep -nE 'exec\("(BEGIN|SAVEPOINT)' -- 'packages/storage/src/*'
rest-writes	65	git grep -nE 'method: "(POST|PUT|PATCH|DELETE)"' -- 'apps/server/src/routes/*'
readback-error	9	git grep -nE 'could not be loaded' -- 'packages/storage/src/*'
readback-bang	25	git grep -nE '(findPageById|getRequest|getCandidate|this\.request)\([^)]*\)!' -- 'packages/storage/src/*'
catch-store	13	grep -nE '\} catch( \(error\))? \{' packages/storage/src/store.ts
catch-backfill	2	grep -nE '\} catch( \(error\))? \{' packages/storage/src/metadata-backfill-service.ts
backfill-claim	2	grep -nE "SET status = 'processing'" packages/storage/src/metadata-backfill-service.ts
first-row	2	grep -nE 'the first row always goes in' packages/storage/src/query/keyset.ts
take-page	2	git grep -nE 'takePage\(' -- 'packages/storage/src/*'
backfill-item	3	grep -nE '^    changed(Files|FilesProvenance|FileChanges): session' packages/storage/src/metadata-backfill-service.ts
candidate-outcomes	1	grep -nE 'Array\.isArray\(parsed\.outcomes\)' packages/storage/src/knowledge-candidates.ts
handoff-set	3	grep -nE 'selectedPaths' packages/storage/src/store.ts
known-exceeds	23	grep -hE '^  work_[a-z_]+: \{' tests/mcp/write-receipt-bounds.test.ts tests/mcp/write-receipt-bounds/requests.test.ts
db-unavailable	13	git grep -nE 'databaseUnavailableReason\(' -- 'packages/*/src/*' 'apps/*/src/*'
```
