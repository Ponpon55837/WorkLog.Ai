# MCP dispatchers 與 operation 契約

每個 MCP tool 的用途、必填欄位、範例 payload 與 policy 行為。一般使用者不需要記住這些名稱——在 Codex／Claude 對話中用自然語言描述需求即可，Agent 會依 `.agents/skills/work-intelligence` 自行選用。

> 回到 [README](../README.zh-TW.md)（[English](../README.md)）

## tools/list 與 dispatcher

`tools/list` 公告 4 個 MCP tools。每個 tool 接受 `operation` 與 `arguments`；56 個 operation id 可呼叫，MCP resource `work-intelligence://agent/tool-contracts` 是精簡的操作索引（operation 依 dispatcher 分組，每組一個 `## work_read` 之類的小標，每行 `- operation: 必填鍵`，沒有必填鍵的只寫 `- operation`；由已註冊的 operation 產生，dispatcher 與必填鍵直接取自它的 schema，可選鍵不列，完整鍵見單一操作契約。索引開頭有一段完整度通則：沒有 `completeness` 欄位就是完整，`partial` 帶 `nextCursor` 就續讀，帶 `unresumable` 就表示有紀錄沒讀到、空的或否定的答案不能當證據；各視窗沒讀到什麼、Agent 能做什麼，在 resource `work-intelligence://agent/completeness`）；單一操作的完整契約——由完整 Zod schema 產生的 JSON Schema、行為說明、額外驗證規則與原始 annotations——在 resource template `work-intelligence://agent/tool-contracts/{operation}`。Agent 第一次呼叫某個 operation 前讀取它的契約，只讀用得到的操作。dispatcher 會再以原 Zod full schema 驗證參數；任何層級的未知參數鍵都會回傳 `unrecognized_keys` 錯誤，列出未知鍵名與該層物件接受的鍵，不會被靜默丟棄；錯誤回應的大小不隨輸入變大：`details` 最多列 10 筆問題（`fieldErrors` 與 `formErrors` 合計），超過時 `formErrors` 另加一句「N more issue(s) are not listed.」，並點名最多 10 個沒有任何一筆被列出的欄位；10 筆的選法是每個欄位先各取一筆，再讓同一欄位的每種問題各取一筆。一筆未知鍵問題最多點名 10 個鍵名，其餘以「and N more」計數（超過第 10 筆問題的未知鍵改用 REST 措辭，不含「Accepted keys」，計數仍在），dispatcher 最外層多出的鍵也一樣。每個名稱、路徑片段與被引用的原值最多 64 個 UTF-16 單位，超過以 `…` 結尾，其中的控制字元與不成對的代理項顯示為 `�`；每則訊息最多 8,192 個單位；常見的混用鍵（`projectId`、`sessionId`、`id`、`kind`、`verdict`）還會指出這個操作實際用的鍵，例如「use `projectRoot`」或「use `status`」。operation 呼叫到不負責它的 dispatcher 時，錯誤碼 `UNKNOWN_OPERATION` 的訊息會指出正確的 dispatcher，並附 `dispatcher` 欄位；名稱拼錯或不存在時，同樣回 `UNKNOWN_OPERATION`（不超過 400 字元，不列出全部 operation）：若這個 dispatcher 有相近的名稱，附最多 3 個 `suggestions`；若只有別的 dispatcher 有相近的名稱，改指出那一個 operation 與它的 dispatcher；兩者都沒有時只附 `index`（操作索引的 resource URI）。名稱只有在 64 字元內且僅含英數字、底線與連字號時才會回顯。回應離開 dispatcher 前統一整理一次：任何層級中 `state: "complete"` 的 `completeness` 都省略；`outcome: "not_found"` 另帶 `idRule`，說明 ID 要完整比對，不接受前綴或縮寫。下方範例是操作本身的參數，實際 MCP 呼叫時須將 operation id 與其參數包在上面的 dispatcher envelope。

| MCP tool | Annotation | 用途 |
|---|---|---|
| `work_read` | `readOnlyHint: true`, `openWorldHint: false` | 執行任一唯讀操作 |
| `work_write_idempotent` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false` | 新增記錄或冪等地推進請求狀態 |
| `work_write_additive` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false` | 新增記錄或提案、建立請求或推進新的處理嘗試 |
| `work_write_overwrite` | `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: false` | 更新、連結、作廢或還原既有資料 |

MCP 寫入會在同一個 SQLite write transaction 核對 schema。報告儲存與提煉重試共用該交易；新版本、它取代哪些版本的紀錄與請求完成狀態會一起提交，失敗時一起回滾並保留先前的目前版本。同一個已完成請求重送摘要會回傳原結果，不會新增版本；原版本已被刪除時回傳 `report_summary_request_not_ready`。

呼叫範例：

```json
{
  "name": "work_read",
  "arguments": {
    "operation": "work_get_context",
    "arguments": { "projectRoot": "C:\\work\\assistant", "task": "修正報表時區" }
  }
}
```

下方各節以原 operation id 作標題，方便查找欄位語義；這些名稱不是 `tools/list` 的工具名稱。確切路由以 `work-intelligence://agent/tool-contracts` 索引為準，完整輸入 schema 以 `work-intelligence://agent/tool-contracts/<operation>` 為準。

## 參數慣例與刻意的差異

各操作的識別參數與 `idempotencyKey` 由各自的 schema 定義；別名只有下面讀取操作的兩組。下列差異是刻意的；索引每一行與各操作契約都由 registry 產生，`tests/mcp` 的規則測試列舉所有已註冊 operation，核對本文件的 Operation｜Dispatcher 表與 `idempotencyKey` 規則。

- `idempotencyKey`：請求類 operation（名稱以 request 開頭者）一律可選，省略時伺服器產生一個，因為這些請求在專案已有進行中的請求時直接回傳它，本來就冪等；提交類 operation（submit、save，以及 `work_finalize_session` 等會寫入內容者）一律必填，重送時靠同一個 key 回放原結果；`work_record_knowledge` 與 `work_attach_evidence`（以 Session、`kind`、`reference` 為鍵）收到內容不同的重送時回 `idempotency_conflict`，不寫入。`work_request_outstanding_cleanup`、`work_request_agent_review` 帶 key 時行為不變。`work_request_knowledge_candidates` 也接受可選的 `idempotencyKey`，但不儲存：它只回傳進行中的請求。`work_request_knowledge_page_update` 沒有 key，也不冪等：每次呼叫都多一筆請求，下一次回答會把那次讀取看到的請求一起結掉；`work_submit_knowledge_candidates` 與 `work_save_report_summary` 以 `requestId` 為鍵，所以不收 key：同一個已完成的請求重送不再寫入。報告摘要以第一次發布為準，回 `duplicate: true` 表示這個請求先前已發布過、這次送的內容沒有寫入（不比對內容）；要發布新內容就建立新的請求。
- 讀取操作的兩組別名：`projectRoot`／`projectId`，以及 `q`／`query`。`work_read` 的操作（`work_get_project_status` 除外，它問的就是那個路徑）只要契約寫了其中一個，另一個也收；一組只能給一個，兩個都給（值相同也一樣）會以驗證錯誤拒絕，不讀任何資料。契約只公告原本的名稱。兩種專案參數都先通過專案政策閘門：未追蹤、暫停或忽略的專案回 `skipped`，以 `projectId` 指到時不回傳資料夾路徑。`task` 不是別名；`work_get_context` 收到 `q`／`query` 會指出改用 `task`。
- 寫入操作不收別名：專案一律用 `projectRoot`（經路徑正規化與政策檢查）。`work_update_knowledge` 這類以 Knowledge 為對象的寫入也用 `projectRoot`，不收 `sessionId`。
- 只列驗證狀態、不附 `verification` 物件的回覆（回條、清單、context、搜尋、報告預覽、檔案歷程、圖譜），`passed` 但列有 `verification.gaps` 的那筆另帶 `partiallyVerified: true`；沒有缺口就沒有這個欄位。缺口的內容用 `work_get_session` 讀 `session.verification`。
- `work_get_context`、`work_recall`、`work_search`、`work_get_file_history` 與 `work_get_agent_review_context` 的專案名稱最多 722 個 JSON 字元；寫入時的上限是 120 個字，一定完整，只有匯入的更長名稱會被截，並帶 `nameTruncated` 或 `projectNameTruncated: true`。
- 送到本操作沒有的鍵時，錯誤指出去處，由各操作的 schema 查出：本操作某個物件欄位裡有這個鍵（`gaps` → `verification.gaps`）；本操作是工作階段更新（metadata、summary、title、work summary）且恰好一個其他更新操作收這個鍵時，列出它（`title` → `work_update_session_title`）。兩者都成立就都列出，並各以欄位或操作的說明區分（`summary` → `verification.summary` 或 `work_update_session_summary`）。兩個以上其他操作都收的鍵（`idempotencyKey`、`mode`、`privateSelection`）是控制用的，不指路。都不成立時沿用常見誤用鍵的提示（`work_get_context` 的 `sessionId` → `linkedSessionIds`、`work_recall` 的 `task` → `q`、`work_get_file_history` 的 `path` → `paths`、metadata 更新的 `mode` → `changedFilesMode`）；只要有一個鍵沒有提示，才附上可用鍵清單。
- Agent 審查的 `itemKind` 加 `itemId`：一個請求同時混有決策、Knowledge 候選與有疑慮的 Knowledge 三種項目，id 不保證跨種類唯一，所以 verdict 用以 `itemKind` 區分的 discriminated union（`decision`／`candidate`／`knowledge`），每項以 `itemKind:itemId` 識別。整理未結項只有一種項目，只需要 `itemId`。
- 判定欄位：整理未結項的判定欄位是 `status`（`completed`／`not_needed`／`acknowledged`），不是 `verdict`；Agent 審查的 verdict 物件才用 `verdict`（`confirm`、`reject`、`promote` 等）。名稱相近但欄位不同，傳錯時錯誤會指出該用的鍵。
- 部分 context operation 不是唯讀：`work_get_agent_review_context`、`work_get_knowledge_candidate_context`、`work_get_report_context`、`work_get_metadata_backfill_context` 讀取時會把 pending 請求推進為 processing，所以歸在 `work_write_idempotent`；`work_get_outstanding_cleanup_context` 不會認領或改變請求，所以是 `work_read`。dispatcher 是用戶端的權限邊界，operation 不會在 dispatcher 之間移動；呼叫到錯的 dispatcher 時，`UNKNOWN_OPERATION` 的訊息會指出正確的那一個；名稱拼錯時則列出本 dispatcher 內相近的 operation。
- 完整 id：`work_resolve_outstanding_items` 與其他寫入 operation 只接受完整 id（UUID），不解析短前綴，因為短前綴可能指向非預期的項目。對不到的 id 會在回應中以代碼指出（`not_found`，清單裡的 id 另給位置），並附 `idRule` 說明需要完整 id。

## 敏感資料遮蔽

新建記錄的寫入工具會先移除 `<private>…</private>` 包住的內容（整欄更新已保存的 Session 時只移除選取的區塊，見下一段；標籤不分大小寫、可跨行，整段換成 `[REDACTED:private_block]` 並計為 `private_block`；區塊必須有結尾標籤，沒有結尾的 `<private>` 會照原文保存；區塊內的憑證只算一次 `private_block`；handoff 檔案會在截斷長度前先移除區塊），再依固定規則遮蔽已知格式的憑證；成功回應可帶 `redactions: { total, byKind }`，其中只有各類型數量，不含原文或憑證片段。這涵蓋 finalize、摘要／workSummary／verification 修正、Evidence、Knowledge、候選、報告整理、Knowledge 頁面（含要求頁面時的標題與問題）與 handoff 匯入。Session 回應另帶 `redactionCount`，Session 面板顯示已遮蔽數量。JSON 欄位（例如事件明細）只遮蔽其中的文字值，物件的鍵名是 `password`、`token`、`access_key`、`authorization` 這類憑證名稱時（鍵名中間夾 `_`、`.`、`-` 也算），寫入當下就把整個值換成一個標記；整個值本身是已知格式的憑證時用那個格式的類型，否則計為 `environment_secret`，值裡有 `<private>` 區塊又有其他文字時整個值只算一次 `environment_secret`。一個儲存欄位（一段文字，或一個 JSON 欄位裡的所有字串）當成一份文件遮蔽：私鑰或連線字串分在同一欄位的不同字串時，被蓋到的每個字串各換成一個標記，鍵名與項目數量不變；遮蔽不會跨到另一個欄位。`redactions.total` 等於輸出裡新增的標記數（分成三段的私鑰算三筆）；唯一的例外是同一個物件裡兩個鍵名被遮成同一個標記，寫入只留後一個屬性，計數多一筆。報告區塊的 `sourceSessionIds`、Knowledge 頁的章節標題與來源 Session、verification 的 `status` 這類名稱，命中只是跨過它們時照原文保留，所以報告呈現版與 Knowledge 頁照常運作；名稱本身含有祕密時照樣遮蔽。私鑰標頭與標尾分在 workSummary 不同段落時，中間的條目也會遮蔽；引用這兩行時請寫在同一個條目。遮蔽結果再遮一次不會改變，所以匯出不會再改寫已存下的值。匯入／匯出與既有資料整理請使用 CLI `pnpm db:redact`；MCP 沒有資料庫整理、刪除備份或改路徑能力。

整欄更新已保存的 Session（用開工記錄的 `idempotencyKey` 再呼叫 `work_finalize_session`、`work_update_session_summary` 的 `mode: "replace"`、`work_update_session_work_summary`）時，每個欄位都整段送出，伺服器只遮蔽 `privateSelection` 指名的區塊；其他區塊連同標籤照原文保存。**這是 1.8.0 的行為變更**（1.7.28 以前，取代摘要會遮蔽送出文字裡的每個區塊）。契約如下：

- `privateSelection: { baseVersion, blocks: [{ field, start, end }] }`。`baseVersion` 是讀到的 `session.writeRevision`：開工回條、每一種更新回條、`work_get_session` 的每一種 view（含 `session_unchanged`）都帶這個值。`start`／`end` 是該欄位將保存的文字裡一個完整區塊的範圍，單位是 UTF-16 code unit；清單欄位以各項目用換行接起來的文字計算。欄位說明在各操作的輸入 schema，步驟與例子在 `private-content` 指南。
- 沒有附上合法選取時，不要把私密內容送進這類寫入。送出的欄位若仍會把 `<private>` 標籤當文字保存，這次寫入就必須帶 `privateSelection`（`blocks` 可以是空清單）：用 `work_update_session_summary` 的 `mode: "replace"`、`work_update_session_work_summary`（兩種 mode，只看送出的段落）或用開工記錄的 `idempotencyKey` 再呼叫 `work_finalize_session` 時，沒帶就回 `version_required`。`work_update_session_title` 與 `work_update_session_metadata` 的 verification 不接受選取（標籤會照原文保存），不要在那裡送私密內容；要隱藏請在 Web 編輯器，或用 `pnpm db:redact --private-blocks`。
- 選取被拒時回 `outcome: "private_selection_rejected"`（`reason` 為 `stale_version`、`version_required`、`not_a_block` 或 `field_not_written`），整筆不保存，`idempotencyKey` 沒有被用掉。`version_required` 不帶 `currentVersion`：呼叫端沒有讀過這個 Session，必須先 `work_get_session`，再帶 `baseVersion` 重送。`stale_version` 表示 Session 在讀取後被寫過（任何寫入都算，包括 metadata）：重新讀取、在現在要送的文字上重新選取，再用同一個 `idempotencyKey` 重送。
- `mode: "append"` 會遮蔽這次送出文字裡的區塊；區塊在已保存的摘要裡開頭時才需要選取。
- 隱藏區塊是照內容比對：選取的區塊隱藏後，這個 Session 其他欄位、以及由欄位長出的列（未結事項、決定、標題與 verification 的歷史列）裡文字相同的區塊也一併隱藏；改寫過字句的內容不會被找到。沒被選取、但文字相同的區塊在別的欄位也會被隱藏。

**寫入上限**：寫得進去的值，匯出檔就匯得回來。每個文字值最多 2,000,000 個 UTF-16 單位、JSON 最多 100 層、一列最多 32 MiB，量的是遮蔽憑證、正規化、合併之後實際要存下的值（所以合併多次累加、遮蔽讓文字變長也會被量到）。會讓某個值超過或更大時整筆拒絕、什麼都不寫，回應為 `code: "stored_value_too_large"`，帶 `field`、`size`、`limit`（只是附加時另帶目前的 `stored`）與可照做的 `error`；縮短後用同一個 `idempotencyKey` 重送即可。合併累加到超限時改用取代：摘要用 `mode: "replace"`，檔案清單用 `changedFilesMode: "replace"` 並在同一次呼叫連同 `changedFiles` 一起送（沒帶 `changedFiles` 的 `"replace"` 等於 `"merge"`）。`events[].details` 超過 100 層在輸入檢查就回錯誤。隱藏選取的區塊時，若標記會讓同一筆 Session 的其他記錄超限，也整筆拒絕（`field` 是 `表.欄`）。修正前已存下的超限值仍可讀、可改、可縮短、可作廢，只擋讓它變得更大的寫入。

## 更新與重新連線

`pnpm setup:agents` 與 `pnpm start:mcp` 都會透過穩定的 MCP launcher（`apps/mcp/dist/launcher.js`）啟動 server。launcher 以子行程執行 `apps/mcp/dist/index.js`，在 Agent 與子行程之間逐行轉送 JSON-RPC；`pnpm build` 寫出新建置後，同一個 MCP 連線會自動改用新版，Agent 不必重新連線：

1. launcher 在每個請求前與閒置時（約每秒一次）比對磁碟上的建置識別（`<版本>:<dist 雜湊>`，與 `restartRequired` 判斷相同；建置進行中不切換）。
2. 偵測到新建置時，新請求先排隊，等進行中的請求全部回覆；Agent 取消的請求（`notifications/cancelled`）不會有回應，會直接從進行中移除。若 30 秒內仍有請求沒回覆，這次先不切換，之後的請求照常交給舊版，不再重新等待；進行中的請求都結束後再切換。
3. 啟動新子行程，重播 Agent 原本的 `initialize` 與 `notifications/initialized`；新子行程的 initialize 回應由 launcher 吞掉，Agent 不會看到第二次握手。
4. 新子行程初始化成功才切換並結束舊子行程（Windows 以 TerminateProcess 確實結束），再依序送出排隊的請求。新版的 tools 或 resources 清單和舊版不同時，送出 `notifications/tools/list_changed`／`notifications/resources/list_changed`。
5. 新子行程啟動失敗或逾時（15 秒）時保留舊版繼續服務，下一個請求收到 JSON-RPC 錯誤（`-32603`）說明新版無法啟動；同一建置不再重試，下一次建置會再試。子行程意外結束時，進行中的請求收到錯誤，launcher 以同樣的握手重播重新啟動它（60 秒內超過 3 次就停止）。第一次啟動時若建置標記檔（`.work-intelligence-build-in-progress`）仍在，最多等 15 秒就以目前的 dist 啟動並在 stderr 提示。launcher 自己送給子行程的請求使用帶隨機 nonce 的私有 id，回應一律不會轉給 Agent。stderr 原樣轉送。

在 launcher 下，`server` 狀態另帶 `launcher: { version, restartRequired }`。新的 server 建置不會讓 `restartRequired` 變成 `true`（launcher 會在下一個請求前切換，`message` 會說明）；只有 `launcher.js` 本身的內容改變時，`restartRequired` 與 `launcher.restartRequired` 才是 `true`，需要重新連線一次。launcher 只依賴 Node 內建模組並以檔案內容雜湊識別，重新 build 但內容不變時不會要求重連。

直接執行 `apps/mcp/dist/index.js` 的舊註冊仍可使用，但沒有自動切換，維持下表的規則；`pnpm setup:agents` 會把它升級成 launcher，`pnpm check` 會提示。

| 建置變更（未經 launcher） | 回報 | Agent 行為 |
| --- | --- | --- |
| 僅實作改變、相容性識別相同 | `restartRequired: false`、`updateAvailable: true` | 照常讀寫，收尾提醒重新連線 |
| schema、工具清單、完整 operation 契約或 instructions 改變 | `restartRequired: true` | 停止操作，請使用者重新連線 |
| 建置識別不可讀或相容性無法確認 | 保守要求重新連線，監測可能不可用 | 先確認建置完整，不宣稱目前連線是最新版 |

Schema 31 新增資料與 Agent 讀取稽核 revisions。MCP build 相容性識別包含 schema 版本；資料庫升級後，舊版 MCP 會回報 `restartRequired: true`，使用者需要重新連線。所有 MCP 寫入也會在交易內檢查實際資料庫 schema；外部 migration 完成後，舊 writer 不會寫出舊格式資料。這個檢查在 storage 層對所有寫入交易生效（REST server 同樣受保護，回 `server_restart_required`）；讀取失敗時也再比對一次實際 schema，資料庫較新就回同一個代碼，不回原始 SQL 錯誤（`explainFailure`）；通過檢查的結果會依 SQLite `data_version` 快取，其他連線沒有提交時不會重複查詢。

## 資料庫錯誤與啟動失敗

MCP 開啟資料庫失敗（每次工具回答裡的 `error`）的長度不隨資料庫內容變大：升級因無法保存的時間而停止（`DATABASE_UNREADABLE_TIMES`）時，訊息只有標題（含值的個數）和一句固定指引，請使用者在終端機不帶參數執行 `db:repair-instants`，它會列出每個值與修復命令；其他啟動失敗的訊息最多 8,192 個單位。MCP SDK 自己回答的協定層錯誤（未知的工具、資源或 prompt 名稱）會回顯呼叫者送來的名稱，回應大小等於請求大小加固定字樣。

資料庫無法完成操作時，operation 回傳 `isError: true` 與 JSON `{ "code": "...", "error": "..." }`；`error` 是固定的使用者文字，不含 SQL、SQLite 訊息或路徑。下列三種都表示這次寫入沒有改動任何資料，問題排除後可以直接重試同一個 idempotency key：

| `code` | 意義 | Agent 行為 |
| --- | --- | --- |
| `DATABASE_BUSY` | 另一個行程（另一個 Agent、Web API、維護命令）正持有寫入鎖。有人在升級、永久刪除、匯入或整理檔案時，會寫入的呼叫先等最多 45 秒才回這個錯誤，訊息會說明；等待期間同一個 MCP 的讀取照常回答 | 稍後以同一個鍵重試，不會多存一筆；不要建議從備份還原 |
| `DATABASE_READ_ONLY` | 資料庫檔案或所在資料夾目前唯讀；讀取 operation 仍可使用 | 請使用者確認檔案與資料夾可以寫入，再重試 |
| `DATABASE_DISK_FULL` | 磁碟空間不足 | 請使用者釋放資料庫所在磁碟的空間，再重試 |

MCP 連線時不開啟資料庫，第一次需要資料庫的工具呼叫才開啟，之後沿用同一個連線；所以 `initialize`、`tools/list` 的回應時間和資料庫大小無關，需要升級時由那一次呼叫完成（資料庫大時那一次要等，升級期間同一個 MCP 不回應其他請求）。開啟時，已是最新 schema 的資料庫只讀取 schema 版本，不需要寫入鎖，所以另一個行程正在寫入時仍能開啟並提供讀取；只有需要 migration 時才取得寫入鎖並先建立 migration 前備份。MCP 以寫入方式開啟資料庫之前會先唯讀看一次：資料庫旁有沒有完成的變更（寫入中途被中斷留下的「-journal」），或資料庫檔案不存在而旁邊留著「-journal」等檔案、還原改名保留的檔案（名稱含「.replaced-」）或舊版還原留下的暫存檔（名稱含「.restoring」）時，MCP 不開啟、不建立新的資料庫，也不寫任何東西，回 `DATABASE_NEEDS_RECOVERY`；以寫入方式開啟會讓 SQLite 套用或刪除那個檔案，而它不一定屬於這個資料庫。訊息只給資料，不組指令：停下的資料庫與最新一份更新前備份（有這份備份時）的完整路徑各占一行，再說明怎麼還原；`db:restore` 沒有選擇資料庫的選項，還原的是 `WORK_INTELLIGENCE_DB` 指向的資料庫，所以使用者要先把它設成訊息裡停下的資料庫路徑（MCP 設定裡設了 `WORK_INTELLIGENCE_DB`、終端機沒有時，不設會還原到別的資料庫）。Agent 應把訊息轉告使用者，請他開啟桌面 App，依「狀態」分頁「資料庫」卡片的說明按「撤銷沒有完成的變更」或「從備份還原」（沒有 App 時照訊息用 `db:backups` 列出備份、`db:restore` 還原），不要自己刪除、改名或移動資料庫旁的檔案；資料庫檔案不存在、只留著那些檔案時，確定不需要它們的使用者可以自己移走，Agent 不替他做。Work Intelligence 建立新的資料庫時先在旁邊的暫存資料夾建好、已是 WAL 模式，才放到資料庫的位置，建立途中被中斷不會在那裡留下任何東西；WAL 模式的寫入中途被中斷也不會留下「-journal」。會遇到的是 1.7 的檔案升級到一半被中斷、從備份或匯出複製來的檔案第一次開啟時被中斷，或其他程式寫過的檔案。開啟失敗時，那一次工具呼叫回傳錯誤代碼與怎麼處理；之後的工具呼叫會再嘗試開啟：距上一次失敗結束要等和那次嘗試一樣久、且至少 1 秒，期間的呼叫直接回傳同一個錯誤。排除原因後就照常服務，不必重新連線，最多多等上一次嘗試的時間。schema 比程式新（`DATABASE_SCHEMA_VERSION_TOO_NEW`）時，更新 Work Intelligence 之後要重新連線 MCP，訊息會提示。原因沒排除時，每次重試都會重做一次開啟；migration 本身失敗的大型資料庫一次可能要數十秒，所以連續失敗時花在重試的時間最多一半。處理方式見[疑難排解](troubleshooting.md)。

## `work_finalize_session`

在既有 closing handoff 完成後呼叫。`idempotencyKey`、`changedFiles`、`verification` 與固定格式的 `workSummary` 必填；Agent 必須在工作開始時（確認專案正在記錄後）擷取並保留當時已變更的路徑，finalize 時以 `baselineChangedFiles` 傳入；系統會從本次 Session 排除這些路徑、來源與變更事件。若從基準路徑改名，會將新路徑記為新增檔案。基準路徑預設整筆排除，因為單靠路徑看不出工作期間有沒有再改。Agent 若自己用工具又改了某個基準檔案，要用帶 `baselineChangedFiles` 的 `in_progress` 起始記錄開始；MCP 在這次呼叫當下讀取那些路徑的 Git index 與工作樹內容，只保存雜湊與工作樹識別的雜湊，不保存內容或絕對路徑。完成時再把自己改過的基準路徑傳入 `baselineReEditedFiles`（只放自己改過的；不在 `baselineChangedFiles` 內的路徑會被忽略），MCP 重新讀取後，同時符合下列條件的路徑才保留在 Session：有起始指紋、同一個 Git 工作樹、index 或工作樹內容與起始時不同、同時間重疊的其他 Session 沒有在 `changedFiles` 列出同一路徑。其餘仍整筆排除。保留路徑的狀態以 Agent 的 `changedFileChanges` 為準；沒有時由指紋推得：原本不存在、現在存在為 `added`，反之為 `deleted`，其他為 `modified`（改回 HEAD 內容也是 `modified`）；來源只用 Agent 自己傳的，預設 `agent`，不會加上 `git` 或 `worktree`。改名到被保留的基準路徑記為 `modified` 並省略 `previousPath`；從基準路徑改名的規則不變。從 HEAD 觀察狀態時，基準路徑（含被保留的）仍一律跳過。起始指紋只在 `in_progress` 起始記錄寫入一次，先到先用，且不屬於冪等比對；完成（含用 `work_update_session_metadata` 改為非 `in_progress`）時刪除，改存不含雜湊的結果事件：`field: "baselineChangedFiles"`、`source: "server_observed_git"`、`reattributed`（路徑與 `index`／`worktree`／`both`）、`excludedCount`，被同時段 Session 擋下的路徑列在 `vetoed`。回補（帶 `completedAt`）、沒有起始指紋、Git 或檔案讀取失敗、符號連結、目錄、超過 8 MiB 的檔案、合併衝突或子模組路徑、超過 200 個路徑時，一律維持整筆排除，儲存本身不受影響。起始記錄若在工作中途才送出，送出前的修改無法歸屬；改完又還原成起始內容的檔案不會保留。不帶 `baselineReEditedFiles` 的呼叫與過去完全相同。若無法在開始時擷取基準，應省略欄位，不要事後推測。完成時再檢查工作樹／diff，沒有本次檔案變更時傳 `changedFiles: []`。`verification.status` 必須明確是 `passed`、`failed`、`in_progress` 或 `not_run`；選填 `verification.gaps`（字串陣列，最多 10 項、每項 1–300 字元，任何狀態都能帶）逐項寫沒驗證的範圍與原因：省略代表沒有聲明，`[]` 代表明確沒有缺口，兩者照原樣保存；`passed` 且 `gaps` 不為空時，Web 與報表顯示「部分驗證」，狀態值不變，伺服器也不會從 `gaps` 建立未結項。回條在狀態為 `passed`、有 `gaps` 但 `nextSteps` 為空時，`next` 帶 `gaps_without_next_steps`；狀態為 `passed`、沒有 `gaps` 而驗證文字提到未執行、未驗證、沒有執行、not run、not verified 等字樣時，帶 `verification_gaps_missing`（關鍵字比對，可能誤判，只提示不拒絕）；`in_progress` 是開始時的起始記錄（`nextSteps` 可省略，不會產生未結項），之後以相同 `idempotencyKey` 再次 finalize 即原地完成同一筆 Session（`completed_at` 移到完成時間）。開工記錄不算已完成的工作：報告、報告來源快照與 Agent 自主決策統計都排除 `in_progress` 的 Session，報告另在 `inProgress` 列出（最多 20 筆與總數）。若改用 `work_update_session_metadata` 完成而沒有帶 `completedAtNow`，`completed_at` 仍是開始時間，這筆 Session 會算在開始那天；跨日的工作請用相同 `idempotencyKey` 再次 finalize，或在更新時帶 `completedAtNow`；完成時若沒有傳入 `startedAt` 或帶時間的 `events`，沿用起始記錄已存的 `startedAt` 與說明來源的事件（中途 MCP 重啟也一樣，回條此時不含 `startedAtSource`），Session 關聯也保留原本的 id；已完成的 Session 不會被較早的起始 payload 降級（回 `idempotency_conflict`），回條在 `in_progress` 時不含 `executionStatus`，`next` 帶 `complete_start_record`。不能以開始執行推定通過。`workSummary` 固定包含 `outcomes`（成果）、`scope`（範圍）、`decisions`（決策）、`verification`（驗證）、`nextSteps`（API 相容欄位，畫面標示「狀態／未結項」）五個陣列；每個元素是一件已確認的短句，沒有證據時傳空陣列，不使用 `##` Markdown 標題。`nextSteps` 只能記錄已知限制、未完成項目、證據缺口或未驗證情境，不可寫建議或未來計畫；每個項目也會成為有穩定 id、連結來源 Session 的未結項。只有本次工作直接驗證完成、且仍為同專案 `pending` 的項目，才能透過選填 `resolvedOutstandingItemIds` 傳入 id 標記完成；有效轉換與 Session 在同一交易保存並保留稽核紀錄，無效、已處理或跨專案 id 只在回條的 `unresolved` 回報原因代碼，不透露其他專案資料，也不回顯請求帶來的 id。收尾前重新取得帶本次 task／paths 的 context，閱讀 `relevant.outstandingItems` 的來源 Session 再判斷。當本次非空 `nextSteps` 明確取代舊項目時，才傳 `supersededOutstandingItemIds`（最多 200 個 id），舊項目在同一交易轉為 `not_needed`，稽核的 `actorSessionId` 指向本次 Session。項目無效／已處理／作廢／跨專案時維持原狀，回條的 `unresolved` 列出原因代碼。完成開工記錄（`in_progress`）時，原本的 `nextSteps` 項目有三種處理，三選一：做完了，列入 `resolvedOutstandingItemIds`，項目標為 `completed`，稽核的 `actorSessionId` 是本次 Session；還沒做完，留在 `nextSteps`；不再相關，從 `nextSteps` 移除，項目標為 `not_needed`。移除但沒列入 `resolvedOutstandingItemIds` 的項目不會自動記為完成，因為沒有完成聲明。同一個交易內的順序是：先套用 `resolvedOutstandingItemIds`／`supersededOutstandingItemIds` 並判斷警告，再依 `nextSteps` 同步（移除、改寫、新增）；因此已列入 `resolvedOutstandingItemIds` 的開工項目不會被同步關成 `not_needed`，也不會出現 `already_not_needed`，被整理請求保留的項目維持 `pending` 並回報 `held_by_cleanup`。請求本身自相矛盾時整筆拒絕，見下方「finalize 的拒絕」。重試從原 Session 稽核還原結果，不套用新的 id：本 Session 自己因 `nextSteps` 移除而關閉的項目只計入回條的 `counts.notNeeded`，所以重試回條與第一次相同。finalize 回條的 `related` 用本次已保存 title／summary 與 changedFiles 排序仍 pending 的舊項目，排除本次新建的項目；每筆只有 id 與 `sourceSessionId`，文字用 `work_list_outstanding_items` 讀取，來源標題與時間用 `work_get_session` 讀取。不得依 `nextSteps` 文字、排名或提示推測完成狀態。Git 狀態另由可選 metadata 記錄。這讓工作歷程、Session 面板與 Agent context 都能用緊湊且一致的方式呈現。同一個請求原樣重送（同一個 key、同樣內容）會得到原本 Session 的回條，`duplicate: true`。完成開工記錄時，沒送的欄位不會清掉開工記錄已存的值：沒送 `changedFileChanges` 時，仍在 `changedFiles` 的檔案保留原本的變更狀態（改名的舊路徑一起保留），這次由 Agent 或 Git 觀察到的狀態優先；沒送 `changedFilesProvenance`、`externalSessionId` 時保留原值；沒送 `agentModel` 時保留原值，但完成的是另一個 Agent 用戶端時不沿用。有送就照送的存，`changedFileChanges: []` 與 `changedFilesProvenance: []` 是清掉。從 `changedFiles` 移掉的檔案，狀態與來源一起移除。`workSummary` 與 `events` 仍以完成時送的內容為準。例外：升級前寫入或由匯入帶入的開工記錄沒有保存請求的指紋，第一次原樣重送會改寫一次（`duplicate: false`），之後重送才回 `duplicate: true`。`projectRoot` 與 `idempotencyKey` 之外的任何內容不同時：紀錄仍是 `in_progress` 就以這次請求整筆改寫（帶了 `diagrams` 就取代這個 key 附的圖），已完成就回 `idempotency_conflict`，什麼都不寫。比對的是遮罩後的內容；升級前寫入的已完成紀錄只比 `summary`。

沿用的內容有三個界線：沿用的改名若舊路徑這次已涵蓋，只記為新增檔案；`changedFileChanges` 只送部分檔案時照送的存，沒送到的檔案不沿用舊狀態；開工記錄帶 `verification.gaps`、完成時沒帶，`gaps` 不沿用，因為 `verification` 以完成時送的為準。以 `work_update_session_metadata` 取代檔案清單而沒送 `changedFileChanges` 時，仍列出的改名也保留舊路徑。

**finalize 的拒絕**：請求自己就能判定矛盾、與資料庫狀態和時間無關時，整筆拒絕，回傳 `outcome: "rejected"`，什麼都不寫入（沒有 Session、沒有未結項轉換，資料版本也不變）。MCP 回條含 `code`、`field` 與 `ids`（有 id 時是個數，不回顯 id），各 `code` 的修正方式在 `work_finalize_session` 契約的對照表（storage 的結果另有 `reason` 與 `fix`）。七種 `code`：`both_lists`（同一個 id 同時在 `resolvedOutstandingItemIds` 與 `supersededOutstandingItemIds`）、`superseded_without_next_steps`（有 `supersededOutstandingItemIds` 但 `workSummary.nextSteps` 是空的）、`knowledge_applied_and_contradicted`（同一個 Knowledge id 同時在 `appliedKnowledgeIds` 與 `contradictedKnowledgeIds`）、`started_after_completed`（兩個時間都由 Agent 提供，而 `startedAt` 晚於 `completedAt`）。另三種來自 `git.commitSha`（`field` 為 `git.commitSha`，需要資料夾是 Git checkout）：`commit_not_found`（前綴沒有對應的物件，或對應的物件不是 commit，例如 tag 或 blob；分支名稱與 tag 名稱不會被當成前綴）、`commit_ambiguous`（前綴對應兩個以上物件）、`commit_unresolvable`（前綴無法查詢：資料夾不是 Git checkout，git 無法執行，或查詢期間專案的資料夾、狀態或 Git 設定改變）。前綴（7–64 位十六進位，不分大小寫）會解析成完整小寫 OID 後保存；完整 OID 不啟動 git，原樣（小寫）保存。`work_update_session_metadata` 的 `git.commitSha` 同樣依此解析並回傳同樣的 `rejected`。依對照表修正後用同一個 `idempotencyKey` 重送即可。已保存過的 `idempotencyKey` 重送仍先回 `duplicate` 或 `idempotency_conflict`，不會被這些檢查改成拒絕。`rejected` 和 `idempotency_conflict` 一樣是正常的工具回應，不設 `isError`：呼叫本身成功，Agent 讀 `outcome` 判斷。其他警告（未結項已處理、跨專案或不存在的 id、不存在的 Knowledge id）不變。

`changedFiles` 中沒有對應 `changedFileChanges` 項目的路徑（path 與 previousPath 都不符），伺服器會自己向 Git 詢問狀態。這只在 tracked 專案、且呼叫沒有 `completedAt` 時進行（補登工作的工作樹已不代表該時間）；原樣重送不會再查。比較對象是這段工作第一次開頭讀取（見 `startedAt`）抵達時伺服器看到的 HEAD commit（若它已不是目前 HEAD 的祖先，則改用目前 HEAD）；完成開工記錄時改用該開工記錄領走的 HEAD commit（連線在開工記錄之前沒有讀取過時，就是寫入開工記錄當下看到的 HEAD，開工後立刻 commit 的檔案因此不會漏掉；第一次寫入時以 `field: "segmentBase"` 的 `note` 事件存在 Session 上，紀錄離開進行中時移除；修正前寫入的開工記錄沒有這則事件，沿用目前這一段的 HEAD）。已知限制：前一件工作在下一件工作開工之後才 commit 的檔案，仍可能出現在下一件工作的觀察結果中；同一個連線期間 worktree 在同一路徑重建時，之後的開頭讀取不更新記住的時間與 HEAD，那段期間 commit 的檔案可能沒有狀態。再加上未追蹤檔案：未追蹤或新增的記為 `added`，內容改變為 `modified`，已移除為 `deleted`；Git 在列出的路徑之間偵測到的改名記為 `renamed` 並帶 `previousPath`（複製記為 `added`）。Git 沒有回報的路徑不給狀態，不猜測。整批最多執行 4 個 Git 行程（基準比對、已追蹤、未追蹤，加上一個確認 Git 用的 git dir、工作樹、共用目錄與所在的相對位置都符合登記資料夾的那一個；不逐檔呼叫），不經過 shell，每個 1.5 秒逾時，並在資料庫寫入鎖之前執行；不是 Git repository、沒有 git 或逾時等失敗，只略過這次觀察，保存仍會成功。伺服器只在已確認的檢出觀察：monorepo 的子資料夾（沒有自己的 `.git`）要由使用者指定包含它的 checkout 才讀 Git（路徑以專案資料夾為基準），沒有指定時，以及旁邊還有其他 worktree 的主檢出，都不供應變更狀態、HEAD 與基準指紋；升級前寫入的 `segmentBase` 事件不再被借用。HEAD、分支與 commit 一律由 Git 行程讀出（每次一個行程，同樣要通過確認；讀取的當下 HEAD 正在移動時，再用兩個行程重讀），不讀 `.git` 內的檔案；尚無 commit 的 repository 只記檢出，不記分支名。需要 Git 2.13 以上（`rev-parse --absolute-git-dir`）；更舊的版本一律當成讀不到，請自行提供 `git.commitSha`。繼承來的 `GIT_*` 環境變數會被忽略，這些呼叫也停用 fsmonitor。確認之後的讀取都釘在確認時看到的 git dir 與工作樹上；已知限制：若 git dir 在確認之後、讀取之前被換成另一個 repository，後面的讀取會讀到那一個 repository 而不再做擁有者檢查。使用者自己的 repo 設定（例如 clean／smudge filter）仍可能在 `git diff` 時執行，這與使用者在該 repo 執行 git 的信任範圍相同。Agent 回報的狀態永遠優先；每次伺服器補上的狀態都會以 `note` 事件記在 Session 上（`field` 為 `changedFileChanges`、`source` 為 `server_observed_git`，並記錄 `base` 與 `paths`）。

MCP 回應是一張回條：只有代碼、旗標、計數與 id，不回顯 Agent 送出的文字，文字區塊與 `structuredContent` 的 JSON 各自不超過 2,000 字元。上限來自固定的形狀表：每個欄位有最大寬度，清單只用剩下的空間由前往後放入最多項，放不下的以 `omitted` 計數（`partial: true` 只表示伺服器本身的清單不完整）；超過 64 字元的 id 不顯示，改寫 `idOmitted: "too_wide"`，不截短也不在寫入時限制 id 長度。`outcome` 有四種：`finalized`、`idempotency_conflict`（`cause`：`content_differs` 表示該 Session 已用不同內容完成，改用對應的更新工具修改（summary 也不同時回條帶 `suggestedTool`，並以 `suggestedToolNeeds: "idempotencyKey"` 說明除了 `sessionId` 與新的 summary，還要給它一個 `idempotencyKey`；沿用這次完成請求的 key 即可，兩種寫入的 key 分開比對），`unconfirmed` 表示該 Session 沒有留下當時的請求、無法確認內容相同，先讀 `sessionId`，缺的用更新工具補，不要換 key，`key_held_elsewhere` 換新的 `idempotencyKey`；`which_record`、`record_not_here`、`record_deleted` 是這把鍵本身指不出一筆紀錄，見下方「一把鍵指的是哪一筆」）、`rejected`（見上方），以及 `skipped`（`projectStatus`；未註冊的專案可帶 `matchingProjects` 個數，用 `work_get_project_status` 讀名稱；資料夾是同一個 repository 的 linked worktree 而沒有歸到專案時帶 `cause`：`worktree_not_followed` 表示專案沒有開啟跟隨，`ambiguous_checkout` 表示有兩個以上的專案在跟隨，或這個資料夾以別的名稱登記了兩個以上的專案，都由使用者在專案設定處理，不要重試；專案設定在請求期間改變時帶 `cause: project_changed`）。`projectRoot` 用資料夾的另一個名稱（目錄連結、Windows 短檔名）時，仍是登記在那個資料夾的專案。經跟隨的 worktree 記到專案時，`finalized` 的 `session.projectId` 是那個專案。跟隨只認 repository 自己列出的檢出（主工作區，以及 `worktrees` 登記的路徑）：`.git` 是連到別處的連結的資料夾，或 git dir 放在別處的主工作區，沒有自己註冊就照未註冊回答。`work_finalize_session`、`work_update_session_metadata`、`work_apply_metadata_backfill` 在閘門與寫入之間會讀 Git，寫入前會再確認一次：專案在這段時間被暫停、忽略、搬移或刪除時回 `skipped`，什麼都不寫。跟隨的 worktree 另以同一個政策判定重算（用 Session id 的更正與批次回補，重算的是紀錄所在資料夾的判定）；執行期間這個資料夾被直接註冊、第二個專案開始跟隨或跟隨被關閉時，這次不寫入。

`finalized` 的 `session` 只有 `id`、`executionStatus`、`completedAt`、`updatedAt`、`verificationStatus`（有缺口時另有 `partiallyVerified`）、`changedFilesCount`，以及伺服器自己決定或補上的事實：與請求不同的 `startedAt`（附 `startedAtSource`：`events` 或 `server_observed`）、`changedFilesDiffer`（保存的 `changedFiles` 與請求不同，例如正規化、排除基準或由變更事件加入；用 `work_get_session` 讀）、`checkout`（Git 資訊是在哪一種檢出觀察到的：`main`、`linked`，或 `unknown`＝你自己送的值或舊資料；只有種類，worktree 名稱是 `work_get_session` 的 `linked:<名稱>`）、`elsewhere`（這筆記錄是在另一個檢出建立的，不是這次呼叫所在的那個）、完整 OID 的 `commitSha`（40 或 64 位十六進位，縮寫不顯示；`checkout` 是 `unknown` 時也不顯示）、`voidedAt`。其他欄位：`duplicate`、`position`（這次呼叫所在的檢出種類：`main`、`linked`、`none`）、`gitOmitted`（沒有存 Git 資訊的原因：補登的 `backfill`；登記的資料夾有其他 worktree 而無法確認你在哪一個的 `multiple_worktrees`；確認是你的檢出卻讀不到 HEAD、或 worktree 清單讀不到的 `unreadable`；三種都用 `work_update_session_metadata` 送你自己確認過的完整 `git.commitSha`；`work_update_session_metadata` 把開工紀錄改為完成時也帶同一個欄位）、`next`（還要做的事，代碼）、`counts`（大於 0 的計數）、`server`（重啟狀態），以及清單 `unresolved`、`timestampWarnings`、`nextStepsFlags`、`continued`、`related`、`knowledgeToReview`、`unreportedKnowledge`。每個 `next` 代碼、`counts` 鍵、`rejected` 代碼與 `unresolved` 原因要呼叫哪個工具，都寫在 `work_finalize_session` 契約的對照表，這裡不重複。title、summary、workSummary、`changedFiles`、`resolvedOutstandingItemIds`、`supersededOutstandingItemIds`、警告文字與 Knowledge 標題都不回傳，需要時以 `work_get_session`、`work_list_outstanding_items` 讀取。`structuredContent` 是同一張回條加上 `sessionId`、`executionStatus`、`changedFilesCount` 與 `verification: { status }`。storage 的 finalize 結果不變（測試、bench 與 CLI 仍拿到完整 Session）。

**同一個請求重送**（1.8.0 起）：不寫入任何資料，回條帶 `duplicate: true`。`counts`（`changeStatusMissing` 除外）說的是第一次呼叫實際寫了什麼。`unresolved` 是第一次沒做成、現在仍沒做成的部分，代碼是現在的原因：緊接著重送與第一次相同；之後有人做掉的不再列；已經沒有東西擋住的是 `not_saved`；這筆記錄作廢期間一項都不列，取消作廢後照現況再列。`gitOmitted` 只有在第一次沒存到 Git 資訊、而且記錄現在仍沒有 commit 時才帶。`session.startedAtSource` 只有寫入的那一次帶。其餘欄位（`session`、`next`、`continued`、`related`、`knowledgeToReview`、`unreportedKnowledge`、`nextStepsFlags`）是現在的狀態；`continued` 是這個請求指名、現在仍連著的工作的待辦。

**完成時存哪一組 Git 資訊**：現在完成（沒帶 `completedAt`）、且伺服器能確認你所在的檢出並讀到它的 HEAD 時，一律存它觀察到的 HEAD 與分支；請求帶的 `git` 不會存。確認不了檢出、讀不到 HEAD，或請求帶了 `completedAt` 時，存請求帶的 `git`；沒帶就留空。不論存哪一組，`git.commitSha` 的縮寫無法確認時仍會整筆拒絕（見「finalize 的拒絕」）。

**之後更正 Git 資訊**：`work_update_session_metadata` 的 `git` 是一組事實。送的值和記錄現有的值不同時，整組（commit、branch、checkout）換成你送的那一組，沒送的欄位變空、checkout 變 `unknown`，所以 `commitSha` 與 `branch` 要一起送；每個送的值都和現有的相同時什麼都不改。原本的值留在一筆稽核事件（`previous`）。把開工紀錄改為完成（`completedAtNow` 搭配非 `in_progress` 的 `verification`）時，伺服器取這筆紀錄開工時那個檢出的 HEAD；這個呼叫沒有說你在哪個資料夾，所以只在開工時留下的檢出身分證明仍是同一個檢出時才取，否則存你這次送的 `git`，沒送就留空，回應帶 `gitOmitted`。

**用 Session id 完成的紀錄**：checkout 名稱（`main`、`linked:<名稱>`）可以重用，沒有名稱也不代表就在登記的資料夾，所以伺服器只認開工時留下的檢出身分。用 `work_update_session_metadata` 完成時讀 HEAD，只在伺服器能證明眼前的檢出就是開工時那一個、而且政策閘門仍把這個資料夾給同一個專案時進行。已知限制：下列情況不讀 HEAD，紀錄照常完成，但 `commitSha`、`branch` 與 `checkout` 是空的：worktree 已移除、移除後重建（同名、同路徑也一樣）或搬移過，先前更正過 Git 資訊的紀錄也一樣（要保留 commit 就在完成時一起送 `git`）；跟隨已關閉，或該資料夾另外註冊成別的專案；專案改登記到另一份 clone；紀錄沒有開工時的檢出身分：升級前開始或匯入的進行中紀錄、開工時帶了 `completedAt`，以及開工時伺服器沒有觀察到 HEAD（尚無 commit、Git 失敗，或登記的資料夾還有其他 worktree）。完成時 MCP 也會重置該資料夾記住的開工時間，下一筆才不會記到比這次完成更早的開工時間：有開工時的檢出身分就要相符；沒有身分時，登記的資料夾（主工作區或不是 Git 檢出的資料夾）一律重置，linked worktree 不重置，所以已經完成的 linked 紀錄再改完成時間不會重置。跟隨已關閉或該資料夾另外註冊時，更正裡的路徑仍以紀錄自己的資料夾為基準，`git.commitSha` 的縮寫改由登記的資料夾解析，伺服器不在那個資料夾啟動 Git。伺服器存的檢出身分是一個雜湊（開工時的 HEAD 與基準指紋各帶一份），只在紀錄進行中保存：經 MCP 或 Web UI 離開進行中時一併刪除（資料匯入把紀錄改成已完成時也刪除），不出現在任何回應裡；紀錄進行中匯出的資料檔會包含它，匯入後不會被當作證據。其他已知限制：升級前已完成的紀錄可能留有舊的基準指紋與其中的身分；紀錄在 Web UI 改成完成、再改回進行中後，身分已經刪除，之後完成不自動讀 HEAD；主工作區在同一路徑重建成另一個 repository 時分辨不出來。

`timestampWarnings` 是 `{ items: [{ code }], omitted? }`，每個有疑問的時間一筆：`completed_long_ago`（`completedAt` 比伺服器時間早超過 24 小時，已存入，只有補登才對）、`started_after_completed`（`startedAt` 晚於 `completedAt`，沒有套用；送來的與開工時存的各算一筆）、`long_segment`（開始到完成超過 7 天，已存入，檢查 `startedAt` 是不是這一段的開頭）。時間有錯就用 `work_update_session_metadata` 修正；回條放不下的筆數在 `omitted`。重送同一個請求時，已經修正的不再列。

`nextStepsFlags` 是 `{ items: [{ index, category }] }`：儲存的某個 `nextSteps` 項目看起來是本次工作內的暫時狀態時才出現，`index` 是該項目在 `nextSteps` 中的位置，`category` 為 `uncommitted`（尚未 commit）、`not_pushed`（尚未 push）、`pending_merge`（PR 等待合併，或尚未合回分支）、`ci_running`（CI 執行中）、`phase_not_started`（階段尚未開始）、`scope_exclusion`（範圍排除，例如「未處理：…」「不在本 PR 範圍」）、`unverified_platform`（未實測或只在某平台驗證）、`deferred_to_user`（依使用者決定暫緩）。後三類是不需要動作的事實，應寫在 `outcomes` 或 `verification`。判斷只靠關鍵字，可能誤判；伺服器不會刪除、改寫或拒絕任何項目。冪等重播（`duplicate`）不帶這個欄位。Agent 自行判斷：本次工作會自己完成的進度，移到 `outcomes` 或 `verification`；真正留待之後處理的項目就保留。

`next` 的 `decisions_unsaid` 表示有使用者的決定還有一部分沒交代，全部交代了就不出現；它只提醒，不擋存檔。`user_requested` 的決定要帶 `places`：這個決定管到的每一處各一筆 `{ place, nextStep? }`，不只列這次改到的，要找過才寫。`nextStep` 是那一處在 `nextSteps` 裡的位置（0 起算），不帶表示已經做完並確認過；`rule: true` 表示以後的工作也要照做，寫在 `places` 旁邊，不能代替它。只有不管到任何地方的工作規則才送 `places: []` 加 `rule: true`。沒帶 `places`、`places: []` 卻沒有 `rule`、`nextStep` 指到不存在的位置，或之後的更新讓清單多出待辦（新增、放回來或改字）卻沒重新交代，都算沒交代。`place` 只用來讓 Agent 逐處想過，不儲存；存下來的是每一筆下一步對應的未結項。補上時用 `work_update_session_work_summary` 的 `mode: "patch"` 重送 `decisions` 與 `nextSteps`；決定做了沒在 `work_list_decisions` 讀。更新的回條以 `decisionsUnsaid` 指出是哪幾個位置。重送同一個完成請求時，這個代碼說的是現在的狀態。

另外有兩種看得出可能漏交代的決定，回條會直接問一句，格式是 `{ question, items: [{ index, text }], omitted? }`：`index` 是決定的位置，`text` 是它開頭的幾個字。`originUnsaid` 是用純文字送來、也沒有記過來源的決定，問是不是使用者要求的，是的話改用 `user_requested` 帶 `places` 重送。同一句話原本存了幾筆、這次少送幾筆時，留下的那筆會接上離開的幾筆的來源，取說得最多的（`user_requested`＞`agent_autonomous`＞`unspecified`）；這次有明說來源就照這次說的。`placesAllChanged` 是使用者的決定，沒有留下任何下一步，而列出的每一處都含有這件工作改過的某個檔案的檔名，問還有沒有別的地方；找過都沒有就不用再做什麼。同一個決定只會出現在其中一個，也不會和 `decisions_unsaid` 重複。這兩句只提醒，不改變存了什麼。回條的字數有上限，它們排在 `nextStepsFlags` 之後、其他工作的未結項與 Knowledge 之前；放不下時只留 `omitted`（沒列出的筆數），不附問題；工作摘要讀不懂、沒有文字可列的決定也算在 `omitted`。更新工作摘要的回條也會問，檔案以那件工作存著的清單為準；一個決定交代過 `places` 之後再送一次，就不再問第二句。重送同一個請求時照現在的狀態再問，不寫入任何資料。

`knowledgeToReview` 最多列 3 筆同專案、狀態為 active 的 Knowledge，條件有二：其 `appliesTo` 直接點名本次的某個變更檔案（與路徑完全相同，或是比對得到的 glob；只涵蓋上層目錄或只是路徑後綴的不算），而且這次 Session 是它被記錄或最後確認以來第一個改到它涵蓋檔案的 Session，也就是 `possiblyStale` 因本次才開始。已經是 `possiblyStale` 的 Knowledge 在每次讀取時都會標示，不在這裡重複。回條每筆只有 `id`；標題與命中的路徑用 `work_get_knowledge_history` 或 `work_search_knowledge` 讀取，`knowledgeToReviewTotal` 與 `knowledgeToReviewTruncated` 只在 storage 與 REST 結果。提示直接讀路徑索引寫入時存好的「最近一次改動」，只讀因本次才可能過時的 Knowledge，由新到舊；湊滿 3 筆之後只數不列，沒列出的筆數在 `omitted`，所以列出的筆數加上 `omitted` 就是總數（帶 `partial` 時還有沒查到的，總數是「至少」）；finalize 提交後會先追趕路徑索引，追不上時 finalize 照常成功，不列提示並標為截斷；只有手動改過資料庫、大於讀入上限的 `appliesTo` 不讀，這種情況由讀取的 `completeness`（`pending`、`skipped`）說明。本次 Session 自己記錄的、或已在本次 `appliedKnowledgeIds`／`contradictedKnowledgeIds` 回報過的 Knowledge 不列入；完成時間早於 Knowledge 確認時間的補登 Session 也不會觸發。這只是提示，不改任何 Knowledge；Agent 依契約檢查：仍成立就用 `work_update_knowledge` 帶 `confirm: true`，被本次變更推翻就告知使用者並在確認後更新，不確定就保留。它與相關未結項、知識頁提示都在交易提交後才計算，查詢失敗只會省略該欄位。`commitSha` 是可選 metadata；工作完成不要求 Git commit。

`unresolved` 是請求帶了、但沒做成的 id，全部在同一個列表。每筆有 `list`（這個 id 在請求裡的參數名）與 `code`：

- `resolvedOutstandingItemIds`、`supersededOutstandingItemIds`（未結項）：`not_found`、`other_project`、`already_completed`、`already_not_needed`、`reopened`、`source_voided`、`held_by_cleanup`（另帶 `requestId`，指向保護該項目的進行中整理請求）、`not_earlier`、`not_saved`。
- `parentSessionId`、`relatedSessionIds`（關聯）：`related_not_found`、`related_not_tracked`、`same_session`、`removed_by_person`（有人移除過這個關聯，不自動恢復）、`linked_otherwise`（這一對已經有另一種關聯，`relation` 是現在的關係，從這筆 Session 看：`continues`、`continued_by` 或 `related`；沒有使用者要求就不要改）、`not_saved`。
- `appliedKnowledgeIds`、`contradictedKnowledgeIds`（Knowledge）：`not_found`（這個專案沒有這筆）、`already_corrected`（這筆 Session 完成前已經改掉這個回報，不能改回；不必處理）、`not_saved`（後來有了，但這筆 Session 還沒回報）。
- `maintainedKnowledgePages`（知識頁）：`sections_unreadable`（那一頁存著的段落讀不懂，沒有確認成已維護；告訴使用者，再用 `work_save_knowledge_page` 儲存整頁。重送時只要還讀不懂就再列一次）。

`not_saved` 是現在就能補的，只有這種會帶 `tool`：用這筆 Session 的 `sessionId` 與該 id 呼叫它，重送結案就不再列出。未結項是 `work_resolve_outstanding_items`，Knowledge 是 `work_update_session_metadata`，id 都放回同名的參數；關聯是 `work_link_sessions`，id 放 `relatedSessionId`，`parentSessionId` 那一筆另帶 `relation: "continues"`，要一起送（省略時預設是 `related`）。

`not_found`、`other_project`、`related_not_found`、`related_not_tracked` 不回顯 id，只給 `index`（該 id 在請求那份清單中的位置，0 起算；`parentSessionId` 只有一個值，不帶 `index`），其餘給 `id`。同一份清單裡重複的 id 只列一次；同時寫在 `parentSessionId` 與 `relatedSessionIds` 的 Session 只列在 `parentSessionId`。放不下時各份清單輪流各取一筆，其餘計入 `omitted`。

`not_earlier` 是來源 Session 不早於本 Session；先後看 `completedAt`，同一毫秒完成的看這台電腦記錄的先後，和清單的順序相同。第一次 finalize、重送與 `work_resolve_outstanding_items` 用同一條規則，所以補記過去的工作不會結掉之後才留下的未結項（本 Session 自己的項目在 `resolvedOutstandingItemIds` 可結案，在 `supersededOutstandingItemIds` 只有使用者加的或重新開啟的可以，這種項目不需要 `nextSteps`；其他的從 `nextSteps` 拿掉就會記成不再需要）。來源 Session 自己結案自己的項目時，未結項的 `closedBy` 顯示為 `later_session`（`source_session` 只代表從 `nextSteps` 移除）。伺服器在同一個交易內用一次查詢判斷，筆數不超過請求的 id 數。

`already_completed` 與 `already_not_needed` 是項目現在的狀態：已經做完，或已經記成不再需要。`reopened` 是本 Session 結過它、之後由人重新開啟：本 Session 不再自動結掉它，也不說已套用；先問使用者。其他 Session 或人仍可結案。

`continued` 是這次 finalize 實際建立關聯（`parentSessionId`、`relatedSessionIds` 且通過檢查）的 Session 仍為 pending 的未結項，`related` 是與本次 Session 相關的其他 pending 項目；兩者每筆只有 `id` 與 `sourceSessionId`，重複 finalize（同 `idempotencyKey`）也不回傳，且 `continued` 的項目不會再出現在 `related`。`related` 會把與本次 Session 的標題、摘要或 outcomes 共用 issue 編號（`#N`、`/issues/N`、`/pull/N`，整數必須完全相同，`#48` 不會比對到 `#481`）或版本號（`x.y.z`，可帶 `v`）的項目排在前面，並標示 `possiblyDone: true`。這只是優先核對的提示，不是完成證據；Agent 仍要讀來源後才用 `work_resolve_outstanding_items` 結案。另外，同專案、非本 Session 建立的 pending 項目若與本 Session 已儲存的某一筆 nextStep 共用 issue 編號（範圍如 `#483–#490` 涵蓋被提到的編號也算），會排在最前面並標示 `possibleDuplicateOf`（該 nextStep 在儲存清單中的索引，0 起算）；確認該 nextStep 已取代它時，以 `supersededOutstandingItemIds`（finalize 或 `work_resolve_outstanding_items`）結案。

`replaced` 與 `notes` 說這次寫入在請求之外還改了什麼，都只在有東西要說時出現：

- `replaced.items` 是被換掉、而且這台電腦無法證明是 Agent 自己寫的欄位：`title`、`summary`、`workSummary.<段落>`、`verification`。原本的文字留在 Session 的歷史，用 `work_get_session` 讀取：文字在 `events` 裡 `details.previous`（`details.replacedBy` 是換掉它的一方：`agent`、`web`、`import`，不是寫下它的一方），驗證在 `verificationHistory`。搜尋找不到被換掉的文字。
- `notes.items` 每項有 `code` 與 `say`，`say` 是可以直接照做的一句話。`text_replaced`：換掉的字可能是使用者寫的；`held_by_user`：從 `nextSteps` 拿掉的項目仍待處理，因為是使用者加的或重新開啟的。使用者加的，確定不再需要時用 `work_resolve_outstanding_items` 的 `supersededOutstandingItemIds` 結案；本 Session 結掉後使用者又重新開啟的，留給使用者決定。`held_for_review`：項目正在整理待審，所以仍待處理。`list_was_unreadable`：被換掉的工作摘要讀不懂，沒列進新清單的都先留著；句子裡寫出仍待處理的未結項與沒有刪除的決策各幾筆，沒有的那一種不寫。
- `voided`：這筆 Session 已作廢，寫入有保存，但不會出現在任何清單。標題、摘要、工作摘要、metadata、關聯與重送的 finalize 都照常寫入並附這一句；證據、圖表、Knowledge 與未結項結案仍要先還原。
- `convention_withdrawn`：這次寫入讓使用者設的專案慣例被取消（回報 `contradictedKnowledgeIds`、把完成時間改到較晚，或還原一筆含反駁的 Session）；`convention_stays_withdrawn`：這次收回了反駁（改報 `appliedKnowledgeIds`，或作廢那筆 Session），但慣例不會自己回來。兩者都帶 `knowledgeIds`（最多 3 筆，其餘在 `more`），只有使用者能在網頁重新設定。重送同一個 finalize 時，使用者已重新設定的不再說。
- `handoff_masked_whole`：交接內容太長又反覆出現疑似憑證，整份換成標記，沒有留下內容；下一筆工作需要知道的寫進工作摘要（只有 finalize 會有）。
- 放不下時先留 `notes`，依上面的順序；`notes.omitted`、`replaced.omitted` 是沒列出的數量。
- 清單逐項判斷，標題、摘要與驗證各算一項。這台電腦記下哪些項目是 Agent 放進去、之後沒有別人再寫的；Agent 拿掉或改掉的項目裡，只要有一項不在其中，就把整個欄位原本的內容留一份並列出。被人改過、匯入帶來，或這個版本之前寫的，都當成可能是使用者的；Agent 把使用者的項目原樣送回，那一項仍是使用者的。只在原本的文字後面附加，或寫入的內容與原本相同，不會列出。同一個呼叫重送時，`replaced` 與第一次相同；中間有別的寫入時，被換掉的內容仍在歷史，但回條不再列出。

更新摘要、工作摘要、標題與 metadata 的回條也有這兩個欄位；`work_apply_metadata_backfill` 的 `replaced` 是 `{ "verification": [位置] }`。

Session 以外的寫入，用同樣的兩個欄位：

- `work_update_knowledge`：`replaced.items` 是 `kind`、`title`、`body`、`tags`、`references`、`appliesTo` 中被換掉、而且歷史無法證明是 Agent 寫的欄位。原本的內容在 `work_get_knowledge_history`。判斷方式是看歷史裡每一次放進這段內容的是誰，清單逐項看，不看先後（匯入會把兩台電腦的歷史併在一起）：每一次都是 Agent 才算它自己的。使用者曾經寫過同樣的字、歷史缺了建立那一筆、有一筆讀不出，或歷史裡找不到這段內容，都會列出。
- `work_save_report_summary` 與沒帶 `reviewToken` 的 `work_save_knowledge_page`：`notes` 的 `earlier_version_text` 表示前一個版本可能有使用者寫的文字，新的版本沒有（那個版本讀不出來時也會說）。那些文字留在前一個版本，使用者在網頁看得到。

`counts` 只列大於 0 的計數：`redacted`（遮蔽的值）、`notNeeded`（本 Session 自己關成 `not_needed` 的項目）、`held`（從 `nextSteps` 拿掉但仍待處理的項目：使用者加的、重新開啟的，或正在整理待審，`notes` 說是哪一種）、`changeStatusMissing`、`serverObservedChanges`（伺服器從 Git 補上的狀態數）、`baselineExcluded`／`baselineReattributed`（排除與因重新修改而保留的基準路徑數；重複 finalize 不附）、`privateTagsUnclosed`、`privateTagsStray`。寫入把 `<private>` 標籤當成文字保存時，`privateTagsUnclosed` 是以文字保存的開頭標籤數，`privateTagsStray` 是以文字保存的結尾標籤數：新建記錄與附加時，表示標籤在這次送出的文字裡沒有配對；整欄更新時，數量等於送出文字中落在選取範圍外的標籤數，出現就表示有區塊沒被選取，內容已照原文保存。這時回條的 `session.writeRevision` 是下一次選取要對照的版本：用它帶 `privateSelection` 再送一次該欄位。只回報次數，不回傳位置與內容，資料照常保存。重播（`duplicate`）回覆第一次寫入時的同一份計數。開工記錄（`verification.status` 為 `in_progress`）的回條也帶 `session.writeRevision`，用同一個 `idempotencyKey` 原位完成時，`privateSelection.baseVersion` 就是它。選取被拒的 finalize 回條是 `{ outcome: "private_selection_rejected", sessionId, reason, currentVersion }`，整筆不保存。

`unreportedKnowledge` 列出這段工作讀過、這筆 Session 還沒回報的 Knowledge：`items` 最多 3 筆，每筆只有 `id`，依最後一次讀取由新到舊；超過時 `omitted` 是沒列出的筆數。來源是 Agent 讀取 audit，只算同時符合下列條件的讀取：
- 同一個專案、同一個 MCP 用戶端（initialize 握手記錄的名稱，完全相同才算），且經由同一條 MCP 連線（同一個 MCP server 程序，audit 的 `connection_id`）。經 REST 或沒有連線識別的呼叫，只依專案與用戶端比對。
- 回傳 Knowledge 內容的召回工具：`work_get_context`、`work_recall`、`work_search`、`work_search_knowledge`。`view: "compact"` 的清單沒有內文，audit 不把它記為 Knowledge 讀取；`work_get_knowledge_history`、知識頁與候選審核屬於維護讀取，也不算。
- 讀取時間在這段工作之內：從 Session 的 `startedAt`（回報、由事件推得或伺服器觀察）到完成時間；同一用戶端在這段時間內於同專案保存過別的 Session 時，改從那次保存開始；有連線識別時，改從這條連線在該專案的上一次保存開始。

只列 active 的 Knowledge，並排除本次回報過的、這筆 Session 之前回報過的，以及已列在 `knowledgeToReview` 的。補登（請求帶 `completedAt`）、沒有 `startedAt`，或不知道用戶端時都不計算；全部回報過或沒讀過就沒有這個欄位。歸屬只看專案、連線與時間：同一個用戶端用不同連線（例如兩個 Agent 視窗各自啟動的 MCP server）同時進行兩段工作時，各自只列自己讀過的；Claude Desktop 可能讓多個對話共用一條 MCP 連線，這些對話的讀取仍會互相混在一起。MCP server 換新版（launcher 更換子程序）之前的讀取不計算，寧可少列。這只是提醒，不是用過的證據。伺服器不判斷 Knowledge 是否真的用上，也不會因此拒絕或延後保存。Agent 只把真的用上且仍正確的，以 `work_update_session_metadata` 帶 `sessionId` 與 `appliedKnowledgeIds` 補報；發現已不正確的放 `contradictedKnowledgeIds`；沒用上的不必回報。查詢在交易提交後執行，一次查詢走 `agent_read_audit` 的專案時間索引，失敗只會省略該欄位；同一 `idempotencyKey` 重試時依目前的回報重新計算。
選填 `agentModel`（最多 100 字）：和其他寫入的文字一樣會遮蔽憑證樣式。Agent 知道自己確切的模型 id（例如 system prompt 中的 id）時可帶入；不確定就省略，不要猜，省略不會有警告或追問。Agent 用戶端名稱（例如 Claude Code、Codex）不需要傳入，由 MCP server 在連線 initialize 握手時自動記錄（`getClientVersion().name`）；REST finalize 不記錄用戶端。兩者都顯示在 Session 面板，既有 Session 維持未回報；同一 `idempotencyKey` 重試保留第一次的值。


```json
{
  "projectRoot": "C:\\work\\assistant",
  "idempotencyKey": "assistant-2026-09-16-session-001",
  "title": "Add project recording policy",
  "summary": "Implemented explicit opt-in tracking and verified skipped states.",
  "workSummary": {
    "outcomes": ["Implemented explicit opt-in tracking."],
    "scope": ["Updated the MCP contract and central SQLite registry."],
    "decisions": ["Kept Agent work completion independent from Git commit."],
    "verification": ["Unit tests and typecheck passed."],
    "nextSteps": ["Firefox/WebKit 尚未驗證。"]
  },
  "handoffPath": ".openspec/handoffs/closing.md",
  "baselineChangedFiles": ["src/pre-existing-edit.ts"],
  "changedFiles": ["packages/project-policy/src/index.ts"],
  "changedFilesProvenance": [
    {
      "path": "packages/project-policy/src/index.ts",
      "sources": ["agent", "git"],
      "references": ["git diff --name-only"]
    }
  ],
  "verification": {
    "status": "passed",
    "summary": "Unit tests and typecheck passed."
  },
  "events": [
    { "type": "planning", "summary": "Defined default-deny policy." },
    { "type": "verification", "summary": "Confirmed paused and ignored projects are skipped." }
  ]
}
```

`changedFilesProvenance[].references` 會遮蔽已知格式的憑證，`path` 照原樣保存。`agentClient` 與 `agentModel` 同樣遮蔽。

MCP client 的 stdio 設定可使用：

```json
{
  "mcpServers": {
    "work-intelligence": {
      "command": "pnpm.cmd",
      "args": ["--dir", "C:\\path\\to\\WorkLog.Ai", "start:mcp"],
      "env": {
        "WORK_INTELLIGENCE_DB": "C:\\path\\to\\WorkLog.Ai\\data\\work-intelligence.sqlite"
      }
    }
  }
}
```

## `work_get_context`

傳入 `projectRoot` 時只回傳該 tracked project 的內容，同時就是記錄狀態確認：tracked 時頂層帶 `projectStatus: "tracked"`、`tracked: true` 與本次的 `position`（見下）；`paused`、`ignored`、`unregistered`（含不存在的路徑）只回傳 `outcome: "skipped"`、`projectRoot`、`projectStatus`、`tracked: false`、`reason` 與 `server`，不含任何專案資料（`unregistered` 時可能另附 `matchingProjects`，見 `work_get_project_status`）。Agent 開始工作與 finalize 前各呼叫一次即可；開始時就把打算修改的檔案放進 `paths`，之後知道更多要改的檔案時帶 `paths` 再呼叫一次（或改用 `work_get_file_history`），因為以 `appliesTo` 限定檔案的 Knowledge 只靠 `paths` 比對，不必另外呼叫 `work_get_project_status`。`paths` 的每一項都要從專案根目錄寫起；絕對路徑、`..` 或 U+0000 會讓請求被拒絕，訊息指出是哪一項（要用絕對路徑找，請用 `work_recall`）。不傳 `projectRoot` 則涵蓋所有 tracked projects，且沒有這兩個欄位。指定專案時，專案只在頂層 `project` 出現一次，`projects` 為空陣列；`recentSessions`、`recentKnowledge`、`pendingOutstandingItems`、`relevant.sessions`／`knowledge`／`knowledgePages` 的每筆項目不再重複 `projectId`／`projectName`。不指定專案時，`projects` 列出 tracked projects，每筆項目保留專案欄位。回傳也包含伺服器時鐘 `clock`（同 `work_get_project_status`）與 `server` 狀態。若 `server.restartRequired` 為 `true`，請停止後續 MCP 操作並告訴使用者「請重新連線 MCP」；`server.monitoringAvailable` 為 `false` 代表建置識別未知，不可宣稱目前連線已是最新版。所有工具的文字結果都是緊湊 JSON（不縮排）。`project` 只有 `id`、`name`、`rootPath`；`relevant.knowledge` 與 `relevant.sessions` 的項目不帶 `type`，摘要的 `updatedAt` 與完成時間相同時省略。整份 context 的字元上限：帶 `task`／`paths` 時 10,000，沒有焦點時 16,000。沒有焦點時的內部預算是 15,800 減去 `recentDecisions` 不再重複的標題與完成時間字元，最低 15,000，所以去重省下的空間不會被更多項目填滿，每個 Session 只有一條決策時保留的內容也與之前相同。唯一允許超出這個上限的內容是使用者確認的 `conventions` 區塊（最多 700 字元，不可裁切）：有慣例時上限放寬為該區塊實際序列化長度，所以最多 10,700 與 16,700，其他內容的保留不受慣例影響。帶焦點時優先保留相關決策、陷阱、未結項與命中的知識頁段落，再放近期活動；Session／Knowledge 在多區命中時只留一份主要內容。摘要優先在句子邊界截斷並標記 `truncated`；沒有可用句界時會在安全的字元邊界截斷並標記。超過預算或已在其他區出現的項目列在 `omitted`；`possiblyStale`、`needsReview`、`sourceState` 與待處理請求會保留。完整內容再用對應工具讀取：

`position` 是這次請求當下所在的檢出，和現在從同一個資料夾結案時回條會說的一致（同一組判定，每次讀取都重新觀察）：

| `position.checkout` | 意思 | 其他欄位 |
| --- | --- | --- |
| `main` | 專案自己的檢出，旁邊沒有其他 worktree | `checkoutRoot`、`branch`、`head` |
| `linked:<名稱>` | 該名稱的 linked worktree | 同上 |
| `none` | 資料夾裡沒有 Git 檢出 | 無 |
| `unconfirmed` | 無法確認你在哪一個檢出，不是 `main` | `gitOmitted`：`multiple_worktrees`（登記的資料夾旁有其他 worktree）或 `unreadable`（worktree 清單讀不到） |

`head` 是完整的 commit SHA。有 `head` 沒有 `branch` 是分離的 HEAD；兩者都沒有且沒有 `gitOmitted` 是還沒有 commit；確認了檢出但讀不到 HEAD 時帶 `gitOmitted: "unreadable"`。專案只是檢出裡的一個資料夾時不帶 `checkoutRoot`：使用者授權的那個資料夾不告訴 Agent。不指定專案、或專案不是 tracked 時沒有 `position`。

### 工作記錄的來源

給 Agent 的每一筆 Session（context、recall、search、清單、檔案歷史、未結項、整理與補登、審查、知識頁與候選、報告、關聯圖、`work_get_session` 與它的 `links`）都帶 `checkout`，說它的 commit 與分支是在哪裡觀察到的：`main`、`linked:<名稱>`，或 `unknown`（沒有觀察到：舊記錄、匯入的記錄、開工或結案時無法確認檢出、Agent 自己送的值）。它是記錄存下時的事實，不是現在的位置；`unknown` 不代表 `main`。每一筆工作都寫，不會用省略表示未知。例外：`session_unchanged` 只說內容沒變，沿用你手上那份的 `checkout`；其他項目裡指向某筆 Session 的 id 與標題（決策、證據、Knowledge 的疑慮）不是 Session 的列表，不帶。REST、匯入、匯出與 `work_export_report` 不變：只有觀察到時才有 `checkout`。

| 欄位 | 內容 | 讀取完整內容 |
| --- | --- | --- |
| `recentSessions` | 最近 12 筆 Session（沒有焦點且超出預算時，最新 3 筆會保留到較舊的 Knowledge、決策與知識頁內容之後才省略）的 id、標題、摘要（最多 400 字，句界優先截斷並標示 `summaryTruncated`）、完成時間、branch、verification 狀態、changed files 數量，以及前 3 項 pending 未結項文字（`openItems`） | `work_get_session` |
| `pendingOutstandingItems` | 最多 5 筆 pending 未結項，依工作由新到舊排序，不重複列出同一回應 `recentSessions`／`relevant.sessions` 的 `openItems` 已列過的項目；每筆含穩定 id、source Session id／標題／完成時間、狀態與最多 500 字文字；`pendingOutstandingItemsTotal`（全部 pending，含上述已列過的）、`pendingOutstandingItemsOmitted`（總數減本欄筆數）、`pendingOutstandingItemsTruncated` 分別提供總數、省略數與文字截短數，單筆截短另標示 `textTruncated` | `work_list_outstanding_items` |
| `recentDecisions` | 最近 Session 的 `workSummary.decisions`（最多 12 條），每條附來源 `sessionId`；同一 Session 的決策連續排列，只有第一條帶 `sessionTitle` 與 `completedAt`（與 `relevant.decisions` 相同）。有焦點時，已列在 `relevant.decisions` 的決策不重複；剩下的第一條會重新帶上標題與完成時間 | `work_get_session` |
| `recentKnowledge` | 最近 12 筆 active Knowledge 的 id、kind、標題、tags 與 `excerpt`（最多 400 字，截斷時標示 `excerptTruncated`；附 `possiblyStale`／`needsReview`／`sourceState` 時要先核對；`possiblyStale` 另可帶 `staleReason`，見「可信度」） | `work_search_knowledge` |
| `metadataFollowUps` | 只有筆數：`needsBackfill`、`changedFilesMissing`、`verificationMissing`、`verificationNotRun`，檔案清單或驗證讀不懂的另計在 `changedFilesUnreadable`、`verificationUnreadable`（沒有時不帶） | `work_preview_metadata_backfill` |

`recentDecisions` 不取 note／closing 事件，因為那些多半是 commit、工作區狀態等流程記錄。metadata 缺口指 verification 尚未回報／明確 `not_run`，或 changed-files metadata 缺漏的已完成 Session；Agent 應以 preview 取得明細、檢查對應 worktree、diff 或 handoff，再用 metadata tool 回填已確認的內容，系統不會自行猜測檔案變更。

指定專案且該專案有使用者確認的專案慣例時，回應帶 `conventions: { readWith: "work_get_knowledge_history (view current)", items: [{ id, title }] }`（最多 5 筆，標題最多 60 字元，整塊最多 700 字元，依確認時間舊到新）。只有使用者能在 Web 把 active 且沒有 needsReview 的 Knowledge 設為慣例；封存、被取代或被指出矛盾時，旗標自動撤回。使用者恢復 Agent 封存或取代的那一筆，或撤銷那次審查時，標題與內文沒變、不需複查且還有名額就一起恢復；其他情形要使用者重新設定；慣例是使用者確認過的內容，Agent 不能就地改它的標題或內文（見「使用者確認過的 Knowledge」）。`conventions` 是不可裁切的固定段，不受 `omitted` 預算裁切影響；沒有慣例或未指定 `projectRoot` 時省略此鍵。慣例不會再列在 `recentKnowledge`；Agent 用 `readWith` 讀全文並引用 knowledgeId。MCP 沒有寫入慣例的工具。

`pendingRequests.reportSynthesis`／`pendingRequests.metadataBackfill` 列出 pending 或 processing、等待 Agent 處理的請求（新到舊，各最多 5 筆）。指定專案時也包含「全部專案」範圍的請求。

帶 `task`／`paths` 時，`relevant.knowledgePages` 只含符合這次工作及需要核對的知識頁段落，並保留 `sourceSessionIds`；知識頁來源 id 在整份 context 最多列 8 筆，超出的數量以 `sourceSessionIdsOmittedCount` 標示。頁面層級的 `needsReview` 會保留，受影響段落列出來源 Session id／標題與原因。單一 context 最多列出 8 筆來源核對明細；受影響段落仍全部列出，超出的來源以 `omittedSourceCount` 與 `reasons` 彙整，完整清單可用 `work_get_knowledge_page_context` 讀取。原本的 `knowledgePages` 區塊會改以 `omitted` 指向完整頁面，省略項目只保留頁面 slug 與核對旗標；受影響段落、來源 Session id／標題與引用 id 由 `work_get_knowledge_page_context` 提供，不在 `omitted` 重複。依 `readWith` 讀取全文，不要把摘要截斷或省略當成來源內容。

開工前可再傳 `task`（這次要做什麼，最多 500 字）與 `paths`（預計修改的檔案，最多 20 筆），回傳會多一個 `relevant`，依序是： 也可傳 `linkedSessionIds`（最多 20 個不重複的 Session id：這次工作要當 parent／related 連結的 Session），讓 Agent 在 finalize 前就看到 `relevant.continuedOutstandingItems`。

有焦點時，可能另外出現精簡的 `relevant.supplements` 指標。它只從完成一般去重與預算裁切後留下的前三筆 Session hit 取得直接 parent／related Session 與該 Session 曾套用、目前仍 active 且未被取代的 Knowledge；只走一層，每個來源最多 2 筆、總共最多 4 筆。parent 與 related 分開讀取，各自最多找 2 個先前未見過的 Session（來源 Session 接續的 Session 是 parent；已列出、已省略或先前讀取已取得的 Session 不算，所以同一個鄰居的第二列關聯，例如匯入帶來的 A → B 與 B → A，不會占掉名額），在預算裁切之前讀取；裁切後由唯一的挑選步驟依最終仍列出或省略的 id 排除重複並計數，parent 優先，接著一筆 applied Knowledge，再來 related Session。每次讀取的讀取量是 2，加上讀取前就能指名的每個 Session id 各一筆（每個索引範圍；這些 id 是各 Session 區段已列出或省略的 Session，以及同一次 context 先前讀到的候選；不論關聯是否可用，每讀一筆算一筆，作廢或未追蹤專案的 Session 也算），所以一個來源最多讀幾筆關聯，與它有多少關聯無關，也與預算裁切的結果無關；讀取在找到 2 筆可用關聯前就用完讀取量時，頂層 `completeness` 為 `partial`（`unresumable.window` 為 `context.supplementLinks`），表示可能漏掉 parent 或 related Session；supplements 只是提示（1.8.0 起）。每個指標只有 `type`、`id`、`title`、`includedBecause`，Knowledge 另可能有 `possiblyStale`／`needsReview`。它不含摘要、excerpt、score、openItems 或證據計數。`includedBecause` 說明可能關聯的來源與關係；這是方便後續讀取的指標，不是字面命中或答案證據。只帶 `task`（沒有 `paths`）時，還可能另有最多 3 筆 `includedBecause.kind` 為 `inferred_path` 的 Knowledge 指標：取最相似的前五筆 Session 改過的檔案（依分數／√檔案數加權，改動超過 20 個檔案的 Session 不計），找出 `appliesTo` 或 references 涵蓋這些檔案、且至少兩筆相似 Session 支持的 active Knowledge。它的意思是「由相似工作推論，不是證據」：`path` 是推論的檔案、`sourceSessionIds` 是最多兩筆起讀的來源 Session，不是任務字面命中，需用 `work_search_knowledge`（依標題）讀取後再判斷。為了容納這些指標，會先把 `recentKnowledge` 中沒被這批檔案命中的項目縮成只剩標題（`excerpt` 為空、`excerptTruncated: true`），仍放不下才從後面移除（照常記入 `omitted`）；命中的 `recentKnowledge` 項目改以指標出現，不重複列出；`relevant.*` 不受影響，整份回應仍不超過預算，放不下的指標記入 `omitted` 的 `relevant.supplements`。Agent 應依類型用 `work_get_session` 或 `work_search_knowledge` 讀取來源後再判斷。既有 `relevant.sessions`／`relevant.knowledge` 的內容、順序、五筆上限和預算裁切都不受 supplements 影響；預算不足時先移除 supplements，並在 `omitted` 的 `relevant.supplements` 區段記錄。已在 relevant 或 omitted 的 id、作廢 Session、archived 或已被取代的 Knowledge 不會重複補入。沒有 `task`／`paths` 時不會輸出 supplements。

| 欄位 | 內容 |
| --- | --- |
| `relevant.outstandingItems` | 依項目關鍵字、來源 changed-file 路徑與來源 Session 檢索順序排序的 pending 指標；直接文字／路徑命中可找出來源不在前 20 筆 Session 的舊項目。最多 5 項，每項只有 `id`、`sourceSessionId` 與最多 240 字的文字摘錄（截短時 `textTruncated`），來源 Session 標題在 `relevant.sessions` 或讀一次 `work_get_session` 即可取得；附 total／omitted 與證據提示，預算省略在 omitted 指向完整清單。範圍內每一筆 pending 項目都會排名，total 是實際數字。只有來源 Session 的變更檔案清單大於讀入上限（約 1.2 MB）時，那些項目不比對路徑，這個清單帶 `completeness`（`partial`，`unresumable.window` 為 `outstanding.changedFiles`，`examined` 是這種 Session 的數量；完整時不出現）。finalize 回條的 `relatedOutstandingItems` 同樣適用。先讀來源 Session，排名不代表已完成。 |
| `relevant.continuedOutstandingItems` | 只在帶 `linkedSessionIds`（本次要當 parent／related 連結的 Session id，最多 20 筆、不可重複）且有 task 或 paths 時出現：這些 Session 中同專案的 pending 項目，與 finalize 回條的 `continued` 同一個函式（這裡最多 10 項，其餘計入 omitted；回條只放得下寬度允許的筆數，其餘計入 omitted）。這些項目不再出現在 `relevant.outstandingItems`；其他專案或已作廢 Session 的項目不列入。預算不足時先縮短文字、再由後面省略並指向 `work_list_outstanding_items`。附提示：逐項讀來源核對，已驗證完成的在 finalize 的 `resolvedOutstandingItemIds` 或 finalize 後一次 `work_resolve_outstanding_items` 批次結案，無法確認就保留。 |
| `relevant.confidence` | 規則同 `work_recall`：`none` 時沒有可引用依據；`high` 與 `low` 都只代表字面相符，依賴前都要讀原文。來源讀完仍不支持答案時，明確回覆「資料不足」，不可依字面、confidence 或排名推論 |
| `relevant.knowledgeConfidence` | 依 `relevant.knowledge` 的候選（前五筆，預算裁切前）判斷，規則同 `relevant.confidence`，不含 supplements。`none` 而 `relevant.confidence` 為 `high` 時只代表 Session 命中；不代表沒有適用的 Knowledge，以檔案界定的 Knowledge 要帶 `paths` 再查 |
| `relevant.knowledgeHint` | 帶 `task` 或 `paths`、索引讀完整、查詢詞沒有被切掉、沒有任何 Knowledge 命中（文字或路徑）時的固定提示（依是否帶 `paths` 有不同措辭）；依提示改帶 `paths`／`projectRoot`，或用 `work_search_knowledge` 查。有命中但被省略時不出現，改看 `omitted` |
| `relevant.knowledge` | 與 task／paths 最相關的 active Knowledge（最多 5 筆，gotcha、pattern、decision 等），格式同 `work_recall` 的 hit；`paths` 涵蓋其 `appliesTo` 的 Knowledge（含 `possiblyStale`）會以這種精簡記錄出現，不只是 `omitted` 指標；其餘命中路徑的 Knowledge 在 `omitted` 以帶 `title`／`path` 的 entry 列出 |
| `relevant.supplements` | 選填的可能相關指標；一層 parent／related 與 active applied Knowledge 最多 4 筆（限最終保留的前三筆 Session），只帶 `task` 時另可有最多 3 筆 `inferred_path` Knowledge（由相似 Session 改過的檔案推論）。它們不是字面命中或答案證據，需讀取完整來源；Knowledge 可附 `possiblyStale`／`needsReview`／`sourceState`；Knowledge 指標的 `staleReason` 同樣適用 |
| `relevant.decisions` | 相關 Session 的 `workSummary.decisions`，每條附來源 `sessionId`；同一 Session 的決策連續排列，只有第一條帶 `sessionTitle` 與 `completedAt` |
| `relevant.sessions` | 相關 Session（最多 5 筆，包含改過同批檔案的 Session），附 `openItems` |
| `relevant.knowledgePages` | 符合 task／paths 的知識頁段落與需核對段落；每段附 `sourceSessionIds`、`truncated`，來源變動時另附 `reviewSources`（有上限時含 `reviewOmittedSourceCount`／`reviewReasons`），頁面附 `needsReview`；段落讀不懂的頁不在這裡，列在 `omitted` 的 `entries`；中文 task 以 CJK 字對比對，至少要有 2 個不同字對才算命中 |
| `relevant.termHits` | 有關鍵字完全沒命中時才出現，列出每個關鍵字的命中筆數；task 超過 32 個詞元時帶 `termHitsTruncated: true`，超出的詞不列入、不代表 0 |
| `relevant.hotspots` | 指定專案並帶 `paths` 時才出現：過去 30 天被 3 筆以上 Session 修改的路徑，以及前 3 個指定路徑中有任何歷史者（不受 30 天／3 筆門檻限制）；附 30 天內的 Session 數、驗證失敗與未執行數，以及整段歷史的 `totalSessions`；修改前應特別注意 |
| `relevant.fileHistoryReadWith` | 某個 hotspot 路徑的歷史 Session 多於這份 context 顯示的數量時出現，值為 `work_get_file_history`：一次呼叫讀取該檔案的完整歷史統計與摘要 |

`omitted` 每區一筆，是精簡指標：只說省略多少、用什麼工具讀其餘內容，以及少數 id；不重複知識頁核對明細或引用 id，不會擠掉內容：

| 欄位 | 內容 |
| --- | --- |
| `count` | 該區省略的項目總數。`relevant.sessions` 與 `relevant.knowledge` 區是「全部命中 − 整份回應已完整列出的命中」，每次裁切後重新計算；出現在 `recent*`、`conventions` 或 supplements 的紀錄不算省略 |
| `high` | 僅 `relevant.sessions`／`relevant.knowledge` 區：省略的命中裡，路徑命中或查詢詞比中一半以上（IDF 加權）的筆數 |
| `approximate` | 僅上述兩區：`true` 代表 `count` 可能偏高或偏低（索引沒讀完整，或查詢超過 32 個詞元） |
| `duplicates` | 其中已在這份回應其他區出現的數量（只計數，不列 id；旗標在該區可見） |
| `ids`／`reasons`／`moreIds` | 因預算省略的項目：最多列 3 個 id 與原因，其餘以 `moreIds` 計數 |
| `entries` | 被省略且帶 `possiblyStale`、`needsReview`、`sourceState` 或 `unreadable` 的項目，只有 `id` 與旗標，一律保留；同一 id 只列一次。`unreadable: ["sections"]` 的知識頁是段落讀不懂，無法判斷和這次工作是否相關。帶 `paths` 時，`relevant.knowledge` 區的 entry 另可有 `title`（最多 60 字元，在句界或詞界截斷）與 `path`（命中的一條專案相對路徑或 `appliesTo` 樣式），見下方；`possiblyStale` 的項目另可帶 `staleReason` |
| `readWith` | 讀取完整內容的工具；`relevant.sessions`／`relevant.knowledge` 區有排在候選之外的命中（`moreIds` 大於 0）時為 `work_recall types ["session"], limit 30; for more, use more specific words or a from/to range`（knowledge 同理；用同一組 `q`、`paths`），帶 `path` 的 entry 同時出現時也是這一句；否則是讀單筆的工具，`relevant.knowledge` 區出現帶 `path` 的 entry 時為 `work_get_file_history/work_search_knowledge` |

`relevant.sessions` 與 `relevant.knowledge` 各自至少取 `min(5, 命中筆數)` 筆當候選，所以一類命中再多或分數再高，另一類也不會掉到 0 筆；只因這個保底而出現的紀錄，預算不足時比待處理事項先讓出，但每類至少留 1 筆。兩區的 `omitted` 另盡量附上被省略紀錄的標題：每個清單最多再附 1 個（排名最前、沒列出的那筆；原本的 `ids`／`entries` 合計已有 3 筆就不附；帶 `path` 的 entry 本身可有 5 筆），放在 `entries`（`{ id, title }`，標題最多 60 字元），只用剩下的字元預算，放不下就不附。預算上限不變。

帶 `paths` 時，命中某個路徑（`references` 或 `appliesTo`）的 Knowledge 若沒有以完整記錄出現在 `relevant.knowledge`（被預算裁掉，或排在五筆相關上限之外，例如同一個檔案同時有 6–10 筆 Knowledge），會列在 `relevant.knowledge` 區的 `entries`，每筆是精簡形式 `{ id, title, path, possiblyStale?, needsReview? }`，讓 Agent 在修改檔案前知道哪筆 Knowledge 涵蓋哪個檔案；完整內容用 `work_get_file_history`（依路徑）或 `work_search_knowledge`（依標題用詞）讀取。這類 entry 最多 5 筆，依召回排名保留，優先於一般 `ids`，不會被擠進 `moreIds`；超過上限的帶旗標項目仍只保留 `id` 與旗標，其餘走一般 `ids`／`moreIds`。它們從同一次召回排序取得（最多再多學 10 筆命中路徑的 Knowledge，即使 Session 佔滿召回頁也找得到，不增加第二次排序，也不出現在 `work_recall`），算在整份回應的字元預算內。預算不足時的保留順序由高到低是：完整的 `relevant.knowledge` 記錄、最多 5 筆最短形式的 entry（`{ id, title≤24 字元, path≤100 字元 }`，約 100 字元一筆）、其餘較低價值內容（`recent*` 區、知識頁、第一筆之後的 `relevant.sessions`、`relevant.decisions`、`relevant.outstandingItems`、supplements、文字縮短）。所以先把標題縮短（約 24 字元），再裁掉所有較低價值內容，仍超出時才從最後一筆起把 entry 退回一般 `ids` 或只有旗標的 entry，只因排在上限之外而列出、且沒有旗標的項目最先被移除；最後才會裁掉完整的 `relevant.knowledge` 記錄（被裁掉的記錄本身可能成為 entry）。帶 `possiblyStale`／`needsReview` 的 entry、必要的來源與待處理請求不受影響。已完整顯示在 `recentKnowledge` 的同一筆不會重複列出（完整優先於指標）；被預算裁掉時只計入 `relevant.knowledge` 區一次，並帶 title 與 path，不會留成 `recentKnowledge` 區的純 id。沒有 `paths`（只有 `task`）時行為不變。依路徑找 Knowledge 不限筆數；路徑索引還沒追平或略過了 Knowledge 時，`completeness` 是 `pending`（`projection: "session_paths"`），比對預算用完時是 `partial`（`unresumable.window` 為 `knowledge.appliesTo.match`、`reason` 為 `work_budget`）；只帶 `task` 時推論路徑的掃描也算在內，比對預算用完時 `reason` 同樣是表示工作預算的值，1.8.0 起：這時還有 Knowledge 沒有比對，`relevant.knowledgeConfidence: "none"` 不能當成沒有適用的 Knowledge。超過寫入上限（30 筆、每筆 1,000 字元）的已存 `appliesTo` 項目（匯入或較舊的資料）也照常比對（1.8.0 起）；只有手動改過資料庫、大於讀入上限的清單不讀，回應是 `pending`（`skipped`），換路徑或重試結果相同。完整讀完時沒有 `completeness` 欄位。範例（虛構）：

```json
{ "section": "relevant.knowledge", "count": 4, "readWith": "work_get_file_history/work_search_knowledge",
  "reasons": ["預算限制：較低排名 Knowledge", "超出相關 Knowledge 上限"],
  "entries": [
    { "id": "…", "title": "Queen cell spacing rule for the east hive frames that must…", "path": "src/hive/**", "possiblyStale": true },
    { "id": "…", "title": "Hive comb rule 6", "path": "src/hive/**", "possiblyStale": true } ],
  "ids": ["…"] }
```

依照指標讀取原文後再使用，不要把 omitted 或截斷片段當作證據。

```json
{ "projectRoot": "C:\\work\\assistant", "task": "修正報表時區", "paths": ["src/report/range.ts"] }
```

## `work_get_file_history`

修改檔案前先查它的過去：對 tracked 專案的 1–3 個 repository 相對路徑，列出所有未作廢、且記錄的 `changedFiles` 或改名清單（新舊兩端）含有該路徑的 Session。只採用已記錄的關聯（`relation: "changed_files"`），不推論同時修改或相似檔名。接受 `/` 或 `\` 分隔，去掉 `./`；大小寫與 Unicode 組合由 `match` 決定；空字串、開頭是分隔字元的絕對路徑、`..` 段落與 U+0000 會被拒絕，其他存得進紀錄的檔名（例如 `~tmp/a.ts`、`x:notes/a.ts`、含 tab 或頭尾空白）都照原樣查。只讀資料庫中的記錄，不讀 worktree；非「記錄中」的專案安靜略過（`outcome: "skipped"`）。

`paths` 是檔案路徑，不展開樣式。先照字面查（檔名本來就可以含 `*`、`?`）；沒有紀錄、且含這些字元或是資料夾（結尾是 `/`、寫成 `.`，或底下有檔案紀錄）時，整個呼叫回 `outcome: "not_a_file"`、`reason: "folder_or_pattern"` 與這些 `paths`，不回任何路徑的歷史（路徑索引還沒趕上時另帶 `completeness`）。這不代表它們沒有改動紀錄。資料夾只認得有單次變更不超過 20 個檔案的紀錄。

| 參數 | 說明 |
| --- | --- |
| `projectRoot` | 必填，先通過 policy gate |
| `paths` | 1–3 個 repository 相對路徑，每個最多 1,000 字元，和寫入 `changedFiles` 的上限相同 |
| `match` | `key`（預設）：忽略大小寫與 Unicode 組合；照原字串沒有紀錄時，依序試去掉開頭的專案名、結尾的 `:行號` 或 `#L行號`。`exact`：只比對這一種拼法 |
| `limit` | 每個路徑回傳的最新 Session 數，1–10，預設 5 |
| `cursor` | 上一次回應的 `recent.completeness.nextCursor`（或分頁回應的 `completeness.nextCursor`），讀取更早的 Session；只能搭配單一路徑 |

每個 `files[]` 項目：

| 欄位 | 內容 |
| --- | --- |
| `resolved` | 實際回答的路徑，只在和輸入不同時出現。`path` 與它的 JSON 文字超過 1,002 字元時（跳脫字元多的長路徑）會縮短並標示 `pathTruncated`、`resolvedTruncated`，縮短的不要拿去查 |
| `spellings` | 未作廢紀錄裡，和所查路徑只差大小寫或 Unicode 組合的各種拼法與 Session 數，最多 5 種；還有更多時帶 `moreSpellings: true`。`match: "key"` 在有兩種以上時給（回應合併計算）；`exact` 在這些拼法加上所查拼法超過一種時給（回應只計算所查拼法，清單裡的其他拼法不在內）。要查證某一種，用清單裡的原字串帶 `match: "exact"`。拼法只代表紀錄的寫法，可能是兩個檔案、只改大小寫的改名或記錄差異 |
| `totals` | 整段歷史：`sessions`、`firstAt`／`lastAt`、依驗證狀態計數的 `verification`（有缺口的通過計在 `passed`）、有 decisions 的 Session 數 `withDecisions`、這些 Session 產生且仍 pending 的未結項 `pendingItems`、changed files 超過 20 個的 `broadChanges` |
| `recent` | 最新的 Session 摘要，是一頁（`items` 與 `completeness`），新到舊（完成時間相同時依寫入順序）：`id`、`completedAt`、`title`、`verificationStatus`、前兩條 decisions 與 pending 未結項（`id`＋縮短的文字），其餘以 `decisionsOmitted`／`pendingItemsOmitted` 計數，有縮短時 `truncated: true`。這筆 Session 把別的檔案改名成這個路徑時帶 `renamedFrom`：`previousPaths` 是原本的路徑，來源不只一個或和其他改名相連時 `uncertain: true`；只有一個確定的來源時另帶 `cursor`：把它和 `previousPaths` 的那一個路徑（同一種 `match`）照抄再讀一次，就得到改名之前的 Session，新到舊，之後重用舊名的另一個檔案不會混進來；沒有明確的改名記錄時不推測；清單太長、放不下或含有讀取不收的路徑時是 `omitted: true`。匯入的 id 超過 200 字元、沒有操作會收時，改標 `idOmitted: "too_wide"` |
| `attention` | 比 `recent` 更早、驗證 `failed` 或 `not_run` 的 Session，最多 3 筆 |
| `omitted` | `older`：比 `recent` 最後一筆更早的 Session 數；`attention`：未列出的更早失敗／未執行 Session 數 |
| `recent.completeness` | 還有更早的 Session 時為 `partial`（`reason: "page_limit"`）並帶 `nextCursor`；以相同單一路徑帶回 `cursor` 分頁 |

頂層與各頁的 `completeness` 是 `pending`（`projection: "session_paths"`）時，路徑索引還沒收進全部變更：`behind`（剛寫入的還沒趕上）與 `skipped`（有 Session 的檔案清單太大或讀不出來，沒有收進索引）仍會列出 Session，但計數可能有出入；`rebuilding`（升級後正在建立，稍後再讀）與 `newer_version`（資料庫由較新的版本建立，請更新 App）不列 Session，續頁保留原本的 cursor。

頂層 `knowledge`（要改的檔案在開始之後才知道時，再呼叫一次即可補到）列出 `appliesTo` 涵蓋任一路徑的 active Knowledge（`type`、`id`、`title`，最多 5 筆，其餘以 `knowledgeOmitted` 計數），比對規則與 `work_recall`、`work_get_context`（帶 `paths` 時）及 `work_search_knowledge` 寬鬆備援的 `appliesTo` 比對相同（glob、完全相同、路徑尾段、目錄）；比對預算用完時停止比對並帶 `completeness`；帶 `appliesTo` 的 Knowledge 不限筆數都找得到；比對預算用完時是 `partial`（`knowledge.appliesTo.match`、`work_budget`），路徑索引還沒追平或略過了 Knowledge 時，`completeness` 是 `pending`（`projection: "session_paths"`），這兩種情況 `knowledge` 是空的也不代表沒有涵蓋此檔的 Knowledge。超過寫入上限（30 筆、每筆 1,000 字元）的已存 `appliesTo` 項目（匯入或較舊的資料）也照常比對（1.8.0 起）；只有手動改過資料庫、大於讀入上限的清單不讀，回應是 `pending`（`skipped`），換路徑或重試結果相同。沒有 `completeness` 欄位代表涵蓋這些路徑的 active Knowledge 全部比對過。回應上限為單一路徑 4,000 字元、每多一個路徑再加 3,000 字元；超過時依序縮短文字、只保留 id 與計數，最後才捨棄最舊的摘要，並標示 `budgetTrimmed: true`，計數與 cursor 仍然完整（cursor 接在最後一筆留下的摘要之後）。

帶 `cursor` 的呼叫只回傳該路徑接下來的一頁：`outcome: "file_history_page"`、`path`、`items`（摘要格式同 `recent`）與 `completeness`，不含 `totals`、`attention`、`omitted` 與 `knowledge`（這些屬於第一次讀取）；同樣受單一路徑 4,000 字元上限約束，必要時縮短文字或少回幾筆並標示 `budgetTrimmed: true`。少回之後仍放不下（多條接近 1,000 字元的路徑）時，依序把 `path`／`resolved` 縮短並標 `pathTruncated`／`resolvedTruncated`、把 `knowledge` 改計入 `knowledgeOmitted`。cursor 綁定專案、`match` 與比對到的路徑，帶到其他路徑、其他專案、另一種 `match` 或被改動時回傳 `outcome: "invalid_cursor"`。1.8.0 以前的 cursor（`nextCursor`）不再接受。`readWith: "work_get_session"` 搭配 `readArguments: { view: "handoff" }`：以 handoff 精準讀取 Session，每個變更路徑只列一次。

```json
{ "projectRoot": "C:\\work\\assistant", "paths": ["src/report/range.ts"] }
```

## `work_get_project_status`

唯讀查詢一個 workspace root 的記錄狀態：`tracked`、`paused`、`ignored` 或 `unregistered`，以及 `tracked: boolean` 與已註冊時的專案資料。回傳 `server.restartRequired` 表示 schema／Agent 契約的相容性識別不同或無法判定相容性；為 `true` 時停止後續 MCP 操作並告訴使用者「請重新連線 MCP」。`server.monitoringAvailable` 為 `false` 表示 build 正在更新或無法穩定讀取，狀態未知且保守要求重連。`server.updateAvailable: true` 表示契約相容的實作更新，可繼續讀寫並在收尾提醒一次。所有 MCP 寫入也會在同一個 SQLite write transaction 檢查實際 schema 版本；外部 migration 後舊程序回傳 `MCP_RESTART_REQUIRED`，不寫入舊格式。回傳也包含伺服器時鐘 `clock`（`serverTime` 為 UTC、`timeZone` 為 IANA 時區、`utcOffset` 例如 `+08:00`）；Agent 不知道現在幾點，需要時間時從這裡取得，不要自行估計。只在不需要 context 的快速狀態查詢時使用；帶 `projectRoot` 的 `work_get_context` 已回傳同樣的 `projectStatus`／`tracked`、`clock` 與 `server`，兩者不要都呼叫。非「記錄中」就不要整理或保存工作。這個工具**不能**變更記錄狀態；授權只能由使用者在 Web UI 操作。

任何 operation 因 `projectRoot` 未登錄而回傳 `projectStatus: "unregistered"` 時（資料夾搬家、換電腦、路徑打錯或從子資料夾呼叫），回應可能多一個 `matchingProjects`：最多 5 筆已登錄專案的 `name`、`rootPath`、`status`，只列 `tracked` 與 `paused`（`ignored` 是使用者明確排除的專案，不提示；狀態為 `unregistered` 的列也不列）。`name` 與 `rootPath` 各最多 200 字元（以 JSON 文字計），被切的那一筆帶 `truncated: true`；相符但沒有列出的專案（超過 5 筆的，加上整份回應放不下的）計入 `matchingProjectsOmitted`，所以列出的筆數加上它就是相符的總數；寫入操作的回條不列專案，`matchingProjects` 直接是相符的總數。相符條件只有以下明確關係，比對時忽略大小寫與結尾分隔符：路徑位於某個已登錄 root 之下（排第一，越近越前）、路徑的資料夾名與已登錄 root 的資料夾名或專案名稱相同、已登錄 root 位於路徑之下（從上層資料夾呼叫，越淺越前）；同一級再依名稱與 root 排序。路徑本身是檔案系統根目錄時只看第一種關係。這只是提示：回應不含任何專案資料，不會自動改用相符的專案，也不會替未登錄的路徑建立任何資料列；同時 `reason` 會補一句請 Agent 詢問使用者是否就是其中一個。沒有相符專案時回應與先前完全相同。

```json
{ "projectRoot": "C:\\work\\assistant" }
```

## `work_list_sessions` / `work_get_session`

`work_list_sessions` 依完成時間新到舊列出 tracked 專案的精簡 Session digest，分頁只用游標：`completeness.state` 是 `partial` 時，把 `nextCursor` 原樣當作 `cursor` 再讀，讀完的一頁不帶 `completeness`。帶 `q` 而文字索引答不了時（到處都有的一、兩個字，或索引還在建立），一頁最多檢查 2,000 筆 Session：檢查完還沒裝滿就以 `work_budget` 結束，一頁可能少於要求、甚至一筆都沒有，只要有 `nextCursor` 就繼續讀。每一頁裝到回應的上限為止（序列化後的 JSON 約 24,000 個 JavaScript 字元），所以一頁的 digest 數依長短而變，此時 `completeness.reason` 是 `response_budget`；`limit` 可以把一頁限制得更少（`page_limit`），上限由一筆最短 digest 能放幾筆算出（167）。單筆 digest 本身就放不進一則回應時（寫入上限內不會發生，只有匯入檔帶進超長的值才會），那一頁只放這一筆，並縮短它的文字、帶 `textTruncated: true`：這一筆的每一段文字取同一個寬度上限，由最長的開始裁，結尾是「…」，比上限短的（id、時間、狀態）不動。其他清單的單筆也這樣裁。回覆開頭的資料（專案名稱與資料夾、查詢、`relaxedMatches`、請求本身等）過寬、和這一頁的項目放不進同一則回應時，也用同一條規則縮短，並在回覆最外層帶 `textTruncated: true`；`nextCursor`、id、時間與狀態不動。已知限制：同一筆有數千段文字或未知的鍵時（只有手工改過的匯入檔才有），裁完仍可能超過上限。`total`（符合篩選的精確筆數）只在第一頁回傳，不含因文字超過 4 MiB 而略過的 Session；第一頁是空的而 `total` 大於 0 時，照 `nextCursor` 讀下去。不再回傳 `pageInfo`。`cursor` 綁定篩選（`q`、日期、範圍、`voided`、`openItems`、`commitSha`）與資料庫，換了篩選或資料庫的 cursor 回傳 `invalid_cursor`。不再接受 `page`、`pageSize`，帶了會被拒絕，錯誤訊息指出改用 `cursor`／`limit`。游標依顯示順序前進：讀取途中被再次完成的 Session 會換位置，可能重複或漏掉；需要逐筆走完全部 Session 的程式用依建立時間排序的 walk（`store.walkSessionIds`）。REST `GET /api/sessions` 保留頁碼分頁。每筆包含 id、專案（以 `projectRoot` 或 `projectId` 限定時，改在頂層 `project: { id, name }` 列一次，項目不再重複）、標題、最多 400 字摘要、完成時間（`updatedAt` 與完成時間相同時省略，沒有它就是完成時間）、`checkout`（來源：`main`、`linked:<名稱>` 或 `unknown`，見[工作記錄的來源](#工作記錄的來源)）、Verification 狀態、changed-file 數量，以及最多 3 個目前狀態為 `pending` 的未結項；已完成或 `not_needed` 的 `nextSteps` 不會顯示為待處理內容。不含 changed-file 路徑、events、Evidence 或完整 workSummary。可選 `q`（標題、摘要、事件關鍵字）、`from`／`to`（含頭尾的日曆日期，依 server 系統時區）、`projectRoot` 或 `projectId`、`voided`、`openItems`、`commitSha`、`cursor`、`limit`；回傳 `items`，未讀完時另有 `completeness`。`openItems: "only"` 只列還有未結項（`pending`）的 Session，和 `work_list_outstanding_items` 預設列出的項目是同一個條件；已作廢的 Session 沒有未結項，所以和 `voided: "only"` 一起用時沒有結果。`commitSha` 是完整 commit sha 或至少 7 個十六進位字元的前綴（7–64 字元，不分大小寫，其他字元一律拒絕），列出記錄的 commit 以它開頭的 Session，可從 `git blame`／`git log` 的 commit 找回產生它的 Session；比對只在範圍內的 tracked 專案進行，前綴符合超過一個 commit 時回傳 `ambiguous_commit_sha`（不列出 Session），請改給更多字元。1.6.26 起寫入的十六進位 sha 一律以小寫保存；舊版或匯入以全大寫保存的 sha 也找得到，並與同一個 commit 的小寫記錄視為同一個 commit（大小寫混合的 sha 不是 Git 的輸出，找不到）。已知限制：記錄的 sha 是 finalize 時看到的 HEAD，可能是這段工作 commit 之前的那個 commit。非 tracked 的範圍會回傳 `skipped`。需要完整資料時，依 digest 的 `id` 呼叫 `work_get_session`。 `q` 的規則與 Web Session 列表相同：每個詞都要出現在標題、摘要、workSummary、changed files 或事件摘要其中之一，不分大小寫與全形半形（任何文字，例如俄文、希臘文）；照原文貼上一段一定找得到；最多採用前 8 個詞，每個詞最多比對前 200 個字元（實際查詢多為 2–6 個短詞，真實資料最長的詞是 41 字元的路徑），超過時照樣搜尋並在 `warnings` 說明（例如「只比對前 200 個字元」），不會默默改掉。每筆 Session 被搜尋的文字超過 4 MiB（高於寫入上限允許的最大值，只有直接改寫的資料庫會有；事件摘要只在詞沒有出現在 Session 本身的欄位時才加總）時不讀取、視為不符合，`warnings` 說明略過的筆數，並請 Agent 用 `work_search` 查同樣的詞（它讀自己的索引，找得到這些紀錄；以整個詞比對，且不含已作廢的 Session）；沒有總量上限，成本隨 Session 數線性成長。一般查詢不會出現 `warnings`。略過的筆數寫在 `warnings` 的文字裡，`completeness.unresumable` 另列視窗 `sessions.searchRowBytes`。有 `total` 的第一頁說的是整份清單略過的筆數，續頁說的只是那一頁的，第一頁已經算過，不要相加；所以第一頁 `items` 是空的、`total` 是 0 而有這則警告時，不能說查無，要說有幾筆無法核對。只有 Agent 的搜尋會這樣略過；REST 的 `GET /api/sessions` 與 `GET /api/knowledge` 每一筆都讀，見[列表搜尋上限](rest-api.md#列表搜尋上限)。

`work_get_session` 用 `sessionId` 讀取單筆 Session：五段 workSummary、changed files、verification、events、evidence 與關聯 Knowledge。Agent 預設應使用 `view: "handoff"`；只有需要原始 `changedFilesProvenance`／`changedFileChanges`、events、evidence、Knowledge 或 diagrams 時才做完整讀取。raw handoff snapshot 預設只回傳 `contentLength`，要全文時傳 `includeRawSnapshots: true`。Session 不存在回傳 `not_found`；所屬專案不是 tracked 則回傳 `skipped`。

可選 `view: "completion" | "handoff"` 或 `select` 固定欄位陣列（兩者互斥；1–19 個、不可重複）。未提供時維持完整回應；精準讀取只回傳指定資料族群（`session.revision` 另由完整詳情計算，因此仍會讀取完整詳情一次），回傳 `projection: {version: 1, view?, includedFields, unavailableFields}`。必要 Session 識別、lifecycle、完成時間及作廢狀態保留；缺少的歷史欄位列入 unavailableFields，未選取欄位不代表空資料。

- `completion`：summary、outcomes、摘要 verification／nextSteps、機器 verification、links、verificationHistory。
- `handoff`：summary、完整五段 workSummary、decisions、機器 verification、`session.files`、links、verificationHistory。
- `select`：`session.summary`、五個 `session.workSummary.<section>`、`session.verification`、`session.changedFiles`、`session.files`、`session.git`、`decisions`、`links`、`verificationHistory`、`voidHistory`、`events`、`evidence`、`knowledge`、`diagrams`、`rawSnapshots`。`session.git` 回 commitSha／gitBranch，以及 checkout（完整讀取與欄位投影一律帶，不必選）；changedFiles 同時保留 provenance／lifecycle changes。`session.files` 把這三份清單合併成每個路徑一筆：`{ path, status?, previousPath?, sources?, references? }`，依 changedFiles 順序，只出現在 provenance 或 changes 的路徑接在後面；changed files 未確認時與 `session.changedFiles` 一樣列入 unavailableFields。

`workSummary.nextSteps` 是那次工作寫下的原文，之後不會改寫。只要回應含這個清單（完整讀取、兩種 view 或選了該欄），就帶 `nextStepStatuses`：依相同順序列出每一項現在的狀態，`{ step, status, closedBy?, closedBySession?: { id, title, completedAt, verification }, closingDoubt? }`，`step` 是那一項原文的開頭（最多 40 字），`status` 為 `pending`、`completed`、`not_needed` 或 `unknown`（沒有未結項紀錄是這段文字），其餘欄位的意思與 [`work_list_outstanding_items`](#work_list_outstanding_items) 相同。沒有後續事項時不帶。後續事項結案、結案的 Session 更正驗證，都會換一個 `session.revision`。

摘要 decisions 自動帶完整決策來源／審查狀態；機器 verification 自動帶修改歷史。欄位順序固定，不受請求順序影響。選取 rawSnapshots 預設只回傳 metadata／JavaScript UTF-16 contentLength；精準模式的 includeRawSnapshots=true 必須明確選取 rawSnapshots，兩種 view 都不含 raw。Knowledge trust、來源作廢與連結作廢旗標均保留。精準讀取（`view`／`select`）只回傳文字 content，不附 `structuredContent`（1.6.31 起）：有些用戶端在兩者並存時只把 `structuredContent` 交給模型，先前只含識別／狀態的 `structuredContent` 會讓 Agent 讀不到選取的本體；把本體也放進去則會讓兩份都傳的用戶端收到兩次。完整讀取、`session_unchanged`、finalize 與 Session 更新回條的 `structuredContent` 不變。

條件式重讀：每個成功回傳的本體（完整或精準讀取）都帶 `session.revision`，是該 Session 完整 Agent 詳情（raw snapshot 只計長度、不含所屬專案的 `project` 物件）JSON 的 SHA-256 前 16 個 base64url 字元；精準讀取也由完整詳情計算，所以同一個 Session 狀態只有一個 revision。可選 `knownRevision`（剛好 16 個 base64url 字元）；Session 存在、屬於 tracked 專案，且目前 revision 相同（常數時間比較）時，回傳 `{ outcome: "session_unchanged", session: { id, projectId, title, revision, voided? } }`，不含內容本體，Agent 應沿用手上那份內容。其他情況照常回傳（`view`／`select`／`includeRawSnapshots` 只在回傳本體時套用）；`not_found`、`skipped` 不變，不會透露非 tracked 或不存在的 Session 的 revision。revision 涵蓋回應中所有內容，包括 Knowledge trust（`possiblyStale`、確認／反駁次數）、links 中其他 Session 的標題與作廢狀態、Diagram 與決策審查狀態，因此任何一項改變都會得到新的 revision，不依賴 `updatedAt`。完整回應中的 `project` 物件不列入，因為它隨專案內任何寫入而變；需要最新專案狀態時用 `work_get_project_status`。只有內容仍完整留在目前 context 時才傳；新對話、壓縮 context 後或 subagent 都不要傳。讀取稽核記錄 outcome `session_unchanged` 與該 Session id。

部分讀取不能當成已讀完整來源。接手、結案或清理仍須取得所有與判斷相關的原文、限制及補查；現有要求完整來源的流程維持原要求。這是 Agent MCP 功能，REST、Web、報告與資料匯出匯入不變；schema 維持 30，契約 fingerprint 改變，更新後需要重新連線。


Web 使用的 REST `GET /api/sessions` 維持完整分頁資料，不會套用 MCP 的 digest 瘦身。

```json
{ "projectRoot": "C:\\work\\assistant", "from": "2026-09-21", "to": "2026-09-27", "limit": 20 }
```

`work_get_session` 的整份回覆沒有上界（`view`／`select` 也一樣）；只選需要的欄位會比較小。

## `work_list_decisions`

唯讀列出工作記錄裡的決定，工作由新到舊，同一筆工作內照原本的順序。要查使用者決定過什麼，用這份清單（`origin: "user_requested"`），不要逐筆讀工作記錄代替。

篩選（可任意組合）：`projectRoot` 或 `projectId`（擇一，先通過專案政策閘門，未追蹤安靜回 `skipped`）、`origin`（`user_requested` 使用者要求、`agent_autonomous` Agent 自行決定、`unspecified` 沒有記下來源）、`status`（`pending`、`confirmed`、`rejected`、`promoted`，預設 `all`）、`followUp`（使用者決定做了沒：`open`、`unknown`、`done`、`not_needed`、`rule`；只有使用者的決定有這個狀態）、`from`／`to`（來源工作的完成日，含首尾，伺服器時區）、`q`（每個詞都要出現在決定自己的文字裡；切詞與 `work_list_sessions` 相同，最多 8 個詞，超過時帶 `warnings`）。`q` 直接比對保存的文字，不經索引，所以沒有索引落後的問題。已從工作摘要改寫掉的決定與已作廢的工作不列出。

每筆有 `id`、`text`（最多 4,000 字元，縮短時帶 `textTruncated: true`）、`origin`、`reviewStatus`、`sessionId`、`sessionTitle`、`completedAt` 與 `sessionOpenItemCount`。指定專案時專案在頂層 `project` 列一次，否則寫在每一筆。`sessionOpenItemCount` 是整筆來源工作目前 pending 的未結項數，不分屬於哪一個決定。

使用者的決定另帶 `followUp`，說它做了沒。狀態不儲存，每次讀取時由它存檔當時留下的未結項現在的樣子算出來，取最大的一個（做完＜不需要動手＜分不出來＜還沒做完）：

- `open`：至少一筆還沒做，`left` 列出是哪一筆（`itemId` 與前 300 字）。
- `unknown`：分不出來，`left` 的 `reason` 寫明原因：`unsaid`（存檔時沒交代，或之後清單多出待辦卻沒重新交代）、`unreadable`（存檔時留下的交代已經損壞，讀不出來）、`missing`（找不到那筆未結項）、`voided`（把它結掉的工作已作廢或刪除；整理審查結掉的，是依據的工作有任何一筆已作廢或刪除）、`dropped`（它只是離開了清單）、`replaced`（被後來的工作取代）。不要當成做完。
- `done`：留下的都做完了。`selfReported: true` 表示只有 Agent 說做完：存檔時說沒剩下，沒有後來的工作佐證。一個決定裡有的部分只有 Agent 說做完、有的部分有佐證時，不標 `selfReported`。
- `not_needed`：留下的都已結束，其中有不需要做的。
- `rule`：以後的工作也要照做的規則，而且沒有別的沒做。

`done`、`not_needed`、`rule` 另帶 `sourceState: "verification_failed"` 時，表示結掉它的工作（整理審查結掉的，是依據的任何一筆工作；什麼都沒留下的，是做決定的那筆工作自己）驗證沒有通過。`sourceState: "unreadable"` 表示那筆工作的驗證讀不懂，無法確認是否通過。這只是標示，不改狀態也不影響筆數；引用前先核對，並告訴使用者。

舊的決定沒有交代過，一律是 `unknown`，不會用猜的補上。**限制**：答案的來源是存檔的 Agent 說的。實測裡小型模型約有 20% 的機會把做一半的決定說成沒事，中、大型模型沒有出現；`selfReported` 的決定需要時請再核對程式碼或之後的工作。

第一頁帶 `total`（符合篩選的確切筆數）與 `unspecifiedOriginCount`（符合來源以外所有條件、但沒有記下來源的筆數；其中可能有使用者的決定，不算進 `total`）。`origin: "user_requested"` 或帶 `followUp` 時另有 `followUpCounts`：其他篩選範圍內每種狀態的確切筆數，`doneSelfReported` 是 `done` 裡只有 Agent 說做完、沒有後來的工作佐證的那幾筆，`unreadable` 是 `unknown` 裡留下什麼讀不懂的筆數，沒有時不給。之後的頁只用 `cursor` 續讀，沒有這些數字；`completeness` 的規則與其他清單相同。換了任何篩選再送舊游標會回 `invalid_cursor`。排列是顯示順序：讀到一半時，重新完成的工作可能移動位置。

## `work_list_outstanding_items`

唯讀取得來源 Session 的未結項清單，依項目進入清單的順序列出（舊到新）。未結項是工作留下的後續事項，不是決定；使用者決定過什麼要讀 `work_list_decisions`，決定常常沒有對應的未結項。可用 `projectRoot` 限定一個 tracked 專案，並以 `status` 篩選 `pending`（預設）、`completed` 或 `not_needed`。

分頁只用游標：`completeness.state` 是 `partial` 時，把 `nextCursor` 當作 `cursor` 再讀，直到 `complete`（完整的一頁不帶 `completeness`）。整條走訪中一直符合篩選的項目恰好列出一次；讀者邊讀邊結案也不會漏項，走訪途中新增的項目會出現在後面的頁。每一頁裝到回應的上限為止（序列化後的 JSON 約 24,000 個 JavaScript 字元），所以一頁的筆數依項目長短而變，此時 `completeness.reason` 是 `response_budget`；`limit` 可以把一頁限制得更少（`page_limit`），上限由一筆最短項目能放幾筆算出。單筆項目本身就放不進一則回應時，由最長的文字開始縮短到放得下，並帶 `textTruncated: true`；同一筆在哪一頁讀到都一樣。`total`（符合篩選的精確筆數）只在第一頁回傳。`cursor` 綁定篩選與資料庫，換了 `status`、`projectRoot`、`sourceSessionId` 或資料庫的 cursor 回傳 `invalid_cursor`。不再接受 `page`、`pageSize`，帶了會被拒絕，錯誤訊息指出改用 `cursor`。

每筆只有 id、`sourceSessionId`、位置、文字與時間戳（`updatedAt` 和 `createdAt` 相同時省略）。同一來源 Session 共用的欄位在每一頁只出現一次：頂層 `sessions` 以 Session id 為鍵，值為 `{ title, completedAt, checkout }`，只列本頁項目引用到的 Session。一次讀取只有一種狀態，寫在頂層 `status`。傳入 `projectRoot` 時專案在頂層 `project: { id, name }` 列一次；不傳時 `projectId`、`projectName` 寫在 `sessions` 的各筆裡。每筆 `text` 最多回傳 4,000 字元；縮短時另加上 `textTruncated: true`，完整文字仍保存在 storage，並可透過 REST 匯出／匯入保留。傳入 `projectRoot` 時先通過專案追蹤政策；未追蹤範圍會安靜回傳 `skipped`，不讀取其他專案資料。

已結案的項目另有 `closedBy`，指得出結案的 Session 時帶 `closedBySessionId`，紀錄靠不住時帶 `closingDoubt`；值與 REST 的 `GET /api/outstanding-items` 相同。結案的 Session 也列在同一頁的 `sessions`，值為 `{ title, completedAt, verification }`；它同時是本頁某項的來源時，那一筆兩邊的欄位都有。`verification` 是結案的 Session 現在的驗證狀態，只有結案的 Session 帶；沒有這個欄位表示這裡沒說，不表示沒驗證。結案不等於測過：驗證失敗、沒跑或還在進行的 Session 都能結案，沒有 `closingDoubt` 也只表示紀錄指得出是誰結的。`not_needed` 是被取代或拿掉，不是做完。待處理的頁沒有這些欄位。

`sourceSessionId`（完整 id）只列某一筆 Session 的項目，依 `position` 排序；可以不帶 `projectRoot`，Session 所屬專案仍經過政策閘門。id 不存在，或 Session 不屬於 `projectRoot` 指定的專案時回 `{ outcome: "not_found", argument: "sourceSessionId" }`（短前綴另帶提示），不回空清單；未追蹤專案的 Session 回 `skipped`；已作廢的 Session 不列出項目。

`q` 只留下每個字詞都出現在項目文字或來源工作標題（`sourceSessionTitle`）的項目，同一次搜尋的字詞可以分散在兩處；拆詞規則與 `work_list_sessions` 的 `q` 相同：不分大小寫與全形半形（任何文字）、引號內算一個字詞、最多 8 個字詞；空白等於沒帶。沒用到或截短的字詞寫在 `warnings`。`total` 是符合的筆數，`cursor` 也綁定字詞。開工或收尾前先用關鍵字（主題、路徑或 issue 編號）找有沒有相關的未結項。

這個操作不建立、刪除或更新項目；Web UI 負責狀態管理。只有經本次工作確認完成的 pending 項目，才可在 `work_finalize_session` 傳入其 id。

```json
{ "projectRoot": "C:\\work\\assistant", "status": "pending" }
```

```json
{ "projectRoot": "C:\\work\\assistant", "q": "匯出 #123" }
```

```json
{ "sourceSessionId": "<Session 的完整 id>" }
```

```json
{ "projectRoot": "C:\\work\\assistant", "status": "pending", "cursor": "<上一頁的 completeness.nextCursor>" }
```

## 未結項整理：建立、讀取與提交 operation

「整理未結項」請求可由使用者在 Web 建立，或在使用者明確要求時由 Agent 以 `work_request_outstanding_cleanup` 建立（Agent 不會自行發起）。MCP 不取消整理請求；提交的判定會直接改變項目狀態（與 Agent review 相同），使用者在 Web 的「Agent 已結案」清單檢查並可逐筆或批次重新開啟，沒有接受／拒絕步驟。操作如下：

| Operation | Dispatcher | 參數與回應 |
| --- | --- | --- |
| `work_request_outstanding_cleanup` | `work_write_idempotent` | `projectRoot`、可選 `idempotencyKey`（省略時伺服器產生）；建立與 Web 相同的固定快照請求（每專案一個進行中請求）。回傳 `outstanding_cleanup_request_created`（`duplicate` 表示同 key 重送）、`outstanding_cleanup_request_active`（已有 pending／awaiting_review 請求，直接沿用）、`not_needed`（沒有待處理項目）、`rejected`（`idempotency_conflict`、`too_many_items`）；未追蹤專案安靜回傳 `skipped`。回條的 `request` 只有 id、專案名稱、狀態、時間與 `itemCount`、`examinedCount`、`proposalCount`，項目用 `work_get_outstanding_cleanup_context` 讀。 |
| `work_list_outstanding_cleanup_requests` | `work_read` | 可選 `projectRoot`（篩選單一專案，與其他整理操作一樣先通過專案政策閘門，未追蹤專案安靜回傳 `skipped`）、`projectId`（與 `projectRoot` 擇一）、`status`、`cursor`、`limit`；列出 tracked 專案的請求，由新到舊（`requestedAt`，同一時刻依進入這個資料庫的順序）。只用游標讀：每頁放到回應約 24,000 字元為止（至少一筆），`limit` 只能把一頁壓得更少，上限由最輕的一筆推出；單筆放不進一則回應時縮短文字並帶 `textTruncated: true`，裁法與 `work_list_sessions` 相同；`completeness.state` 是 `partial` 時，把 `completeness.nextCursor` 當作 `cursor` 再讀，直到 `complete`。`requestedAt` 建立後不會改，所以翻頁途中請求完成、取消或新增，一直符合篩選的請求都恰好出現一次。`total`（符合篩選的精確筆數）只在第一頁回傳。帶 `projectRoot` 或 `projectId` 時專案在頂層出現一次（`project { id, name }`），各筆不再帶專案欄位。`page`、`pageSize` 會被拒絕，錯誤訊息指向 `cursor`／`limit`；換篩選、換專案或換資料庫的游標回 `invalid_cursor` 狀態是 `elsewhere` 的請求是匯入的、在另一台電腦進行中，這台不可領取、提交或取消，不要重試；需要時開新請求，它不會擋。 |
| `work_get_outstanding_cleanup_context` | `work_read` | `requestId` 或 `projectRoot` 擇一（`projectRoot` 解析為該專案開放中的請求；沒有時，若該專案最新一筆請求是 `elsewhere` 就取它，否則回 `no_open_request`；讀到 `elsewhere` 的請求（不論用哪個參數）回 `request_not_open` 與原因，不回項目與 Session；未追蹤專案安靜略過）；可選 `cursor`。只用游標讀：每頁放到回應約 24,000 字元為止（至少一筆），先依快照順序（開立時寫入的 `position`）放項目，項目讀完再放之後完成的 Session（新到舊）；`completeness.state` 是 `partial` 時，把 `completeness.nextCursor` 當作 `cursor` 再讀，直到 `complete`。快照建立後不會改，所以每個項目恰好出現一次；Session 是即時清單，翻頁途中作廢的 Session 不再出現，其餘不會被跳過。第一頁（不帶 `cursor`）另帶 `completedAfterRequest`（請求開立後才完成的 Session 指標，至多 10 筆最新的，只有 `id`、`title`、`completedAt`，附總數 `total`），計入同一頁的預算。`itemPage`、`sessionPage` 等頁碼參數會被拒絕，錯誤訊息指向 `cursor`；換請求或換資料庫的游標回 `invalid_cursor`（1.8.0 起）。匯入來的 id 超過 200 個字元（沒有任何寫入接受的長度）時不顯示，改帶 `idOmitted`、`sourceSessionIdOmitted` 或 `projectIdOmitted: "too_wide"` |
| `work_submit_outstanding_cleanup_proposals` | `work_write_idempotent` | `requestId`、`idempotencyKey`、1–100 個 `examinedItemIds`，及 0–100 個判定（`proposals`）；判定即時生效。同一請求中先前只標記已檢查、沒有判定的項目，之後仍可補上判定（會重新檢查資格、過期與證據）；已有判定的項目或重複只標記已檢查會以 `already_examined` 拒絕；所有項目都檢視過後請求即完成，之後的提交以 `request_closed` 拒絕（`elsewhere` 的請求也是），這時用 `work_request_outstanding_cleanup` 開新請求（仍 pending 的項目會再次納入）。回條見下方 |

一頁至少放一筆，游標才會前進；若合法匯入資料的識別欄位過長，單一項目本身就超過預算，該頁只放這一筆並照樣回傳（回應長度不超過「預算」與「固定部分加這一筆」兩者較大者），不截短 ID、不略過項目。1.8.0 以前這種情況整頁回 `rejected`／`context_too_large`，這個原因已移除。

每項判定包含 `itemId`、`status`（completed／not_needed／acknowledged；欄位名是 `status`，不是 `verdict`）、1–2,000 字的 `reason`。completed 與 not_needed 另需 1–10 個 `evidenceSessionIds`；`acknowledged`（記錄為已知限制）只需理由、不附證據 Session，用於範圍排除、已知限制、未實測平台說明或依使用者決定暫緩這類不是任務的項目，存成 not_needed 並以 `kind: acknowledged` 區分。項目與證據 ID 不得重複，proposal 必須是 examined 項目的子集。沒有充分證據時只回報 examined，不提建議；同 key／相同正規化內容重試回傳原提交，內容不同或項目已由其他提交核對時整批拒絕。

請求固定當時未處理項目的快照（最多 10,000 項，超過則不建立）。context 的 Session 分頁只列同專案、未作廢、finalized 的後續 Session，完成／建立時間均不晚於 requestedAt（分頁總數因此穩定）；後續必須相對每個項目的來源時間判定。請求開立後才完成的 Session 不在分頁內，改由第一次讀取（不帶 `cursor`）的 `completedAfterRequest` 指標列出；它們與請求前完成的 Session 一樣可作為證據，讀完整內容後再引用。item 與 Session 分頁各有 pageInfo，摘要、outcomes 與 PR 截短／省略均明示。讀完整來源並檢查後續矛盾後才能提案；PR 或 passed 標記本身不是完成證據。`pendingRequests.outstandingCleanup` 在一般 context 顯示最多 5 個 pending 請求。

提交時在同一個交易內再次核對 item、來源與每個 evidence Session 的版本及內容指紋。證據 Session 須同專案、未作廢、finalized、已完成、完成時間晚於該項目的來源（同一毫秒完成的，看這台電腦記錄的先後），且不在未來；不再要求早於請求開立。任何過期或不合格的判定都使整批拒絕、不寫入，`invalid_evidence` 的 `evidenceIssues` 逐筆列出原因，代碼為 `not_found_or_other_project`、`voided`、`not_finalized`、`not_completed`、`not_later_than_source`、`completed_in_future`；通過則直接把項目改為 completed／not_needed，並寫入 `source: agent` 的稽核事件（連到 request 與 proposal；不記錄 Session actor），`closedBy` 仍為 `cleanup_review`。全部項目核對完時請求即為 completed；項目隨來源 Session 永久刪除時，剩下的都核對過也算完成，一項都不剩則為 cancelled。使用者可在 Web 逐筆或批次重新開啟。升級時，舊版留下的待審建議會標為 rejected、項目維持 pending，等待審核的請求改為 completed。MCP 不能用 finalize 繞過整理請求。

MCP 回條不重複請求內容，最長 7,778 字元。成功時是 `{ outcome, duplicate, request: { status, itemCount, examinedCount, proposalCount }, examined, proposals }`，後兩者是這次提交的筆數。拒絕時 `reason` 是代碼，並用 0 起算的位置指出請求裡的哪一筆：`positions: { "examinedItemIds": [2] }`（`invalid_items`、`already_examined`）或 `{ "proposals": [0] }`（`stale_proposal`）；`evidenceIssues: { "voided": ["3.0"] }` 表示第 3 個判定的第 0 個證據已作廢。REST 沿用儲存層結果（`itemIds`、`evidenceIssues: [{ itemId, sessionId, code }]`）。

活躍整理請求（pending／awaiting_review）中的快照項目由儲存層保護：Agent finalize 的完成／取代 ID 會被略過並回傳警告，Agent 編輯來源 nextSteps 也不會將它們標為不再需要。取消或完成請求後解除此限制；Web 明確人工操作仍可執行，並使舊建議依版本核對失效。

Schema 升為 23 並新增 operation 契約，更新主安裝並建置後，現有 Agent 需重新連線。完整工作流程見 [Agent skill](../.agents/skills/work-intelligence/SKILL.md)：核心規則加上 `references/` 內各流程的指南。

## `work_recall`

排序檢索 tracked 專案的 Session 與 active Knowledge，Agent 開工前（`q` 描述任務、`paths` 帶要改的檔案）、遇到錯誤時（`q` 帶錯誤訊息）或使用者問到過去的工作時使用。`q` 與 `paths` 至少提供一個；可選 `projectRoot`（先過 policy gate）、`limit`（1–30，預設 8）、`types`（`["session"]` 或 `["knowledge"]`，只回這一類；省略時兩類一起排序），以及 `from`／`to`（含頭尾的日曆日期 `YYYY-MM-DD`，依 server 系統時區；帶日期時回應的 `timeZone` 標出使用的 IANA 時區）。使用者說「上週」「六月」「昨天」時，Agent 以 `clock` 換算成日期再帶入；Session 以完成時間、Knowledge 以最後更新時間判斷，篩選在 SQL 查詢中完成；帶 `paths` 時，`appliesTo` 命中的 Knowledge 也依最後更新時間套用同一範圍。固定軟體用語表會擴展 endpoint／API／路由／route、慣例／convention、效能／performance、測試／test、設定／config、遷移／migration；擴展分數低於原詞，且不呼叫外部服務或模型。回應附 `confidence`：`none` 表示沒有符合門檻的原詞、路徑或同義詞結果，此時 `hits` 為空且不能把結果當依據；`low` 表示弱的部分命中、只在 raw handoff 找到，或只有同義詞線索，應先核對原文；`high` 表示至少一筆只依原詞在標題、摘要、workSummary 或 Knowledge 命中一半以上的 IDF 加權比例，或命中路徑。`high` 與 `low` 都只代表查詢字面與紀錄的相符程度，不代表該筆紀錄能回答問題：沒有任何紀錄能回答的問題仍可能得到 `high`，正確答案也常是 `low`；不論 confidence 為何，引用前都要讀完整紀錄。讀完來源後，只有來源直接支持答案時才引用；否則明確回覆「資料不足」，不可依字面相似、confidence 或排名推論。`termHits` 與原詞命中比例只計原始查詢詞，同義詞候選不會讓結果升為 `high`。

- **被上限切掉的命中**：命中多於 `limit` 時回 `omitted`，每類一筆 `{ section: "sessions"|"knowledge", count, high, approximate?, readWith }`，欄位意義同 `work_get_context` 的 `omitted`；用 `types` 加 `limit: 30` 讀該類。單一類超過 30 筆時，第 30 名之後無法用同一個查詢讀到；要看更多，換成更專門的詞，或縮小 `from`／`to`。
- **索引範圍**：Session 的 title、summary、五段 workSummary、`verification.gaps`（沒有驗證到的範圍）、changed files、branch、events，以及 raw handoff snapshot 依 `#`～`###` 標題切成的段落；Knowledge 的 title、body、tags、references。
- **查詢**：以空白分隔的每個詞獨立比對，不需要整句完全相符；英文識別字會拆成 camelCase／snake_case 各段，中文以雙字切詞（兩字中文詞可直接查），常見虛詞（the、what、為什麼、如何…）會略過。
- **排序**：BM25 × 欄位權重（title 3、tags 2、summary／workSummary／Knowledge 本文 1.5、其他（含 verification.gaps）1；raw handoff 只取最相關的一段並 ×0.3），再乘上「命中關鍵字比例（依 IDF 加權）的平方」（只在 raw handoff 或 `verification.gaps` 命中的詞在這裡只算一半，避免長篇匯入交接靠順帶提到很多詞、或只寫「沒驗證到」的句子排在前面；最低命中門檻仍用完整比例，confidence 的 `high` 不計只在這兩處命中的詞），命中越多關鍵字的記錄排越前面，最後加上溫和的時間權重。結構化 Session 欄位優先於只命中 raw handoff 的記錄。分數仍依 BM25 隨段落長度下降：摘要或決策句比未驗證範圍長很多時（量測約 80 個詞以上），只靠未驗證範圍命中的舊紀錄仍可能排在前面。raw 段落內容先做 NFKC、空白與大小寫正規化，再以 SHA-256 存進衍生的 `search_raw_chunks.content_hash`；同一專案內最早的 Session 保留完整 raw 權重，後續重複引用只計 10% raw 分數。changed files 超過 20 個的 Session，其檔案欄位與路徑命中會依比例降權。排序前 100 筆中，如果某筆 Session 延續（`continues` 連結）了排在它前面的另一筆，而且分數至少是那筆的 30%，就移到那筆的正上方：同一系列先顯示最新狀態，較早的紀錄緊接在後，不會被移除。回傳的 hits 中，如果某筆 Knowledge 的來源 Session（記錄這筆 Knowledge 時的 `sessionId`，同一專案）也在其中而且排在它前面，這筆 Knowledge 會移到該 Session 的正上方（1.6.30 起）：Knowledge 是整理並審核過的結論，來源 Session 是同一件事較長的原始紀錄，緊接在後。這只調整已選出的 hits 的順序，不改變分數、confidence、回傳哪些記錄或筆數；同一 Session 有多筆 Knowledge 時依原本的順序排在它上方。移動後的 Knowledge 也會排在原本介於它與來源 Session 之間的其他記錄之前，所以 hits 不再完全依分數排序；`work_get_context` 的 `relevant.knowledge` 取前幾筆時依的是這個順序。
- **路徑**：`paths` 最多 20 筆（每筆最多 1,000 字元，`work_get_context` 相同），可用絕對路徑、`專案名/相對路徑` 或相對路徑，比對前會去掉專案根目錄與專案名前綴；完全相同、檔名或路徑尾段相同、位於查詢的目錄下都算命中。比對對象是 Session 的 changed files 與 Knowledge 的 `references` 路徑；帶 `paths` 時，Knowledge 的 `appliesTo`（glob、完全相同、路徑尾段、目錄）也會比對，分數略低於 `references` 命中（約 0.85 倍），只靠 `appliesTo` 連到檔案的 Knowledge 因此也能被找到；沒有 `paths` 時不比對 `appliesTo`，所以不會壓過文字命中。常被修改的檔案有大量 Session 同樣完整命中路徑，所以路徑命中（`references` 或 `appliesTo`）的 Knowledge 若排在前 `limit` 名之外，會取代最後幾筆 Session，最多佔 15% 的名額（至多 3 筆；`limit` 小於 7 時不保留）。這與 `work_get_file_history` 的 `knowledge` 同一套規則，不限筆數並共用同一個比對預算，預算用完或略過超限項目時，回應的 `warnings` 會說明路徑比對可能不完整。1.8.0 起，路徑比對不完整時回應帶 `completeness`（預算用完為 `partial`、`knowledge.appliesTo.match`；路徑索引未追平為 `pending`、`session_paths`），`warnings` 也會說明；比對預算用完時 `reason` 改為表示工作預算的值；超過 4 KiB 的儲存路徑另記為 `search.pathRowBytes`，改用 `work_recall` 的 `q` 查路徑裡的整個詞找得到。這時 `knowledgeConfidence: "none"` 不代表沒有適用的 Knowledge。沒有 `completeness` 欄位代表涵蓋這些路徑的 Knowledge 全部比對過。`work_search_knowledge` 嚴格搜尋零命中後的寬鬆備援（`relaxedMatches`）則拿像路徑的詞比對 `appliesTo`。Knowledge `references` 裡的 commit SHA 與 URL 會分開處理，不參與路徑比對。超過 4 KiB 的儲存路徑（只有直接改寫的資料庫會有）不比對，回應帶 `warnings` 說明，一般查詢不會出現。

每筆 hit 包含 `type`（`session`／`knowledge`）、`id`、專案、標題、Knowledge `kind`、日期、最多四個 `matchedIn` 欄位（最強在前）、raw 段落標題 `section`（最多 24 字元）、最多 110 字元的 `excerpt`、`matchedPaths`、`score`。hit 不帶關聯（1.8.0 起）：Session 的關聯用 `work_get_session` 讀，`links` 分頁以 `linksCursor` 往下讀，所以 hit 的大小不會隨關聯數增加。只靠內建同義詞命中的 hit 帶 `matchedVia: "synonym"`。Knowledge hit 可附 `possiblyStale: true`，並可能另有 `staleReason`、`needsReview`、`sourceState`，見「可信度」。excerpt 被縮短時會帶 `truncated: true`，不能當成完整原文；空的 `excerpt` 表示這筆剛改過、索引還沒跟上，要讀完整紀錄。提供 `projectRoot` 時，頂層只帶精簡的 `project: { id, name }`，每筆 hit 不再重複 `projectId`／`projectName`。用 `work_get_session` 或 `work_search_knowledge` 讀完整來源，回覆中引用所依據的 `sessionId`／`knowledgeId`。有關鍵字完全沒命中時會附上 `termHits`（每個詞的命中筆數），Agent 可據此換詞重查；非 CJK 複合詞（如 `retrieval-trust`）任一子詞命中即計入。查詢超過 32 個詞元時帶 `termHitsTruncated: true`，超出的詞不列入、不代表 0。單一的虛字（的、與、讓等）不列入 `termHits`；三字以上連續的中文詞會拆成雙字組，只要有一半雙字組出現在同一筆紀錄就算找到，不會因為沒有完整詞段就回報 0。`confidence` 只依實際回傳的 hit 判斷；`knowledgeConfidence` 同樣的 none／low／high 規則，只算 Knowledge hit。`knowledgeConfidence` 為 `none` 時，代表 Knowledge 文字與路徑都沒命中，不代表沒有適用的 Knowledge，要找以檔案界定的 Knowledge 請帶 `paths` 再查。

```json
{ "q": "排程 重複執行 lock", "paths": ["src/scheduler/queue.ts"], "projectRoot": "C:\\work\\assistant" }
```

索引存在同一個 SQLite，是由事實資料建出的衍生資料（1.8.0 起是投影 `search`，不納入專案匯出）：寫入由變更佇列記下，App、REST 與 MCP 行程在背景補上，讀取前也會短暫試追一次（不等寫入鎖），所以 REST、MCP 與 Web UI 的任何修改都會反映在檢索結果，大量寫入後的第一次查詢不再卡住。`completeness` 為 `pending`（`projection: "search"`）時：`behind`（照給結果，最新的寫入可能還沒收進；列出的紀錄逐筆以事實核對）、`skipped`（有紀錄的內容超過單筆上限或讀不出來，`skippedRecords` 是筆數；要找的字可能在那幾筆裡，所以沒有結果不代表沒有相關紀錄）、`rebuilding`（升級、還原或遮蔽後正在建立）與 `newer_version`（索引由較新版本建立，請更新 App）；後兩種不讀索引、回空結果，不代表沒有相關紀錄。同時有另一個索引還沒跟上時，`projection` 寫較嚴重的那一個，其餘列在 `alsoPending`（每筆 `projection` 與 `reason`）。`session_paths` 出現在任一處時，之後的工作改到哪些 Knowledge 適用的檔案沒有查全，沒帶 `possiblyStale` 的 Knowledge 不代表仍然有效。單一紀錄最多收前 4,096 段。專案改名或改位置後，路徑索引隨之更新。

## `work_search`

與 `work_recall` 使用同一個排序引擎，但只查 Session，最多 20 筆，同樣可帶 `from`／`to`。排序優先採用 title、summary、workSummary 等結構化 Session 欄位；同一專案重複引用的 raw handoff 片段依正規化 hash 去重，最早來源保留完整權重，後續引用降為 10%。回傳 `{ outcome: "search", timeZone?, confidence, hits, omitted?, termHits?, termHitsTruncated?, completeness? }`（`timeZone` 是 `from`／`to` 所用的時區，帶了日期才有，`work_recall` 也一樣；`completeness` 的意義同 `work_recall`；命中超過 20 筆時 `omitted` 有一筆 `section: "sessions"`，欄位同 `work_recall`）；confidence 規則與 `work_recall` 相同，`none` 時 `hits` 為空，`low` 的部分命中與同義詞線索須先核對原文；`high` 也只代表字面相符，引用前同樣要讀 Session。每筆是精簡 hit：`id`、標題、完成日期、選用的 `matchedIn`（無可命名的欄位時省略）、選用的 `matchedVia`、選用的 raw 段落標題、最多 110 字元的 `excerpt`、選用的 `truncated` 與 `verificationStatus`。當標題是最強命中且摘要也包含查詢詞時，`excerpt` 改取摘要片段，以保留回答脈絡。project-scoped 結果省略重複的專案識別欄位。它不再重複回傳整份 Session digest；以 `work_get_session` 讀取完整摘要、未結項及其他欄位。需要 Knowledge 或路徑比對時改用 `work_recall`。結果只來自 tracked projects；project-scoped search 會再次通過 policy gate。
讀完來源後，只有來源直接支持答案時才引用；否則明確回覆「資料不足」，不可依字面相似、confidence 或排名推論。

## 讀取稽核（被動）

每個唯讀 operation 會在伺服器端被動記錄一筆：operation 名稱、MCP 用戶端名稱、專案 id、`outcome`、執行耗時（整數毫秒，schema 32 起）、回應字元數 `responseChars`（schema 35 起；實際送出的 `content` 文字長度加上 `structuredContent` 的 JSON 長度，以 JavaScript 字串長度即 UTF-16 code unit 計，只存數字），以及回應實際帶回的 Session／Knowledge id 與數量（每種最多 50 個）。讀取失敗也會記錄，`outcome` 為 `error` 並只存固定錯誤代碼：`invalid_input`（參數驗證失敗，無耗時）、`database_busy`、`restart_required` 或 `internal_error`。`work_get_knowledge_page_context` 找不到頁面時 `outcome` 維持 `not_found`，同一欄位改存原因代碼（`page_id_as_slug`、`slug_looks_like_id`、`slug_near_match`、`page_not_requested`、`page_unknown`），統計會列入 `errorCodes` 但不算失敗數；不存 id、回應或錯誤訊息，回應與錯誤處理維持原樣。不記錄查詢文字、task、路徑、紀錄內容或錯誤訊息；跳過（skipped）的結果只記 operation 與 `skipped`。資料庫啟動失敗時不記錄。記錄失敗不影響讀取。系統狀態頁另依 operation 列出次數、p50／p95 耗時、回應字元數的 p50／p95／總和與失敗數（`GET /api/agent-reads/stats`）。資料保留 30 天且最多 5,000 筆，專案永久刪除時一併清除。Agent 不需要也不會被要求做任何事；使用者在系統狀態頁與 Session 面板查看。

## Tool annotations 與 prompts

四個 dispatcher 都帶有 MCP annotations，讓用戶端能按操作類型設定權限；每個原 operation 的精確 annotations 也保留在工具 contract resource：

- `work_read`：`readOnlyHint: true`、`openWorldHint: false`。
- `work_write_idempotent`：非唯讀、非破壞性、冪等、`openWorldHint: false`。
- `work_write_additive`：非唯讀、非破壞性、非冪等、`openWorldHint: false`。
- `work_write_overwrite`：非唯讀、破壞性、冪等、`openWorldHint: false`；涵蓋修正、連結、作廢與還原。

另外提供兩個 MCP prompts：`finalize-work`（把這次工作記錄下來）與 `synthesize-report`（可選 `period`，整理報告）。

Server instructions 只放路由規則；56 項 operation 的長說明與 schema 按需由固定 contract resource 提供，避免初始工具清單被重複描述撐大。

## `work_get_report`

建立可重複驗證的日、週、月、季或年報告。`period` 可用 `day`、`week`、`month`、`quarter`、`year`；`date` 是 server 所在系統時區的日曆日期，省略時使用 server 當下日期；`projectId` 可選，且指定專案必須是 `tracked`。季報與年報的 `trends` 以月份為單位，其他區間以日期為單位。

自訂期間（例如一個 sprint，或「上次 release 到現在」）改傳 `from`、`to`（`YYYY-MM-DD`，兩個要一起給，最長 366 天），此時會忽略 `period` 與 `date`，回傳的 `period` 為 `custom`，上一期是緊接在前、同樣天數的區間，超過 92 天的 `trends` 以月份為單位。AI 報告整理也支援自訂期間：建立提煉請求時傳入 `period: "custom"` 與相同的 `from`、`to`。

```json
{
  "period": "week",
  "date": "2026-09-16",
  "projectId": "optional-project-id"
}
```

下列完整欄位由 `view: "full"` 提供；預設 Agent 預覽（`view: "agent"`）以游標逐頁讀期間的來源 Session，省略 `completedWork` 與完整 Session（參見本頁「報告讀取」）。

回傳會包含：

- `periodSummary`：該期間的 deterministic 摘要
- `range`、`previousRange`：本期與上一期的日曆範圍（系統時區，名稱見 `timezone`）
- `comparison`：Sessions、Events、Changed Files 的 current/previous/delta/direction
- `completedWork`：主要完成事項（可由 Agent/UI 追到原始 Session）
- `totals.verification`（`not_supplied` 代表 Agent 尚未回報，不等同 `not_run`；`in_progress` 欄位固定為 0，因為開工記錄不計入完成）、`totals.passedWithGaps`（`passed` 之中列出 `verification.gaps` 的 Session 數，不改變五欄總和；這些 Session 另有一筆風險並附 Session id）、`risks`、`decisions`、`notes`、`trends`
- `spanning`：`startedEarlier`、`continuedLater`、`updatedInPeriod` 三張清單，各列最新 20 筆；超過時 `spanning.total` 以清單名稱給出整期總數，沒有出現在 `total` 的清單就是全部
- `inProgress`：`{ total, sessions }`，同一期間與專案範圍內 verification 為 `in_progress` 的開工記錄（不含已作廢），`sessions` 最多 20 筆；它們不計入 `totals`、`comparison`、`trends`、`timeSlots`、`sourceSessionIds` 與 Agent 自主決策。`periodSummary` 在 `total` 大於 0 時加上「另有 N 筆進行中的工作記錄，未計入完成。」
- `evidence`、`sessions`、`sourceSessionIds`：來源證據與完整 provenance。附加的 Evidence（`kind: "attached"`）帶 `evidenceId`，就是 Session 詳情 `evidence[].id`；同一個 Session 裡類型與顯示名稱相同的兩筆附件靠它區分。其他類型的證據只有 `sessionId`。事件證據（`kind: "event"`，只取 `verification`、`note`、`closing`）在沒有 `evidenceQuery` 時每筆 Session 只列第一筆；帶 `evidenceQuery` 時列出該 Session 所有本身符合的事件；只命中標題或專案名稱、沒有事件本身符合時，列第一筆。變更檔案證據（`kind: "changed-files"`）的關鍵字比對全部檔名，`reference` 列出符合的前三個；沒有符合的檔名時照舊列前三個。`view=full` 一次回全部；預設的 `view=agent` 放不下的證據計在 `projection.budgetOmitted.evidence`
- `totals.changedFiles` 不計入列出超過 20 個檔案的 Session（多半混入無關的未提交變更），略過的數量在 `totals.changedFilesOversizedSessions`；`comparison.changedFiles` 兩期都用同一規則。
- `completeness`：本期超過 200 個 Session 時為 `partial`（`unresumable.window` 為 `report.sessions`），完整時不出現；上一期只用來比較數量，不列明細。`totals`、`comparison`、`projects` 的數量與 `periodSummary` 仍涵蓋整個期間；`trends` 與日報的 `timeSlots`（六個四小時時段，各含 `startHour`、`sessions`、`events`；其他期間為空陣列）同樣以整個期間的每個 Session 計算，各桶加總等於 `totals`。變更檔案清單或驗證已經損壞、讀不出來的 Session 另計在 `totals.unreadableSessions`（`{ changedFiles?, verification? }`），變更檔案數與 `verification` 沒有算進它們。`risks` 也以整個期間計算，`sourceSessionCount` 是符合的 Session 總數。`decisions` 是 `{ total, items }`：`total` 是整個期間完成的工作裡全部的決策數，等於網頁「等你確認的」與「已經決定的」兩張清單的總數相加；`items` 列最新 20 筆，各附來源 Session、`origin` 與 `reviewStatus`。`notes` 同樣是 `{ total, items }`：`total` 是整個期間 Agent 寫的結語與備註筆數，`items` 列最新 8 筆；不是決策，也不含伺服器自己寫的註記。只有 `sessions`、`evidence` 與風險、各專案的 `sourceSessionIds` 限於最新 200 筆；明細顯示數量是 `sessions` 的長度，總數是 `totals.sessions`。

報告只聚合 tracked projects；指定 `unregistered`、`paused`、`ignored` 或不存在的 project 會回傳 `outcome: "skipped"`，不會讀取專案檔案。若 legacy caller 沒有提供 verification 或 changedFiles，finalize 回條的 `next` 會列出 `verification_missing`／`changed_files_unconfirmed`，要求 Agent 檢查後用 metadata tool 補回。

## `work_export_report`

以 Markdown（預設）或 JSON 匯出與 `work_get_report` 相同的 deterministic 報告；經 `work_read` 呼叫。參數同 `work_get_report`（`period`、`date`，或成對的 `from`／`to`，以及可選的 `projectId`、evidence 篩選），另加 `format`：`markdown` 或 `json`。匯出一律含全部 evidence，沒有分頁參數。回傳 `outcome: "report_export"`、`format`、`filename`（例如 `work-report-week-2026-09-14-to-2026-09-20-all-projects.md`）、`contentType`、完整文字 `content` 與 `report`。非 tracked 專案範圍回傳 `outcome: "skipped"`，不讀取任何專案檔案。`markdown` 的 `content` 是給人看的，來源只寫總筆數；要查來源，用 `report` 或 `json` 裡的編號。

匯出列出期間的每一個 Session 與它的證據（`work_get_report` 的 `view: "full"` 只列最新 200 筆）。`work_export_report` 的整份回覆沒有上界；日期範圍或專案範圍越小，回覆越小。

## 更新後的回條

`work_update_session_metadata`、`work_update_session_summary`、`work_update_session_title`、`work_update_session_work_summary` 的 MCP 回應與 finalize 一樣是回條：只有代碼、計數、位置與固定欄位，不回顯 Session 內容或送出的內容。每一種結果都有固定的大小上界（最大 2,550 字元，遠低於 24,000）；少掉的內容用 `work_get_session` 讀取。代碼由儲存層在寫出句子的地方一起給，REST 的回應也帶同樣的代碼（見 [REST API](rest-api.md)）。

- 共同欄位：`session`（`id`、`executionStatus`、`startedAt`、`completedAt`、`updatedAt`、`writeRevision`、`verificationStatus`、`changedFilesCount`，作廢中另有 `voidedAt`；`id` 超過 64 字元時改為 `idOmitted: "too_wide"`）、有遮蔽時的 `redactions`、標籤被當成文字保存時的 `privateTagWarnings`（`fields`、`unclosed`、`stray`，不是欄位名稱的項目計入 `fieldsOmitted`），開工記錄另有 `hint`。
- metadata：
  - `session.changedFilesDiffer: true`：已存的清單與送出的不同（例如 `merge` 合併後）。
  - `timestampWarnings`：`completed_before_started`（`completedAt` 沒有套用）、`started_after_completed`（`startedAt` 沒有套用）、`long_segment`（開始到完成超過 7 天，值仍會存入）。
  - `changedFileChangesFollowUp`：`code: "change_status_missing"` 與沒有變更狀態的檔案數 `missingCount`；是哪些檔案，看 `work_get_session` 的 `view: "handoff"`（`session.files`）。
  - `knowledgeWarnings`：代碼 → 位置（從 0 起算，同一個 id 取第一次出現）。`applied_not_found` 與 `in_both_lists`（兩個清單都有，只記為矛盾）指 `appliedKnowledgeIds`，`contradicted_not_found` 指 `contradictedKnowledgeIds`；`applied_replaced_contradiction`、`contradicted_replaced_application` 表示這次回報取代了同一筆 Session 先前相反的回報；`applied_already_corrected`、`contradicted_already_corrected` 表示這筆 Session 之前已改掉這個結果，不能改回，沒有寫入（請使用者確認，或由另一筆 Session 回報）；對不上的警告計入 `knowledgeWarningsOmitted`。
  - `rejected`：`git.commitSha` 無法確認，帶 `code`、`field` 與 `action`，沒有寫入任何內容。
- 摘要：`masked: true` 表示保存的文字與送出的不同（例如遮蔽後）。
- 工作摘要：`masked` 是「段落 → 位置」，例如 `{ "outcomes": [1] }` 表示送出的第 2 項不是照原文保存；`nextStepsWarnings` 是「類別 → 位置」；`decisionsUnsaid` 是還沒交代做了沒的使用者決定的位置，說的是這次更新之後的狀態，意思同 `work_finalize_session`；`originUnsaid` 與 `placesAllChanged` 是對這次送的決定的問題，格式也相同，這裡一定放得下；`omitted` 只算工作摘要讀不懂、沒有文字可列的決定。
- 標題：`previousTitle` 是被取代的標題；保存的標題與送出的不同時另有 `title`。兩者最多顯示 200 字元，截短時帶 `previousTitleTruncated`／`titleTruncated`。
- 沒有寫入的結果：`skipped`（`projectStatus`，可帶 `cause`）、`not_found`（附 `idRule`）、摘要與工作摘要的 idempotency conflict（`outcome` 以 `summary_update_idempotency_conflict` 結尾；`cause`：`content_differs` 是 key 已用於其他內容，`unconfirmed` 是舊版留下的 key 無法確認；兩者都改用新的 key）、`private_selection_rejected`（`reason` 與 `currentVersion`）。
- 重送帶 key 的同一個請求得到相同的回條，只有 `duplicate` 不同；`work_update_session_metadata` 沒有 key 也沒有 `duplicate`，重送會再寫一次，`redactions` 只在第一次出現。工作摘要的 `outstandingItems` 與 `nextStepsWarnings` 只在第一次寫入時出現。標題沒有 key，重送時 `previousTitle` 就是目前的標題。

`work_get_session` 的每一種 view 與 `select` 在工作摘要讀不懂時都帶 `session.unreadable: ["workSummary"]`，知識頁的 `page` 在段落讀不懂時帶 `unreadable: ["sections"]`，`work_get_context` 的 `pendingRequests.knowledgePages` 也這樣標示那一頁：缺少的內容是讀不懂，不是沒有。

`work_list_sessions`、`work_search`、`work_recall`、`work_get_file_history`、`work_get_graph` 與未結項的 `closedBySession` 也一樣：那一筆照列，其他欄位照給。同一格讀不懂只說一次：有驗證狀態的地方，`verificationStatus`（`closedBySession` 是 `verification`）直接是 `unreadable`，和沒有回報的 `not_supplied` 分開；其他讀不懂的欄位列在 `unreadable`，它的內容與筆數都不帶，所以沒有 `changedFilesCount` 不是 0 個檔案。`work_get_session` 的檔案清單、待辦清理的後續工作與整理審查來源的 `outcomes`、Knowledge 候選來源的 `sections` 也一樣；整筆紀錄的驗證讀不懂時不帶 `executionStatus`。數量另外說出少算了多少，例如檔案歷史的 `totals.unreadableSessions: { workSummary?, verification? }` 與 `work_list_sessions` 用 `q` 搜尋時第一頁的 `unreadableSessions: { searchedText }`：工作摘要或檔案清單讀不懂、要找的字可能在裡面的筆數，沒有時不帶。

寫入的回條也一樣：`session.unreadable` 是 `["changedFiles"]`、`["verification"]` 或兩者，這時不帶 `changedFilesCount` 或 `verificationStatus`。`work_finalize_session` 用的 `idempotencyKey` 已有一筆驗證讀不懂的紀錄時，無法確認它是不是還在進行的紀錄，所以不寫入，回 `idempotency_conflict` 與 `cause: "unconfirmed"`：先讀那筆 Session，再用更新工具送完整的驗證與缺少的內容。`work_submit_agent_review_verdicts` 重送時，當次的結果讀不懂就帶 `unreadable: ["results"]`，不帶 `results`。

存著的內容讀不懂時，只送其中一部分的更新不寫入，回傳 `outcome: "stored_value_unreadable"`、`field`（`workSummary`、`changedFiles`、`changedFilesProvenance`、`changedFileChanges`）與 `say`（要送哪些完整內容）。適用 `work_update_session_work_summary` 的 `mode: "patch"` 與 `changedFilesMode: "merge"`。送完整內容時照常寫入，讀不懂的原文留在這筆 Session 的歷史事件；沒有送的欄位不動。

## `work_update_session_metadata`

用於既有 Session 的資料回填，不會建立新的 Session，也不會改變 `idempotencyKey`。`verification` 是整個物件取代：要補或改 `gaps` 時，連同 `status` 與 `summary` 一起重送，否則原有的 `summary` 會被清掉。Agent 應在完成工作後檢查實際 worktree/diff，再傳入確認過的 `changedFiles`；`verification` 可同時補回。要改檔案清單時，沒有檔案變更必須明確傳 `[]`，不能讓系統猜測；只修正時間或 verification 時可省略 `changedFiles`，已存的檔案、provenance、變更事件與「已確認」旗標維持不變（不必重送清單，也不會被清空）。`changedFilesMode` 預設為 `"replace"`；若是同一 Session 的另一個已獨立驗證 stage／commit，使用 `"merge"` 將新路徑與 provenance 與既有資料 union、dedupe。merge 只合併 Agent 明確提供的本次清單，不會讀取 Git 或自動吸收其他工作。送入的 `changedFileChanges` 也遵循同樣的合併規則：`merge` 時會取代既有同一路徑的狀態（改名則取代其 `previousPath` 的既有項目），修正不會留下兩種狀態；`replace` 時若帶了 `changedFiles` 卻沒有 `changedFileChanges`，只保留仍在清單中的既有狀態。觸及 changed files 且仍有缺狀態的路徑時，回傳與 finalize 相同的 `changedFileChangesFollowUp`。

也可以用 `startedAt`、`completedAt` 修正時間（必須有依據，不可估計）：修正 `completedAt` 或 `startedAt` 時，Session 會新增一筆 `note` 事件，記錄原值與新值（原本沒有開始時間則記為補上）；值沒有變就不寫入也不新增事件。會讓開始時間晚於完成時間的值不會套用，並在回傳的 `timestampWarnings` 中說明，而不是默默忽略。若是在已 finalize 的同一個 Session 上繼續工作、現在已完成，改傳 `completedAtNow: true`（不要自行帶 `completedAt`；兩者互斥，同時傳入會被拒絕）：伺服器以目前時間作為 `completedAt`，驗證與 `completedAt` 相同（不得早於 `startedAt`，否則不套用並回報 `timestampWarnings`），`note` 事件的 `details` 會帶 `source: "server_clock"`，摘要為「完成時間由 X 更新為 Y（伺服器時間，工作延續）。」時間規則見[Session 時間](#session-時間startedatcompletedatupdatedat)。

保存後才回報 Knowledge（例如 finalize 回條的 `unreportedKnowledge`，或保存時漏帶）時，傳 `appliedKnowledgeIds`、`contradictedKnowledgeIds`，規則與 finalize 相同，套用時以 Session 更新後的完成時間為準。這筆 Session 已用同一種方式回報過的 id 不再寫入，Knowledge audit 與回饋紀錄都不變，所以重送沒有副作用。回報相反的結果會撤回先前那一筆（保留在歷史裡），改過之後不能改回。回應另帶 `knowledgeFeedback`（這次請求中這筆 Session 現在記錄的數量）與 `knowledgeWarnings`（找不到的 id 在清單中的位置）；沒帶這兩個欄位時回應不變。只回報這段工作真的用上的 Knowledge，不要為了清空提醒而回報。`work_apply_metadata_backfill` 不接受這兩個欄位。

```json
{
  "sessionId": "session-id-from-work_finalize_session",
  "changedFiles": ["src/feature.ts", "README.md"],
  "changedFilesMode": "replace",
  "changedFilesProvenance": [
    { "path": "src/feature.ts", "sources": ["agent", "worktree"], "references": ["git diff --stat"] }
  ],
  "changedFileChanges": [{ "path": "src/feature.ts", "status": "modified" }],
  "verification": {
    "status": "passed",
    "summary": "Agent confirmed the verification result."
  }
}
```

`changedFilesProvenance[].references` 會遮蔽已知格式的憑證，`path` 照原樣保存。

## `work_update_session_summary`

修正已 finalized Session 的主摘要時，使用原本的 `sessionId`，不會建立平行 Session。這是與 `work_update_session_metadata`、`work_attach_evidence` 分開的正式契約：

- `mode: "replace"` 取代完整主摘要；`mode: "append"` 在既有摘要後加入一個以空行分隔的後續段落。
- 必須使用這次摘要更新自己的 `idempotencyKey`。相同 key、相同 payload 重試會回傳 `duplicate: true`，append 不會重複追加；相同 key 搭配不同 Session、模式或內容會回傳 conflict。
- 只更新 `sessions.summary` 與摘要更新 audit row，保留 `changedFiles`、`changedFilesProvenance`、`changedFileChanges`、`verification`、`git`、`events`、raw handoff snapshot、evidence、Knowledge 與原 Session id。
- 仍先通過 tracked project policy；`unregistered`、`paused`、`ignored` 會安靜回傳 `outcome: "skipped"`，不讀取或寫入受保護的專案資料。已作廢的 Session 不接受 workSummary 更新，會回傳 `skipped` 與原因；要修正它，先在 Web UI 還原 Session。
- 如果 `work_finalize_session` 對已完成的 Session 收到同一個 `idempotencyKey` 但請求內容不同（不只 summary），會回傳 `outcome: "idempotency_conflict"`，並提示改用本工具，不會假裝 duplicate 已更新摘要。
- 「內容相同」比的是這個資料庫最後接受的請求，有三種情況會把看起來一樣的重送判成衝突，三種都不會寫入任何內容：`events[].details` 的鍵換了順序；同一個 key 先在這台開工、在另一台完成，再把資料匯回這台，之後又在這台送出完成請求（此時紀錄已經是完成的內容，不必改用新的 key 再記一次）；或已完成的紀錄沒有留下當時的請求（升級前完成或匯入而來），無法確認內容相同，MCP 回條的 `cause` 是 `unconfirmed`：紀錄還在，先用 `sessionId` 讀取，缺的用對應的更新工具補，同一件工作不要改用新的 key；這時不給 `suggestedTool`，因為存下的 summary 可能已經更正過。只給 `handoffPath` 而沒有 `handoffContent` 時，比的是路徑，不是檔案內容：檔案在第一次接受時讀一次並存下，之後改了檔案再送同一個請求仍是重複，存下的不變；要存另一份內容請送 `handoffContent`。
- `work_finalize_session` 的 `idempotencyKey` 只在同一個專案內代表「同一筆工作」，但資料庫目前要求它不能與其他專案重複。key 已被另一個專案使用時，回傳的 `outcome: "idempotency_conflict"` 不帶任何 Session ID、摘要或專案名稱，也沒有 `suggestedTool`，只說明這個 key 已被其他紀錄使用、沒有寫入任何內容；請改用新的 key（例如加上專案名稱）再結案。不會回傳 `duplicate: true`，也不會改寫另一個專案的開工記錄。報告整理與 metadata 回補請求的 key 同理：key 已屬於其他範圍的請求時回傳不帶內容的 `idempotency_conflict`。摘要與 workSummary 更新的 key 以所屬 Session 為範圍，key 已用於其他 Session 時本來就回傳衝突，且不帶對方的資訊。
- **一把鍵指的是哪一筆。** 兩台電腦可能各自用同一把鍵記了不同的工作，匯入後兩筆都保留：從檔案進來的那一筆在這台的鍵是 `record:<Session id>`，原本的鍵另外保存，匯出檔仍寫原本的鍵。`work_finalize_session` 收到一把鍵時依序判斷：
  1. 鍵是 `record:<Session id>`：只指那一筆，不會新建。這台沒有那一筆時回 `cause: "record_not_here"`（請使用者先匯入另一台的檔案），已永久刪除時回 `record_deleted`。
  2. 用過這把鍵的紀錄裡，有一筆就是這次呼叫寫的：回那一筆（`duplicate: true`），不問。
  3. 沒有任何紀錄用過：新建。
  4. 只有這台自己記的一筆用過：和以前一樣，補完開工記錄，或回報已存在、內容不同。
  5. 其他情形都不寫入，回 `cause: "which_record"` 與 `candidates`：每筆有 `idempotencyKey`、`title`、`summary`、`completedAt`、`inProgress`、`madeHere`、`checkout`（紀錄當時在哪種檢出：`main`、`linked`、`unknown`），`omitted` 是沒列出的筆數；只列這個專案的紀錄。用過這把鍵而已永久刪除的紀錄只有筆數，在 `deleted`。同一件工作就用那一筆的 `idempotencyKey` 重送，都不是就換一把新鍵。
  - 只有永久刪除的紀錄用過這把鍵時回 `record_deleted`：同一件工作不要再記，別的工作換一把新鍵。
  - `record:` 開頭的鍵不能自己取；除了 `work_finalize_session` 以外的寫入都會拒絕。

```json
{
  "sessionId": "session-id-from-existing-session",
  "idempotencyKey": "summary-update-2026-09-18-knowledge-save-label",
  "mode": "append",
  "summary": "補充 knowledgeChunkViewer 編輯態的確定按鈕已改為儲存，並同步 zh-TW、zh-CN、en-US 與 aria-label。"
}
```

## `work_update_session_title`

使用者要求或確認新的措辭時，修正已 finalized Session 的標題（`sessionId`、`title` 1–300 字），使用原本的 Session，不會建立平行 Session：

- 原標題記成 Session 上的一筆 `note` 事件，其他欄位都不變；搜尋索引與 `updatedAt` 隨之更新。
- 送出與目前相同的標題不會改動任何資料，回傳 `duplicate: true`；因此不需要 `idempotencyKey`。
- 已作廢的 Session 也會改，回條的 `notes` 附 `voided`。非 tracked 專案安靜略過；標題中的敏感值會先遮蔽，回應只回報各類數量。

```json
{ "sessionId": "session-id-from-existing-session", "title": "修正知識頁儲存按鈕文案並同步三種語系" }
```

## `work_update_session_work_summary`

修正已 finalized Session 的結構化五段工作摘要時，使用原本的 `sessionId`，不會建立平行 Session，也不需要重新 finalize：

- `mode: "replace"` 必須提供完整的 `outcomes`、`scope`、`decisions`、`verification`、`nextSteps` 五個陣列，取代整份 workSummary。
- `mode: "patch"` 可只提供一個或多個已確認的 section；未提供的 section 保留原值，明確傳入 `[]` 代表清空該 section。legacy Session 沒有 workSummary 時，patch 會從五個空陣列開始合併。
- 必須使用獨立的 workSummary 更新 `idempotencyKey`。相同 key、相同 Session／模式／內容重試會回傳 `duplicate: true`，不會重複追加或建立新 Session；不同內容會回傳 conflict。更新紀錄只保存請求的指紋、遮罩次數與 private 標籤警告，不保存請求內容，也不保存前後 workSummary；重試回傳 Session 目前的 workSummary，不含 `previousWorkSummary`。
- 只更新 `sessions.work_summary_json` 與 audit row，保留 Session id、原 idempotencyKey、summary、changedFiles、verification、Git metadata、events、raw handoff snapshot、evidence 與 Knowledge。
- 仍先通過 tracked project policy；`unregistered`、`paused`、`ignored` 會安靜回傳 `outcome: "skipped"`，不讀取或寫入受保護的專案資料。
- **未結項身分**：`nextSteps` 會與該 Session 既有的未結項比對。文字完全相同者保留；其餘仍為 pending 且未被整理請求保護的項目，會與新項目以字元 bigram 的 Dice 相似度（NFKC、小寫、去除空白與標點／符號後）配對，相似度至少 0.5 時視為改寫：保留同一個項目 id 與建立時間，只更新文字與順序，不新增狀態事件（舊版文字不另外保存）。舊文字點名了 Issue 或 PR（`#123`、`PR 123`、`owner/repo#123`、pull／issues 連結）時，只有新文字點名的編號全都在舊文字裡才配對：例如 #123 改成 #124，或多加一個 #124，都是舊項移除、另建新項目；舊文字沒有點名、或新文字少點名時照常配對。版本號、日期與提交編號不算。一對一貪婪配對，相似度高者優先，其次位置較近。已完成或不再需要的項目不會被模糊配對復活；沒有配對的舊項目照常標為「不再需要」、新文字建立新項目。離開清單的項目紀錄會保留：之後寫回完全相同的文字時是同一個項目 id，若它是因離開清單才變成「不再需要」，會重新變回 pending；人或 Agent 明確標記的狀態不變。清單有多筆相同文字時依序配對。
- 請求帶了 `nextSteps` 時，回條可帶 `nextStepsWarnings`，判斷方式同 `work_finalize_session` 的 `nextStepsFlags`（只提示、不改動項目），內容是「類別 → 位置」；請求沒有 `nextSteps`，或是重試重播時不會出現。
- 這次更新若改寫、新增或關閉了未結項，回條會多一個 `outstandingItems: { created, retained, reworded, notNeeded, held? }`；沒有變動或重試重播時省略。`notNeeded` 是從清單拿掉、因此記成「不再需要」的筆數，不是做完：已經做完的，先用 `work_resolve_outstanding_items` 結案，再從清單拿掉，狀態會維持 `completed`。先拿掉的不能直接結案（會回 `already_not_needed`），要先把同樣的文字寫回 `nextSteps`。`held` 只在大於 0 時出現：從清單拿掉、但仍待處理的筆數（使用者加的、重新開啟的，或正在整理待審，`notes` 說是哪一種）。

```json
{
  "sessionId": "session-id-from-existing-session",
  "idempotencyKey": "work-summary-update-2026-09-18-knowledge-save-label",
  "mode": "patch",
  "workSummary": {
    "nextSteps": ["已完成後續修正，無待辦。"]
  }
}
```

## Session 時間：`startedAt`、`completedAt`、`updatedAt`

Agent 不知道現在幾點，所以時間欄位一律不可以估計，系統也會主動檢查：

- **格式**：接受含時區的 ISO 時間（例如 `2026-09-27T09:52:48+08:00`；秒與小數可省略，時差最多 `±23:59`），存入時統一轉成 UTC 的 `YYYY-MM-DDTHH:mm:ss.sssZ`：毫秒以下的位數直接捨去（不四捨五入），0000 年之前或 9999 年之後的時刻存成範圍的端點。寫入、匯入與資料庫升級用同一個函式（core 的 `parseInstant`），所以同一段文字不論怎麼進來都存成同一個值。把台北時間直接加上 `Z` 會差 8 小時，請一律帶上時區。
- **拒絕未來時間**：`startedAt`、`completedAt` 與 `events[].occurredAt` 晚於伺服器時間超過 5 分鐘時，finalize 會失敗，錯誤訊息寫出差了多少小時與伺服器時間。
- **伺服器狀態與時鐘**：`work_get_project_status` 與 `work_get_context` 回傳 `server`。若 `server.restartRequired` 為 `true`，請停止 MCP 操作並要求使用者重新連線；`monitoringAvailable: false` 時狀態未知且需要重連。`updateAvailable: true` 只代表實作更新，讀寫照常進行，收尾提醒一次即可。`clock`（`serverTime`、`timeZone`、`utcOffset`）供 Agent 取得現在時間。
- `startedAt`：這一段工作實際開始的時間，也就是上一次保存之後的第一則使用者訊息。保存提醒 hook 觸發時會把這個時間寫在提醒裡：Claude Code 版從對話紀錄讀出，Codex 版在 `UserPromptSubmit` 時記錄（需要設定該 hook）。上下文壓縮時，選用的壓縮 hook 會請摘要保留這個時間，並在壓縮後把它放回上下文（見[連接 Agent](agent-setup.md#保存提醒-hook選用)）。只有成功的保存才會開始新的一段。沒有回報時，取「觀察到的事實」中最早的一個：`events` 中早於完成時間的最早 `occurredAt`，MCP 伺服器自己觀察到的時間，或（完成沒有 `startedAt` 的開工記錄時）開工記錄自己的時間（建立時間與已存完成時間中較早者，`note` 事件的 `tool` 為 `start_record`；重新保存仍是 `in_progress` 的開工記錄也一樣）。下面的伺服器觀察值細節同樣限制開工記錄時間——此 MCP 連線在上一次成功保存之後（或啟動之後）第一次收到帶 `projectRoot` 的開頭讀取的時間，只存在記憶體、依專案分開記錄、最多保留 64 個專案。開頭讀取只有 `work_get_context`、`work_recall`、`work_search`、`work_get_file_history`、`work_get_project_status`；寫入（例如收尾時的 `work_record_knowledge`、`work_update_knowledge`、`work_request_metadata_backfill`）以及知識搜尋、知識頁 context、清單與報告讀取都不會開始新的一段，因為它們常是上一件工作的收尾。收尾寫入之後隔了一段休息才開始下一件工作時，起點因此是之後第一次開頭讀取，而不是那次寫入。沒有開頭讀取就直接送出開工記錄（Agent 一開始就寫入）時，開工記錄沒有伺服器觀察的 `startedAt`，`segmentBase` 則取寫入當下看到的 HEAD，完成時沿用開工記錄自己的時間（`note` 事件的 `tool` 為 `start_record`），不猜測。已知限制：保存之後、休息之前做的開頭讀取，仍會讓這一段提早開始；在正確的起點之後才合併的 commit，仍可能讓檔案狀態標錯。新的開工記錄（第一次寫入該 `idempotencyKey`）會領走這一段：寫入成功後這個專案的觀察起點清空，下一件工作的開工記錄從之後第一次呼叫起算，不會沿用上一件還沒完成的工作的開始時間；中間沒有任何呼叫時就不帶伺服器觀察值，不猜測。伺服器觀察值只在請求沒有 `startedAt` 與 `completedAt`（補登較早工作不使用）、不晚於完成時間、且距完成不超過 7 天時採用；採用時 Session 會新增一筆 `note` 事件（`details: { field: "startedAt", source: "server_observed", tool }`），回條以 `startedAtSource` 標示來源，絕不當成 Agent 回報。失敗、略過或 idempotency conflict 的保存不會結束這一段。已知限制：Claude Desktop 等用戶端可能讓多個對話共用同一個 MCP 行程，觀察到的仍是真實的呼叫時間，但可能早於目前這段對話的開始；有 hook 或對話紀錄證據時應回報較準確的 `startedAt`。兩者都沒有就留空，UI 顯示「未回報」，不會推測；此時回條的 `next` 會列出 `started_at_missing`，請 Agent 在有依據（hook 訊息、對話時間戳、handoff）時用 `work_update_session_metadata` 補上。晚於 `completedAt` 的值不會套用，並在 `timestampWarnings` 中說明。用同一個 `idempotencyKey` 完成開工記錄時，補登的 `completedAt` 早於開工記錄已存的開始時間也一樣：那個開始時間不沿用，並在 `timestampWarnings` 中說明。
- `completedAt`：完成時間。**剛完成的工作請省略**，伺服器會記錄 finalize 的時間；只有補登較早的工作、而且有依據（例如 commit 時間）時才填。報告與日期篩選以它為準。
- **警告**（`timestampWarnings`，值仍會存入，每則都附一句：用 `work_update_session_metadata` 修正，不要作廢重建）：手填的 `completedAt` 比伺服器時間早超過 24 小時；只給 `startedAt`（`completedAt` 取伺服器時間）而它晚於 `completedAt`；開始到完成超過 7 天（通常是誤用了整段對話的開頭）。
- **修正**：用 `work_update_session_metadata` 的 `startedAt`、`completedAt` 修正（不必帶 `changedFiles`），不必作廢再重建；若是同一 Session 延續工作後完成，傳 `completedAtNow: true` 讓伺服器記錄目前時間（與 `completedAt` 互斥，Agent 不必也不應估計時間）。修正 `completedAt` 或 `startedAt` 時，Session 會新增一筆 `note` 事件記錄原值與新值；會讓開始時間晚於完成時間的修正不會套用，並在 `timestampWarnings` 中說明。
- `updatedAt`：完成後最後一次修改的時間。摘要、workSummary、verification、metadata、作廢／還原、附加或標示 Evidence、建立或移除關聯都會更新它；finalize 當下等於 `createdAt`。既有資料在 migration 6 以修改紀錄回填。

## `work_link_sessions`

連結兩筆 tracked Session（`sessionId`、`relatedSessionId`、`relation`、`linked`）。`relation: "continues"` 表示 `sessionId` 接續 `relatedSessionId` 的工作（例如實作接續規劃）；`related` 是一般關聯。同一對 Session 只有一個關聯，帶了 `relation` 就取代舊的；不帶 `relation` 時保留這一對原有的關聯（關係、方向與來源都不變，從哪一邊呼叫都一樣），沒有關聯時才建立 `related`（已移除的關聯算沒有）；`linked: false` 移除。finalize 時也可以直接帶 `parentSessionId`（這筆接續的 Session）與 `relatedSessionIds`；無法建立的關聯（不存在、非 tracked、自己連自己）會列在回條的 `unresolved`（`list: "link"`），不影響 Session 保存。使用者已用 `linked: false` 移除的關聯，finalize 再帶同一個 Session 也不會恢復，代碼是 `removed_by_person`；只有再呼叫 `work_link_sessions` 才會重新連結。finalize 會填還沒有關聯的一對；這一對已有 finalize 自動建立的 `related`、這次用 `parentSessionId` 指定接續時，會升為 `continues`（關聯的 id 與建立時間不變）。其餘已有另一種關聯的一對都不改，代碼是 `linked_otherwise`：人用網頁或 `work_link_sessions` 設過、改過的關係，以及已是 `continues` 的自動關聯。使用者設過的關係，沒有使用者要求就不要改；程式分不出這次呼叫是不是使用者要求的，呼叫 `work_link_sessions` 一律當成使用者的決定。

關聯會出現在 `work_get_session` 的 `links`（內嵌分頁 `{ items, completeness?, total }`，`total` 是全部頁面合計的筆數，只在第一頁，依這台電腦收到關聯的順序排序（1.8 之前的關聯依記錄的建立時間），每頁最多判斷 50 筆，指向未追蹤專案的關聯不列出，所以一頁可能少於 50 筆或是空的；空的頁帶 cursor 代表「繼續讀」，不是結束；整段讀取期間一直有效的關聯只會出現一次；從該 Session 看是 `continues`／`continued_by`／`related`，已作廢的會標 `voided`。`completeness` 帶 cursor 時，以 `work_get_session({ sessionId, linksCursor })` 取下一頁，回傳 `{ outcome: "session_links_page", sessionId, items, completeness? }`；`linksCursor` 不能和 `view`、`select`、`knownRevision`、`includeRawSnapshots` 一起傳，換了 Session 的 cursor 回 `invalid_cursor`）與圖譜的 `session_link` 連線（分頁取回時，只要一端在該頁就會送出這條連線，另一端的 Session 節點可能在其他頁；合併各頁後即可畫出）。只在使用者或記錄本身能確認關係時才連結。

回條不列出關聯，也不帶 Session：只有 `relation`（這一對現在存成的關聯，從 `sessionId` 看是 `continues`、`continued_by`（對方接續這一筆）或 `related`；移除後不帶）、`links`（目前的關聯總數，與讀完 `work_get_session` 的 `links` 每一頁的筆數相同）與 `duplicate`（這次沒有改變任何內容）。關聯內容用 `work_get_session` 的 `links` 讀取。沒有建立時回 `invalid_link` 與 `code`：`same_session`（兩個 id 相同）、`related_not_found`（找不到 `relatedSessionId`，附 `idRule`）、`related_not_tracked`（該 Session 的專案不在記錄中）。`sessionId` 找不到時回 `not_found` 與 `idRule`，不回顯送出的 id。

```json
{ "sessionId": "implementation-session-id", "relatedSessionId": "planning-session-id", "relation": "continues" }
```

## `work_resolve_outstanding_items`

finalize 之後，讓 Agent 把「這次工作直接驗證過」的未結項結案。參數：`sessionId`（這次已 finalized 的 Session，作為證據與 actor）、`resolvedOutstandingItemIds`（標為完成）、`supersededOutstandingItemIds`（被這次 `nextSteps` 取代、標為不再需要；這次 Session 保存的 `nextSteps` 必須非空），兩者至少一個非空，各最多 200 個不重複 id。沒有 `idempotencyKey`：重送同樣的 id 會把這個 Session 結過、而且現在仍是那個狀態的項目計入 `alreadyApplied`；之後由人重新開啟的回 `reopened`，不再結一次，全部都已套用時回 `duplicate: true`，不當成警告。Dispatcher 為 `work_write_overwrite`（與 `work_link_sessions` 相同：改變既有資料的狀態、天然冪等、沒有 key）。

整個操作在單一 IMMEDIATE transaction 內重新檢查：actor Session 存在、未作廢、已 finalized，且專案為 tracked（否則 `skipped` 或 `not_found`）。單一項目只有在 pending、同專案、來源 Session 未作廢、未被進行中的整理請求保護，而且來源是 actor Session 自己（只限 `resolvedOutstandingItemIds`），或來源 Session 早於 actor（比 `completedAt`，同一毫秒完成的看這台電腦記錄的先後；證據必須是更晚的工作）時才會轉換；同一個 id 同時出現在兩個清單視為模糊，兩邊都不變。事件寫入 `source: "agent"` 與 `actor_session_id`。不符的 id 維持原狀，列在 `unchanged`。只接受完整 id（UUID），不解析短前綴：`sessionId` 找不到時回 `not_found`；項目 id 找不到時列在它那份清單的 `not_found` 下。兩者都附 `idRule`，說明需要完整 id。它不會重新開啟項目，也不會繞過整理審核；排序與文字相似不是證據，不確定的項目保持 pending。

```json
{ "sessionId": "this-session-id", "resolvedOutstandingItemIds": ["item-id"], "supersededOutstandingItemIds": [] }
```

回應是回條，最長 2,719 字元，不重複請求裡的 id：`{ "outcome": "outstanding_items_resolved", "duplicate", "resolved", "superseded", "alreadyApplied", "unchanged"?, "cleanupRequestIds"?, "cleanupRequestIdsOmitted"?, "idRule"? }`。前三個數字是筆數；`unchanged` 以請求的清單名稱分組，把代碼對到 id 在那份清單裡的位置（0 起算），例如 `{ "resolvedOutstandingItemIds": { "already_completed": [1, 4] } }`，每個沒有變動的 id 恰好出現一次。代碼是 `not_found`、`other_project`、`already_completed`、`already_not_needed`、`reopened`（本 Session 結過，之後由人重新開啟）、`source_voided`、`held_by_cleanup`（保護它的請求在 `cleanupRequestIds`）、`not_earlier`、`no_next_steps`、`next_steps_unreadable`（本 Session 存下的工作摘要讀不懂，看不出有沒有 nextSteps）、`both_lists`，其他情況為 `other`。項目內容用 `work_list_outstanding_items` 讀取。另有 `not_found` 與 `skipped`；Session 本身不能結案時，`skipped` 帶 `code`：`session_voided` 或 `session_not_finalized`。新增 operation 後，現有 Agent 需重新連線。

## `work_void_session` / `work_void_evidence`

作廢誤記錄或測試用的 Session（`sessionId`、`voided`、`reason`），或把錯誤的 Evidence 標示為錯誤（`evidenceId`、`voided`、`reason`）。`voided` 預設 `true`，作廢時必須提供 `reason`；傳 `voided: false` 則還原。兩者都是可還原的 soft-delete，每次變更都寫入作廢紀錄（Session 詳情的 `voidHistory`）。只在使用者要求或確認時作廢，不能用來隱藏真實但不想要的工作。

- 作廢的 Session 不會出現在 Session 列表（`work_list_sessions` 可用 `voided: "include"`／`"only"` 找回）、Dashboard、報告、圖譜、metadata 缺口、`work_get_context` 與 `work_recall`／`work_search`；`work_get_session` 仍可讀取，並帶 `session.voided`（時間與原因）。它自己待處理的未結項也會離開清單，還原後回來；由它結案的其他工作的項目維持結案，要由使用者在網頁重新開啟。
- 標示錯誤的 Evidence 保留在 Session 詳情並附原因，但不再出現在報告與圖譜。要更正同一個 reference，用 `work_attach_evidence` 帶 `correctsVoidedAt`。
- `work_void_evidence` 的回條只有 `evidence`（`id`、`capturedAt`，標示錯誤時另有 `voidedAt`）、`duplicate` 與遮蔽數量；參考、摘要與原因用 `work_get_session` 讀。`id` 太寬與不合格式的時間，標記方式同下一項。
- `work_void_session` 的回條不回顯紀錄與原因：`session` 是固定欄位（`id`、時間、`writeRevision`、`verificationStatus`、`changedFilesCount`，作廢中另有 `voidedAt`），有遮蔽時附 `redactions` 的各類數量；作廢時附 `outstandingItems`：`pending` 是它自己待處理的筆數，`closed` 是由它結案、或整理審查以它為證據結案，現在仍結案的其他工作項目筆數（之後被重新開啟或由別人結案的不算），`closed` 不是 0 時 `notes` 有 `closed_items_stay`；專案慣例因此被取消或沒有回來時也附 `notes`（見 `work_finalize_session` 一節）；`duplicate: true` 表示早已是這個狀態、沒有寫入。原因與作廢紀錄用 `work_get_session` 讀 `session.voided` 與 `voidHistory`。`id` 超過 64 字元時改為 `idOmitted: "too_wide"`；存下的時間若不是標準格式顯示為 `other`。
- MCP 沒有永久刪除 Session 的工具。已作廢的 Session 只能由使用者在 Web 的「歷程」永久刪除（`DELETE /api/sessions/:id`，會先備份）；Agent 不應建議或代為操作。

```json
{ "sessionId": "session-id", "reason": "測試 MCP 設定時誤記錄" }
```

## `work_attach_diagram`

為記錄中專案的 Session 附上一張原生架構圖（`sessionId`、`idempotencyKey`、`title` 最多 200 字、明確的 `kind: "architecture"` 和 `formatVersion: 1`、`source` 為上限 100,000 字元的已驗證 JSON，另見下方版本化格式），例如這次改動的流程或資料路徑；只畫這次工作實際做了什麼。finalize 也可以帶 `diagrams`（最多 5 張）。同一個 `idempotencyKey` 與相同內容重送回 `duplicate: true`；那張圖表已作廢時回 `outcome: "diagram_voided"`（回條的 `diagram` 帶 `voidedAt`），什麼都不寫入：要恢復請在 Web UI 取消作廢，新的圖請用新的 key。Session 已作廢時回 `skipped`（`cause: "session_voided"`），什麼都不寫入，要先在 Web UI 還原。


**Agent 何時主動附圖**（不需使用者要求，寫在 finalize 的記錄規則與 work-intelligence skill）：這次工作改了跨模組的流程或資料流（例如 API → store → 資料庫）、狀態機、架構或元件關係、多步驟的處理流程時，附一到兩張；單檔修正、文案、樣式、設定調整、依賴升級與純測試不附。只畫這次實際做的內容（約 3–12 個節點），以原生 architecture JSON 表示（`kind: "architecture"`、`formatVersion: 1`；不收 Mermaid），不放敏感資料。標題與原始碼會先遮蔽敏感資料。同一個 `idempotencyKey` 重試回傳 `duplicate: true`；用已用過的 key 送不同內容會回傳 `idempotency_conflict`。回條只有 `diagram`（`id`、`createdAt`，已作廢時另有 `voidedAt`）、`duplicate` 與遮蔽數量；標題與原始碼用 `work_get_session` 讀。圖表沒有刪除工具，只能在 Web 的 Session 面板作廢（需填原因，可還原）。

Web 在「歷程」的 Session 渲染原生架構圖。歷史 Mermaid 與未知格式直接顯示安全文字原始碼，保留展開閱讀、URL 選取、複製及 `.mmd`／`.txt` 下載；剪貼簿失敗仍可選取原始碼。Web 不再載入 Mermaid、KaTeX 或其繪圖套件，CSP 維持原限制。

## `work_attach_evidence`

將 Agent 已確認的測試結果、命令輸出、文件或 review 參考掛到既有 Session。這個工具只保存呼叫端提供的 `kind`、`reference` 與可選 `summary`，不會自行讀取或推測參考內容；Session 所屬專案仍必須是 `tracked`。相同 Session、kind 與 reference 重試時會回傳 `duplicate: true`，不會建立重複證據；`summary` 不同（包含一次有帶、一次沒帶）時回 `outcome: "idempotency_conflict"`，什麼都不寫入，若是新的觀察請用不同的 `reference`。比較的是去掉前後空白、遮蔽後的文字。已標示錯誤的證據回 `outcome: "evidence_voided"`，什麼都不寫入：要更正就用同一個呼叫帶正確的 `summary` 與 `correctsVoidedAt`（回條的 `voidedAt`），原摘要與作廢原因留在 Session 的事件。只有 `correctsVoidedAt` 等於現在的 `voidedAt`、而且有送非空白的 `summary`、遮蔽後與原本不同時才更正；否則回 `evidence_voided`。同一個更正重送回 `duplicate: true`。帶了 `correctsVoidedAt`、但這台電腦沒有這筆證據（另一台的資料還沒匯入）時回 `outcome: "idempotency_conflict"`，什麼都不寫入：先匯入另一台的資料再更正，若是新的觀察就拿掉 `correctsVoidedAt`。要恢復原內容用 `work_void_evidence`，新的觀察請用不同的 `reference`。回條只有 `evidence`（`id`、`capturedAt`，已標示錯誤時另有 `voidedAt`）、`duplicate` 與遮蔽數量；內容用 `work_get_session` 讀。Session 已作廢時回 `skipped`（`cause: "session_voided"`），什麼都不寫入，要先在 Web UI 還原。


```json
{
  "sessionId": "session-id-from-work_finalize_session",
  "kind": "test",
  "reference": "pnpm test --filter storage",
  "summary": "Storage and policy tests passed."
}
```

證據會在「歷程」那筆 Session 的「證據」顯示，也會加入報告的來源證據區塊；它不會取代 raw handoff、events 或 verification 原始資料。

## `work_record_knowledge` / `work_search_knowledge`

Knowledge 必須由 Agent 明確提交，不會因為 finalize、handoff 或 source 內容看起來像知識就自動抽取。`kind` 可用 `decision`、`pattern`、`gotcha`、`procedure` 或 `skill`；建議每筆 Knowledge 都提供唯一的 `idempotencyKey`，並在有對應工作時填入 `sessionId`，讓使用者可以回到來源 Session。`sessionId` 指向已作廢的 Session 時回 `skipped` 與 `cause: "session_voided"`，什麼都不寫入，和採納 Knowledge 候選是同一條規則：作廢有誤時請使用者先還原；內容仍成立但與那筆工作無關時，不帶 `sessionId` 再記錄。作廢前已經記錄的，用同一個 `idempotencyKey` 重送仍回原本那一筆。

```json
{
  "projectRoot": "C:\\work\\assistant",
  "idempotencyKey": "assistant-knowledge-2026-09-17-001",
  "kind": "decision",
  "title": "Registry stays outside repositories",
  "body": "Keep project tracking in the central SQLite registry so side-project repositories receive no Work Intelligence config.",
  "sessionId": "session-id-from-work_finalize_session",
  "tags": ["architecture", "privacy"],
  "references": ["README.md#project-recording-policy"]
}
```

同一專案以相同 `idempotencyKey` 重送相同內容會回傳原本的 Knowledge，`duplicate: true`；內容不同時回 `outcome: "idempotency_conflict"`，什麼都不寫入，要另外記錄請換一個 `idempotencyKey`；當初的建立紀錄讀不懂、無法比較時同樣不寫入，另帶 `cause: "unconfirmed"`，先看目前記了什麼再決定。比較的內容是 `sessionId`、`kind`、`title`、`body`、`tags`、`references`、`appliesTo`、`supersedesId`（指不到本專案 Knowledge 的 `supersedesId` 視為沒送），比的是當初建立時的記錄，所以之後編輯過仍算同一個請求；沒有建立紀錄的舊資料不比較。`work_search_knowledge` 預設只搜尋 `active` Knowledge，並支援 `projectRoot`、`projectId`、`q`、`kind` 與 `status` 篩選。限定專案時回傳 `{ outcome, project: { id, name, rootPath }, items, completeness? }`：不再附重複的 `projects`，每筆 Knowledge 也不再重複 `projectId`／`projectName`；不限定時頂層的 `projectCount` 是這次搜尋涵蓋的 tracked 專案數，每筆仍帶 `projectId`／`projectName`（1.8.0 起；之前頂層放所有 tracked 專案的完整記錄 `projects`，專案多時會擠掉 Knowledge 內文）。REST `GET /api/knowledge` 的回應不變。所有結果只來自 tracked projects；unregistered、paused、ignored 專案會安靜回傳 `outcome: "skipped"`。

分頁只用游標，依更新時間新到舊（同一時間再依記錄的建立順序）：`completeness.state` 是 `partial` 時，把 `nextCursor` 原樣當作 `cursor` 再讀，讀完的一頁不帶 `completeness`。每一頁裝到回應的上限為止（約 24,000 個 JavaScript 字元；完整檢視連同每筆的可信度訊號一起計算），此時 `completeness.reason` 是 `response_budget`；`limit` 可以把一頁限制得更少（`page_limit`），上限由一筆最短項目能放幾筆算出（255）。`total`（符合篩選的精確筆數）只在第一頁回傳，只計 `items`、不計 `relaxedMatches`；以 `possiblyStale` 篩選而還無法確定哪些 Knowledge 過期時不回 `total`。不再回傳 `pageInfo`。`cursor` 綁定 `q`、`status`、`kind`、範圍與資料庫，換了任何一個的 cursor 回傳 `invalid_cursor`（只差空白的同一組詞視為同一個查詢）。帶 `q` 時，一頁讀到裝滿（加上判斷下一頁是否存在的一筆）就停，不先收集全部符合記錄的 id，所以一頁的讀取量不隨符合筆數成長。不再接受 `page`、`pageSize`，帶了會被拒絕，錯誤訊息指出改用 `cursor`／`limit`。這是顯示順序：讀取途中被編輯的 Knowledge 會換位置，可能重複或漏掉。

清單很大時（整理、去重）可傳 `view: "compact"`：篩選、排序、分頁與 `match`／`relaxedMatches` 等欄位都不變，但 `items` 每筆只有 `id`、`kind`、`status`、`title`、`updatedAt`、`appliesToCount`（`appliesTo` 非空時）、`needsReview`、`sourceState` 與 `forked`（不限定專案時另有 `projectId`／`projectName`），不含內文、tags、references、`appliesTo` 與可信度訊號（`possiblyStale`、確認／反駁次數）；回應另帶 `view: "compact"` 與 `readFull`，指向 `work_get_knowledge_history`（`view: "current"`）讀取單筆完整內容。SQL 只讀這幾個欄位，不載入內文。以 50 筆、每筆約 1,400 字內文的虛構資料量測，50 筆的精簡回應約 10,700 字元，一頁就讀完；完整檢視一頁約 23,700 字元，只裝得下 13 筆（1.8.0 起；先前一頁 50 筆的完整回應約 87,000 字元）。不傳 `view`（或傳 `"full"`）時回應與先前完全相同；REST 不支援這個參數。

`work_search_knowledge` 是嚴格清單搜尋：每個以空白分隔的詞（或 `"引號片語"`）都必須出現在標題、內文、tags、references 或 `appliesTo` 路徑其中之一，不分大小寫與全形半形（任何文字），結果依更新時間由新到舊。1.6.16 起 `appliesTo` 也納入比對，所以直接查檔案路徑可以找到針對該檔案記錄的 Knowledge；Web 知識清單使用同一個搜尋，原本就有結果的查詢不受影響。最多採用前 8 個詞，每個詞最多比對前 200 個字元；超過時照樣搜尋（被截短的詞以前 200 個字元比對，原本符合的記錄仍然符合）並在 `warnings` 說明。每筆 Knowledge 被搜尋的文字超過 256 KiB（高於寫入上限允許的最大值）時不讀取、視為不符合，`warnings` 說明略過的筆數，`completeness.unresumable` 列視窗 `knowledge.searchRowBytes`（第一頁與續頁各算哪些，和 [`work_list_sessions`](#work_list_sessions--work_get_session) 相同）；略過的 active Knowledge 可用同一組詞改查 `work_recall`；嚴格零命中時的其他狀態計數若因此略過記錄，`warnings` 說明計數可能偏低。沒有總量上限，成本隨筆數線性成長。一般查詢不會出現 `warnings`。

單筆 Knowledge 本身就放不進一則回應時，依 `tags`、`appliesTo`、`references` 的順序保留放得下的最長前段，被裁的清單以 `tagsCount`、`appliesToCount`、`referencesCount` 給出原本的筆數；仍放不下才由最長的文字開始縮短，並帶 `textTruncated: true`。完整內容用 `work_get_knowledge_history`（`view: "current"`）讀。放得下的記錄一字不改，也不帶這些欄位。

帶 `q` 時回應多一個 `match`，說明這次怎麼回答：

| `match` | 意義 |
| --- | --- |
| `strict` | `items` 每筆都包含全部的詞，與 Web 清單結果相同 |
| `relaxed` | 沒有任何一筆包含全部的詞；`items` 為空，改附最多 3 筆 `relaxedMatches` |
| `none` | 嚴格與寬鬆比對都沒有結果 |

`relaxedMatches` 是同一個範圍（專案、`kind`、`status`）內依相關度排序的部分符合：使用與 `work_recall` 相同的斷詞（中文雙字組、識別字拆分）與排序，以 OR 比對，並把像路徑的詞拿去比對 `appliesTo`（glob、完全相同、路徑尾段或目錄）與 references 路徑。每筆是摘要而非完整記錄：`id`、`kind`、`status`、`title`、最多 3 個 `appliesTo`（其餘以 `appliesToOmittedCount` 計數）、`matchedTerms`（記錄中出現的查詢詞元，最多 8 個）、`matchedPaths`（命中的 `appliesTo`／reference 路徑，最多 3 個）、以命中詞為中心最多 400 字的內文 `excerpt`（內文被截斷時帶 `excerptTruncated: true`），以及 `possiblyStale`／`needsReview`／`sourceState` 旗標（`possiblyStale` 另可帶 `staleReason`、`broadChangesSince`）；不限定專案時另帶 `projectId`／`projectName`。路徑詞比對 `appliesTo` 時不限筆數；比對預算用完時，寬鬆備援的回應帶 `completeness`（`partial`，`unresumable.window` 為 `knowledge.appliesTo.match`），路徑索引還沒追平或略過了 Knowledge 時，`completeness` 是 `pending`（`projection: "session_paths"`）。要讀完整內容時以 `work_get_knowledge_history`（`projectRoot`、`knowledgeId`、`view: "current"`）讀取，回應的 `knowledge` 就是完整記錄。只靠固定同義詞命中的記錄不會列入，因為每筆都必須能說出共有哪些詞。部分符合不是答案，Agent 必須讀過完整記錄再引用。

`match` 為 `relaxed` 或 `none` 時，若其他狀態有符合的記錄，會附 `otherStatusMatches`（例如 `{ "archived": 2 }`），只有數量、不含內容；數字是改傳該 `status` 時會得到的筆數（有嚴格結果時算嚴格筆數，否則算寬鬆筆數）。另附 `otherStatusFullMatches`（例如 `{ "archived": 1 }`）：該狀態中「包含全部詞」的筆數，改傳該 `status` 會得到 `match: "strict"` 的答案；沒出現在這裡但出現在 `otherStatusMatches` 的狀態只有部分符合，改傳後只會得到 `relaxedMatches` 線索，`hint` 會分別說明。查詢超過 8 個詞（或單詞過長）時，嚴格搜尋只用前 8 個詞，此時回應帶 `effectiveQuery`（所有計數與改傳 `status` 重查實際使用的查詢，可原樣重送）並在 `hint` 說明；寬鬆搜尋另有詞元（32 個）與路徑詞（5 個）上限，超過時帶 `queryTruncated: true`，表示 `matchedTerms` 只涵蓋部分查詢。這些欄位只出現在零嚴格結果的備援回應，且只有計數與字串，不增加一般（有嚴格結果）回應的大小。`hint` 用一句話說明結果性質與要改傳哪個 `status`；每個詞都為 0 時，hint 會說明範圍內沒有 Knowledge 含這些詞。`termHits` 列出每個詞在範圍內的命中筆數（0 表示換詞），與 `termHitsTruncated`（超過 32 個詞元）同樣只出現在零嚴格結果的備援回應。所有計數都在已通過 policy gate 的同一範圍內，不會揭露其他專案或非 tracked 專案的 Knowledge。不帶 `q` 的清單不會出現這些欄位。REST `GET /api/knowledge` 不回傳這些欄位。

讀取稽核（`agent_read_audit`）會把帶 `q` 的 Knowledge 搜尋記成 `outcome` `knowledge_strict`、`knowledge_relaxed` 或 `knowledge_none`（不帶 `q` 維持 `knowledge`），不寫 `error_code`，也不算失敗讀取，可用來量測實際的零命中率。

Knowledge 會出現在「知識」頁的「條目」分頁，也會由 `work_get_context` 以 `recentKnowledge` 提供給後續 Agent。這一層只保存 Agent 明確確認的內容，不讓 LLM 取代 policy decision 或原始資料保存。

### 可信度：`appliesTo`、確認與取代

- `appliesTo`：這筆 Knowledge 針對的專案內路徑或 glob（`*`、`**`、`?`；一般路徑也涵蓋其下的檔案）。每一項都要從專案根目錄寫起：開頭是 `/` 或 `\`、任何一層是 `..`，或含 U+0000 的項目，新增、修改、送出或採用候選時整個請求都會被拒絕，訊息指出是第幾項（0 起算）、哪一個路徑、該怎麼寫。以前存下或匯入的這種項目照原樣讀得到，改其他欄位也不受影響；直接採用帶有這種項目的候選則不會寫入，要先改路徑。從最後確認時間與建立時間中較晚者之後，同專案未作廢、列出 1–20 個變更檔的 Session 改到符合的檔案時，讀取結果會帶 `possiblyStale`：最近一次改動的 Session、完成時間、最多 5 條路徑、`reason` 與 `appliesToBreadth`（見下一項）。單獨打開一筆記錄（`work_get_knowledge_history`，以及 Web 的記錄詳情）時另有次數：`possiblyStale.sessionCount`（之後共幾個 Session）、`directSessions`（`sessionCount` 中改到這筆 Knowledge 的標題、內容或參考資料有寫到的路徑，或 `appliesTo` 一般路徑本身的 Session 數）與 `areaSessions`（只改到其他被涵蓋檔案的 Session 數）；兩者只是說明，不影響是否標示 `possiblyStale`、`reason` 或 `sessionCount`，也不代表哪一類比較可能已過時，記錄的文字太長、比對預算用完時省略。列出超過 20 個檔案的 Session（與共變、相關工作、熱點同一條 20 檔規則，依儲存的清單長度計算）多半是髒工作區或例行大改，單獨不會設 `possiblyStale`，只在單獨打開記錄時計入 `broadChangesSince`（這類 Session 的數量）；同時有小範圍 Session 觸發時，`possiblyStale` 與 `sessionCount` 只看小範圍的 Session。這是規則判斷，不推測內容是否真的過時；建立它的 Session 與最後確認它的 Session 兩種都不算。補登的 finalize（`completedAt` 早於既有的最後確認時間）仍會記一筆 `applied` 回饋，但不會把最後確認時間或 Session 往回推。glob 最多可有 16 個星號（`*` 或 `**`，相鄰的同類星號算一個）；新增 Knowledge（`work_record_knowledge`、REST 新增）、提交候選與審核候選時的編輯超過時以驗證錯誤拒絕，訊息說明如何改寫（拆成較窄的 glob 或列出一般路徑）。`work_update_knowledge`／REST 更新不拒絕這類樣式，所以已儲存的超限記錄仍可封存或只改其他欄位，重送原本的 `appliesTo` 也可以。JSON 匯入、還原與讀取不套用星號規則，已儲存或匯入的超限樣式照原樣讀出，也照常比對（1.8.0 起；之前永遠不比對，更新時另帶 `warnings`）。一筆記錄最多 30 個 `appliesTo` 項目、每項最多 1,000 字元，寫入時檢查；比對不套用這兩個上限（1.8.0 起）：寫入時遮蔽憑證讓項目超過 1,000 字元，或匯入檔存了較多、較長的項目，都照常比對、計入下面的預算。只有大於讀入上限的清單不讀，結果標示為不完整（`knowledge.appliesToRowBytes`）；寫入與 1.8.0 的匯入都存不出這種清單，只有手改的資料庫或舊版匯入的列會有。JSON 匯入拒絕超過 100 筆或單筆超過 4,096 字元的 `appliesTo`（1.6.26 起）。1.8.0 起匯入先遮蔽憑證、存成緊湊 JSON，重複遮蔽到不再改變為止（遮蔽對自己的輸出不一定不變），再對這個要存下的值檢查上限，訊息指出是哪一列（`tables.<表>[i].applies_to_json`），所以匯入存下的每一列，匯出後都能再匯入。寫入時的檢查在遮蔽之前，遮蔽可能讓項目變長；寫入上限內、形狀像憑證的項目遮蔽後若超過 4,096 字元，就只存它的第一個遮蔽標記，所以寫入存下的記錄匯出後也能再匯入。緊湊 JSON 去掉空白，項目、順序與重複不變；含非文字項目的清單照原樣保存。Session 的變更檔清單不設匯入上限（`changedFilesMode: "merge"` 累加沒有總數上限），所以大於讀入上限的清單照常匯入；路徑索引略過它並以 `pending`、`skipped` 說明，相關未結項不載入它並回 partial，其他讀取仍整欄讀入（階段 2 處理）。匯入檔每個值最多 2,000,000 字元，反覆 merge 或附加摘要可以超過，這樣的值匯入時被拒絕，訊息指出是哪一列哪一欄（1.7 起就有這個上限）。每次掃描的 appliesTo 比對有固定的預算，以字元操作計（解析與正規化儲存清單、編譯 glob、每組樣式與路徑的固定成本、前綴／後綴與字面片段搜尋、模擬比對每讀一個路徑字元），每項工作在執行前先扣除，所以與時間無關、結果可重現：寬鬆 Knowledge 搜尋與檔案歷史每次呼叫 20,000,000 單位，再加每一列一般比對成本的 3 倍，所以合法資料的筆數不會用完它，只有刻意構造的資料會用完。預算也包含載入每一筆已存清單的固定成本，與查詢的路徑無關：一筆 100 項 × 4,096 字元的 glob 清單約花 1,066 萬單位，兩筆這樣的列排在較新的位置時，帶路徑的讀取在第 2 列就因預算用完而回 partial，換路徑也一樣（階段 3 移除）。是否 `possiblyStale` 在寫入時就算好：路徑索引為每筆 Knowledge 存最近一次改動，Session、`appliesTo`、專案名稱或位置改變時同步更新，讀取只看這個值，不再逐一比對之後的 Session。索引還沒跟上（`behind`）、正在重建（`rebuilding`）或由較新版本建立（`newer_version`）時，讀取不附 `possiblyStale`，回應的 `completeness` 為 `pending` 並帶 `projection: "session_paths"` 與 `reason`，這時沒有 `possiblyStale` 不代表仍然有效。有記錄無法放進索引（`skipped`）時，已有的標示照常附上，同樣以 `pending` 說明可能有遺漏。
- `appliesTo` 寬度：`possiblyStale.appliesToBreadth` 是 `{ share, sessions, windowLimit }`，與寫入時的寬度同一個定義，以整個專案計算：`sessions` 為專案最新 200 個（不足則全部）未作廢、列出 1–20 個檔案的 Session 數（不只基準時間之後的，也不排除它自己的 Session），`share` 是其中碰到 `appliesTo` 的比例（四捨五入到 3 位）。`sessions` 至少 10 且 `share` 高於 0.15 時 `reason` 為 `broad_applies_to`，表示這個範圍太寬、被碰到說明不了什麼；否則為 `applies_to_changed`。專案沒有這類 Session 時不附 `appliesToBreadth`。最新 200 個裡有檔案清單讀不懂的 Session 時另附 `unreadable`（幾個），它們不算在 `sessions` 與 `share` 裡。是否 `possiblyStale` 仍只看基準時間之後的 Session，`sessionCount` 也只數那些。`broad_applies_to` 仍列入注意事項佇列，`broadChangesSince` 單獨不列入。
- 寫入時的寬度提示：`work_record_knowledge` 與 `work_update_knowledge`（只在這次更新改了 `appliesTo` 且狀態為 active 時）在提交之後讀專案最新 200 個未作廢、列出 1–20 個檔案的 Session，回傳 `appliesToBreadth: { share, sessions, windowLimit, unreadable?, broad }`（`windowLimit` 是 200：比例依定義只看最新 200 個，專案有更多 Session 不代表結果被截斷）；`broad` 為 `true`（`sessions` 至少 10 且 `share` 高於 0.15）時，`warnings` 帶 `applies_to_broad`，請改指到具體檔案或子目錄。比對預算用完時不附 `appliesToBreadth`，`warnings` 帶 `breadth_unchecked`。重送同一個 `idempotencyKey` 的重複回應不附。
- 寫入的回條：這兩個操作的 MCP 回應只有 `knowledge`（`id`、`status`、`createdAt`、`updatedAt`、`lastConfirmedAt`）、`appliesToBreadth`、`warnings`、`redactions`，新增時另有 `duplicate`；標題、內文、標籤、參考與 `appliesTo` 用 `work_get_knowledge_history`（`view: "current"`）讀。`id` 超過 64 字元時改為 `idOmitted: "too_wide"`（後繼版本的 id 是 `successorIdOmitted`），不合格式的時間顯示為 `other`。`warnings` 是代碼：`supersedes_not_found`（這個專案沒有 `supersedesId` 指的那筆，沒有封存任何 Knowledge；重送時也會帶）、`convention_withdrawn`（使用者確認過的專案慣例因這次變更被撤回，請告訴使用者，可在 Web 重新確認）、`applies_to_broad`、`breadth_unchecked`；後三個只在真正寫入的那一次出現。REST 與 Web 照舊讀到整筆記錄與句子，另多 `warningCodes`。
- **使用者確認過的 Knowledge**（1.8.0 起）：專案慣例、有使用者的手動確認、由使用者採納的候選或提升的決策。`work_update_knowledge` 與 `work_record_knowledge`（`supersedesId`）依下面的規則判斷，拒絕時 `outcome: "rejected"`、什麼都不寫，帶 `reason`、`knowledgeId` 與說明下一步的 `fix`：
  - 帶了 `review` 就一定比對，不論那一筆有沒有使用者確認過：`seen` 不是指名那一筆現在的值（讀取之後內容或狀態變過，或 `supersedesId` 在這個專案找不到）回 `read_again`。`work_record_knowledge` 的 `review` 沒有 `supersedesId` 是輸入錯誤。
  - 單獨封存、單獨確認或取代指名的那一筆，要帶 `review: { seen, reason }`；`seen` 取自 `work_get_knowledge_history`（`view: "current"`），`reason` 是依據。沒帶回 `review_needed`。
  - 標題與內文不能就地改，也不能由 Agent 還原：回 `person_only`，改用取代。送出和現值相同的標題或內文不算改；`tags`、`references`、`appliesTo`、`kind` 照常可改，不需要 `seen`。
  - 寫入會連帶封存另一筆使用者確認過的更早版本時回 `person_only`；使用者推翻過 Agent 裁決的 Knowledge 回 `overturned_by_person`。
  - 這樣的寫入，以及 Agent 的每一次 `confirm`，都記成一筆 Agent 裁決，使用者可在「知識 → 待確認」把篩選切到「Agent 處理過」檢查與撤銷。
- `supersedesId`：記錄新 Knowledge 時指定它取代的舊 Knowledge（同專案），舊的會自動封存並留下 audit；找不到時只在 `warnings` 提示，不影響保存。
- 同一條規則有兩條取代（1.8.0 起）：兩台電腦各自取代同一筆再互相匯入，或在同一台取代兩次，兩條新的都保留有效，不會依時間自動封存其中一條。使用者還沒裁決時，完整記錄帶 `forkedWith: { sourceId, ids, total }`：`sourceId` 是被取代的原記錄，`ids` 是其他分支上目前有效的記錄（最多 3 筆），`total` 是全部筆數。其中一條再改版仍算同一個分支。精簡形狀、檔案歷史、候選的相似項目、Agent 審查的待審項目、圖的節點（`metadata`）與寫入回條只帶 `forked: true`；候選整理與 Agent 審查的 `existingKnowledge` 把這些標題放在 `forked` 一組，不在 `active` 重複。沒有未裁決的分岔時不帶這些欄位。Agent 應讀過兩邊、告訴使用者差在哪裡，由使用者決定；MCP 沒有「都保留」的工具。
- finalize 的 `appliedKnowledgeIds`：這次工作用到且仍然有效的 Knowledge，這筆 Session 記為一次使用；最後確認時間是所有有效回報中最晚的一次。用過不會結清反駁，要由使用者確認或 Agent 審查；只有 1.8 升級前的使用紀錄仍可結清不晚於它的反駁。`contradictedKnowledgeIds`：這次工作發現已不成立的 Knowledge，會帶 `review`（`contradicted`、Session、時間；有兩個以上還沒結清的反駁時，另帶 `sessionIds`，依 id 排序，最多 20 個）。確認只結清讀的時候看到的反駁：帶 `review` 的確認若讀取後又有反駁，回 `read_again`；沒帶 `review` 的確認會結清當下所有反駁，回條的 `warnings` 帶 `contradictions_not_named`。找不到的 id 列在回條的 `unresolved`（`list` 為 `applied` 或 `contradicted`）。所有變更都寫入 Knowledge audit。保存後可用 `work_update_session_metadata` 帶同樣兩個欄位補報，同一 Session 重複回報不會再寫入。
- `work_get_context` 的 `recentKnowledge` 與 `work_recall` 的 Knowledge hit 會帶 `possiblyStale`／`needsReview`／`sourceState` 旗標；使用前應先打開原文確認。精簡形狀（`recentKnowledge`、`relevant.knowledge`、`relevant.supplements`、`omitted.entries`、`work_search_knowledge` 的 relaxed 項目）只帶 `possiblyStale: true`；`staleReason: "broad_applies_to"`（只在 `appliesTo` 太寬時）另附，不展開 `appliesToBreadth`，也不帶 `broadChangesSince`。`staleReason` 為 broad 時仍要打開原文核對，只是較弱的訊號。
- **來源狀態**（1.8.0 起）：Knowledge 的來源 Session（`sessionId`）有異常時，每個列出 Knowledge 本身的讀取結果都帶 `sourceState`（圖與圖路徑的節點放在 `metadata`；時間軸列的是新增、使用、被取代這些事件，不帶）：`voided`（來源已作廢）、`verification_failed`（來源的驗證是 `failed`）或 `unreadable`（來源的驗證讀不懂，無法確認是否通過）；作廢同時成立時是 `voided`。來源正常、沒有來源、來源已永久刪除時不帶這個欄位。它在讀取時計算，不存進資料庫，也不改 Knowledge 的狀態；還原來源後自己消失。
  - 使用中、來源已作廢、沒有任何有效的確認、也不是專案慣例的 Knowledge 會列入待確認：完整記錄帶 `review: { reason: "source_voided", sessionId, at }`（`sessionId` 是來源，`at` 是作廢時間），精簡形狀帶 `needsReview: true`。它當初取代了另一筆、而那一筆還封存著時，`review` 另帶 `replaced: { id, title }`；不會自動恢復，要恢復時先封存新的，再恢復舊的（使用者在 Web 決定）。有效的確認是別的未作廢 Session 用過且沒有衝突，或使用者的手動確認，不限作廢之後；來源自己與其他已作廢 Session 的回報不算。
  - 同時被反駁時，`review` 只寫反駁（`contradicted`），`sourceState` 照帶，筆數只算一次。`verification_failed` 與 `unreadable` 只是標示，不列入待確認。
  - 匯入空的資料庫後，兩台的 `sourceState`、`needsReview` 與待確認總數相同。匯入已經有這筆 Knowledge 的電腦時，`sourceState` 相同，`needsReview` 只可能因為專案慣例而不同：匯入不會取消這台的慣例，也不會帶入使用者在這台取消過的慣例，所以兩台可以不同。
  - Agent 看到 `sourceState` 時，先用現在的程式碼或其他 Session 核對再引用，並告訴使用者來源有問題。
- **證據強度**：每次 `appliedKnowledgeIds`、`contradictedKnowledgeIds` 與手動確認（`work_update_knowledge` 的 `confirm: true`）都另存一筆回饋。Knowledge 讀取結果帶 `evidence`（`confirmed`、`contradicted` 與各自最近的時間），`work_recall` 的 Knowledge hit 帶 `evidence: { confirmed, contradicted }`。排序時每次確認加 4%（最多 5 次），知識點待複查時分數乘 0.7。升級到 schema 17 時，只從 Knowledge audit 回填能確定的紀錄（Session 確認、Session 推翻與手動確認），其他變更不回填。撤回的確認（例如使用者推翻 Agent 的「仍成立」）保留為已撤回，不計入 `evidence` 與排序，匯入另一台電腦仍有的同一筆確認也不會讓它恢復。

## Knowledge 候選：`work_request_knowledge_candidates` / `work_get_knowledge_candidate_context` / `work_submit_knowledge_candidates`

讓 Agent 從已記錄的 Session（含 raw handoff）整理出值得重用的 Knowledge，但**候選不是 Knowledge**：只有使用者在「知識 → 待確認」接受（可先修改）後才會以 `work_record_knowledge` 相同的流程寫入，維持 Knowledge 必須明確提交的原則。來源 Session 作廢期間，待審的候選不列出、不計入筆數，也不進 Agent 審查請求；取消作廢後原樣回來。來源已永久刪除的照列。這三個操作沒有接受候選的能力；唯一例外是使用者開啟的 Agent 審查請求（見下一節），其 verdict 可接受或拒絕候選。

1. `work_request_knowledge_candidates`（`projectRoot`，可選 `idempotencyKey` 但不儲存）：以這個專案還沒被任何非取消請求涵蓋、未作廢的 Session 建立請求，最多 10 筆，只取高價值者（分數至少 1），依價值分數由高到低、同分時新到舊、再同則 id 大者在前；沒有高價值 Session 時才取分數較低的前 10 筆，所以小專案也能整理；已有未完成（pending、processing 或 failed）的請求時直接回傳它（`duplicate: true`）；都整理過時回傳 `knowledge_candidates_not_needed`。「知識 → 待確認」的「整理候選」建立的是同一種請求。回條的 `request` 以 `sourceSessionCount` 記來源 Session 數，不列 ID；用 `work_get_knowledge_candidate_context` 讀。新建立時回應帶 `remaining: { uncoveredSessions, highValueSessions }`（這次請求之後仍未被涵蓋的 Session 數，及其中高價值者；有請求的來源清單已經損壞、讀不出來時另帶 `unreadableRequests`（這種請求的筆數，它涵蓋的 Session 可能也算在未涵蓋內）），Agent 可據此告訴使用者還有多少未整理，但不應在使用者沒要求時再建立請求。Web 的候選頁只列出高價值 Session 大於 0 的專案，每個專案一列，數字就是整理這個專案會清掉的筆數。價值分數只用既有的結構化紀錄：已確認的決策（每筆 2 分，最多 3 筆）、驗證由 failed 修復為 passed，或通過驗證並以 `continues` 延續一個驗證失敗的 Session（3 分）、之後的 Session 連結到它（每筆 1.5 分，最多 3 筆）、Agent 讀取稽核中回傳過它的次數（每次 0.5 分，最多 5 次）、已有 Knowledge 引用它（扣 1 分）；沒有 `session_decisions` 列的舊 Session 改以 workSummary 的決策數計。分數至少 1 即為「高價值」。計算在 SQLite 以索引查詢完成，一次掃描專案的未涵蓋 Session 加上 O(S log k) 的前 k 名選取，沒有任何 Session 對請求逐一比對的步驟。
2. `work_get_knowledge_candidate_context`（`projectRoot` 或 `requestId`；`projectRoot` 取該專案開放中的請求，沒有時若最新一筆是 `elsewhere` 就取它並回 `request_not_open`）：把請求標為 processing，整份回應在約 24,000 字元內。最多列出 10 個來源 Session，每個都有 `id`、`title`、`completedAt`、`sections`（`decisions`、`outcomes`、`nextSteps` 各存了幾項）與 `hasHandoff`（有沒有 handoff 文字，不附內容），`workSummary` 依 decisions、outcomes、nextSteps 的順序放到該 Session 分到的字數為止；短的 Session 沒用完的字數分給長的。三段都沒有項目時改給 `summary` 的開頭（最多 240 字元）。任何顯示的文字被裁切或有項目沒列出時帶 `truncated: true`：先用 `sessionReadWith`（`work_get_session`，`view: "handoff"`）讀全文，再從這個 Session 提候選；scope 與 verification 列在 `omittedWorkSummarySections`，也用同一個操作讀。`request.sourceSessionCount` 是來源總數，等於列出的筆數加 `unlistedSessionCount`（第 11 個以後，或 id 太寬放不進回應）加 `unavailableSessionCount`（建立請求後已作廢或刪除），後兩者為 0 時省略。請求或專案的 id 太寬時省略並標示 `idOmitted`、`projectIdOmitted`（`too_wide`）。`existingKnowledge` 先依狀態（`active`、`archived`、`rejected`、`proposed`）再依 kind 分組，每組是新到舊的標題陣列，沒有 id，同組重複的標題只列一次，讓後續批次不重複提出；各狀態最多 300、100、50、30 筆（active、archived、rejected 對應同專案的 active Knowledge、archived Knowledge、已拒絕的候選；proposed 為先前批次仍待審的候選），標題最多 120 字元、整段序列化最多 12,000 字元，伺服器狀態很長時再讓出空間給 Session（放不下時依 proposed、rejected、archived、active 的順序保留，各組新到舊），沒列出的確切數量在 `existingKnowledgeOmitted`，依狀態分開（例如 `{ "active": 101, "rejected": 6 }`，只列有省略的狀態，分岔中的算在 `active`）：`active`、`archived` 用 `work_search_knowledge` 帶該 `status` 與 `view: "compact"` 接著讀，`rejected`、`proposed` 沒有清單操作，送出時的 `overlaps` 會指出和它們重複的候選；Agent 不應重複提出，也不應在沒有新證據時重提已封存或已拒絕的主題。Agent 超過 30 分鐘沒有讀取 context 也沒有回寫的請求會標為 failed，可以再取一次 context 重新處理。狀態是 `elsewhere` 的請求是匯入的、在另一台電腦進行中，這台不可領取、提交或取消，不要重試；需要時開新請求，它不會擋。
3. `work_submit_knowledge_candidates`（`requestId`、`candidates`；請求存著的來源清單讀不懂時不寫入，回 `stored_value_unreadable` 與 `field: "sourceSessionIds"`，讀取 context 時 `notice` 已先說明，請使用者取消後再建立新的請求）：每筆候選包含 `sourceSessionId`（必須是這個請求的來源）、`kind`、`title`、`body`、`rationale`（引用或指出來源 Session 中支持它的部分），選填 `tags`、`references`、`appliesTo`。沒有值得提出的內容時送空陣列也是正確結果。送出後請求完成，候選出現在「知識 → 待確認」等待審核。同一個交易內，若該專案還有高價值的未涵蓋 Session 且沒有其他未完成的請求，伺服器會接著建立下一個 pending 請求，回應帶 `next: { requestId, sourceSessions, remaining }`；Agent 以 `work_get_knowledge_candidate_context(next.requestId)` 接續，直到回應不再有 `next`（只剩低分 Session 時不會續接）。送空陣列同樣會續接。重送完全相同的內容（`duplicate: true`）不會建立請求，只回傳目前仍未完成的請求作為 `next`。中途停下時，下一個請求保持未完成，下次從那裡繼續。回傳的每筆候選可能帶參考用的 `overlaps`（最多 3 筆，分數高到低）：與同專案 active Knowledge 或仍待審的候選相似為 `possible_duplicate`，與 archived Knowledge 相似為 `overlaps_archived`，與已拒絕的候選相似為 `overlaps_rejected`，附對象的 `type`、`id`、`status` 與 0–1 的 `score`（Knowledge 的內容用 `work_get_knowledge_history` 讀取，候選的標題在下一個請求 context 的 `existingKnowledge`）。回條最長 21,919 字元，`candidates` 以候選在請求裡的位置（0 起算）為鍵，每筆只有 `id`、`status` 與 `overlaps`，不重複候選內容；有候選的 `sourceSessionId` 不是這個請求的來源時，整批回 `invalid_candidates`，`candidates: { "source_not_in_request": [位置] }` 列出全部不符的候選。寫入當下來源 Session 已作廢（或已不在這個專案）的候選不會保存：回條以 `skippedCandidates: { "skipped_source_voided": [位置] }` 列出（storage 是 `skippedCandidates: [{ candidateIndex, sourceSessionId, outcome }]`），同一批其他候選照常保存，`request.candidateCount` 只計保存的筆數；重送同一批回同樣的結果，但被略過的來源取消作廢後，這批重送回 `request_not_open`。被略過的候選不會再被提出，Agent 應告訴使用者；來源還原後仍值得記的，用 `work_record_knowledge` 記錄。略過的內容沒有保存，所以重送時只比對存下的候選。分數是標題與「標題＋內文前 4,000 字」兩組詞元的 overlap coefficient 各占一半（與檢索相同的斷詞），0.3 以上才列出；只比對同專案、在這次送出前已存在的記錄，不含本次請求自己的候選。和範圍內的每一筆 Knowledge 與候選比對，不限筆數；只有比對的位元組總數超過工作量上限（134,217,728，1 萬筆寫入上限大小的記錄碰不到）時，回應才帶頂層 `completeness`（`state: "partial"`、`reason: "work_budget"`，`unresumable.window` 為 `candidates.overlap`），表示有記錄沒有比對，沒有 `overlaps` 不代表沒有重複；重送相同內容（`duplicate: true`）時依同一個範圍、以目前的記錄重新判斷：之後被接受、刪除或取代而離開比對狀態的記錄不再計入，所以第一次是 partial、重送可能是 complete。完整比對時 MCP 不帶 `overlapScan`，REST 與 storage 一律帶。這只是提示：不會拒絕、合併、封存或修改任何資料，由使用者在 Web 決定。Schema 33 起這項提示與候選一起保存（只存 relation、對象 `type`、`id`、送出時的 `status` 與 `score`，不存文字），Web 候選審核卡片會顯示；標題在讀取時從同專案的對象記錄取得，對象已不存在時省略 `title`。對已完成的請求再次送出完全相同（正規化後）的內容時，回傳原本保存的候選、保存的 overlaps 與 `duplicate: true`，不重新計算，所以之後對象狀態改變也不會改變標示；schema 33 之前送出、沒有保存提示的候選仍照舊重新計算。不會新增候選；內容不同則回傳 `request_not_open`。

`work_get_context` 的 `pendingRequests.knowledgeCandidates` 會列出 pending、processing 與 failed 的候選請求（附 `status`；failed 的請求會擋住新的請求，應以 `work_get_knowledge_candidate_context` 接續處理，不要另建）。專案範圍的呼叫另可帶 `pendingRequests.knowledgeBacklog: { uncoveredSessions, highValueSessions, requestWith: "work_request_knowledge_candidates" }`（來源清單讀不出來的請求同樣另計在 `unreadableRequests`），只在同時滿足下列條件時出現，否則整個欄位省略：該專案沒有未完成的候選請求、高價值未涵蓋 Session 至少 5 筆、該專案最近一次候選請求（任何狀態）已超過 7 天或從未建立。Agent 最多在對話中向使用者提一次、當作建議；使用者沒有要求就不建立請求。這項計算依資料變更序號記憶，資料沒變時重複呼叫只讀序號，不再查詢。Agent 讀取稽核不更動資料序號，所以重讀次數的變化可能延到下一次資料寫入才反映。

## Agent 審查：`work_request_agent_review` / `work_get_agent_review_context` / `work_submit_agent_review_verdicts`

使用者可在 Web 為 tracked 專案開啟「Agent 審查」請求，或在明確要求時由 Agent 以 `work_request_agent_review` 建立（Agent 不會自行發起）。請求固定當時待處理的 Agent 自主決策（`agent_autonomous`）、已提出的 Knowledge 候選，以及有疑慮的 active Knowledge（`possiblyStale` 或矛盾後需要檢視；只有超過 20 檔的 Session 碰到不算）的快照（最多 500 筆，超過的部分記為 `omittedCount`，需要另開請求）。Agent 讀取分頁 context 後提交 verdict，verdict 直接生效，使用者可在 Web 推翻。

| Operation | Dispatcher | 參數與回應 |
| --- | --- | --- |
| `work_request_agent_review` | `work_write_idempotent` | `projectRoot`、可選 `idempotencyKey`（省略時伺服器產生）；建立與 Web 相同的快照請求，已有進行中請求時直接回傳它（`duplicate: true`）。回傳 `agent_review_request`、`agent_review_not_needed`（沒有待審項目）、`agent_review_unchecked` 或 `skipped`（未追蹤專案安靜略過）；只建立請求，不套用任何 verdict。`remaining` 與 `request.omittedCount` 只算超過 500 筆上限而沒放進快照的項目，另開請求可以處理；重送時 `remaining` 相同。不能完整判斷哪些 Knowledge 之後又有相關變更時帶 `unchecked`（`completeness`：`pending` 與原因；`reason`：該怎麼做。同一份說明也列在 `work-intelligence://agent/completeness`）：路徑索引還沒跟上時這類 Knowledge 不在快照裡，要等它跟上、而且專案目前的請求每一項都有判決（或已取消）後，用新的 key 再開才會納入，在那之前再開只會拿回同一個請求；索引由較新版本建立（`newer_version`）時，等待不會改變，要先更新 App；有記錄無法放進索引（`skipped`）時，已經標示的照常納入，可能有遺漏，再開請求結果相同。`unchecked` 只出現在建立請求的這次回應：`duplicate: true` 的回應與 `work_get_agent_review_context` 都不帶，因為它不隨請求保存（索引的狀態只屬於那一次）；什麼都放不進快照、又不能完整判斷時回 `agent_review_unchecked`（`unchecked`），不是「沒有待審項目」（1.8.0 起；之前回 `agent_review_not_needed`） |
| `work_get_agent_review_context` | `work_write_idempotent` | `requestId` 或 `projectRoot`（至少一個；後者取該專案開放中的請求；沒有時，若最新一筆是 `elsewhere` 就取它並回 `request_not_open`）、可選 `cursor`；把請求推進為 `processing`，回傳 `agent_review_context`：每筆項目的 `itemKind`（`decision`／`candidate`／`knowledge`）、`state`（`open`、`applied`、`skipped`、`stale`、`reviewed`）、`seen`（只有 `open` 且要裁決的欄位都完整送出時才有；裁決時原樣帶回）、決策與候選的 `sourceSessionId`（對應該頁 `sessions` 清單中的來源 Session 摘錄，同一個 Session 只出現一次；`otherDecisions` 不含這個請求快照裡的決策，所以與分頁方式無關；Session 沒有存成果也沒有存決策時，另給 `summary` 的前 240 字，切過時帶 `summaryTruncated`）與 `overlaps`（決策的 `overlaps` 即時比對，候選的是送出時保存的；任一個比對碰到工作量上限時，頂層帶 partial 的 `completeness`（`candidates.overlap`），候選的部分以目前的記錄判斷，1.8.0 起）；Knowledge 項目改帶 `kind`、`title`、`body`、`tags`、`references`、`appliesTo`、`createdAt`、`lastConfirmedAt`、`doubt`（`possiblyStale`：`reason`、`sessionCount`、`directSessions`、`areaSessions`；`contradicted`：`sessionId`、`sessionTitle`、`at`；`sourceVoided`：同三個欄位，它取代的那一筆還封存著時另帶 `replaced`）、`laterSessions`（新到舊，每筆 `id`、`title`、`completedAt`、最多 5 個 `paths` 與 `scope`：`direct` 表示改到這筆 Knowledge 有寫到的路徑，`area` 表示只改到其他被涵蓋的檔案；比對預算用完時省略）與放不下的數量 `laterSessionsOmitted`。第一頁（不帶 `cursor`）另帶 `existingKnowledge`（依狀態 `active`、`archived`、`rejected` 再依 kind 分組的標題，沒有 id；上限為回應大小的一半（目前 12,000 字元，與知識候選整理相同），依 archived、rejected 優先、active 其次，各組新到舊保留；放不下的數量在 `existingKnowledgeOmitted`，依狀態分開，`active`、`archived` 用 `work_search_knowledge` 帶該 `status` 接著讀），計入第一頁的固定部分。只用游標讀：每頁依快照順序（開立時寫入的 `position`）放到回應約 24,000 字元為止（至少一筆），所以每頁筆數不固定；單筆項目連同它的 Session 摘錄放不進一則回應時，清單保留放得下的最長前段（`tagsCount`、`appliesToCount`、`overlapsCount`、`referencesCount` 是原本的筆數，`laterSessionsOmitted` 加上裁掉的數量），仍放不下才由最長的文字開始縮短，並帶對應的標記（`titleTruncated`、`bodyTruncated`、`rationaleTruncated`，其他文字為 `textTruncated`），頂層 `truncated` 為 `true`，第一頁的 `existingKnowledge` 也會讓位給第一筆；`completeness.state` 是 `partial` 且帶 `nextCursor` 時，把它當作 `cursor` 再讀，直到 `complete`，快照每個項目恰好出現一次。`page`、`pageSize` 會被拒絕，錯誤訊息指向 `cursor`；換請求或換資料庫的游標回 `invalid_cursor`（1.8.0 起；之前固定每頁至多 10 筆，過大時回 `rejected`／`context_too_large`）；沒有進行中請求回傳 `not_found`，已完成、取消或 `elsewhere`（匯入的、在另一台電腦進行中，不可領取，需要時開新請求）回傳 `request_not_open`，`reason` 寫明是哪一種 |
| `work_submit_agent_review_verdicts` | `work_write_overwrite` | `requestId`、`idempotencyKey`、最多 50 筆 `verdicts`、可選 `complete`；回傳 `agent_review_verdicts_submitted` |

每筆 verdict 都需要項目的 `seen` 與 1–2,000 字、以證據為依據的 `reason`。要裁決的欄位（決策的 `text`；候選與 Knowledge 的 `title`、`body`、`tags`、`references`、`appliesTo`）整段送出；長到一頁放不下才截短，這時沒有 `seen`，Agent 不能裁決，留給使用者。`seen` 是送出那一刻的內容與狀態（Knowledge 是它的版本，任何寫入都會改變；決策與候選是快照指紋），不需要另外保存讀取紀錄。使用者推翻過的項目不再是 `open`；已有結果的項目再次提交不會改寫它。決策可 `confirm`、`reject` 或 `promote`（建立 Knowledge，必須附 `knowledge` 草稿，其他 verdict 不得附）；候選可 `accept`（可附 `edits`）或 `reject`；Knowledge 可 `confirm`（仍成立，記錄一次確認）、`archive`（已不成立）或 `supersede`（改寫：必須附 `knowledge` 草稿，`title` 與 `body` 必填，省略的 `kind`、`tags`、`references`、`appliesTo` 沿用舊值，舊 Knowledge 經 `supersedesId` 封存）。Agent 要實際讀過目前的程式碼或項目的 `laterSessions` 才下判斷，證據不足就不提交，不可只因相關檔案有變動就 `archive`。沒有證據支持的項目不提交 verdict，留給使用者處理，不可猜測；`state` 為 `stale` 或 `reviewed` 的項目不給 verdict。每個項目在同一次提交只能出現一次，沒有 verdict 時必須設 `complete: true`。

回條最長 7,908 字元，不重複項目 id，用判定在請求裡的位置（0 起算）指出是哪一筆：`results`、`knowledgeOutcome`、`knowledgeReason`、`warnings` 都是代碼對位置，`knowledgeIds` 是位置對新建的 Knowledge id。例如 `{ "results": { "applied": [0, 2], "skipped_stale": [1] }, "knowledgeIds": { "2": "…" } }`。`warnings` 的 `convention_withdrawn` 表示那筆 Knowledge 原本是使用者確認的專案慣例，這次變更撤回了它：要告訴使用者，使用者可在 Web 重新確認。

別的程序剛存進 Session 時，會先補上索引再試，最後一次在 5 秒內開始。磁碟滿或資料庫唯讀而補不了索引時不再試，直接回 `DATABASE_DISK_FULL` 或 `DATABASE_READ_ONLY`；已經存過的同一批內容照樣回原結果。紀錄的索引仍沒追上、無法判斷 Knowledge 是否變動時，整批回 `outcome: "rejected"`、`reason: "index_behind"` 與 `completeness`（`pending` 與原因）：什麼都沒寫入，稍後用同一個 `idempotencyKey` 與相同內容重送。

結果逐項回報 `applied`（`promote`／`accept`／`supersede` 建立的 Knowledge 在 `knowledgeIds`）、`skipped_stale`、`skipped_reviewed`、`not_read`（`seen` 不是現在的值：沒有套用任何變更，重讀該項目後用新的 key 提交）、`not_in_request` 或 `knowledge_rejected`；skipped 的項目在快照之後被他人更動或審查過，不會被覆寫；候選的來源 Session 作廢時也是 `skipped_stale`，候選本身不動，取消作廢後回到清單，也會進下一個審查請求；Knowledge 也包含它之後的 Session 有任何增減或修改（完成時間、相符的檔案、作廢與還原）。`knowledge_rejected`（`knowledgeOutcome` 是 `not_found`、`rejected` 或 `skipped`，有原因時帶 `knowledgeReason`：`superseded_by_active`、`source_voided`（只出現在重送舊結果時：`accept` 的候選來源 Session 已作廢或已不在這個專案）、`path_outside_project`（候選或被取代的 Knowledge 存著專案外的 `appliesTo` 路徑，而判定沒有給新的：用 `edits.appliesTo` 或 `knowledge.appliesTo` 送專案內的相對路徑），其他為 `other`）表示 Knowledge 寫入被拒絕：沒有套用任何變更，項目不是 stale 也不是已完成，維持 open；Agent 要回報拒絕與原因，修正草稿或留待使用者處理，需要重送時使用新的 key。同 key 與相同內容重送回傳原結果（`duplicate: true`），但沒有 `redactions`：遮罩筆數只在寫入時計算，沒有保存；不同內容重用同一個 key 回傳 `idempotency_conflict`。`work_submit_agent_review_verdicts` 歸類為 `work_write_overwrite`，因為它會改變既有決策、候選與 Knowledge 的審查狀態（前一個狀態保留在稽核紀錄）。

請求在所有項目都有結果（隨來源 Session 永久刪除的項目不算；沒有剩下任何項目時改為 cancelled），或最後一次提交帶 `complete: true` 時完成；那次提交裡有 `not_read` 或 `knowledge_rejected`（可以重送的）時不會關閉，`request.status` 仍是 `processing`，已套用的保留。完成時結果帶 `completion.knowledgePages`：有新資料的 Knowledge 頁面，以原因分組列出 `slug`（`cites_reviewed_session`、`queued_for_update`；`sections_unreadable` 是這一頁的章節讀不懂，無法確定有沒有引用），同一頁可以在幾個原因下；先列引用本次審查 Session 的頁，再列需要更新的頁，最多 12 頁。`completion.total` 是同一刻受影響的頁共幾頁，與清單一起存下；超過 12 頁時 `morePagesWaiting` 是沒列出的頁數，`completion.completeness` 為 `partial`（`unresumable.window` 為 `agentReview.completionPages`）。`total` 為 `null` 表示不知道：1.8.0 之前完成的請求只存了清單，或頁面狀態還沒跟上紀錄。後者的 `completion.completeness` 為 `pending` 與原因，清單可能漏頁，同一個 `idempotencyKey` 稍後重送會重算。伺服器不會改寫頁面；Agent 須自行用 `work_get_knowledge_page_context` 與 `work_save_knowledge_page` 更新，優先使用段落更新（`upsertSections`）。完成後 Agent 向使用者回報套用、略過與仍待處理的數量，並說明可在「知識 → 待確認」把篩選切到「Agent 處理過」檢查或撤銷。

## 常駐知識頁：`work_request_knowledge_page_update` / `work_get_knowledge_page_context` / `work_save_knowledge_page` / `work_mark_knowledge_page_checked`

每個 tracked 專案有三個預設知識頁：`architecture`（架構與慣例）、`in-progress`（進行中的工作與未結項）、`pitfalls`（常見陷阱），也可以用自訂 `slug`（2–40 個小寫英數或連字號）加上 `title` 與 `question` 建立其他頁。知識頁是 Agent 依已記錄 Session 改寫的整頁答案，和逐筆明確提交的 Knowledge 分開保存；每次儲存（Agent 或 Web 手動編輯）都是新版本，舊版本保留在「知識頁」分頁的「版本紀錄」。

1. `work_request_knowledge_page_update`（`projectRoot`、`slug`，自訂頁另帶 `title`、`question`）：建立頁面（尚未存在時）並多一筆更新請求，頁面標記「已要求更新」。每次呼叫都是新的一筆，同一個需要不要重複呼叫。未知 slug 又沒有 title／question 時回傳 `invalid_page`。頁面已經存在時，帶來的 `title` 與 `question` 不會套用，回條的 `notChanged` 列出和頁面上不同的是哪一個，`notes` 請 Agent 轉告使用者在網頁改。
2. `work_get_knowledge_page_context`（`projectRoot`、`slug`，可選 `query` 或 `headings`，或 `reviewOnly`，另可選 `sessionsSeenIn`；從沒寫過的頁可帶 `cursor` 續讀）：唯讀。帶 `query`（最多 200 字）或 `headings`（最多 12 個，來自 `relevant.knowledgePages` 或上一次的 `otherSections`，去空白後不分大小寫比對）時為「聚焦讀取」：只回符合的段落全文（`heading`、`content`、`sourceSessionIds`）、頁面層級的 `slug`／`title`／`version`／`status`／`newSessionCount`／`updatedAt` 與 `needsReview` 旗標與 `updateRequestsWaiting` 筆數，其餘段落以 `otherSections`（`heading` 與字數，依頁面順序）呈現，並且不回 Session 清單或 `reviewSections`（`sessionsOmitted: true`）。聚焦讀取也回傳 `reviewToken`：它沿用頁面既有的涵蓋範圍，所以拿它做單段更新，不會把沒顯示的 Session 算成已涵蓋。`query` 會以搜尋用的斷詞比對段落標題與內容；完全沒有符合時 `match: "none"`、`sections` 為空，從 `otherSections` 挑標題再呼叫一次即可。要整頁改寫或核對時才不帶 `query`／`headings`／`reviewOnly` 讀全頁。不帶這兩個參數時回傳頁面問題、目前段落與來源，以及要讀的 Session（共 12,000 字內、最多 60 筆；沒列完時 `completeness` 為 `partial`，`notListed` 有剩下的確切筆數，`notes` 寫怎麼接著讀）。每筆 Session 是預覽：id、標題、完成時間，以及 workSummary 的 outcomes／decisions／nextSteps 各前 2 項、每項最多 100 字（截短處以 `…` 結尾，該 Session 帶 `truncated: true`）；摘要、scope 與 verification 列在 `omittedSessionFields`，需要時以 `sessionReadWith`（`work_get_session`，`view: "handoff"`）讀取。回應不再重複固定的 `instructions` 文字，寫法規則見 `work_save_knowledge_page` 的 contract 與 skill。有待處理的更新請求時，`page.updateRequests` 由舊到新列出最多 10 筆（`id`、`requestedAt`），`page.updateRequestsWaiting` 是全部待處理的筆數，沒列出的要等這些回答後才列出；整頁讀取的 `reviewToken` 記著列出的這幾筆，用它儲存整頁或標記已檢查，就回答這幾筆。讀取之後才提出的請求、沒列出的請求都留著。聚焦讀取的 token 不回答任何請求。依頁面狀態分兩種 `mode`：
   - `full`：頁面還沒寫過或使用者要求更新，給最新的未作廢 Session（最多 60 筆），用來整頁改寫。
   - `review`：已寫過的頁面，只給頁面涵蓋範圍之後完成的 Session（由舊到新；只因為是新的而列出時不帶 `reasons`）、涵蓋範圍之前完成卻晚於頁面審查才進到本機的「晚到 Session」（`reasons: ["late"]`，見下方），以及儲存後有變動的引用來源（`reasons: ["source_changed"]`）。同時是新 Session 又是有變動來源的只列一次，放在新 Session 之中，`reasons` 為 `["new", "source_changed"]`，只占一次 Session 預算（1.6.71 起；之前會列兩次，欄位是單一的 `reason`）。沒有影響就用 `work_mark_knowledge_page_checked` 回報檢查到的最後一筆。
   - 兩種 mode 都回傳 `reviewToken`，儲存與標記檢查時原樣帶回。它記錄這次讀到的頁面版本、審查位置（`review` 是最後一筆 `new`；`full` 是最新顯示的一筆，但只在頁面位置之後的第一筆 Session 也有顯示時，否則是頁面原本的位置）、讀取當下的本機資料修訂（`rv`）與讀取時間（`t`，和 `rv` 在讀任何資料之前同時取得），讓儲存不會蓋掉較新的版本，也不會把這次沒顯示的 Session 算成已涵蓋；讀取時間是段落來源核對的基準（見 `work_save_knowledge_page`）。
   - 閱讀起點：第一次寫頁面時只讀最近的一段工作紀錄。更早的紀錄是「未讀取的歷史」：不算新資料，也不算讀過。未讀取的歷史是第一次讀取時已經存在、之後沒有再被收到的紀錄：它的檔案清單改變、重新可見或完成時間往前改時算重新收到，和晚到紀錄一樣處理（相關或無法判斷才列出，否則只計數）。第 0 版的讀取在 `notListed.unreadHistory` 回報筆數（`notes` 有一句說明）；要接著讀，就把那次的 `reviewToken`（也就是 `completeness.nextCursor`）放進 `cursor` 再呼叫一次（不能和 `query`、`headings`、`reviewOnly`、`sessionsSeenIn` 一起帶），回應形狀相同：第一次讀取之後才完成、改過內容或完成時間往後移的紀錄先列（依改變的先後），接著是更早的下一段。`unreadHistory` 是這時還沒列出的實際筆數（較早的加上改過而還沒列完的，`notes` 分開說明），全部列完就不出現；還有時用新的 `reviewToken` 再讀一次。所以每次讀取都符合「可讀的紀錄 = 已列出 + 剩下的」。只改內容、時間沒動的紀錄也會再列一次。儲存時用最後一次的 `reviewToken`，它涵蓋前面每一次讀到的紀錄；兩次讀取之間才完成或補登的紀錄即使列出過也不算讀過，存完照新資料或晚到紀錄處理。`cursor` 不是這一頁目前的讀取、頁面已經寫過、或已經讀到最早一筆時，回 `invalid_cursor` 與 `reason`。第一版的儲存回條在 `warnings` 再說一次；之後 `page.readFrom` 是 `"start"`（從最前面讀起）、`"unknown"` 或 `{ "completedAt", "sessionId" }`（第一次讀到的最早一筆），每個新版本照抄，不隨那筆紀錄改時間、作廢或刪除而改。升級前建立的頁面沒有第一次閱讀範圍的紀錄，顯示為未知；在 Web 建立第一版、或第一版不帶 `reviewToken` 儲存的頁面也是。
   - 晚到 Session（schema 46 起）：頁面用完成時間與 id 的游標記錄審查進度，匯入（例如另一台機器的資料）或補登的 Session 即使完成時間早於游標，也是這一頁沒看過的資料。每筆 Session 在本機第一次寫入或匯入時，會記下當時單調遞增的 `change_revisions.data_revision`（`sessions.receipt_revision`，只存在本機，不匯出、不進匯入計畫與摘要）；每頁另記一個「已審查修訂」（`knowledge_pages.reviewed_through_revision`，同樣只存本機）。符合下列條件的 Session 算晚到：同專案、未作廢、不是 `in_progress`、收到修訂大於頁面已審查修訂且不晚於讀取當下的修訂、完成時間不晚於游標、沒有被頁面引用。晚到的工作紀錄：和頁面來源有共用檔案或關聯的會列出；無法判斷的（它沒有檔案清單，或頁面某一段沒有任何有檔案的來源）也會列出；完成時間和游標完全相同的（例如只寫日期的交接檔，同一天的都是同一個時間）分不出先後，所以一律列出（游標那一筆自己除外）；比游標早而且確認無關的只回報筆數（`notListed.confirmedUnrelated`；被引用來源有的沒有檔案清單時改回 `notListed.partialEvidence`）。引用來源之後補了檔案、加了關聯、被永久刪除或才匯入，而讓較早的紀錄變得相關時，那筆會再出現一次。帶 `reviewToken` 的儲存與標記，存下的判斷依據是「那次讀取當時」的頁面，所以儲存改了引用（新增、換掉或拿掉）之後，早先判為無關、現在和新來源有關的紀錄會再列出一次。把來源寫進頁面的人視為知道它的現況；離開頁面的來源由相關性判斷接手：改過而且仍相關的會再列出，沒改過的不會。已作廢的引用來源不算有效證據：算相關與否時當作它的檔案清單未知（段落提示仍是「來源已作廢」），還原後恢復；作廢期間已列過的紀錄不重列。升級前就越過的紀錄不會因為升級前的來源變動而再列出；升級後第一次標記或儲存之後，來源改變時可能列出升級前沒讀過的較早紀錄。Session 的檔案清單改變（確認過的集合不同）時，它在本機重新取得收到修訂。因來源變動而再出現的紀錄和其他晚到紀錄一樣，讓頁面變成「有新資料」，已延後或隱藏的「待處理」提醒也會再出現；沒有晚到紀錄時，升級前隱藏的提醒在升級後仍然隱藏。使用者在網頁編輯、或結項時確認維護頁面，都不會把「引用中、核對之後改過」的來源當成已審閱：之後拿掉那筆引用，它仍相關時會再列出一次。晚到 Session 保留自己的 `completedAt`，由收到修訂由舊到新排在新 Session 之前並共用同一份 Session 預算（每次最多 60 筆；候選超過 200 筆時只取最早的 200 筆）；`newSessionCount` 與頁面狀態、`review` 模式、`reviewOnly` 的判斷一致。升級到 schema 46 時既有的 Session 與頁面都記為 0，不會因升級湧出待核對資料；匯入不取兩台電腦較後的檢查位置。匯出檔裡的頁面位置停在第一筆還待審的紀錄之前（沒有待審時就是本機的位置），已審查修訂與依據不匯出。匯入端：頁面版本與內容都相同時，只沿著對方有擔保的紀錄（對方列出過，或在對方第一次閱讀範圍之外）往前推，而本機位置那一刻還有沒看過、對方也沒有擔保的紀錄時不推；頁面隨檔案新增，或換成對方內容時（`newer-wins`），位置從最前面重新算：只越過對方有擔保的紀錄與當下確認和頁面無關的紀錄，停在第一筆沒有擔保、而且可能相關或和檔案位置的完成時間完全相同的紀錄之前，越過而沒有列出的筆數在匯入結果回報。因此另一台還有待看的較早紀錄時匯出，匯入端採用它的頁面內容後，會從那一筆起重新列出；由匯入得到的頁面，引用來源改變時可能把對方建頁時沒讀、或讀過但當時無關的較早紀錄列出一次。`merge` 不改本機既有頁面。schema 72 之前的匯出檔沒有停在待審紀錄之前：同內容時不用它推進；換成檔案內容時和新格式一樣，只越過檔案帶來的紀錄與確認無關的紀錄。限制：匯出當時對方那台還沒看的較早紀錄，如果也在檔案裡，匯入端分不出來，會當成對方已經看過；在對方那台升級後重新匯出就沒有這個限制。
   - 推進已審查修訂：`work_save_knowledge_page`（完整儲存與單段更新）與 `work_mark_knowledge_page_checked` 只會把已審查修訂推進到 `reviewToken` 的 `rv`（不超過目前修訂，且不倒退），所以匯入發生在讀取與儲存之間時，新來的 Session 仍會在下一次讀取出現。回應被截斷（`truncated: true`）而有晚到 Session 沒列出時，已審查修訂只推進到第一筆未列出的 Session 之前（`full` 讀取也一樣：依收到順序，從第一筆晚到 Session 起連續顯示的才算列出），`review` 也不會列出新 Session，游標不會越過沒列出的晚到 Session。讀取之後頁面進度、頁面依據的來源檔案或關聯被別的操作改過時，這次的 token 仍可儲存內容，但不推進檢查位置（回應帶 `warnings`），重讀後再標記。引用中的 Session 如果在這份內容最後一次被整頁讀取核對之後又收到變更，每次整頁讀取都在 `page.reviewSections` 點名（不受 Session 清單的上限），直到某次整頁讀取的 token 被用來標記、或推進了檢查位置。網頁編輯、結項確認與聚焦讀取都不算核對。限制（只會多列，不會漏列）：已審查修訂停在一筆還沒列出的晚到紀錄之前時，和游標完成時間完全相同、已經列過的其他紀錄會再列出一次；網頁新引用、在那次核對之後才收到的紀錄會被點名一次，沒被任何讀取列出就拿掉引用時，相關的話會再列出一次；只在網頁維護的頁面會持續點名，直到 Agent 整頁讀取並標記；Agent 用整頁 token 更新段落、但沒有推進檢查位置時，剛引用的來源在標記前的下一次讀取會被點名；匯入時對方沒有擔保的引用會讓收件較晚的引用一起被點名；作廢期間改過又還原的引用會被點名；第一版由聚焦讀取建立時，引用視為已知。限制：已要求更新的頁只列最新 60 筆，較早的晚到 Session 只以 `truncated: true` 與 `lateSessionCount` 表示，整頁儲存一次之後的讀取才列出它。沒有 `reviewToken` 的游標移動或 Web 手動編輯，只在沒有待核對的晚到 Session 時才把已審查修訂推進到目前修訂（Web 手動編輯拿掉一筆核對後改過的引用時，這一次也不推進）；維護確認（`maintainedKnowledgePages`）在有晚到 Session 待核對時不生效。單段更新帶 `checkedThroughSessionId` 時，已審查修訂與游標在同一個交易內一起推進。
   - 「去重」（`sessionsSeenIn`）：連續維護多個頁面時，保留第一次頁面讀取（`reviewOnly` 或不帶參數的讀取皆可）回傳的 `reviewToken`，之後每一次讀其他頁面都把同一個 token 帶進來。第一次讀取完整顯示、這次只有 `new` 這個原因的 Session，改回 `{ id, title, checkout, previewSeen: true }`，Agent 沿用第一次讀到的預覽；`reviewOnly` 與不帶參數的 `review` 讀取都適用，stub 仍計入 12,000 字預算。token 記錄第一次讀取顯示的 Session 範圍與這些預覽的短摘要；這次讀取會重算同一範圍的預覽，摘要不符（Session 在兩次讀取之間被修改、匯入或作廢）就一個 stub 都不回，並附 `warnings`。`reasons` 含 `source_changed` 的 Session、`full` 模式（不回 stub）都照常回預覽。格式錯誤、不屬於此專案、沒有顯示範圍（來自聚焦讀取、已去重的讀取或舊版 token）的 token 不會讓讀取失敗，只回一則 `warnings`，說明要帶第一次讀取的 `reviewToken`。
   - 「只讀待核對段落」（`reviewOnly: true`，1.6.71 起）：給要用單段更新維護已寫頁面的 Agent，不必每次讀整頁與所有新 Session。不能和 `query`／`headings` 一起帶，否則以參數錯誤拒絕。回應帶 `reviewOnly: true` 與 `review`：`sections`（有段落要核對）、`new_sessions`（沒有段落要核對，但有新 Session 對不到任何段落）、`none`（沒有要核對的，回應很小）、`full_rewrite`（頁面還沒寫過或使用者要求更新）或 `use_full_read`（要核對的段落超過頁面段落數的一半、段落全文合計超過 4,000 字，或回應不會比全頁讀取小）。後兩種時回應直接就是不帶 `reviewOnly` 的全頁讀取（`mode`、`page`、Session 預覽、`reviewToken`，含 `sessionsSeenIn` 的 stub 處理，字數預算與全頁讀取相同），另加 `reviewOnly: true` 與 `review` 說明原因，Agent 不必再讀一次。其他情況的回應不會比全頁讀取大。
     - `sections`：只列要核對的段落全文（`heading`、`content`、`sourceSessionIds`），附 `reasons`（引用來源的原因代碼，加上 `new_session_linked`、`new_session_shared_files`）、`changedSources`（有變動的引用來源與各自原因）、`newSessionIds`（對應到這段的新 Session，由舊到新）與 `lateSessionIds`（對應到這段的晚到 Session，由收到修訂由舊到新；沒有時不出現）。段落要核對的條件：它引用的 Session 在儲存後有變動（同 `reviewSections`），或有新 Session 或晚到 Session 對應到它。
     - 新 Session 對應段落的規則：新 Session 與段落引用的某筆 Session 有關聯（`continues`／`related`，任一方向，權重 2），或改過同一個檔案（權重 1）。每項證據的權重平均分給它指向的段落；指向超過 3 段的證據（例如各段都有 Session 改過的 CHANGELOG、package.json）太常見，不算數。每筆新 Session 只對應到得分至少 0.5 的前 3 段（同分時依頁面順序），只有弱證據的新 Session 列在 `unmappedSessions`；頁面已經引用的新 Session 不會對應到引用它的段落本身。只用關聯與檔案而不比對文字，結果可重現；整個對應只用兩次查詢。
     - `otherSections`（其餘段落的 `heading` 與字數）與 `size`（`sectionCount`、`maxSections`、`contentChars`、`maxContentChars`）讓 Agent 知道頁面版面與 8,000 字上限內還剩多少空間。
     - `sessions`：要核對段落背後的 Session 預覽，每筆只列一次並附 `reasons`（沒有就是新 Session；先列只是有變動來源的，再依完成時間列新 Session），共用 12,000 字預算。`unmappedSessions`：對不到任何段落的新 Session，只列 `id`、`title`、`completedAt`、`checkout`（3,000 字內），讓 Agent 判斷要不要新增段落。新 Session 或被引用的 Session 有改動檔案清單讀不懂時，回應帶 `unreadable: ["changedFiles"]`（對應到的段落可能不齊），清單讀不懂的那筆 `unmappedSessions` 也帶同樣的標示。
     - 晚到 Session 先處理，接著新 Session 由舊到新逐筆處理，每筆要嘛有預覽、要嘛列在 `unmappedSessions`（對不到段落的晚到 Session 也列在那裡），預算用完就停；`checkedThroughCandidate` 是最後一筆處理到的新 Session，它之前的新 Session 都已列出，處理完可拿它呼叫 `work_mark_knowledge_page_checked`。晚到 Session 沒有全部列出時不會列出新 Session，`checkedThroughCandidate` 省略，處理完這一批再讀一次。還有沒列出的（超過 60 筆或預算不足）時 `completeness` 為 `partial`（視窗 `page.contextSessions`），處理完再讀一次。
     - 已寫過的頁面沒有 `cursor`，儲存或標記檢查後的下一次讀取從這次停下的地方接著列，每筆剛好列一次。沒列完的確切筆數在 `notListed`：`waiting`（新的與晚到的）、`changedSources`（有變動而沒放下的引用來源），使用者要求整頁改寫時另有 `older`（沒顯示的較早紀錄，用 `work_search` 或 `work_list_sessions` 找）。晚到的還沒全部列出時，先不列新的：標記過新的位置，會讓它們變成晚到而再列一次。
     - 也回傳 `reviewToken`，和聚焦讀取一樣沿用頁面既有的涵蓋範圍（含已審查修訂），用於單段更新。
   - 若引用 Session 在頁面儲存後被修改、作廢或還原，`page.needsReview` 與 `page.reviewSections` 會列出受影響段落、來源 Session id／標題與原因（`source_updated_after_save` 只在內容改變時出現：標題、摘要、工作摘要、檔案、驗證、commit、分支、時間，或作廢／還原；後續 Session 的連結、證據與圖表作廢不算。其餘為 `source_voided_after_save`、`source_restored_after_save`、`source_missing` 或 `source_state_unknown`）。還原不代表已重新核對；Agent 必須在變動之後重新讀取、檢查目前來源，並帶那次讀取的 `reviewToken` 儲存新版本，標記才會清除。找不到頁面時回傳 `not_found`，並附 `reasonCode`、一句可照做的 `reason`、這個專案現有的 `existingSlugs`（依字母排序，最多 20 個，其餘以 `existingSlugsOmittedCount` 計數），以及可直接重試的 `suggestedSlug`：傳入的是本專案某頁的 id（`page_id_as_slug`），或編輯距離 2 以內最接近的現有／預設 slug（`slug_near_match`）。看起來像 id 但不是本專案頁面時為 `slug_looks_like_id`，從未要求過的預設頁為 `page_not_requested`（這時才用 `work_request_knowledge_page_update` 建立），其餘為 `page_unknown`；只有使用者要求新頁面時才建立自訂頁，不要為了錯字建立新頁。其他專案的頁面不會被比對或透露。
3. `work_save_knowledge_page`（`projectRoot`、`slug`、`idempotencyKey`、`sections`）：1–12 個段落、合計 8,000 字內；每段 `heading`、`content` 與 `sourceSessionIds`（寫入的每段最多 20 個；完整儲存與單段更新可送最多 200 個，伺服器保留完成時間最新的 20 個，同時間以 id 較大者為新，並以警告代碼 `sources_dropped` 與 `droppedSources` 回報被略過的 id：鍵是請求裡第幾段，值是那一段 `sourceSessionIds` 裡的第幾個，都從 0 起算；Web 手動編輯仍以 20 個為上限）。沒有來源支持的段落內容必須正好是「資料不足」且不列來源。引用的 Session 不存在、已作廢或屬於其他專案時回傳 `invalid_sources`，`sources` 用同樣的格式指出是哪幾個。同一個 `idempotencyKey` 重試回傳 `duplicate: true`；同一個 key 帶不同的段落內容時回傳 `idempotency_conflict`，不寫入任何內容（比對的是遮蔽後要保存的段落，所以含敏感資料的重試仍算重複）；用來比對的版本讀不懂時另帶 `cause: "unconfirmed"`。敏感資料會先遮蔽。
   - 選填 `reviewToken`（schema 34 起）：帶入撰寫依據的那次 `work_get_knowledge_page_context` 的 `reviewToken`。頁面在那次讀取之後又被儲存過（Agent 或 Web）時回傳 `version_conflict`（`baseVersion`、`currentVersion`），不寫入任何內容，Agent 要把修改套到目前版本。`version_conflict` **不帶新的 `reviewToken`**（它沒顯示任何內容），回條帶 `next: "work_get_knowledge_page_context"`、`changed`（那個版本之後被取代、新增或刪除，而且這次請求也有送的段落：`sections`、`upsertSections`、`removeHeadings` 各自的位置，從 0 起算）與 `changedElsewhere`（其他有變動的段落數；0 也會列出，版本已不可考時兩者都省略），Agent 把這些段落的標題當下一次聚焦讀取的 `headings`，再用那次的 `reviewToken` 以 `upsertSections` 只重做自己的修改；要整頁儲存（`sections`）就先整頁重讀；`invalid_review_token` 不帶新 token。儲存後，那次讀取沒有顯示的 Session（放不下而沒列出，或在讀取之後才完成）仍算新資料，兩種 mode 都一樣：審查位置只推進到第一筆沒顯示的 Session 之前，下一次 `review` 從那裡接著給。`review` 由舊到新給，所以接在最後顯示的那筆之後；`full` 給的是最新的一段，這段之前還有沒顯示的新 Session 時位置不動，這次顯示過的 Session 下一次會再出現。不是這個頁面讀取所產生的 token 回傳 `invalid_review_token`。同一個 `idempotencyKey` 的重試先判斷為 `duplicate`，不會變成衝突。
   - `reviewToken` 還要仍然代表這一頁：讀取之後頁面內容換過（例如匯入換成另一份，版本號相同也一樣）或問題改過，或 token 是別的資料庫發的（含還原備份之後），回傳 `invalid_review_token`。涵蓋位置（時間與 Session id）要是這一頁的讀取可能產生的位置：不晚於頁面已保存位置、不帶 id 的位置（沒有 id 代表同一時間的 Session 全部算在內），或同專案、未作廢、完成時間相符的某筆 Session。時間或 id 被改過、時間與 id 對不上、或指到已作廢的 Session 時回傳 `invalid_review_token`（`reason`、`fix`：重讀 `work_get_knowledge_page_context`），不寫入任何內容；版本檢查先於這項，過期的 token 仍是 `version_conflict`。讀取後進度已被別人往前移、而 token 的位置所指的 Session 已不在時，照「進度被改過」處理：內容照存，位置不動，回應帶 `warnings`。帶 token 的儲存不會讓涵蓋位置倒退（取 token 位置與頁面目前已審查位置中較晚者）。單段更新也做同樣的檢查，涵蓋位置維持不變。
   - 不帶 `reviewToken` 的完整儲存仍會寫入，但不檢查版本，也不推進涵蓋位置：頁面保持儲存前已審查的位置（新頁面是空的），Agent 沒讀過的 Session 仍算新資料；回應帶 `warnings` 提醒。Web 手動編輯會把頁面位置移到儲存當下。這是使用者自己的檢查：系統沒有把儲存前完成的 Session 給任何人讀過；之後不把它們算成新資料。例外照存下的內容判斷：存下的引用讓先前確認無關的紀錄變得相關時，那些紀錄會再列出（編輯前頁面已經引用、而且核對之後沒改過的除外，使用者拿掉這種引用不會讓它重新列出）；晚到而且相關、還沒列出的紀錄仍會列出；核對之後改過（含核對之後才收到）的引用，拿掉引用後仍相關就列出一次。沒有讀取證據，所以每段的來源核對基準只會維持或變成「不明」：這段的標題（去空白後不分大小寫）在舊版本與這次存下的頁面（遮蔽後）各恰好出現一次，而且這段引用的來源都是舊版本那一段原本就引用的，才沿用那一段的基準（只改內容或只刪引用時，來源更新的提醒照舊）；同一個標題在新舊任一頁出現超過一次時，認不出哪一段是前身，這些段落一律沒有基準；改名、把引用搬到另一段、引用以前沒引用過的來源、新增段落或新頁面，這一段也沒有基準，引用來源一律回報 `source_state_unknown`，直到帶 `reviewToken` 重新讀取後儲存。這條規則只看標題，認不出內容換過：一段的內容整個換成另一件事，或兩段互換標題，只要標題在新舊頁各出現一次、引用的來源是原本的子集，基準照樣沿用，原本「來源已更新」的提醒可能因此消失。所以儲存一律帶 `reviewToken`，提醒才準。
   - 來源核對（1.8.0 起）：是否要核對只看本機寫入的先後，不比時間。每段在本機記兩樣東西：這段內容知道來源到哪個修訂號，以及收進這段時就已經要核對的來源。引用的 Session 在那個修訂號之後內容有變（標題、摘要、工作摘要、檔案、驗證、commit、分支、時間、遮蔽、作廢或復原；連結、證據、圖表、只改檔案來源不算），或列在那份名單裡，就列入 `reviewSections`。帶 `reviewToken` 儲存時，被寫入的段落記的是那次讀取開始時的修訂號，所以讀取之後、儲存之前的修改仍會標記；沒被寫入的段落保留原狀。被寫入的段落若帶著這次讀取沒顯示的來源（`P′` 非空），而某個沒顯示的段落基準不明，這段基準也不明。匯出時每段的基準再降到不晚於它在本機要核對的任何來源（`min(C(σ), min T(s))`），所以匯出到另一台不會漏掉本機列出的來源。一次讀取只算它顯示過內文的段落：聚焦讀取沒顯示、而來源要核對的段落，在 `otherSections` 帶 `needsReview: true`，用這次的 token 寫入不會把它的來源當成核對過（逐個來源判斷：該段原本引用過的來源只看該段自己；新引用的來源，只要沒顯示的段落裡有要核對的就照樣標記），`version_conflict` 不發 token，要寫得重新讀取。Web 手動編輯是使用者看著目前內容寫的，記的是儲存當下的修訂號；不帶 `reviewToken` 的儲存沒有讀取證據，段落沿用或變成不明（規則見上一項，不明的段落一律回報 `source_state_unknown`）。清單、待處理、Web 頁面與 Agent 讀取用同一套判斷。「已作廢」「已復原」的原因名稱仍依各段的基準時間附上，只用來說明發生過什麼，不決定要不要標記。沒有讀取修訂號的舊 `reviewToken` 一律回傳 `invalid_review_token`，重讀即可。匯入收進來的頁面：本機內容相同的段落保留原狀；其餘段落裡，本機與匯出檔內容不同、匯出檔沒有該 Session，或匯出檔裡的內容時間不早於該段基準的來源，列為要核對。
   - 單段更新（schema 不變）：不帶 `sections`，改帶 `upsertSections`（1–12 段，格式同 `sections`）和／或 `removeHeadings`（1–12 個標題），並且必須帶 `reviewToken`；與 `sections` 互斥，同時帶或缺 `reviewToken` 都是輸入錯誤。`upsertSections` 以標題（去空白、不分大小寫）比對：已有同名段落就原地取代，否則附加在頁尾；頁面其餘段落維持已保存的內容。合併後的頁面才檢查上限（1–12 段、內容合計 8,000 字）。單段更新（含內容沒變的那條路）成功後**不回傳 `reviewToken`**：之後還要寫或要標記已審閱，先用 `work_get_knowledge_page_context` 再讀一次。一次改多段時，一次 `upsertSections` 送齊並帶 `checkedThroughSessionId` 最省（沿用舊的 `reviewToken` 再寫會得到 `version_conflict` 或 `invalid_review_token`，不寫入任何內容）。
   - 單段更新的結果：成功時 `outcome: "knowledge_page_saved"`，MCP 回傳精簡回條而不是整頁——`duplicate`、`next`（固定是 `work_get_knowledge_page_context`：再寫或標記前先讀一次）、`page`（`slug`、`version`、`status`、`newSessionCount`，有才帶 `needsReview`、`updateRequestsWaiting`）、`sectionChanges: { replaced, added, removed }`（`replaced`、`added` 是 `upsertSections` 裡的位置，`removed` 是 `removeHeadings` 裡的位置，從 0 起算；標題、內容與來源都與現行相同的段落另列在 `unchanged`，有才帶；相同且不需要來源核對的段落不會重存，若沒有其他變更就不建立新版本、`version` 不變，只有 `checkedThroughSessionId` 照常推進；重存來源已更新（`needsReview`）的相同段落，只有在會讓某個來源標記消失時才建立新版本；那次讀取沒顯示的段落，重存相同內容不會核對它，也不建立版本），有遮蔽時另有 `redactions`。完整儲存與 `work_request_knowledge_page_update` 也回傳同樣的 `page`，不回整頁；頁面內容用 `work_get_knowledge_page_context` 讀。`removeHeadings` 有頁面沒有的標題時回傳 `section_not_found`（`missing.removeHeadings`：沒有的是第幾個）；合併後超過上限時回傳 `page_limit_exceeded`（`code`：`no_sections`、`too_many_sections` 或 `too_much_content`，以及 `sectionCount`、`maxSections`、`contentChars`、`maxContentChars`，1.6.72 起另有 `splitSuggestion`），兩者都不寫入。token 過期仍是 `version_conflict`，涵蓋位置不合法是 `invalid_review_token`；同一個 `idempotencyKey` 重試回傳 `duplicate: true`，帶不同內容時回傳 `idempotency_conflict`。
   - 知識頁回條的代碼：`warnings` 有 `missing_review_token`（沒帶 `reviewToken`，沒有檢查版本）、`coverage_not_advanced`（新 Session 仍算新資料）、`progress_stale`（內容已存，但頁面的依據或進度在讀取之後變過，檢查位置沒有移動，請重讀；整頁儲存的原樣重送只回 `duplicate: true`，不會再帶這個警告）、`returned_not_listed`（同樣沒有移動：有重新變得相關的 Session 還沒列出，請重讀）、`unread_history`（第一次寫頁面時沒讀到的較舊 Session，筆數在 `unreadHistory`）與 `sources_dropped`。`invalid_review_token` 的 `code`：`token_missing`、`not_this_page`、`content_changed`、`question_changed`、`position_unknown`，都要重讀頁面、改帶新的 `reviewToken`。`invalid_cursor` 的 `code`：`not_a_finished_session`（不是這個專案已完成、未作廢的 Session）、`past_read`（晚於那次讀取列到的最後一筆）、`before_position`（早於頁面的檢查位置；不帶 `throughSessionId` 就能標記這次讀到的）。找不到頁面時 `next` 指出要用的操作；`invalid_page` 的 `code` 是 `needs_title_and_question`。
   - 頁面存著的段落讀不懂時，單段更新不寫入，回傳 `stored_value_unreadable` 與 `field: "sections"`；用 `sections` 送完整頁面。
   - `version_conflict` 沒有 `reviewToken`，照回條的 `next` 重讀頁面。重送同一請求的回條不帶 `redactions` 與 `unreadHistory`，其餘照頁面目前的狀態。
   - 拆頁提示（1.6.72 起）：頁面有 11 段以上，或段落內容合計 7,200 字以上（8,000 字的 90%）時，完整讀取、聚焦讀取、只讀待核對段落、完整儲存與單段更新的回條都另帶 `size` 與 `splitSuggestion`；只讀待核對段落原本就有 `size`，只多 `splitSuggestion`。`splitSuggestion` 有 `near`（`sections` 和／或 `content`，指出接近哪個上限）、`headings`（建議移到自訂頁面的段落，依字數由大到小最多 3 段，且不會是全部段落）與 `splitWith`（給 Agent 的一句指引）；儲存的回條只有 `near` 與 `headings` 的段落數，標題要再讀一次頁面。沒接近上限時這些欄位都不出現，回應大小不變。超過上限被拒絕時也帶 `splitSuggestion`；整頁 `sections` 超過 12 段或 8,000 字時的參數錯誤訊息同樣如此。伺服器不會自己拆頁。接近上限只是提示：存檔仍然成功時照常維護，不提出拆頁。只有這次需要的存檔因上限被拒（`page_limit_exceeded`，或整頁 `sections` 超過上限的參數錯誤）時才處理，順序是：Agent 先刪掉已不再回答頁面問題的內容（已完成的項目、被後來工作推翻的事實），這是正常維護；仍然成立的文字不刪減、不合併。整理後仍放不下，才問使用者，同意後用 `work_request_knowledge_page_update` 建立自訂頁面（新的 `slug`、`title`、`question`），把段落存到新頁，再用 `removeHeadings` 從原頁移除。上限本身不變。
   - 空自訂頁提示（1.6.75 起）：讀取一個所有段落都是「資料不足」（或沒有段落）的自訂頁時，回應另帶 `emptyPageHint`，請 Agent 告訴使用者可以在 Web 的知識頁刪除這一頁。預設頁、已要求更新的頁面或有內容的頁面都不帶。Agent 沒有刪除知識頁的工具；刪除只在 Web UI（`DELETE /api/knowledge-pages/:id`）。
   - 單段更新不推進 Session 涵蓋範圍（新 Session 仍是新的）、不移動檢查游標，也不回答任何更新請求（`updateRequestsWaiting` 不變）；要推進就用完整儲存或 `work_mark_knowledge_page_checked`，也可在單段更新帶選填 `checkedThroughSessionId`：驗證規則與 `work_mark_knowledge_page_checked` 相同（同專案、未作廢、已完成的 Session，且不得早於頁面目前的檢查位置），同一個 `idempotencyKey` 的重試帶它時也會套用；游標早於頁面目前的檢查位置時（`work_mark_knowledge_page_checked` 回 `invalid_cursor`），單段更新照存內容、不推進，回條的 `warnings` 說明；讀取之後頁面依據或進度變了也一樣，不論有沒有帶游標。通過時與段落寫入在同一個交易內推進游標，回條的 `status` 與 `newSessionCount` 已是推進後的狀態；游標不合法時回傳 `invalid_cursor` 且不寫入任何內容。沒帶且仍有新 Session 時，回條的 `warnings` 提醒涵蓋範圍沒有推進。取代與新增的段落以 token 的讀取時間更新來源核對基準（讀取之後才變動的來源仍會標記），沒動到的段落保留原本的基準與標記。

```json
{
  "projectRoot": "C:\\work\\assistant",
  "slug": "pitfalls",
  "idempotencyKey": "assistant-pitfalls-2026-09-27",
  "sections": [
    { "heading": "建置順序", "content": "先建置 shared packages 再跑 apps 的測試。", "sourceSessionIds": ["<session-id>"] },
    { "heading": "部署", "content": "資料不足", "sourceSessionIds": [] }
  ]
}
```

4. `work_mark_knowledge_page_checked`（`projectRoot`、`slug`、`reviewToken`，以及要推進游標時的 `throughSessionId`）：Agent 評估新資料後確認頁面答案不必改變時，帶上讀取該批 Session 的 `reviewToken`（必填）與最後一筆實際檢查的 Session id。`throughSessionId` 不能晚於那次讀取交代到的最後一筆新 Session，否則回傳 `invalid_cursor`，不寫入；使用者要求更新的頁一次只列最新 60 筆，較舊的還沒列出時不能標記到最新一筆，要先帶憑證儲存整頁，再讀取就會由舊到新列出（單段更新的 `checkedThroughSessionId` 相同）；沒帶 `reviewToken`、讀取之後頁面內容或問題改過、或不是這一頁的 token，回傳 `invalid_review_token`，不寫入任何內容。只有晚到 Session 時不帶 `throughSessionId`，游標不動。單段更新不回傳 `reviewToken`，自己做完之後要標記，先再讀一次。頁面存著的段落讀不懂時不標記、游標不動、更新請求留著，回傳 `stored_value_unreadable` 與 `field: "sections"`（和單段更新相同）；先告訴使用者，再用 `work_save_knowledge_page` 儲存整頁。已審查修訂只推進到 `reviewToken` 那次讀取的位置。游標只會向前移動：讀取仍然有效時，早於頁面目前檢查位置的 `throughSessionId` 回傳 `invalid_cursor`，不寫入；不帶它時游標不動。同時回答那次讀取列出的更新請求（`page.updateRequests`），其他請求留著。此操作不建立版本、不改內容、不清除 `needsReview`。MCP 回傳精簡回條：`page` 只有 `slug`、`version`、`status`、`newSessionCount`，有才帶 `checkedThrough`、`sourcedThrough`、`needsReview`、`updateRequestsWaiting`，不含段落（`checkedThrough.sessionId` 超過 64 字元時改為 `sessionIdOmitted: "too_wide"`）；REST 與 Web 沒有這個操作。有新資料數量會從頁面儲存時間與檢查游標兩者較新的位置之後計算。若頁面需要來源核對，仍須處理 `needsReview` 並儲存新版本。

儲存後頁面狀態為「最新」。完成這次更新或檢查的工作時，finalize 帶 `maintainedKnowledgePages`（頁面 slug），這筆 Session 就不算那幾頁的新資料；如果它之前還有其他尚未檢查的 Session，游標不會移動，避免把那些 Session 蓋掉。頁面存著的段落讀不懂時也不移動，那一頁列在回條的 `unresolved`（`list: "maintainedKnowledgePages"`、`code: "sections_unreadable"`），工作本身照常存檔。之後完成的未作廢 Session（驗證狀態為 `in_progress` 的開始紀錄不算，改成完成後才以完成時間計入）會標示 `has_new_data`（「有新資料」）並累計 `newSessionCount`；這是待評估提示，不會自動要求重寫。`work_get_context.pendingRequests.knowledgePages` 會立即列出明確更新請求或 `needsReview` 的頁面，並在至少 3 筆新 Session 累積後列出新資料頁；最多列 10 頁，`morePagesWaiting` 是清單之外還有幾頁等著更新（清單已列完時不出現）；排序先是明確更新請求（請求早的在前），再是來源需要核對，最後是新資料頁，後兩類都是最久沒存的在前。頁面狀態還沒跟上紀錄時附 `knowledgePagesCompleteness`（`pending` 與原因），此時不給 `morePagesWaiting` 與新資料筆數，清單可能漏頁；狀態還不能讀時只列有更新請求的頁。門檻設為 3，是為了避免單一日常 Session 就打斷 Agent，同時讓短批次工作能及時觸發 review。`work_finalize_session` 在這個專案有頁面收到更新請求，或有頁面的檢查位置之後已有至少 3 筆新 Session 時，於 `next` 回傳代碼 `knowledge_page_maintenance`（只需要來源核對、或只有晚到 Session 的頁不觸發），頁名與原因由 `work_get_context.pendingRequests.knowledgePages` 讀取。`work_get_context` 指定專案時會帶 `knowledgePages`（已撰寫頁面的渲染內容，每頁 1,500 字、合計 4,500 字內，截斷時 `truncated: true`）。知識頁分頁顯示 `checkedThrough.completedAt`（或尚未檢查時顯示內容涵蓋時間），讓人看見最近檢查到的 Session 時間點。Agent 讀取 `work_get_knowledge_page_context` 的 Session 後，若答案不變，使用 `work_mark_knowledge_page_checked` 回報已檢查到哪筆 Session；並回答那次讀取列出的更新請求；游標只向前移動，不建立版本、不改內容、不清除來源核對提示。若已引用的來源 Session 後來被修改、作廢或還原，頁面另帶 `needsReview: true` 與 `reviewSections`；`work_get_context` 的來源 id 與核對明細各最多列 8 筆，額外的來源數量分別以 `sourceSessionIdsOmittedCount`、`omittedSourceCount` 與原因彙整，完整細節由 `work_get_knowledge_page_context` 提供。還原來源不會自動清除核對提示，必須檢查並儲存新頁面版本。MCP 沒有刪除知識頁的工具。

`work_get_knowledge_page_context` 的整份回覆沒有上界（12,000 字元的預算只管 Session 預覽，不計每筆的 `checkout`，所以 worktree 名稱再長也不會少列）；帶 `query` 或 `headings` 的聚焦讀取比較小。

## `work_update_knowledge`

維護既有的 explicit Knowledge。必須傳入該筆資料所屬 tracked project 的 `projectRoot`；policy gate 會在讀取 Knowledge 前先執行。可以更新 `title`、`body`、`kind`、`tags`、`references`、`appliesTo` 或 `status`，`confirm: true` 表示檢查後仍然有效（更新最後確認時間、清除「需要檢視」，「可能過時」也會重新從這個時間計算），其中 `status: "archived"` 會將內容從預設 active 搜尋與 Graph 隱藏，`status: "active"` 可以恢復。每次建立、更新、封存或恢復都會保存不可變的前後狀態快照，供 audit history 追溯。換掉的內容可能是使用者寫的時，回條以 `replaced` 與 `notes` 說明。這不是刪除操作，也不會讀取 source、handoff 或 Git。

```json
{
  "projectRoot": "C:\\work\\assistant",
  "knowledgeId": "knowledge-id-from-work_record_knowledge",
  "title": "Updated title",
  "body": "Keep the confirmed explanation current.",
  "tags": ["architecture", "maintained"],
  "references": ["README.md#project-recording-policy"],
  "status": "active"
}
```

恢復（`status: "active"`）已被取代的 Knowledge 時，若取代鏈上任何一層後繼版本仍是 active（`supersedesId` 直接或逐層指向它），更新會被拒絕，回傳 `{ "outcome": "rejected", "reason": "superseded_by_active", "knowledgeId", "successorId" }`，不寫入任何變更；請改更新後繼版本，或先封存它。這項檢查在寫入鎖內重查。更新現在也在單一交易內完成。

「知識 → 條目」提供同樣的編輯、封存與恢復操作；預設只顯示 active Knowledge，切換狀態篩選即可查看已封存內容。

## `work_get_knowledge_history`

查詢單筆 Knowledge 的不可變 audit history。只需要 `knowledgeId`（Knowledge id 跨專案唯一）；`projectRoot`（或 `projectId`）可省略，給了不是這筆所屬的專案回 `not_found`。所屬專案的政策閘門在讀取任何 Knowledge 欄位前執行；結果會依最新到最舊回傳建立、更新、封存或恢復事件，包含 `before`、`after` 與 `changedFields`（`after.writer` 是寫入者：`user`、`agent` 或 `system`；只改狀態的事件與舊版本留下的沒有），另有 `feedback`（最新到最舊的確認與推翻，附 Session id 與標題；被撤回的確認也列出並帶 `reversedAt`，不計入 `evidence` 的確認數）。兩者都是分頁物件 `{ items, completeness }`，第一次讀取另帶 `total`（全部頁面合計的筆數，`feedback` 的含已撤回的），`limit` 為每頁筆數（1–200，預設 100）；還有下一頁時該清單帶 `completeness`（`partial` 與 `nextCursor`），讀完則省略。把 `nextCursor` 當 `cursor` 再呼叫一次，回傳 `outcome: "knowledge_history_page"`、`list`（`history` 或 `feedback`）與那份清單的下一頁。同一毫秒內的 audit 依寫入順序排列。既有 audit 功能加入前建立的 Knowledge 不會被猜測補造歷史，會從下一次變更開始留下快照；unregistered、paused、ignored 專案會安靜回傳 `outcome: "skipped"`。

`view` 決定回傳多少（預設 `full`，即上一段的完整歷史；REST 只有完整歷史）：

| `view` | 回傳 | 用在 |
| --- | --- | --- |
| `current` | `{ outcome: "knowledge_current", project: { id, name }, knowledge }`，`knowledge` 是現行一筆與可信度訊號；不讀任何稽核事件，讀取量與歷史長度無關。帶 `cursor` 會被拒絕 | 「現在的做法是什麼、適用在哪裡、要不要複查」 |
| `changes` | `{ outcome: "knowledge_changes", knowledgeId, changes }`，新到舊；每個事件只有 `id`、`action`、`occurredAt`、`changedFields` 與這些欄位的 `before`、`after`（建立事件的 `after` 是初始完整內容）。沒有改到的欄位（例如只更新確認時間時的正文）不在回應裡。內容讀不出來的事件照列、照算，帶 `unreadable: true`，沒有 `before` 與 `after`。分頁與 cursor 和 `history` 相同；沒有歷史的舊資料回空清單。第一頁帶 `total`（全部事件數），之後的頁不帶 | 「上次改了什麼」（`limit: 1`） |

```json
{ "knowledgeId": "<Knowledge id>", "view": "current" }
```

「知識 → 條目」每筆記錄的「更多」選單都有「變更歷史」，顯示同一套前後快照。

## `work_get_graph`

以 read-only 方式建立 deterministic graph。節點來自 tracked project 的 Project、finalized Session、explicit Knowledge、attached Evidence 與 changed-file metadata；每條邊都帶 `provenance`：資料中已存在的 `contains`、`changed_file`、`has_knowledge`、`has_evidence` 與 `session_link` 是 `recorded`。傳 `includeDerived: true` 時，另加 `derived` 的 `co_changed` 邊：已載入的兩個檔案被至少 `coChangeMinSessions`（預設 3，範圍 2–20）筆未作廢 Session 一起修改（改動超過 20 個檔案的 Session 不計），`reason` 寫出次數；每次最多 300 條，不計入 `maxEdges`。不會讀取 source／handoff／Git，也不會推測語意相似度或因果關係。可用 `projectRoot`、`projectId` 與 `limit` 限定範圍；未授權專案會安靜略過。

```json
{
  "projectRoot": "C:\\work\\assistant",
  "limit": 50
}
```

回傳包含 `nodes`、`edges`、`sourceProjectIds` 與 `sourceSessionIds`，可供後續視覺化或其他 Agent context 使用；目前不包含自動產生的 LLM graph 摘要。

每次呼叫是同一條走訪的一頁：先依 ID 順序列出範圍內的 Project，再依完成時間由新到舊列出每個 Session 與它的 changed files、Knowledge（由新到舊）、Evidence（由舊到新）與 Session 關聯，最後列出沒有有效 Session 的 Knowledge（掛在 Project 下）：先逐一列出仍掛在作廢 Session 下的 Knowledge，再列出沒有引用 Session 的 Knowledge（由新到舊）。Knowledge 只能引用同一專案的 Session（1.8.0 的 migration 61 起由資料庫強制；升級時會清除舊資料裡引用其他專案 Session 的連結，這些 Knowledge 改為沒有引用 Session）。不帶 `cursor` 就是第一頁。`pageSize`（或舊名 `maxNodes`）是一頁的節點上限，預設 180、最少 3、上限 500；`maxEdges` 是一頁的非關聯邊上限，預設 360、最少 2、上限 1,000；`limit` 是一頁的 Session 上限，預設 50、上限 200。`session_link` 邊不算在 `maxEdges` 內，判斷關聯候選與走過作廢 Session 共用一個以節點上限為準的計量，用完時這一頁 `completeness.reason` 是 `work_budget`，頁面可能較短，甚至沒有節點（例如一個 Session 有大量指向作廢 Session 的關聯，或連續超過一頁計量的作廢 Session 都沒有 Knowledge）；這時照常帶 `cursor` 讀下一頁。

回傳 `completeness`：還有下一頁時是 `{ state: "partial", reason, nextCursor }`，把 `nextCursor`（也放在頂層的 `nextCursor`）原樣以相同的 `projectRoot`／`projectId` 傳回 `cursor`；`complete` 表示走訪結束。`truncation.nodesTruncated`／`edgesTruncated` 恰好在 `partial` 時有一個為 `true`，說明這一頁是被節點還是邊的上限截斷。`totalNodes`、`totalEdges`、`totalNodesByKind` 只在第一頁回傳；有 Session 的檔案清單讀不懂時，同一頁的 `unreadableSessions: { changedFiles }` 說明有幾筆，這幾個數字可能少算那些清單裡的檔案。同一個節點可能在後面的頁再出現一次（例如一個 Session 的關聯跨頁），請依 `id` 合併；邊的另一端不在已載入的圖裡時（例如它的專案在走訪途中被暫停），略過這條邊；每個 Session 的 `contains` 邊與每個專案層 Knowledge 的 `has_knowledge` 邊都會送到。`pageInfo` 是 `{ unit: "sessions", phase, pageSize, hasNext }`，`phase` 是下一頁從哪個階段開始（`projects`、`sessions`、`project_knowledge`）。`includeDerived` 的 `co_changed` 只由這一頁的 Session 推導。

cursor 換了專案範圍、來自其他資料庫（例如還原之後）或來自 1.8 之前的版本時，回傳 `{ outcome: "invalid_cursor", reason }`；不帶 `cursor` 重新開始。Web UI 會合併已載入頁面並透過 Graph viewport virtualization 控制 DOM 數量。

1.8 的行為變更：不帶 `cursor` 的呼叫不再是「每個專案最新 `limit` 個 Session 的單次子圖」，而是走訪的第一頁，所以第一頁可能比 1.7 少；要完整資料就沿 `nextCursor` 讀到 `complete`。`pageInfo.offset` 已移除，新增 `completeness`；後續頁不再回傳 totals；最後一頁的兩個截斷旗標都是 `false`。

`work_get_graph` 的一頁沒有字元上界（`pageSize`、`maxEdges`、`limit` 限的是個數）；調小這些參數會讓回覆變小。

## `work_get_graph_path`

唯讀。傳入兩個節點 id（來自 `work_get_graph`，例如 `session:<id>`、`file:<projectId>:<path>`），以 BFS 找最短路徑，回傳每一段的邊與白話理由（例如「Session「A」修改了 src/x.ts」）。長度相同時優先經過具體關係，最後才經過「專案包含」。已記錄的關係（`contains`、`changed_file`、`has_knowledge`、`has_evidence`、`session_link`）在搜尋過程中直接從資料庫讀取，不受 `work_get_graph` 預設每專案 50 筆 Session 的顯示範圍限制，所以經過較早 Session 的路徑也找得到；一次搜尋最多讀 1,000 筆候選關係（有效或無效都算，例如連到已作廢 Session 的關聯；每個新節點都由一筆候選找到，所以節點數不會超過這個額度加 2），兩端共用同一份額度。檔案的 Session 從路徑投影 `session_paths` 的索引讀取，再逐筆以 Session 自己的紀錄核對。`includeDerived: true` 時也可以經過推導的「一起修改」邊：至少 3 筆未作廢的 Session（每筆不超過 20 個檔案）同時修改了兩個檔案；讀到第 3 筆就成立，用同一份額度；找到路徑後，理由裡的次數另外從兩個檔案的全部 Session 算出，不受額度限制。節點不在範圍內或找不到路徑時回傳 `found: false` 與原因。答案沒有被證明時，回應會多一個 `completeness`，`reason` 也說明原因：`partial` 是搜尋用完額度（`unresumable.window` 為 `graph.pathSearch`，`examined` 為已讀的候選數），這時一定是 `found: false`，不是「兩者沒有關係」的證據，請縮小範圍（傳 `projectId`）或改用比較接近的兩端再查；`pending` 是檔案索引沒有涵蓋這些專案的全部紀錄（`completeness.reason`：`behind` 還沒追上最新寫入、`rebuilding` 建立中、`skipped` 有讀不懂的紀錄、`newer_version` 由較新版本寫入），這時的 `found: false` 同樣不是證據，`found: true` 的路徑是真的，但可能有更短的路徑，共同修改的次數也可能更多。`behind` 與 `rebuilding` 稍後再查即可。沒有 `completeness` 欄位代表搜尋已證明答案：`found: false` 就是確實沒有路徑，`found: true` 就是最短路徑；`found: true` 的路徑一定是真的。

選擇新增唯讀工具，而不是在 `work_get_graph` 加上 `pathFrom`／`pathTo`：`work_get_graph` 是可分頁的大量輸出，路徑查詢則是一次性的小結果；分開讓兩者的參數與回傳形狀都保持單純。

## 報告提煉：使用者只需要自然語言

「報告」頁的「請 Agent 整理這份報告」只會在中央 SQLite 建立一筆 pending request，不會由 WorkLog 反向啟動或綁定 Codex、Claude。使用者接著在目前的 Agent 對話輸入：

```text
請處理我剛在 Work Intelligence 建立的報告提煉請求。
```

也可以不開 Web UI，直接說「幫我整理這週的 Work Intelligence 報告」。沒有待處理的請求時，Agent 會用 `work_request_report_synthesis` 自己建立一筆（範圍與去重規則和頁面按鈕相同；MCP 不帶時區，日期依 server 時區）。每筆請求記住建立時的時區（`request.timeZone`）：Web 建立的請求用瀏覽器的時區，`work_get_report_context` 依這個時區取來源 Session，與 Web 報告一致。請求也保存建立時算出的日曆，之後的 context 與儲存都用它，不再查時區規則。儲存的摘要帶同一個 `timeZone` 與日曆的識別 `calendarKey`（請求也帶；時區名稱只是標籤，判斷是不是同一群組要比 `calendarKey`）；版本群組以專案範圍、期間、起訖日與日曆識別，所以同一段日期在台北與 UTC 各有一份目前版本，新摘要記下它取代了同群組哪些版本（1.8.0 起）。1.8.0 之前建立的請求沒有日曆，摘要省略 `timeZone`；`work_retry_report_synthesis` 可帶 `timeZone` 為這類請求重新計算日曆，省略時用 server 時區。metadata 回補也一樣：沒有待處理請求時，Agent 會用 `work_request_metadata_backfill` 建立；沒有缺口時回傳 `metadata_backfill_not_needed`（`scannedSessions`）。一筆回補請求最多收最新的 500 個 Session；回條的 `notCollected` 是同一範圍現在仍缺資料、但不在這筆請求裡的筆數，只算記錄中的專案。同一個 key 重送、遇到已有的請求時也用同樣的算法現算。

建立、重試與取消這兩種請求的回條大小固定有上限：`request` 有 `id`、`status`、`scopeType`、`projectName`、時間、`failureReason`、`sourceSessionCount`，報告請求另有 `period` 與 `range`。專案名稱與失敗原因最多 200 個 JSON 字元，截斷時帶 `projectNameTruncated`、`failureReasonTruncated`；超過 64 字元的 id 不顯示，改帶 `idOmitted: "too_wide"`；認不得的狀態或時間顯示 `other`。回條不列來源 Session 的 ID，也不帶 `projectId`、`timeZone`、`calendarKey`：請求的完整欄位用 `work_list_report_synthesis_requests`、`work_list_metadata_backfill_requests` 讀，來源 Session 用各自的 context 讀。同一個 `idempotencyKey` 已屬於其他範圍的請求時回 `idempotency_conflict`，不建立請求，改用新的 key。

Agent 會自行完成以下 implementation detail，使用者不需要知道工具名稱、requestId、JSON 或呼叫順序：

1. 找到最新的 pending report synthesis request。
2. 取得該期間與專案範圍的 deterministic report context。
3. 依 `report-synthesis-v5` contract 直接從來源 Session 產生按工作寫的整理（一件工作一個 `highlights` 區塊，分段的粒度隨日／週／月／季／年或自訂區間長度），語言跟著顯示語言：中文時預設繁體中文；英文時依序用既有報告的語言、使用者的語言、英文。改了顯示語言，已連線的 Agent 要重新連線才會看到。
4. 將摘要、Agent／model／prompt metadata 與每個結論的 `sourceSessionIds` 回寫。

按工作寫的整理（`promptVersion` 為 `report-synthesis-v5`）這樣填：

- 一件工作一個 `highlights` 區塊，同一筆 Session 只能屬於一個區塊
- `decisions` 是明確做出的選擇與記錄下來的理由；`risks` 只放記錄本身無法確定的事，沒讀到的來源也算
- `themes`、`verification`、`comparison`、`nextSteps` 是空陣列
- 每件工作的狀態、未結項、之後發生的事和沒有被引用的來源由 Work Intelligence 依記錄算出，不要寫進文字
- 請求存著的來源清單讀不懂時不儲存，回 `stored_value_unreadable` 與 `field: "sourceSessionIds"`，請求維持原狀；context 的 `notice` 已先說明。請使用者取消這個請求，再建立新的。
- 不符合以上形狀時回 `report_summary_blocks_invalid`，不儲存任何內容，並一次列出所有要改的地方

內容要求：

- 期間、專案範圍與一句話結論
- Verification：`passed`、`failed`、`in_progress`、`not_run`、`not_supplied` 必須分開；報告的 `totals` 不含開工記錄，進行中的工作看 `inProgress`，不要寫成已完成
- 不生成未來計畫；每個主要結論可追溯至來源 Session

Agent 不得把「有 changed files」當成 Git commit，也不得從不足的 context 推測；沒有證據時要明確寫 `資料不足`。報告依日／週／月／季／年的時間尺度重新聚類，呈現成果、工作主題、決策、驗證與當下限制；不按日期寫流水帳，也不新增來源未提供的未來計畫。

若早上已完成一次提煉、下午又有新 Session，在「報告」頁按「重新產生這份報告的整理」即可建立新 request。上一版摘要會保留到新的 Agent 摘要完成，再由新版本取代；每次回寫都保留歷史版本，pending request 沒有 Agent 處理時也不會遺失。報告頁、知識頁面與 metadata 回補區塊在請求待處理或處理中時，每 5 秒重新檢查一次狀態（分頁不在前景時暫停），Agent 完成後會自動載入結果並提示，不需要手動重新整理。

如果 Agent 在取得 Context 後中斷，WorkLog 不會讓舊 Agent 在稍後覆蓋新結果。processing 請求從 Agent 最後一次讀取 context 起超過 30 分鐘會自動標記為可重試，分頁讀取的每一頁都重新起算（1.8.0 起）；已失敗的請求不再交出 context；報告頁會顯示失敗原因與「重試這次整理」，重試會建立新的 pending attempt 並保留舊請求歷史。MCP Agent 遇到逾時或中斷的 request 時，也應先使用 `work_retry_report_synthesis`，再取得新的 report context。尚未逾時的 processing request 不允許平行重試，以避免重複產生報告。一個請求只會被重試一次（1.8.0 起）：對同一個請求再次重試，不論先後或兩個 Agent 同時，都不建立新請求，回傳 `duplicate: true` 與第一次重試建立的請求，接著對那個請求取得 context 即可。回條的 `previousRequestId` 是被重試的請求；只有失敗或取消的請求可以重試，其他狀態回傳 `report_synthesis_retry_rejected` 與目前的 `status`（`processing` 表示仍在處理）。

如果使用者不想繼續目前的 pending／processing 提煉，報告頁可以「取消這次整理」，也可以由 Agent 在自然語言請求中自行取消；取消只停止該次 Agent attempt，既有 deterministic report、摘要與歷史版本都保留。取消後的 context／save 操作會被拒絕，重新提煉會建立新的 request。歷史摘要清單可以移除任一版本（1.8.0 起含目前版本，Web 會先確認）；移除目前版本後，由它沒有取代的最新版本接手。

### 報告提煉與 metadata 回補的請求 operation

使用者不需要知道下列名稱；Agent 依上面的流程自行呼叫。所有請求都只限 tracked 專案範圍，`requestId` 最多 200 字元。

| Operation | Dispatcher | 參數與回應 |
| --- | --- | --- |
| `work_list_report_synthesis_requests` | `work_read` | 可選 `period`、`date` 或成對的 `from`／`to`（最長 366 天）、`projectId`、`scopeType`、`status`、`requestId`、`cursor`、`limit`；回傳 `outcome: "report_synthesis_requests"` 與新到舊（`requestedAt`，同一時刻依進入這個資料庫的順序）的 `items`。只用游標讀：每頁放到回應約 24,000 字元為止（至少一筆），`limit` 只能把一頁壓得更少，上限由最輕的一筆推出；單筆放不進一則回應時縮短文字並帶 `textTruncated: true`，裁法與 `work_list_sessions` 相同；`completeness.state` 是 `partial` 時，把 `completeness.nextCursor` 當作 `cursor` 再讀，直到 `complete`。`requestedAt` 建立後不會改，所以翻頁途中請求開始、完成、取消或新增，一直符合篩選的請求都恰好出現一次。`total`（符合篩選的精確筆數）只在第一頁回傳。每筆只帶 `sourceSessionCount`，來源 Session 由 `work_get_report_context` 讀。`page`、`pageSize` 會被拒絕，錯誤訊息指向 `cursor`／`limit`；換篩選或換資料庫的游標回 `invalid_cursor` |
| `work_get_report_context` | `work_write_idempotent` | `requestId`，以及 `cursor`（上一頁的 `completeness.nextCursor`）、`limit`（1–474）與 `maxCharacters`（12,000–24,000，預設 24,000）；把 pending 請求推進為 processing，回傳 `report_context`（一頁來源 Session 與各自的 evidence；第一頁另有報告區塊與 coverage，見下方「報告讀取」） |
| `work_save_report_summary` | `work_write_idempotent` | `requestId`、`title`、`executiveSummary`、`themes`、`highlights`、`verification`、`comparison`、`risks`、`decisions`、`nextSteps`（目前狀態／未結項）、`sourceSessionIds`、`generatedByAgent`、可選 `generatedByModel`、`promptVersion`；成功回傳 `report_summary_saved`（`summary.id`、`summary.sourceSessionCount`、`duplicate`，有遮蔽時加依類型計數的 `redactions`；不回傳內容，存下的文字在報告頁或 REST 讀），同一個已完成請求重送不再寫入，回 `duplicate: true`，表示先前已發布過、這次送的內容沒有寫入；要發布新內容就建立新的請求；不能儲存時回傳 `report_summary_request_not_ready` 與 `status`（`failed`、`cancelled`：先重試；`completed`：發布的版本已被移除，建立新的請求）；任一區塊（themes、highlights、verification、comparison、risks、decisions、nextSteps）引用的 Session 不在頂層 `sourceSessionIds` 時，不儲存任何內容並回傳 `report_summary_sources_incomplete`（`incompleteBlocks`：每一段裡有缺的區塊位置，從 0 起算，例如 `{ "themes": [0, 3] }`；`missingSessionCounts`：同一順序，各缺幾個），請求維持可用。缺的 ID 由 Agent 比對自己送出的區塊與頂層清單得出，補上（或自區塊移除）後以同一個 `requestId` 重送 |
| `work_cancel_report_synthesis` | `work_write_idempotent` | `requestId`；pending／processing 請求回傳 `report_synthesis_request_cancelled`（重複取消為 `duplicate: true`），其他狀態回傳 `report_synthesis_cancel_rejected` 與目前的 `status`；既有報告與摘要不變 |
| `work_preview_metadata_backfill` | `work_read` | 可選 `projectRoot`（先通過專案政策閘門）、`cursor`、`limit`；回傳 `backfill_preview`：tracked 專案中驗證缺少或為 `not_run`、或 changed files 空白的 Session `items`，由新到舊（完成時間）。只用游標讀：每頁放到回應約 24,000 字元為止（至少一筆），`limit` 只能把一頁壓得更少，上限由最輕的一筆推出；單筆 Session 本身就放不進一則回應時，依 `changedFiles`、`changedFileChanges`、`changedFilesProvenance` 的順序保留放得下的最長前段（`changedFilesCount` 等三個計數是原本的筆數），仍放不下才由最長的文字開始縮短並帶 `textTruncated: true`；`completeness.state` 是 `partial` 時，把 `completeness.nextCursor` 當作 `cursor` 再讀，直到 `complete`。`total`（符合篩選的精確筆數）只在第一頁回傳；沒有 `totals` 或 `truncated`（1.8.0 起；Web 的回補區塊另有計數）。每筆以 `projectRoot` 指明專案，不帶 `projectId`。帶 `projectRoot` 時專案在頂層出現一次（`project { id, name }`）。`page`、`pageSize` 會被拒絕 |
| `work_list_metadata_backfill_requests` | `work_read` | 可選 `scopeType`、`projectId`、`status`、`requestId`、`cursor`、`limit`；回傳 `outcome: "metadata_backfill_requests"` 與新到舊的 `items`，游標規則與 `work_list_report_synthesis_requests` 相同；每筆只帶 `sourceSessionCount` |
| `work_get_metadata_backfill_context` | `work_write_idempotent` | `requestId`、`cursor`、`limit`；回傳 `metadata_backfill_context`：`request`（帶 `sourceSessionCount`）與仍有缺口的 Session `items`，依請求建立時存下的順序。只用游標讀：每頁放到回應約 24,000 字元為止（至少一筆），`limit` 只能把一頁壓得更少，上限由最輕的一筆推出；過大的單筆 Session 與 `work_preview_metadata_backfill` 裁法相同；`completeness.state` 是 `partial` 時，把 `completeness.nextCursor` 當作 `cursor` 再讀，直到 `complete`；翻頁途中補上其他 Session，一直有缺口的 Session 都恰好出現一次。讀取會把 pending 請求推進為 processing；不帶 `cursor` 讀取時，來源 Session 都沒有缺口請求才完成，完成後第一頁帶 `notCollected`（請求以外還缺幾筆）。清單是空的不等於完成：暫停中專案的 Session 不會列出，但缺口還在，請求保持進行中。1.8.0 起不再回 `resolvedSessionIds`、`sourceSessionIds` 與 `truncated`。已取消的請求回傳 `metadata_backfill_request_not_ready`。只是缺口清單，不可從筆數或文字推測 changed files |
| `work_apply_metadata_backfill` | `work_write_overwrite` | 可選 `requestId`，以及 1–100 筆 `updates`（每筆欄位同 `work_update_session_metadata`，但不含 `appliedKnowledgeIds`／`contradictedKnowledgeIds`）；每筆各自通過 policy gate，回傳 `backfill_applied` 回條（見下方「回補與匯入的回條」；同一個 `sessionId` 第二次以後列為失敗）；專案範圍的請求只寫入該專案的 Session，其他專案的項目列在 `failures.not_found`，同批其餘照常寫入；所有缺口補齊時請求才完成。整批要讀的 Git 在寫入之前逐筆讀完，寫入期間不啟動 Git；讀完到寫入之間專案被暫停、忽略、搬移或刪除時（窗口是整批讀 Git 的時間），該專案的項目列在 `skipped`，不寫入；只有 Git 授權設定改掉時，沒有問 Git 的項目照常寫入，問過 Git 的項目（送了 commit 縮寫）列在 `failures.commit_unconfirmed` |
| `work_cancel_metadata_backfill` | `work_write_idempotent` | `requestId`；pending／processing 請求回傳 `metadata_backfill_request_cancelled`（重複取消為 `duplicate: true`），其他狀態回傳 `metadata_backfill_cancel_rejected` 與目前的 `status`；既有 Session metadata 不變 |

## `work_preview_handoff_import` / `work_import_handoffs`

歷史 handoff 匯入採兩階段流程。預設掃描 tracked project root 下的 `.openspec/handoffs`（含子目錄）Markdown 文件；也可以傳入 `handoffDirectory`、`excludePaths` 與 `maxFiles`。preview 是唯讀 dry-run，會列出每個來源檔案的標題、日期、Verification、changed files 數量、是否可匯入與排除原因。

只有明確找到 `complete`、`accepted`、`resolved`、`done` 或 `implemented` 等完成狀態的 handoff 會標成 `eligible`。`blocked`、`pending`、`planning-only`、缺少明確完成狀態、無法讀取的文件都會保留在 preview，但不會被自動建立 Session。不是一般檔案的項目（例如命名為 `*.md` 的具名管道 FIFO、socket、裝置）不會被讀取，以 `decision: "excluded"`、`reason: "not_regular_file"` 列出；超過 4 MiB 的檔案同樣不讀取，以 `decision: "error"`、`reason: "unreadable"` 列出。記錄的日期不在日曆上（例如 2 月 30 日），或沒有記錄日期而檔案修改時間超出 UTC 0000–9999 年時，Session 沒有可存的時間，以 `decision: "excluded"`、`reason: "invalid_date"` 列出，`detail` 引用那個日期或時間；修正 handoff 裡的日期後重新預覽即可匯入。找不到 handoff 目錄時會回傳空 preview，不會掃描 project root 以外的 parent workspace。

確認 preview 後，將選取的 `sourcePaths` 傳給 `work_import_handoffs`。套用會保存 raw handoff snapshot、解析到的日期／Verification／changed files，並使用穩定 idempotency key；同一個來源檔案重試只會回傳 `already_imported`，不會建立重複 Session；檔案現在算出的內容與匯入時送出的不同時，原因是 `changed_since_import`，一樣不匯入（只改檔案修改時間不算；升級前匯入的一律是 `already_imported`）；匯入過的紀錄已永久刪除時，原因是 `record_deleted`，同樣不再匯入。Importer 不會執行測試或 Git commit；沒有在 handoff 中找到 changed files 時，Session 仍可匯入，但會保留 metadata 缺漏訊號供 Agent 後續用 `work_update_session_metadata` 補回。

REST 對應端點是 `GET /api/imports/handoffs/preview` 與 `POST /api/imports/handoffs`。Dashboard「管理 → 匯入舊紀錄」的「找找看有沒有」會使用同一套 preview → 勾選 → 套用流程。


## 回補與匯入的回條

`work_apply_metadata_backfill` 的 MCP 回應只有代碼、計數與位置，不回 Session、不回剩餘項目清單，也不回送出的內容。位置是 `updates` 裡從 0 起算的索引；「代碼 → 位置」的物件沒有內容時整個省略。

- `requested` 是送出的筆數，`updated` 是寫入的筆數；其餘每個位置恰好出現在 `failures` 或 `skipped` 的一個代碼下。
- `failures`：`duplicate_session`（同一個 `sessionId` 第二次以後）、`not_found`、`invalid_path`（路徑空白、在專案外、不是檔案，或 `renamed` 缺 `previousPath`）、`commit_unconfirmed`（`git.commitSha` 無法確認）、`stored_value_unreadable`（存著的檔案清單讀不懂，不能合併；以 `changedFilesMode: "replace"` 送完整清單）、`failed`（其他錯誤；只重送這一筆一次）。錯誤的原句只有 REST 回應有，MCP 不提供，這是刻意的。
- `skipped`：有原因時以原因為代碼（`project_changed`：專案設定在呼叫期間改變，重送這一筆即可；`worktree_not_followed`、`ambiguous_checkout`：由使用者在專案設定處理），否則是專案狀態（`paused`、`ignored`、`unregistered`）。已作廢的 Session 照常寫入 metadata，不會列在這裡。
- 寫入成功但需要看一下的項目：`timestampWarnings`、`gitOmitted`、`privateTagWarnings`（`unclosed`、`stray`）、`changedFileChangesFollowUp`（`change_status_missing`），代碼的意思與 `work_update_session_metadata` 相同；`redactions` 是整批加總。內容用 `work_get_session` 讀。
- 帶 `requestId` 時另有 `request`（`id`、`status`、`completedAt`）、`remaining`（仍有缺口的筆數）與 `remainingReadWith`（用 `work_get_metadata_backfill_context` 讀是哪些）；請求存著的工作清單讀不懂時數不出還剩幾筆，不給 `remaining` 與 `remainingReadWith`，`request` 帶 `unreadable: ["sourceSessionIds"]`；請求完成時再加 `notCollected`，是這個請求沒有收進來、現在仍缺資料的筆數，不為 0 就告訴使用者，並再建一筆請求。請求已取消時回 `metadata_backfill_request_not_ready` 與 `request`；請求所屬的專案不在記錄中（暫停、忽略或已刪除）時整批不寫入、請求狀態不變，回 `skipped` 與專案狀態。

`work_import_handoffs` 回 `imported`：`selected` 是送出的 `sourcePaths` 筆數，`imported` 是匯入的位置數；其餘每個位置恰好出現在 `skipped` 或 `failures` 的一個代碼下。指到同一個檔案的多個位置算同一個檔案的結果（`sessionIds` 只列一次）。

- `sessionIds` 是新建的 Session id，最多列 100 個，其餘計入 `sessionIdsOmitted`；用 `work_list_sessions` 找。
- `skipped` 的代碼就是預覽的原因（`excluded_by_user`、`blocked`、`pending`、`planning_only`、`no_explicit_completion`、`invalid_date`、`already_imported`、`changed_since_import`、`record_deleted`、`unreadable`、`not_regular_file`）；細節用 `work_preview_handoff_import` 讀。已匯入過的檔案另把既有 Session 的 id 列在 `existingSessionIds`（最多 100 個，其餘計入 `existingSessionIdsOmitted`）。
- `failures`：`not_found`（路徑不在專案的 handoff 目錄裡或檔案不存在；重新預覽）、`failed`（寫入時出錯；重送這些路徑一次，原句只有 REST 回應有）。
- 專案不是 tracked 時回 `skipped` 與 `projectStatus`。

## 版本化架構圖

`diagrams`／`work_attach_diagram` 支援 `kind: "architecture"`、`formatVersion: 1` 與 JSON 字串 `source`。新增寫入只接受明確指定的原生格式與版本；歷史 Mermaid 僅讀取／匯入並顯示原始碼。完整欄位、限制、冪等與資料生命週期見[架構圖格式](architecture-diagram-format.md)；Agent 先讀 `work-intelligence://agent/architecture-diagram-v1`。


## 報告讀取

`work_get_report` 的 `view` 預設為 `agent`，`maxCharacters` 為 12,000–60,000，預設 24,000。`work_get_report_context` 只有一種形式，每則回應最多 24,000 字元：`maxCharacters` 為 12,000–24,000，預設 24,000；`view` 與 `maxHandoffCharacters` 會被拒絕，全文用 `work_get_session` 讀。1.8.0 起兩者都以游標分頁，不再接受 `sessionPage`、`maxSessions`、`evidencePage`、`maxEvidence`（`evidencePageSize` 只留在 REST 報告與 Web 的頁碼清單）。

- 一頁是一段來源 Session，每個 Session 帶自己的 evidence。頁面裝到 `maxCharacters` 為止：取能放進預算的最長前綴，至少一個 Session。`completeness.state` 為 `partial` 時，把 `completeness.nextCursor` 當 `cursor` 再讀，直到完整為止；每個仍然有效的來源只列一次。`limit` 只能把一頁壓得更少（`work_get_report` 最多 131，`work_get_report_context` 最多 474）。
- 第一頁（不帶 `cursor`）另有整期報告區塊：totals、comparison、projects、risks、decisions、notes、trends、spanning、inProgress 等；`work_get_report_context` 的第一頁也帶 coverage。帶游標的頁面只有該頁的來源（`work_get_report` 的 outcome 為 `report_page`），報告區塊請保留第一頁的那份，或重讀第一頁。伺服器不保存分頁狀態。
- `work_get_report` 依期間內的完成時間由新到舊列出來源；`work_get_report_context` 依請求建立時保存的順序列出，已作廢或不再符合範圍的 Session 略過不列。讀到一半時有 Session 被作廢，後面的頁仍從游標所在位置接續，不會重複或跳過其他來源。
- 每一頁的讀取成本只跟該頁大小有關，與它是第幾頁無關（不使用 OFFSET）。
- Session 只給 ID、標題／摘要預覽、完成時間、驗證狀態與 `truncatedFields`；完整內容用 `work_get_session` 讀。evidence 只以 `sessionId` 指向同一頁的預覽，不重複標題與專案名稱。
- 報告區塊內 projects 與 risks 的 `sourceSessionIds` 最多列 8 筆，其餘數量為 `sourceSessionIdsOmittedCount`；完整來源在各頁。報告區塊太大時，從 notes、decisions 起依序刪去條目，數量記在 `projection.budgetOmitted`；有總數的清單（notes、decisions、待確認決策、進行中的工作）記的是總數減去列出的筆數。單一 Session 的 evidence 本身就超過一頁時，該頁只放它一個 Session，並保留放得下的最長前綴，其餘筆數記在 `projection.budgetOmitted.evidence`，用 `work_get_session` 讀完整內容。省略的項目不可當成已驗證。
- `projection.readWith`：`source` 是讀單一 Session 的工具，`details` 是讀完整報告的工具，其餘每個鍵都是 `details` 的參數，照抄就讀到同一份報告：`view: "full"`、原查詢的期間（日／週／月是 `period` 加該期間第一天的 `date`，自訂期間是 `from`／`to`，所以跨日後再讀也不會變成今天的期間），以及原查詢有給的專案（`projectId`）與證據篩選。每一頁都有。`work_get_report_context` 只有 `source`。
- coverage 的 requestSnapshotAt／requestedSessions 是建立請求時的範圍，eligibleSessions／unavailableSessions 是目前政策檢查結果，currentPeriodAsOf／currentPeriodSessions 是本次即時期間統計。
- `work_get_report` 的 `view: "full"` 不套用字元預算，一次回傳完整報告與所有 evidence，不帶游標。REST 基本報告不使用 Agent 預覽；REST 的報告 context 仍依 `limit` 分頁並帶原始 handoff（`maxHandoffCharacters`）。
- `work_get_report_context` 的請求與專案文字（名稱、資料夾、時區等）太長時會縮短並帶對應的 `…Truncated`，太寬的 id 省略並標示 `…Omitted: "too_wide"`；來源 Session 的 id 太寬時仍列出該 Session 的預覽並標示 `idOmitted`，所以每個來源還是恰好列一次。

寫作指南 URI 為 work-intelligence://agent/worklog-report-writing/SKILL.md，按語言讀 references/en.md 或 references/zh-TW.md；只在生成／修訂報告或摘要時載入。報告整理使用 report-synthesis-v5。

固定來源整理版的頂層 sourceSessionIds 可引用最多 10,000 筆；每個 block 維持最多 100 筆引用。超過上限需分開報告並揭露範圍，不能宣稱完整覆蓋。保存時重新檢查來源仍為 tracked 且未作廢。

一般 context 的 pendingRequests.reportSynthesis 每個請求最多提供 5 個 sourceSessionIds，並以 sourceSessionIdsOmittedCount 表示額外數量；完整固定來源由報告 context 分頁取得，保存的請求不受這個預覽上限影響。

報告 context 的 report 保留目前期間的統計及診斷；其中 sessions、completedWork、sourceSessionIds 與 evidence 改為選取的固定來源頁。其他欄位不能當作固定請求的完整來源證據，整理的實質主張只能引用已完整讀取且屬於該請求的來源 Session。
