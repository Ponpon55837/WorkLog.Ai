# REST API

API 預設綁定 `127.0.0.1:3210`，只給本機 Web UI 與本機 client 使用。正式模式用同一個 port 提供 `apps/web/dist` 與 API；同源請求（帶或不帶 `Origin`）都由 `Host` loopback 檢查保護，不需要 CORS。`Host` 必須是 loopback 名稱加上 server 實際監聽的 port（或 `WORK_INTELLIGENCE_ALLOWED_ORIGINS` 內某個 origin 完全相同的主機與 port；origin 省略 port 視為該 scheme 預設的 80／443；預設 port 的 origin 也接受沒有 port 的 `Host`（例如 TLS proxy 後方），其餘沒有 port 的 `Host` 視為 80），否則回 421；不同源且未列入白名單的 `Origin` 回 403。所有寫入要求 `Content-Type: application/json`，並先通過 project policy。

正式模式的 Web 靜態檔使用 SPA fallback；`index.html` 不快取，Vite 雜湊 assets 可長期快取。CSP 禁止 inline／eval script，限定外部資源為同源（Vue 動態版面需要的 style attribute 另行允許）；另設 `X-Content-Type-Options`、`Referrer-Policy` 與禁止 frame 嵌入的標頭。靜態請求會拒絕 dot-segment、編碼後 traversal 與解析到 Web 根目錄之外的 symlink。

日期參數（`from`、`to`、`date`）是某個 IANA 時區的日曆日期。1.8.0 起 Sessions 列表（含游標模式）、時間軸、工作熱度、熱點檔案、未結項列表與 ID、工作報告與報告匯出都接受 `timeZone`（IANA 名稱，例如 `Asia/Taipei`；固定 offset 如 `+08:00` 或不認得的名稱回 `400 invalid_input`），Web 一律送瀏覽器的時區；不帶時用 server 所在機器的 IANA 時區。區間的起訖與每天的分桶都由同一份「每天開始的時刻」計算（依 IANA 規則，日光節約那天是 23 或 25 小時），所以列表與計數一致。回應標出實際使用的時區：時間軸、熱度、熱點一律帶 `timeZone`，Sessions 與未結項只在有日期篩選時帶，報告沿用 `timezone`。帶游標的讀取，cursor 綁定區間算出的起訖時刻：換了日期或時區（起訖時刻因此不同）回 `invalid_cursor`；兩個時區在這段期間的起訖時刻完全相同時，是同一個清單，cursor 照樣接受。建立報告提煉請求（`POST /api/reports/synthesis-requests`）也接受 `timeZone`：請求建立時存下這個時區（回應 `request.timeZone`），之後的重試與 Context 都用存下的時區、不看呼叫者；1.8.0 之前建立的請求沒有存時區，依 server 時區讀取。每個讀取的日期區間都依它的規則檢查（時間軸、熱度、報告各有最長天數與必填端點，篩選類的區間兩端可省），schema 與 store 用同一條規則（core `resolveCalendarRange`）；store 拒絕的區間同樣回 400，`details` 帶 `{ field, issue }`（`not_a_date`、`missing`、`inverted`、`too_long`）。

分頁形狀（1.8.0 起）：回應本身是一份清單時，清單與 `completeness` 在頂層；回應是一筆記錄或含多份清單時，每份會分頁的清單以 `{ items, completeness }` 內嵌在自己的欄位下（例如 Knowledge history 的 `history`／`feedback`），頂層的 `completeness`（若有）只說明整個回答背後的掃描是否讀完。帶 `cursor` 的呼叫只回傳它接續的那份清單，`total` 與其他附帶資訊只在第一頁。REST 一律帶 `completeness`；MCP 只在不完整時帶。

本文提到的 `work_*` MCP 名稱是 operation id；目前 MCP `tools/list` 公告四個 dispatcher，呼叫時要依 [MCP 工具參考](mcp-tools.md) 將 operation 與輸入包進 dispatcher envelope。

## 收尾與未結項

`POST /api/work/finalize` 與 MCP finalize 共用驗證：`resolvedOutstandingItemIds` 只接受本次已確認完成的同專案 pending 項目；`supersededOutstandingItemIds` 只用於本次非空 `workSummary.nextSteps` 明確取代的舊項目。同一個 id 不能同時出現在兩個陣列、有 `supersededOutstandingItemIds` 時 `nextSteps` 不能是空的、同一個 Knowledge id 不能同時在 `appliedKnowledgeIds` 與 `contradictedKnowledgeIds`、`startedAt` 與 `completedAt` 都提供時 `startedAt` 不能較晚；違反時回傳 200 與 `{ outcome: "rejected", code, field, ids?, reason, fix }`（`code` 為 `both_lists`、`superseded_without_next_steps`、`knowledge_applied_and_contradicted`、`started_after_completed`），什麼都不寫入，和 `idempotency_conflict` 一樣不是 HTTP 錯誤。`git.commitSha` 的前綴（7–64 位十六進位）會在寫入時解析成完整 OID，解析不了則回 `commit_not_found`、`commit_ambiguous` 或 `commit_unresolvable`（`field` 為 `git.commitSha`），規則見 `docs/mcp-tools.md`。已保存過的 `idempotencyKey` 重送不受影響：不寫入任何資料，`resolvedOutstandingItemIds`、`timestampWarnings`、`privateTagWarnings`、`redactions` 等「第一次寫了什麼」的欄位照第一次的回答，`outstandingItemWarnings` 與 `referenceWarnings` 只列第一次沒做成、現在仍沒做成的，附現在的原因，記錄作廢期間不列（`gitOmitted` 在記錄已有 commit 後不再帶，`startedAtSource` 只在寫入的那次帶），待辦與提醒（含 `continuedOutstandingItems`）照現在的狀態。每個陣列最多 200 個非空 id。狀態、逐筆 actor Session 稽核及 Session 在同一交易寫入；無效、已處理、作廢或跨專案 id 維持原狀並回傳警告，`outstandingItemWarnings.reasons` 逐 id 列出原因代碼。沒建立的關聯與沒記錄的 Knowledge 列在 `referenceWarnings`。兩者每筆都是 `{ id, list, code }`，`list` 是該 id 在請求裡的參數名，代碼與 MCP 回條的 `unresolved` 相同。輸入文字有未閉合的 `<private>` 標籤時，結果帶 `privateTagWarnings`（欄位路徑與次數，不含內容）。`timestampWarnings` 另帶順序相同的 `timestampWarningCodes`（`completed_long_ago`、`started_after_completed`、`long_segment`）。交接內容因[工作量上限](../SECURITY.md#敏感資料遮蔽)整份被遮蔽時，結果帶 `handoffMaskedWhole: true`（冪等重播照第一次的回答）。結果含兩種實際變更 id 與最多五筆 `relatedOutstandingItems` 提示（total／omitted、文字最多 400 字、來源標題 160 字）；提示排除本次新項目，排名不能作為完成證據。REST 回傳完整的 storage 結果（含完整 `session`），另可帶最多三筆 `knowledgeToReview`（appliesTo 直接點名本次變更檔案、由本次才第一次可能過時的 active Knowledge，只是提示）；MCP 則回傳不回顯請求內容的回條。完整規則見 [MCP 收尾說明](mcp-tools.md#work_finalize_session)。

同一把 `idempotencyKey` 在另一台電腦也用過時，`POST /api/work/finalize` 回 200 與 `outcome: "idempotency_conflict"`、`cause`（`which_record`、`record_not_here`、`record_deleted`）；`which_record` 另帶 `candidates: { items, total, deleted }`，`items` 最多 5 筆，`total` 是用過這把鍵的全部筆數，`deleted` 是其中已永久刪除、因此不列出的筆數（不計入 `total`）。判斷順序見 [MCP 工具](mcp-tools.md)的「一把鍵指的是哪一筆」。

`POST /api/work/finalize` 與 `PATCH /api/sessions/:id/work-summary` 的結果可帶選填的 `nextStepsWarnings`（`{ items: [{ index, category }], message }`，格式同 MCP）。只有儲存的 `nextSteps` 項目看起來是本次工作內的暫時狀態時才出現；`category` 為 `uncommitted`、`not_pushed`、`pending_merge`、`ci_running`、`phase_not_started`、`scope_exclusion`、`unverified_platform`、`deferred_to_user`（後三類是不需要動作的事實，應寫在 outcomes 或 verification）。判斷只靠關鍵字，可能誤判；伺服器不會刪除、改寫或拒絕項目。finalize 的冪等重播（`duplicate`）依現在保存的 `nextSteps` 判斷；work-summary 更新只在請求帶了 `nextSteps` 時才會檢查。

`POST /api/work/finalize` 完成開工記錄（同一個 `idempotencyKey`、原紀錄是 `in_progress`）時，沒送的 `changedFileChanges`、`changedFilesProvenance`、`externalSessionId`、`agentModel` 保留開工記錄已存的值（只留仍在 `changedFiles` 的檔案），送 `[]` 才清掉。`workSummary` 與 `events` 以這次送的內容為準，沒送就是空的。`PATCH /api/sessions/:id/metadata` 以 `changedFiles` 取代清單而沒送 `changedFilesProvenance` 時，仍列出的檔案保留原本的來源。

`POST /api/work/finalize` 與 `PATCH /api/sessions/:id/metadata` 列出的檔案（`changedFiles`、`changedFileChanges` 的 `path` 與 `previousPath`，finalize 另含 `baselineChangedFiles`）有一個是空白、含 U+0000、就是專案根目錄或在專案外時，整筆不寫入，回 `400 invalid_input`，`error` 寫出原因；路徑不合的會附上那個路徑，例如 `Changed file path must remain inside the tracked project root: ../a.ts`。MCP 的同名操作回同一句。handoff 的預覽與匯入也一樣：`handoffDirectory` 或 `excludePath`（匯入為 `excludePaths`）在專案外或就是專案根目錄，或 `handoffDirectory` 含 U+0000、不是資料夾時，回 `400 invalid_input` 與原因。

沿用的改名若舊路徑這次已涵蓋，只記為新增檔案；`changedFileChanges` 只送部分檔案時照送的存；`verification` 以完成時送的為準，沒帶 `gaps` 就沒有。取代檔案清單而沒送 `changedFileChanges` 時，仍列出的改名也保留舊路徑。

Session 的標題、摘要、工作摘要被別人換掉時（人改 Agent 寫的，或 Agent 改人寫的），原本的內容留成一筆 `note` 事件，`details` 是 `{ field, previous, replacedBy }`：`field` 為 `title`、`summary` 或 `workSummary.<段落>`，`replacedBy` 是換掉它的一方（`agent`、`web`、`import`），不是寫下原本內容的一方；標題的事件另有 `next`，而且每次修改都留。`POST /api/work/finalize` 的結果可帶 `replaced`（`{ field, author? }[]`），意思同 [MCP](mcp-tools.md#work_finalize_session)。

`POST /api/work/finalize` 與 `PATCH /api/sessions/:id/work-summary` 的結果也可帶選填的 `decisionsUnsaid`（0 起算的位置）：使用者決定裡還有一部分沒交代做了沒的那幾筆，格式與補法同 [MCP](mcp-tools.md#work_finalize_session)；全部交代了就不出現，也不會擋下存檔。`originUnsaid` 與 `placesAllChanged` 是這次送來的決定裡可能漏交代的位置（沒註明來源、列出的地方全是改過的檔案），意思相同，這裡只有位置，沒有問句。

`POST /api/work/finalize` 的結果另可帶選填的 `verificationGapsHint`（一行字串）：`passed` 且有 `verification.gaps` 但 `nextSteps` 為空，或 `passed` 沒有 `gaps` 而驗證文字提到未執行、未驗證時出現；只提示，不拒絕，冪等重播不帶。

## 錯誤回應與代碼

由 API 錯誤處理器回覆的錯誤會保留既有 `error` 文字，並新增機器可讀的 `code`；驗證細節有提供時會附在 `details`：

```json
{ "error": "Invalid JSON request body.", "code": "invalid_input" }
```

| HTTP 狀態 | `code` | 說明 |
| --- | --- | --- |
| 400 | `invalid_input` | JSON、查詢參數或輸入資料驗證失敗；request-target 不是以單一 `/` 開頭的路徑（包含 `http://…` 這種 absolute-form）。 |
| 403 | `origin_not_allowed` | 請求來源不在允許清單。 |
| 404 | `not_found` | 找不到 API 路由或一般資源。 |
| 409 | `conflict` | 一般資源狀態衝突。也用於修改一筆內容時間已是可記錄最後一刻（9999 年底，只可能來自匯入的檔案）的工作紀錄，沒有保存。 |
| 413 | `payload_too_large` | 請求或匯出資料超過大小上限。背景工作記憶體不足時改用 `backup_worker_out_of_memory`。 |
| 413 | `stored_value_too_large` | 這次寫入會讓某個已存內容超過匯入能接受的上限，什麼都沒寫；`error` 依請求語言說明欄位、大小、上限與做法；檔案清單要改用取代時，`changedFilesMode: "replace"` 與 `changedFiles` 在同一次請求一起送。 |
| 415 | `unsupported_media_type` | 寫入請求未使用 JSON 格式。 |
| 421 | `host_not_allowed` | `Host` 不在允許清單。 |
| 503 | `service_unavailable` | 服務暫時無法完成請求。 |
| 500 | `internal_error` | 未分類的伺服器錯誤；回應不會暴露內部錯誤內容。 |

以下端點使用較具體的代碼；其他欄位與狀態碼維持各端點原有定義：

| `code` | HTTP 狀態 | 說明 |
| --- | --- | --- |
| `database_busy` | 503 | SQLite 回報 `SQLITE_BUSY` 或 `SQLITE_LOCKED`；使用安全的資料庫忙碌訊息。 |
| `database_read_only` | 503 | 資料庫檔案、所在資料夾或磁碟唯讀（`SQLITE_READONLY`），這次寫入沒有保存；讀取仍可使用。 |
| `database_disk_full` | 507 | 磁碟空間不足（`SQLITE_FULL`，或檔案系統回報 `ENOSPC`），這次寫入沒有保存。 |
| `server_restart_required` | 503 | 另一個行程（較新版本）已把資料庫 schema 升級到這個 server 不認得的版本；為避免舊程式寫出舊格式資料，所有寫入（POST／PATCH／DELETE，含匯入與刪除）在同一個 SQLite 寫入鎖內被拒絕、沒有保存。這個版本仍讀得動的讀取照常回答；讀不動的（查到新版改掉的表或欄位）也回這個代碼。請重新啟動 Work Intelligence server（`error` 為「資料庫 schema 已更新，請重新啟動 Work Intelligence server。」）。 |
| `backup_unavailable` | 409 | 備份功能或備份檔案目前不可用。備份清單／建立回應仍保留 `outcome` 與 `reason`，並附加 `code` 和相容用的 `error` 欄位。 |
| `project_not_found` | 404 | 專案資料轉移、重新指定位置或刪除操作找不到 URL 或輸入指定的專案。 |
| `invalid_bundle` | 400 | 可攜式匯入檔與所選匯入範圍不相符或無效。 |
| `unsupported_schema` | 400 | 可攜式匯入檔的 schema 版本不受支援。讀得到版本時先看版本，所以檔案還有別的錯時也回這個；沒有版本或版本不是數字時回 `invalid_input`。上傳檔案是逐列讀取的：在讀到版本之前就遇到超過單筆上限的值時，先回「太大」。 |
| `backup_worker_out_of_memory` | 413 | 背景工作（匯入／預覽／匯出）處理的資料超過 worker 記憶體上限，這次請求沒有變更資料；改成分批（一次一個專案）處理。下一個請求會使用新的 worker。 |
| `invalid_project_deletion_confirmation` | 400 | 專案刪除確認內容未通過驗證。 |
| `project_name_mismatch` | 409 | 專案刪除確認名稱不相符。 |
| `import_plan_changed` | 409 | 帶了 `expectedPlanDigest` 的可攜式匯入，在套用時重新計算的計畫與使用者確認的預覽不同（另一個匯入先寫入了相同資料、本機相關資料在預覽後被改過、或選項不同）；沒有寫入、沒有建立匯入前快照，暫存檔保留。`error` 為「確認前資料已變動，匯入計畫與你看到的預覽不同，資料沒有變更。請重新檢視預覽後再確認。」重新預覽取得新的 `planDigest` 後再確認。 |
| `import_choices_required` | 409 | 可攜式匯入的計畫裡有兩邊內容不同、判斷不出先後的列，請求沒有帶 `choices`；沒有寫入、沒有建立匯入前快照，暫存檔保留。預覽的 `differences` 有筆數與 `digest`，選好每一邊後再匯入。 |
| `export_incomplete` | 409 | 可攜式匯出前的檢查發現有資料和它所屬的紀錄對不上（上層不在，或兩邊寫的專案不同），檔案會少資料；沒有產生檔案，也沒有改動資料。`details.incomplete` 依資料表列出 `table`、`count` 和最多 20 個 `ids`。請改用整份備份。 |
| `project_backup_failed` | 503 | 專案刪除前或可攜式匯入前無法建立必要備份；資料沒有變更。 |
| `project_delete_failed` | 500 | 專案刪除交易失敗，既有備份仍保留。 |
| `session_not_found` | 404 | Session 永久刪除找不到該 Session。 |
| `session_not_voided` | 409 | 只有已作廢的 Session 可以永久刪除。 |
| `session_cited_by_pending_cleanup` | 409 | 有仍待審核的未結項清理建議引用這個 Session 作為證據。升級與匯入會把這類舊建議標為 rejected，正常資料不會再遇到。 |
| `session_backup_failed` | 503 | Session 刪除前無法建立必要備份。 |
| `session_delete_failed` | 500 | Session 刪除交易失敗，既有備份仍保留。 |
| `report_unreadable` | 409 | 報告或它的呈現版本還在，但保存的內容不合目前的格式，讀不出來（例如匯入的舊資料）；與找不到報告的 404 `not_found` 分開。 |
| `knowledge_page_not_found` | 404 | 知識頁刪除找不到該頁。 |
| `knowledge_page_default` | 409 | 預設知識頁（`architecture`、`in-progress`、`pitfalls`）不能刪除。 |
| `knowledge_page_changed` | 409 | 知識頁刪除時，這一頁的版本數已不是確認時的 `expectedVersionCount`（確認之後又存了新版本）；沒有刪除任何內容。重新讀 `version-count` 並再次確認。 |
| `convention_limit_reached` | 409 | 這個專案已有 5 筆專案慣例；先取消一筆再設定。 |
| `project_repository_url_changed` | 409 | 專案的 repository 網址已不是請求帶的 `expectedRepositoryUrl`，即使目前的正好是這次要存的；沒有寫入。`details.repositoryUrl` 是目前的網址，沒有時為 `null`。 |
| `knowledge_fork_changed` | 409 | 「都保留」送來的清單和目前有效的規則不同（例如其中一條剛改版，或只剩一條），或其中一條的內容和送來的 `seenRules` 不同；沒有寫入。`details.ruleIds` 是目前的清單，重新讀取後再決定。 |
| `usage_timeout` | 504 | Agent 用量掃描超過 60 秒；縮小時間範圍或專案後再試。 |
| `usage_cancelled` | 499 | Agent 用量掃描已取消（客戶端中斷，或被較新的掃描取代）。 |
| `usage_failed` | 500 | Agent 用量掃描失敗；回應不含路徑或內部訊息。 |

`server_restart_required` 用 503 而非 409：這不是請求內容與資源狀態衝突，而是這個 server 行程暫時無法寫入，重啟後同樣的請求即可成功，與 `database_*` 一致。`database_busy`、`database_read_only` 與 `database_disk_full` 都不代表資料損壞，也不需要從備份還原；`error` 是固定文字，不含 SQLite 訊息或路徑。處理方式見[疑難排解](troubleshooting.md#資料庫忙碌唯讀或磁碟已滿)。

### 未知欄位一律拒絕

每個 REST JSON body 與整組送進 schema 的查詢參數都以嚴格模式驗證：schema 沒有定義的欄位（包含巢狀物件內的欄位）回 400，不會被默默丟掉。`details` 沿用既有的 zod flatten 形狀，並點名每個未知欄位：頂層欄位放在 `formErrors`，巢狀欄位放在其上層欄位的 `fieldErrors`。

```json
{
  "error": "Invalid session title payload.",
  "code": "invalid_input",
  "details": {
    "formErrors": ["Unknown field(s): extra. Unknown fields are rejected, not ignored."],
    "fieldErrors": {}
  }
}
```

欄位名稱來自請求，所以訊息只點名每個位置的前 10 個未知欄位，其餘以「and N more」計數。`details` 最多列 10 筆問題（`fieldErrors` 與 `formErrors` 合計），超過時 `formErrors` 另加一句「N more issue(s) are not listed.」，並點名最多 10 個沒有任何一筆被列出的欄位；10 筆的選法是每個欄位先各取一筆，再讓同一欄位的每種問題各取一筆。每個名稱、路徑片段與訊息中引用的值（時間原值、欄名）最多 64 個 UTF-16 單位，超過以 `…` 結尾，其中的控制字元與不成對的代理項顯示為 `�`；每則訊息最多 8,192 個單位（這是各項規則之下的兜底，不是它們的目標大小）。進入錯誤訊息的字串只有三種來源：固定字樣；呼叫者這一次送來的字串，且只經上述的 64 單位限長；本機已保存的資料，只以計數加固定指引出現，不引用內容。所以錯誤回應的大小不隨輸入變大。`POST /api/export` 的錯誤同上（1.6.26 起；匯出 body 改用同一個嚴格解析）。匯入與匯入預覽的拒絕是單一訊息（`error`），同樣不隨輸入變大：欄名與範例值最多 64 個單位；檔案裡有無法保存的時間時，每個欄位與種類一行，附筆數與一個範例值，最多 10 行，其餘欄位點名最多 10 個並計數。每個值的完整清單不在回應裡；檔案由尚未升級的資料庫匯出時，在那個資料庫升級（或執行 `db:repair-instants`）會逐一列出。只有 CLI 與 `pnpm start` 寫到終端機的內容（升級停止時的完整清單、`db:repair-instants`）會列出本機資料庫自己的每個值；MCP 行程送出的任何東西（instructions、工具回答、stderr）都不是終端機輸出，升級停止時只說有幾個無法保存的值與要執行的 `db:repair-instants`。一筆未知欄位問題帶「and N more」計數；超過第 10 筆問題的未知欄位，措辭用上面的 REST 說法，不含「Accepted keys」。MCP SDK 自己回答的協定層錯誤（未知的工具、資源或 prompt 名稱）會原樣回顯呼叫者送來的名稱，回應大小等於請求大小加固定字樣。

只讀取指定名稱的查詢參數的 GET 路由，不會看到其他參數；Shared schema 本身沒有改變，MCP 依舊以自己的規則拒絕未知參數（見 [MCP 工具參考](mcp-tools.md)）。

Web `ApiClient` 會把 HTTP 代碼與狀態放在 `ApiError` 上，並依 `code` 顯示目前介面語言（繁體中文或 English）的訊息；`network_error` 與 `malformed_response` 是 client 本地代碼，不會由 REST API 回傳。

所有 `code` 都是小寫 snake_case。專案與 Session 刪除代碼在 1.6.1（含）以前是大寫，新舊對照見 [CHANGELOG](../CHANGELOG.md)。

## 結果語意：HTTP 錯誤與 `outcome`

先看 HTTP 狀態，再看 body：

- **非 2xx：錯誤回應。** 常見代碼見上方兩張表。各路由在哪些情況回哪個狀態碼以該路由為準，這裡不逐一列出。例如未結項清理路由在 store 回 `outcome: "rejected"` 時改回 409 `conflict` 或 400 `invalid_input`，`details` 附上 `reason`。
- **2xx：結果物件。** 回 200 或 201，body 是該操作的結果。許多寫入操作把結果放在 `outcome`；對這些操作，目標不存在（`outcome: "not_found"`）與被 Project Policy 擋下的寫入（`outcome: "skipped"`，附上 `projectStatus`）都是 2xx 的 outcome，不是 HTTP 錯誤。例如 `PATCH /api/sessions/:id/void` 對不存在的 Session 回 200 與 `{ "outcome": "not_found", "sessionId": "<id>" }`。

這是 client 依賴的契約：Web 先依 HTTP 狀態判斷是否出錯，2xx 時再讀 `outcome`，例如作廢流程會分別處理 `not_found` 與 `skipped`。

> 回到 [README](../README.zh-TW.md)（[English](../README.md)）

| Method   | Route                                            | 用途                                                                                   |
| -------- | ------------------------------------------------ | -------------------------------------------------------------------------------------- |
| GET      | `/api/health`                                    | API/SQLite health；含 `sqlite: { version, walResetFixed[, fixedIn] }`                  |
| GET      | `/api/system/status`                             | 唯讀系統摘要：資料庫與備份資訊、SSE 連線數、Codex／Claude Code Agent 註冊及 skill／hook 狀態 |
| GET      | `/api/attention`                                 | 待處理清單：依固定順序逐頁列出，第一頁附總數與已收起的數量（詳見下節）        |
| GET      | `/api/dashboard`                                 | Dashboard counters + recent sessions（只計算 tracked 專案；不含事件總數 `recordedEvents`） |
| GET/POST | `/api/projects`                                  | 列出/加入 registry project                                                             |
| PATCH    | `/api/projects/:id`                              | 更新名稱、tracking status 或 `repositoryUrl`（只接受不含帳號／token 的 https 網址；`null` 或空字串移除）。可帶 `expectedRepositoryUrl`（表單打開時的網址，沒有網址為 `null`）：網址之後被改過時回 409 `project_repository_url_changed`，不寫入 |
| GET      | `/api/projects/:id/deletion-impact`              | 永久刪除前預覽（唯讀）：來源清單已經損壞、讀不出來的跨專案報告，刪除時會保留。回 `{ outcome: "project_deletion_impact", projectId, undeterminedReports: { items: [{ id, title, period, rangeFrom, rangeTo }], count } }`；清單最多 50 筆，`count` 是全部。專案不存在時回 `not_found` |
| DELETE   | `/api/projects/:id`                              | 先備份，再永久刪除專案與相關 WorkLog 資料；需傳入專案名稱確認                           |
| GET      | `/api/project-deletion-audits`                   | 列出不含內容的刪除時間、專案 id 與各類刪除筆數                                          |
| POST     | `/api/desktop/open-agent-setup`                  | 僅桌面 App 管理的後端：請 App 開啟 App 視窗的「Agent」分頁（body `{}`），回 202 `{ "ok": true }`；獨立執行回 404 `not_found` |
| POST     | `/api/desktop/language`                          | 僅桌面 App 管理的後端：告知 App 使用者在 Dashboard 選的語言（body `{ "locale": "zh-TW" \| "en" }`），回 202 `{ "ok": true }`；未知欄位或語系回 400 `invalid_input`；獨立執行回 404 `not_found` |
| POST     | `/api/desktop/open-port-settings`                | 僅桌面 App 管理的後端：請 App 開啟「連接埠」設定（body `{ preferences?, route? }`），回 202 `{ "ok": true }`；獨立執行回 404 `not_found` |
| POST     | `/api/system/pick-folder`                        | 在本機叫出作業系統的選擇資料夾視窗，回傳選到的路徑（body `{}`）                        |
| GET/POST | `/api/backups`                                   | 列出資料庫備份／立即建立備份（POST body `{}`）                                         |
| DELETE   | `/api/backups/:fileName`                         | 刪除一份備份（body `{}`；檔名須是備份清單中的名稱，找不到回 404）                      |
| POST     | `/api/export`                                    | body `{}` 匯出整份 SQLite 快照；帶 `projectIds` 時匯出所選專案的可攜式 JSON（見下方）      |
| GET      | `/api/export/projects`                           | 每個專案的工作記錄（含其中已作廢幾筆）、Knowledge 與知識頁筆數，不論有沒有在記錄                             |
| POST     | `/api/export/preview`                            | body `{ projectIds }`：匯出這些專案會有的筆數、少掉的跨專案關聯與手動改過的報告份數     |
| POST     | `/api/import/preview`                            | 驗證可攜式 JSON 並預覽新增、略過、衝突與路徑轉換，不寫入資料                           |
| POST     | `/api/import`                                     | 依合併策略將可攜式 JSON 的非衝突資料寫入目前資料庫                                     |
| GET      | `/api/import/history`                            | 本機最近 10 次匯入的時間與各類筆數                                                     |
| GET      | `/api/sessions`                                  | Worklog session list（只含 tracked 專案）；可用 `q`、`projectId`、`from`／`to`（YYYY-MM-DD，`timeZone` 的日曆日、含頭尾）篩選，`voided=include`／`only` 顯示已作廢的 Session；`verification` 只列一種驗證結果（`passed`、`partial`、`failed`、`in_progress`、`not_run`、`not_supplied`，見下方「驗證結果篩選」）；`openItems=only` 只列還有下一步沒做完的 Session（見下方「還有下一步」）；`agent` 以完全相符篩選寫入該 Session 的 Agent 用戶端（例如 `claude-code`）。`q` 最多採用 8 個詞、每詞前 200 個字元，超過時回應帶 `warnings`（見下方「列表搜尋上限」）。回應另帶 `createdKnowledge`：這一頁每個 Session 是多少 Knowledge 的來源（以 Session ID 為鍵，不論 Knowledge 何時建立；沒有的 Session 不列），每個 ID 一次索引查找，與日期範圍無關（MCP 的 Session 清單沒有這個欄位） 游標模式（帶 `cursor` 或 `limit`）而且用了要逐筆比對的條件（`verification`、`openItems` 加 `agent`，或文字索引答不了的 `q`）時，一頁最多檢查 2,000 筆 Session，之後回 `partial`、`work_budget` 與 `nextCursor`：一頁可能少於 `limit`、甚至是空的，有 `nextCursor` 就繼續讀。頁碼模式不受影響。 |
| GET      | `/api/sessions/:id/adjacent`                     | 這筆 Session 在清單中的上一筆、下一筆與位置；篩選參數同 `/api/sessions`，見下方說明 |
| GET      | `/api/sessions/agents`                           | 回傳 `{ agents: string[] }`：tracked 專案未作廢 Session 中出現過的 Agent 用戶端（去重、排序），供 Web 篩選選單使用 |
| GET      | `/api/agent-reads`                               | 被動稽核：Agent 經 MCP 讀取時回傳過哪些紀錄（只含 tracked 專案與無專案的讀取），新到舊分頁；可用 `projectId`、`agent`、`page`、`pageSize`（1–100）。每筆含 `at`、`tool`、`agentClient`、`projectId`／`projectName`、`outcome`、`returnedCount`、`sessionIds`、`knowledgeIds`（只有 id，每種最多 50 個，超出以 `omitted*Count` 表示），以及選填的 `durationMs`（整數毫秒；schema 32 之前的紀錄沒有）、`responseChars`（MCP 回應字元數，UTF-16 code unit；schema 35 之前的紀錄沒有）與 `errorCode`（讀取失敗時的代碼：`invalid_input`、`database_busy`、`restart_required`、`internal_error`；失敗紀錄的 `outcome` 為 `error`，不含 id 與錯誤訊息。`work_get_knowledge_page_context` 找不到頁面時 `outcome` 為 `not_found`，`errorCode` 是原因代碼：`page_id_as_slug`、`slug_looks_like_id`、`slug_near_match`、`page_not_requested`、`page_unknown`）。保留 30 天且最多 5,000 筆 |
| GET      | `/api/agent-reads/stats`                         | 依工具彙整保留中的讀取稽核：`{ tools: [{ tool, count, errorCount, timedCount, p50Ms, p95Ms, maxMs, responseChars: { count, p50, p95, total }, errorCodes }] }`。`errorCount` 只計 `outcome` 為 `error` 的讀取；`errorCodes` 依代碼計數，也包含 not_found 原因代碼。`timedCount` 是有耗時的筆數，百分位採 nearest-rank，沒有耗時時為 `null`；`responseChars` 只計有記錄回應大小的筆數（`count`），百分位同為 nearest-rank，`count` 為 0 時 p50／p95 為 `null`、`total` 為 0；依 `p95Ms` 由大到小、再依 `count` 排序。可用 `projectId`、`agent`（完全相符）篩選，範圍與 `/api/agent-reads` 相同；參數無效回 400 `invalid_input` |
| GET      | `/api/sessions/:id/agent-reads`                  | `{ total, items: [{ at, tool, agentClient? }] }`：這個 Session 被 Agent 讀取回傳過的次數與最近 20 筆 |
| GET      | `/api/knowledge/:id/agent-reads`                 | 同上，對象為 Knowledge |
| GET      | `/api/sessions/:id`                              | Session detail、events、raw handoff。`links` 是分頁物件 `{ items, completeness }`：最早建立的 50 筆關聯（1.8.0 起依關聯建立的先後，不再依對方 Session 的完成時間）；還有更多時 `completeness` 為 `partial` 並帶 `nextCursor`。回應另帶 `nextStepStatuses`：依位置對應 `session.workSummary.nextSteps` 的每一項，每一項是 `{ status, closedBy?, closedBySession?, closedByReview?, closingDoubt? }`：`status` 為 `pending`、`completed`、`not_needed` 或 `unknown`（沒有未結項紀錄是這段文字），其餘欄位與 `GET /api/outstanding-items` 的項目相同；清單沒有項目時是 `[]`。MCP 的回應沒有項目時不帶這個欄位，也不帶 `closedByReview` |
| GET      | `/api/sessions/:id/links`                        | 接續 Session detail 的 `links`：`cursor`（上一頁 `completeness.nextCursor`）、`limit`（1–100，預設 50）；回應 `{ outcome: "session_links_page", sessionId, items, completeness }`。Session detail 的 `links` 是第一頁，另帶 `total`（全部頁面合計的筆數，和這一頁出自同一個快照），之後的頁不帶。順序是這台電腦收到關聯的順序（1.8 之前的關聯依記錄的建立時間）；匯入改寫關聯欄位不會改變它的位置，移除後再建立的關聯回到原位置，整段讀取期間一直有效的關聯只出現一次。每頁以一個查詢依序讀出兩個方向（這個 Session 建立的關聯與指向它的關聯）的有效關聯，另一端 Session 是否列出（專案是否追蹤中）在讀出後判斷：每頁最多判斷 `limit` 筆、再多讀一筆確認是否已到結尾，讀取量不隨關聯總數或不列出的關聯數增加；每頁在一個讀取交易內完成。所以指向未追蹤專案的關聯多時，一頁可能少於 `limit` 筆或沒有任何一筆，`completeness` 為 `partial`、`reason: "work_budget"` 並帶 `nextCursor`：從上一頁判斷到的位置繼續讀即可，整段讀取一定會結束。cursor 只含位置（一個整數），不含任何 Session ID 或時間；它也記錄讀取規則，換規則的 cursor 回 `other_query`。資料庫還原後舊 cursor 回 `invalid_cursor`（`other_database`）。Session 不存在或專案未追蹤回 404，cursor 屬於別的 Session 或亂寫回 200 `{ outcome: "invalid_cursor", reason }` |
| PATCH    | `/api/sessions/:id/metadata`                     | Agent 回填 changed files、verification、Git metadata，或補報用上的 Knowledge。`timestampWarnings` 另帶順序相同的 `timestampWarningCodes`（`completed_before_started`、`started_after_completed`、`long_segment`）；沒照送來的樣子記錄的 Knowledge 列在 `knowledgeWarningItems`（`{ id, code }`，`code`：`applied_not_found`、`contradicted_not_found`、`in_both_lists`）。原有內容讀不出來時的規則見「存著的內容讀不出來」 |
| DELETE   | `/api/sessions/:id`                              | 永久刪除**已作廢**的 Session（body `{ "confirm": true }`）：先寫入獨立保留 3 份的 `pre-session-delete-` 備份，再在單一交易刪除它的事件、handoff、Evidence、圖表、決策（含 Agent 審核請求的決策項目）、修改與作廢紀錄、關聯、它建立的未結項（含整理請求的項目）與它的 Knowledge 確認／推翻紀錄；它建立的 Knowledge 與候選保留，`session_id` 改為 NULL；`last_confirmed_session_id` 是它的 Knowledge 連同 `last_confirmed_at` 一起改為 NULL，可能過時的判斷改從 `created_at` 算起；知識頁的 `checked_through_session_id` 是它時改為 NULL。引用它的知識頁段落、報告與其他 Session 未結項的狀態不變。進行中的整理或 Agent 審核請求因此少了項目時，在同一個交易判斷：剩下的項目都有結論就完成，一項都不剩就取消。只留不含內容的刪除紀錄。MCP 沒有對應工具 |
| PUT      | `/api/sessions/:id/edits`                        | 一次儲存編輯器的修改（`idempotencyKey`、必填的 `baseVersion`（讀到的 `session.writeRevision`），加上 `title`、`summary`、`workSummary`、`verification` 中有改的欄位，可帶 `privateBlocks: [{ field, start, end }]` 指名要遮蔽的 `<private>` 區塊）；全部寫入或全部不寫。Session 在讀取後被寫過（`details.outcome: "session_edits_stale"`，帶 `currentVersion`）、選取不是完整區塊、或 key 已用於不同內容（`details.outcome: "session_edits_idempotency_conflict"`，帶 `cause: "content_differs"`）時回 409。已作廢的 Session 照常寫入；讀取後才作廢的，回 `session_edits_stale`。成功回應帶 `privateTagWarnings` 時表示有標籤以文字保存。原有內容讀不出來時的規則見「存著的內容讀不出來」 |
| PATCH    | `/api/sessions/:id/title`                        | 修正 Session 標題（`title`，1–300 字）；原標題記成一筆 `note` 事件；已作廢的 Session 照常寫入 |
| PATCH    | `/api/sessions/:id/summary`                      | 以 replace／append 更新既有 finalized Session 主摘要（Agent 與 Dashboard 的「編輯 Session」共用）。key 已被使用時回 `summary_update_idempotency_conflict` 與 `cause`：`content_differs`（用於其他內容）或 `unconfirmed`（舊版留下的 key，無法確認） |
| PATCH    | `/api/sessions/:id/work-summary`                 | 以 replace／patch 更新既有 finalized Session 五段 workSummary（「編輯 Session」只 patch 有改的段落）。key 已被使用時回 `work_summary_update_idempotency_conflict` 與同樣的 `cause`；已作廢的 Session 照常寫入。原有內容讀不出來時的規則見「存著的內容讀不出來」 |
| POST     | `/api/sessions/:id/evidence`                     | 保存 Agent 提供的 evidence reference；同一 reference 的證據已作廢時回 `outcome: "evidence_voided"`，什麼都不寫入。body 帶 `correctsVoidedAt`（那筆的 `voided.at`）且有非空白的 `summary`、遮蔽後與原本不同時，原地更正並解除作廢。帶 `correctsVoidedAt` 但這台電腦沒有這筆證據時回 `outcome: "idempotency_conflict"` 與原因，什麼都不寫入：先匯入另一台的資料，或拿掉 `correctsVoidedAt` 一般附加。Session 已作廢時回 `skipped`（`cause: "session_voided"`），什麼都不寫入 |
| PATCH    | `/api/sessions/:id/verification`                 | 修正 verification（`status`：passed／failed／in_progress／not_run，選填 `summary`，選填 `gaps`：最多 10 項、每項 1–300 字元，任何狀態都能帶），每次變更寫入修改紀錄 |
| POST     | `/api/sessions/:id/links`                        | 建立或更新 Session 關聯（`relatedSessionId`、選填 `relation`：continues／related；不帶時保留這一對原有的關聯，沒有關聯時才是 related）；回應的 `relation` 是現在存成的關聯，從 `:id` 這一筆看是 continues／continued_by／related，`links` 與 Session detail 相同，是第一頁分頁物件，另帶 `total`（全部頁面合計的筆數）。不能建立時回 `invalid_link` 與 `code`：`same_session`、`related_not_found`、`related_not_tracked` |
| DELETE   | `/api/sessions/:id/links`                        | 沒有指定另一個 Session，一律回 400 `invalid_input`；請改用下一列                        |
| DELETE   | `/api/sessions/:id/links/:relatedId`             | 移除兩筆 Session 之間的關聯                                                           |
| GET      | `/api/threads`                                   | 脈絡清單（見「脈絡」）：`projectId`、`q`、`cursor`、`limit`（1–100，預設 20） |
| GET      | `/api/threads/:id`                               | 任一成員 id 所在的脈絡：時間線的列、各項筆數，以及還欠的事的第一頁 |
| GET      | `/api/threads/:id/owed`                          | 還欠的事的後續頁：`cursor`、`limit`（1–100，預設 20） |
| GET      | `/api/threads/:id/segment`                       | 收起的一段，一次一頁：`after`、`before`（兩端的 Session id，不含）、`cursor`、`limit`（1–100，預設 20） |
| GET      | `/api/sessions/:id/void-impact`                  | 作廢前預覽（唯讀）：引用這筆 Session 的知識頁與現行版本報告，出自它的使用中 Knowledge，以及未結項的筆數。回 `{ outcome: "session_void_impact", sessionId, pages: { items: [{ id, slug, title, sections }], total }, reports: { items: [{ id, projectId?, title, period, rangeFrom, rangeTo }], count }, unreadable?: { pages, reports }, knowledge: { items: [{ id, title, forked?, replaced? }], total }, candidates, outstandingItems: { pending, closed } }`；`unreadable` 是引用的來源已經損壞、讀不出來而無法判斷的知識頁與報告各幾份，沒有時省略；`replaced` 是那筆 Knowledge 取代、現在仍封存的規則（`{ id, title }`，同 Knowledge 的 `review.replaced`）；`candidates` 是出自它、作廢後從待處理清單消失（還原後回來）的 Knowledge 候選筆數；`pending` 是它自己待處理、會離開清單的筆數，`closed` 是靠它結案、現在仍結案的其他工作項目筆數（由它結案的，加上整理審查以它為證據結案、而其他證據都還成立的，一項只算一次），作廢後這些項目仍是已結案，但結案的依據已不成立；清單各最多 50 筆，`total`／`count` 是全部。作廢會被拒絕或不會改變任何資料時（不存在、專案未追蹤、已作廢），回作廢本身會回的結果 |
| GET      | `/api/sessions/:id/deletion-impact`              | 永久刪除前預覽（唯讀）：出自這筆 Session 的使用中 Knowledge，刪除後它們不再帶 `sourceState`。回 `{ outcome: "session_deletion_impact", sessionId, knowledge: { items: [{ id, title, forked?, replaced? }], total } }`；清單最多 50 筆，`total` 是全部。Session 不存在時回 `not_found` |
| PATCH    | `/api/sessions/:id/void`                         | 作廢（`voided: true` 與必填 `reason`）或還原（`voided: false`）Session，保留作廢紀錄；作廢時附 `outstandingItems: { pending, closed }`（同作廢前預覽）；專案慣例因此被取消時附 `conventionsWithdrawn`，收回反駁而慣例沒有回來時附 `conventionsStillWithdrawn`（Knowledge id） |
| PATCH    | `/api/evidence/:id/void`                         | 標示 Evidence 為錯誤或還原，保留作廢紀錄                                              |
| GET      | `/api/knowledge/waiting`                        | 工作知識裡等你處理的筆數（「待確認」分頁的數字；可帶 `projectId`）。回 `{ outcome: "waiting_knowledge", total, decisions, candidates, stale }`，三個清單各是 `{ listed, putAway }`：清單列出的筆數，與其中已收起的每一筆 `{ id, state, snoozedUntil }`（`state` 是 `snoozed` 或 `hidden`，延後的才有 `snoozedUntil`）；`total` 是三個 `listed − |putAway|` 的和，同一份快照。收起的提醒在每次寫入後第一次讀時逐則核對一次，之後沿用到下一次寫入。`stale` 是要核對的 Knowledge：被反駁、來源 Session 已作廢且沒有其他確認，或之後的工作改過它的檔案，每筆只算一次。過時判斷還沒算完，或有資料讀不出來而跳過時，不帶 `total` 與 `stale`，改帶 `completeness` 說明原因（`reason` 是 `behind`、`rebuilding`、`newer_version` 或 `skipped`）；指定的專案未追蹤時回 `skipped` |
| GET      | `/api/knowledge/candidates`                      | 待審核（`status=proposed`，預設）或已處理的 Knowledge 候選與未完成的整理請求；來源 Session 作廢期間，待審的不列出也不計入 `total`，取消作廢後回來，來源已永久刪除的照列；可用 `projectRoot` 篩選。另帶 `backlog`：每個範圍內專案一筆 `{ projectId, uncoveredSessions, highValueSessions }`，是尚未被任何非取消請求涵蓋的未作廢 Session 數及其中高價值者（已確認決策、驗證修復、被後續工作引用或常被 Agent 讀取），有請求的來源清單已經損壞、讀不出來時另帶 `unreadableRequests`（這種請求的筆數，它涵蓋的 Session 可能也算在內），沒有未涵蓋 Session 的專案不列出；指定 `projectRoot` 時只含該專案，未指定時涵蓋所有 tracked 專案。`openRequests` 含 pending、processing 與 failed；`elsewhereRequests` 是匯入的、在另一台電腦進行中的請求（`elsewhere`），這台不能接著做。候選送出時保存的重疊提示以 `overlaps` 回傳（最多 3 筆：`relation`、`type`、`id`、送出時的 `status`、`score`，以及對象仍存在於同專案時的 `title`）；沒有提示時省略 1.8.0 起候選清單分頁：`limit`（1–200，預設 50）與 `cursor`（上一頁 `completeness.nextCursor`），第一頁（不帶 cursor）回應帶 `items`、頂層 `completeness`、`total`（範圍內符合條件的確切筆數，不受分頁影響）、`openRequests`、`elsewhereRequests` 與 `backlog`；待審核依建立時間新到舊、同時間時 id 大者在前，已接受、已拒絕與 `reviewedBy=agent` 依處理時間（`decidedAt`）新到舊、同時間時 id 大者在前；cursor 綁定清單、專案與狀態，換了篩選或亂寫的 cursor 回 200 `{ outcome: "invalid_cursor", reason }`。帶 cursor 的呼叫只回傳它接續的清單（`items` 與 `completeness`），不再帶 `total`、`openRequests`、`elsewhereRequests` 與 `backlog` |
| POST     | `/api/knowledge/candidate-requests`              | 建立（或回傳既有的，含 failed）Knowledge 候選整理請求（`projectRoot`），由 Agent 處理；新建立時回應帶 `remaining: { uncoveredSessions, highValueSessions }`，來源清單讀不出來的請求另計在 `unreadableRequests`               |
| POST     | `/api/knowledge/candidate-requests/:requestId/cancel` | JSON `{}`；停止 pending、processing 或 failed 的整理請求（`knowledge_candidate_request_cancelled`，重複取消帶 `duplicate: true`），它的 Session 不再算已涵蓋；已完成或在另一台電腦進行中（`elsewhere`）回 `request_not_open`，`reason` 寫明是哪一種；不存在回 `not_found` |
| POST     | `/api/knowledge/candidates/:id/decision`         | 接受（`decision: "accept"`，可帶 `edits`）或拒絕候選；接受時才寫成 Knowledge。接受時來源 Session 已作廢或已不在這個專案，回 200 `{ outcome: "skipped_source_voided", candidate, reason }`，不寫入、候選仍待審             |
| GET      | `/api/knowledge`                                 | 搜尋 tracked projects 的 explicit Knowledge；`q` 的每個詞須出現在標題、內文、tags、references 或 `appliesTo` 路徑（1.6.16 起含 `appliesTo`）。MCP 專用的寬鬆備援與其他狀態計數不在 REST 回應中；REST 保留 `page`／`pageSize` 與 `pageInfo`，MCP `work_search_knowledge` 只用游標，總數只在第一頁；`q` 的上限與 `warnings` 同 `/api/sessions`。`possiblyStale=true` 只列待注意清單中的知識（待審查，或之後的工作改到它的適用路徑；只會是使用中的知識），不能完整判斷哪些知識可能過時時另帶 `completeness`（`pending`、`projection`、`reason`，這時可能有知識沒有列出）；每筆的 `possiblyStale` 是最近一次改動，`sessionCount`、`directSessions`、`areaSessions` 與 `broadChangesSince` 只在 `/api/knowledge/:id/history` 的 `knowledge` 出現；`unreported=true` 只列使用中、且沒有任何有效使用回報或確認（沒有 `evidence`）的知識。兩者可與 `kind`、`projectId`、`status`、`q`、`convention` 併用，值只接受 `true`，其他值回 400（MCP `work_search_knowledge` 沒有這兩個參數） |
| POST     | `/api/knowledge`                                 | 保存 Knowledge；經 REST／Web 的記錄與更新（含本列與 `PATCH /api/knowledge/:id`）算使用者本人的寫入，不套用 MCP 對使用者確認內容的限制；`sessionId` 指向已作廢的 Session 時回 `skipped` 與 `cause: "session_voided"`，不寫入；有 `warnings` 時另帶 `warningCodes`（同順序的代碼：`supersedes_not_found`、`convention_withdrawn`、`applies_to_broad`、`breadth_unchecked`、`contradictions_not_named`）。`PATCH` 帶 `confirm: true` 時可帶 `seenContradictions`（最多 20 個 Session id，取自畫面上那筆的 `review.sessionIds`，沒有這個欄位時是 `review.sessionId`，沒有反駁時是空陣列）：只結清列出的反駁，讀取後才來的仍待確認，回應的 `knowledge.review` 會帶出來；不帶時一筆都不結（MCP 的 `update_knowledge` 不帶時仍結清當下所有反駁，並回 `contradictions_not_named`） |
| PATCH    | `/api/knowledge/:id`                             | 在 project policy 通過後更新或封存 Knowledge；恢復的 Knowledge 只要取代鏈上任何一層後繼仍是 active，回 200 `{ outcome: "rejected", reason: "superseded_by_active", knowledgeId, successorId }` 且不寫入（`successorId` 是最近的 active 後繼）；恢復成功時同時封存它仍是 active 的前代；Agent 封存或取代時拿掉的專案慣例標記會一起恢復，回應帶 `convention`，值與[推翻審查](#agent-審查請求與推翻)的 `reviewedKnowledge.convention` 相同（`restored` 或沒有恢復的原因）；沒有標記要恢復時沒有這個欄位，同一個 `operationId` 重送時回第一次的值；改了 `appliesTo` 時回應帶 `appliesToBreadth` 與 `warnings`；有 `warnings` 時另帶 `warningCodes`（代碼同上一列）。可帶 `basedOn` 與 `operationId`（見「[依據舊畫面的寫入](#依據舊畫面的寫入)」）新增、修改 Knowledge 與採用候選時，`appliesTo` 的每一項都要是從專案根目錄寫起的相對路徑或 glob；開頭是斜線、含 `..` 這一層或 U+0000 的回 `invalid_input`，訊息指出是第幾項與該怎麼寫，什麼都不寫入。已經存著的這種項目照樣讀得到；直接採用帶有這種項目的候選回 `skipped`，`reason` 說出是哪個路徑。 |
| PUT      | `/api/knowledge/:id/convention`                  | body `{ projectRoot, confirmed }`：把 Knowledge 設為或取消專案慣例（只有 Web／REST 能做，MCP 沒有對應工具）。可帶 `basedOn` 與 `operationId`（見「[依據舊畫面的寫入](#依據舊畫面的寫入)」）。只有 active 且沒有 needsReview 的項目可設；每個專案最多 5 筆，超過回 409 `convention_limit_reached`，其他不符資格回 409 `conflict`（`details.reason`：`not_active`、`needs_review`）。不改 `updatedAt`；稽核為 `updated`，`changedFields` 含 `convention`。回傳 `{ outcome: "knowledge_updated", knowledge, conventionCount }`；找不到回 200 `not_found`，專案未追蹤回 200 `skipped`。封存、被取代或被指出矛盾時自動撤回（Agent 不能就地改它的標題或內文）（`conventionWithdrawal`：`at`、`by`、`reason`）。標記已經撤回的項目，之後使用者封存它或它被指出矛盾時，紀錄改成那一次；使用者的決定不會再被改寫。`by` 是 `user` 或 `reason` 是 `needs_review` 時，標記不會因為恢復或匯入回來，要使用者重新設定；其他情形恢復這筆 Knowledge 或匯入時可以帶回。來源 Session 作廢不會撤回 |
| GET      | `/api/knowledge/:id/fork?projectRoot=...`        | 一筆 Knowledge 被不只一條規則取代時，供使用者裁決的內容（詳見「規則分岔」）；`:id` 是被取代的那一筆 |
| POST     | `/api/knowledge/:id/fork/keep`                   | body `{ projectRoot, ruleIds, seenRules }`：使用者決定這些取代都保留（只有 REST 能做，MCP 沒有對應工具；詳見「規則分岔」） |
| GET      | `/api/knowledge/:id/history?projectRoot=...`     | 讀取 Knowledge audit history；先通過 project policy。第一次讀取回傳 `history` 與 `feedback` 兩個分頁物件 `{ items, completeness }`（兩者第一次讀取都另帶 `total`，全部頁面合計的筆數，`feedback` 的含已撤回的；audit 與確認／推翻，各自最新到最舊；已撤回的回報也列出，帶 `reversedAt`，只有 `feedback` 項目有這個欄位。回報有效的條件是沒撤回，且來源工作紀錄沒作廢、沒刪除；Knowledge 的 `lastConfirmedAt`、`lastConfirmedSessionId`、`review` 與 `evidence` 都在讀取時由有效回報算出（同一時間有多筆時，確認以本人優先、再取 id 最大的工作紀錄，`review` 取 id 最小的），`evidence` 另外不算同一筆工作紀錄兩種回報並存的衝突），`limit` 為每頁筆數（1–200，預設 100）。某份清單的 `completeness` 為 `partial` 時，帶它的 `nextCursor` 當 `cursor` 再讀：回應是 `{ outcome: "knowledge_history_page", list: "history" 或 "feedback", items, completeness }`，只含那份清單的下一頁。同一毫秒內的 audit 依寫入順序（`sequence`）排列。內容讀不出來的 audit 照列、照算，只有 `id`、`knowledgeId`、`projectId`、`action`、`occurredAt`、`changedFields` 與 `unreadable: true`，沒有 `before` 與 `after`；只有變更前讀不出來時少 `before`。無效的 cursor 回 200 `{ outcome: "invalid_cursor", reason }` |
| GET      | `/api/session-decisions`                         | 列出工作記錄裡的決策，工作由新到舊（`status=agent_reviewed` 依審查時間）。篩選：`projectRoot` 或 `projectId`（先通過 project policy，兩者都帶時要指同一個專案）、`origin`（`user_requested`、`agent_autonomous`、`unspecified`）、`status`（`pending` 預設，只含 Agent 自主決策；`confirmed`、`rejected`、`promoted`、`agent_reviewed` 或 `all`；帶 `followUp` 而沒帶 `status` 時是 `all`）、`followUp`（使用者決定做了沒：`open`、`unknown`、`done`、`not_needed`、`rule`）、`from`／`to`（來源 Session 的完成日，含首尾，`timeZone` 的日曆日）、`q`（每個詞須出現在決策文字中，上限與 `warnings` 同 `/api/sessions`）、`retired`（`exclude` 預設、`include` 或 `only`：已退役的決策是改寫 Session 摘要後已不在摘要中、但已審核過的決策，帶 `retiredAt`）。`limit`（1–200，預設 50）與 `cursor` 分頁：`completeness.state` 為 `partial` 時以 `nextCursor` 續讀，換了篩選的 cursor 回 200 `{ outcome: "invalid_cursor", reason }`。回傳 `outcome: "session_decisions"`、`items`、`completeness`、`pendingCount`（範圍內待審的 Agent 自主決策數，只計未退役的，不受其他篩選影響），第一頁另有 `total`（符合篩選的確切筆數）與 `unspecifiedOriginCount`（符合來源以外所有條件、但沒有記下來源的筆數，不算進 `total`）；`origin=user_requested` 或帶 `followUp` 時另有 `followUpCounts`（其他篩選範圍內每種狀態的確切筆數，`doneSelfReported` 是 `done` 裡只有 Agent 說做完、沒有後來的工作佐證的筆數，`unreadable` 是 `unknown` 裡留下什麼讀不出來的筆數，沒有時不給）。使用者的決策帶 `followUp`：`{ state, selfReported?, sourceState?, parts }`，`parts` 逐筆列出它留下的未結項現在的樣子（`state`、`reason`、`itemId`、`text`、`closedBySession`、`sourceState`），由讀取當下的資料算出，不儲存；意義與限制見 [MCP 工具](mcp-tools.md#work_list_decisions)。Session 詳情的 `decisions` 是同一個算法。每筆另帶 `projectName` 與 `sessionOpenItemCount`（來源 Session 目前 pending 的未結項數，不分屬於哪一個決策）。非 tracked 專案回傳 `skipped`；決策的 `reviewedAt` 與 `reviewedBy` 只在 `reviewStatus` 不是 `pending` 時帶出 |
| PATCH    | `/api/session-decisions/:id/review`              | 人工審核一筆決策：body `{ projectRoot, reviewStatus }`，`reviewStatus` 為 `confirmed`、`rejected` 或 `promoted`；回傳 `session_decision_reviewed`（重送相同結果為 `duplicate: true`），找不到回 `not_found`。`promoted` 另帶下列之一，兩個都帶或都沒帶回 400：`knowledge`（`{ idempotencyKey, kind, title, body, tags?, references?, appliesTo? }`，專案與來源 Session 取自決策；必須同時帶 `expectedStatus`）在同一個交易裡建立 Knowledge 並連結決策，任何一種拒絕都是兩個都不寫，成功時另帶 `recorded`（同 `POST /api/knowledge` 的回答），Knowledge 不能建立時回 `POST /api/knowledge` 的拒絕結果，同一個 `idempotencyKey` 已用在不同內容時回 `idempotency_conflict`；`knowledgeId` 連結已存在、來源是同一個 Session 的 Knowledge，建立它的請求與這個請求之間沒有交易，中間被別人改判時那則 Knowledge 會留下而沒有連結，新的呼叫端請用 `knowledge`。可帶 `expectedStatus`（畫面上的審核狀態）：已被改成別的狀態時回 200 `{ outcome: "version_conflict", decision }`，不寫入。已升級成 Knowledge 且那筆仍有效時，除了重送同一筆升級，其他裁決都回 200 `{ outcome: "decision_promoted", reason, decision }`，不寫入：Agent 升級的先走 `POST /api/session-decisions/:id/overturn`，人升級的先封存那筆 Knowledge |
| GET      | `/api/knowledge-pages`                           | 列出 tracked projects 的常駐知識頁（狀態、版本、新 Session 數與引用來源核對提示）；可用 `projectRoot` 篩選。有待處理的更新請求時，每頁帶 `updateRequests`（由舊到新最多 10 筆，每筆 `id`、`requestedAt`）與 `updateRequestsWaiting`（全部待處理的筆數）。帶 `limit`（1–100，預設 20，超出回 400）或 `cursor` 時改回分頁清單（1.8.0 起）：`outcome: "knowledge_page_list"`、`items`（每筆 `id`、`projectId`、`slug`、`title`、`version`、`savedAt`、`updateRequestedAt`、`newSessionCount`、`lateSessionCount`、`needsReview`，不含內文）、整個範圍的 `totals`（`pages` 總頁數、`waiting` 需要更新的頁數）與 `completeness`（還有下一頁時帶 `nextCursor`）。依最後一次儲存（從未寫過的頁用建立時間）新到舊；請求更新、改標題都不改變順序。翻頁途中有人儲存某一頁時，那一頁移到最前面，後面的分頁不會再列出它；重新讀第一頁（不帶 `cursor`）就看得到。頁面狀態還在整理時 `completeness.state` 是 `pending`：不帶 `totals` 與各頁的數字，空清單也不代表沒有頁面。換篩選或亂寫的 cursor 回 200 與 `outcome: "invalid_cursor"` |
| GET      | `/api/knowledge-pages/search?q=…`                | 在所有追蹤中專案的知識頁目前版本裡找文字（1.8.0 起）。`q` 去空白後 1–200 字元，否則 400。每個詞都要在同一段落（標題加內文）或頁名裡出現；只含虛詞或標點的查詢回空結果。回 `outcome: "knowledge_page_search"`、`items`（最多 5 頁：`pageId`、`projectId`、`projectName`、`title`、`version`、`titleMatched`、`sections`；`sections` 每筆 `index`、`heading`、`headingUnique`、`excerpt`，最多 2 筆，頁名全部命中時最多 1 筆；另有 `moreSections`：這一頁還有幾段命中而沒有列出，0 時省略；`needsReview: true`：有來源要核對，和知識頁記錄的同名欄位同一個判斷）、`morePages`（還有幾頁命中而沒有列出，0 時省略）與 `completeness`。讀取量有上限，超過時 `completeness` 為 `partial`（`work_budget`，視窗 `knowledgePages.search`），沒有游標，也不回 `morePages`（沒查完就不知道剩幾頁），換較少見的詞可查得更多；`items` 為空時要看 `completeness` 才能分辨「沒有」與「沒查完」 |
| POST     | `/api/knowledge-pages/update-requests`           | 要求 Agent 更新知識頁（`projectRoot`、`slug`；自訂頁另帶 `title`、`question`），不存在時建立。每次呼叫都多一筆請求 |
| POST     | `/api/knowledge-pages/:id/request-answers`       | 不寫新版本，直接回答更新請求：body `{ answer, requestIds }`，`answer` 是 `checked`（頁面仍然正確）或 `cancelled`（取消請求），`requestIds` 是畫面上看到的 `updateRequests` 的 `id`（1–1,000 個）。只回答列出的請求，之後才提出的留著；回 `outcome: "knowledge_page_requests_answered"`、`answered`（這次回答的筆數，重送時為 0）與 `page`。找不到頁面回 `not_found`，專案未追蹤時回 `skipped`。頁面的段落讀不出來時不能回答 `checked`，回 409 與 `stored_value_unreadable`（`field: "sections"`），請求留著；`cancelled` 照常。頁面讀過哪些 Session 不變 |
| PATCH    | `/api/knowledge-pages/:id`                       | Web 手動編輯（`sections`，可帶 `title`）；每段須列來源 Session 或內容為「資料不足」，儲存為新版本。可帶 `seenRequestIds`（開始編輯時頁面上的 `updateRequests` 的 `id`）：儲存只回答這些請求，沒帶就一筆也不回答。可帶 `baseVersion`（開始編輯時的版本），頁面之後已被儲存時回 200 與 `outcome: "version_conflict"`（`baseVersion`、`currentVersion`），不寫入 |
| GET      | `/api/knowledge-pages/:id/versions`              | 版本摘要清單 `versions`（每筆 `id`、`version`、`title`、`author`、`createdAt`，新到舊，不含段落與問題）與 `completeness`；可帶 `limit`（預設 50；超出 1–100 時夾到最接近的一端，0 當成 1、1000 當成 100，不是數字時用預設值，都不回 400）與上一頁的 `cursor`，還有更早的版本時 `completeness` 為 `partial` 並帶 `nextCursor`。第一頁另帶 `total`（這一頁全部的版本數，和第一頁在同一次讀取裡數）；帶 `cursor` 的後續頁沒有 `total`，不重數。只要總數時讀下一列的 `version-count`。匯入撞號重新編號、改到游標所在那一版時，帶舊游標的呼叫回 `invalid_cursor`（`version_renumbered`），從第一頁重讀；知識頁在讀取途中被刪除時回 `not_found`。不含頁面紀錄與新 Session 數，這些由 `GET /api/knowledge-pages` 提供；1.7 的 `view=summary` 已不需要，帶了也回同一份清單 |
| GET      | `/api/knowledge-pages/:id/version-count`         | 這一頁全部的版本數 `versionCount`（`outcome: "knowledge_page_version_count"`），Web 只在刪除確認時讀取。它數的是版本列：匯入的歷史可以跳號，所以不一定等於最新版號。找不到頁面回 `not_found`，專案未追蹤時回 `skipped` |
| GET      | `/api/knowledge-pages/:id/versions/:versionId`   | 單一版本的完整內容與它引用的 Session，以及上一版（版號比它小的最新一版）的 `previousVersionId`，第一版沒有這個欄位；版本不屬於該頁時 `not_found` |
| DELETE   | `/api/knowledge-pages/:id`                       | 刪除自訂知識頁（body `{ "confirm": true, "expectedVersionCount": <確認視窗列出的版本數> }`，1.8.0 起兩者都必填）：在同一個交易先數版本，數目不同時回 409 `knowledge_page_changed`、不刪除；相同時在這個交易刪除頁面、全部歷史版本、待處理的更新請求與注意事項偏好，回傳 `deletedCounts`（`knowledgePageVersions`、`knowledgePageUpdateRequests`、`attentionPreferences`），只留不含內容的刪除紀錄。預設頁回 409 `knowledge_page_default`，找不到回 404 `knowledge_page_not_found`，專案未追蹤時回 200 `skipped`。MCP 沒有對應工具 |
| GET      | `/api/graph`                                     | 讀取 tracked-only deterministic work graph；工作節點的 `metadata.verification` 是畫面上的六種驗證值（含 `partial`）；Knowledge 節點的來源工作已作廢或驗證沒有通過時帶 `metadata.sourceState`（圖路徑的節點也是） |
| GET      | `/api/graph/path?from=&to=`                      | 兩個節點間的最短關聯（從資料庫逐步探索的雙向 BFS，最多讀 1,000 筆候選關係），逐段附理由，回應帶 `completeness`（`complete` 時路徑就是最短，或確實沒有路徑；工作量用完時為 `partial`，`unresumable.window` 是 `graph.pathSearch`，一定是 `found: false`，不能當成沒有關係；檔案索引沒有涵蓋全部紀錄時為 `pending`：`found: false` 同樣不能當成沒有關係，`found: true` 的路徑是真的但可能不是最短）；可帶 `projectId`、`includeDerived=true`（也經過至少 3 筆 Session 一起修改的檔案，從全部 Session 計算） |
| PATCH    | `/api/diagrams/:id/void`                         | 作廢（`voided: true` 需 `reason`）或還原 Session 圖表；圖表不能刪除                     |
| GET      | `/api/insights/timeline`                         | 時間軸：期間內（預設最近 30 天，最長 366 天）的 Session（開始～完成）、Knowledge 事件與 Session 關聯；可帶 `projectId`、`from`、`to`。1.8.0 起 Session（依完成時間）、Knowledge 事件（依發生時間）與關聯列是同一條新到舊的串流，以游標分頁：`limit`（1–2,000，預設 500，三種合計）與 `cursor`；回應的 `sessions`、`knowledgeEvents`、`links` 是這一頁依種類拆開的內容，頂層 `completeness` 帶下一頁的 `nextCursor`（1.8.0 起不再有 `truncated`）。兩端都是串流中 Session（未作廢、在範圍內、屬於讀取的專案）的關聯，是緊接在較舊一端（串流中較後面的那一個）之後的一列，所以每條關聯只出現一次，讀者不必去重。每一頁都讀資料庫當下的內容（live paging，和其他游標列表相同）：一列關聯的兩個 Session 是**讀這一頁時**串流中的 Session，兩者都排在這一列之前。邊分頁邊有寫入時，讀者可能沒有拿到較新的那一端：它在讀者經過那個位置之後才進入串流（新增、恢復作廢，或更正了完成時間）。關聯的某一端不在讀者手上，表示讀者的副本已過期，從第一頁重讀即可（Web 收到 server 的變更事件時就從第一頁重讀）。一頁最多讀 `limit` 筆關聯候選（包含被略過的：另一端已作廢、在範圍外或屬於其他專案）；候選讀完前頁面就停在目前位置，`reason: "work_budget"` 並帶 cursor，所以一頁可能很短甚至是空的，照 cursor 讀下去即可；Web 每按一次「載入更多」只送一個請求，空的一頁會顯示「這次檢查的資料列沒有可列出的項目」並提供同一個繼續載入。每一頁都帶 `totals`：`days`（範圍內每天的 `sessions`、`passed`、`failed`、`partial`）、`completedAfterRange`（期間內開始、期間後才完成的 Session，同樣四個數字；這兩處有進行中的開工記錄時另帶 `inProgress`，也算在 `sessions` 裡，沒有時不帶）與 `knowledgeEvents`（四種事件各自的數量），都在 SQL 中對整個期間計算，和這一頁的列讀自同一個快照；`days` 依 `timeZone` 分日，只含範圍內的日子（Session 算在它完成的那天），`days` 加上 `completedAfterRange` 就是串流中的全部 Session；回應頂層 `timeZone` 標出使用的時區。依來源 Session 計的 Knowledge 數改由 `GET /api/sessions` 的 `createdKnowledge` 提供。cursor 綁定 `projectId` 與範圍的起訖時刻（由 `from`、`to`、`timeZone` 算出），換範圍或亂寫的 cursor 回 200 `{ outcome: "invalid_cursor", reason }`。帶 `cursor` 時必須同時送回第一頁回應的 `from`、`to`（不再補今天的預設值，換日後續頁仍讀同一段期間），缺少時回 400；只帶一端時，另一端由預設補上後再檢查順序與長度，例如只帶未來的 `from` 回 400（不再是 500） |
| GET      | `/api/insights/activity`                         | 工作熱度日曆：`from`、`to`（必填，含頭尾，最長 400 天）期間內 `timeZone`（不帶時為伺服器時區）每一天的 Session 數，每天是兩個日界之間的範圍讀取，回傳 `{ outcome: "activity", from, to, timeZone, days: [{ date, sessions, inProgress?, unreadable? }] }`，只列有工作的日期；`sessions` 是當天未作廢的全部，含進行中的開工記錄，有進行中的那天另帶 `inProgress`，完成的是兩者相減（和時間軸 `totals.days` 相同）；有驗證讀不出來的 Session 時另帶 `unreadable`（幾筆，不知道完成了沒有）；僅 tracked 專案、排除作廢；可帶 `projectId` |
| GET      | `/api/insights/hotspots`                         | 熱點檔案：被最多 Session 修改的檔案（`groupBy=directory` 依目錄），附失敗／未執行次數與最近 5 筆 Session；可帶 `projectId`、`from`、`to`、`limit`（1–100，預設 20）與 `q`（路徑的子字串，不分大小寫與全形半形，`%`、`_` 照字面；要同時帶 `from`）。列帶 `passedCount`（通過且沒有缺口）與 `partialCount`（通過但有缺口），沒有驗證的是 `sessionCount` 減去這兩個與 `failedCount`；只有「檔案、沒帶日期也沒帶 `q`」沒有這兩個欄位（讀的是路徑索引，裡面沒有）。每筆 Session 的 `verificationStatus` 是畫面上的六種值（`passed`、`partial`、`failed`、`in_progress`、`not_run`、`not_supplied`，通過但列出未驗證範圍是 `partial`；1.8.0 起）；檔案列的 Session 另帶 `change`（`added`、`modified`、`deleted`、`renamed`），沒有記錄時不帶。排除作廢與改動超過 20 個檔案的 Session。同一路徑在兩個專案的 Session 數、失敗數與最後修改時間都相同時，依專案 ID 排序，每個（專案、路徑）只列一筆，`items` 不超過 `limit`。`total` 是同一組篩選下全部的檔案（或目錄）數，和 `items` 出自同一個快照；沒有列完時 `completeness` 是 `partial`，`unresumable.window` 為 `insights.hotspots`（排名沒有下一頁，要看更多請加大 `limit` 或縮小範圍）。路徑索引讀不到時不帶 `total` |
| GET      | `/api/insights/hotspots/sessions`                | 一個檔案熱點計入的全部 Session（1.8.0 起；只有檔案，沒有目錄）：`projectId`、`path`（必填；熱點列顯示的路徑，只差大小寫或 Unicode 組合方式的拼法讀同一份清單），可帶 `from`、`to`、`timeZone`（送熱點回應的同一組值）、`limit`（1–100，預設 20）與上一頁的 `cursor`。回應 `{ outcome: "hotspot_sessions", items, completeness }`，每筆為 `id`、`title`、`completedAt`、`verificationStatus` 與選填的 `change`（同熱點列），依完成時間新到舊；計入條件與熱點列相同（未作廢、這個專案、改動不超過 20 個檔案，改名的舊路徑不計），不另回總數。還有下一頁時 `completeness` 為 `partial` 並帶 `nextCursor`。cursor 綁定專案、路徑與期間的起訖時刻，換任何一項或亂寫回 200 `{ outcome: "invalid_cursor", reason }`。路徑索引整理中時 `completeness` 為 `pending`：落後時照常列出並可帶 `nextCursor`，核對時剔除的 Session 不列，一頁可能是空的；索引不可讀時 `items` 為空、`nextCursor` 是請求帶來的同一個 cursor。專案未追蹤時回 200 `skipped` |
| GET      | `/api/context`                                   | Agent context query（含 `pendingRequests`：等待 Agent 的報告整理與 metadata 回補請求）；形狀與 MCP `work_get_context` 相同，帶 `projectRoot` 時專案只在頂層 `project` 出現、`projects` 為空，`omitted` 是精簡指標；頂層 `completeness` 一律存在（1.8.0 起；MCP 只在不完整時帶）：依路徑找 Knowledge 不限筆數，比對預算用完時為 `partial`（`knowledge.appliesTo.match`、`work_budget`），路徑索引未追平或略過了 Knowledge 時為 `pending`（`session_paths`）；只帶 `task` 時，推論路徑的 Knowledge 也會比對 `appliesTo`：同樣的兩種情況。寫入或匯入能存下的 `appliesTo` 清單都會比對，包括超過寫入上限（30 筆、每筆 1,000 字元）的項目；只有手動改過資料庫、大於讀入上限的清單不讀，`completeness` 是 `pending`（`skipped`）。`relevant.outstandingItems` 自帶 `completeness`：範圍內的 pending 項目全部排名；來源 Session 的變更檔案清單大於讀入上限時不比對它的路徑，為 `partial`（`outstanding.changedFiles`，取代原本的 `truncated`；完整時不出現，和頂層 `completeness` 一樣不佔 context 預算）。1.8.0 起不再有 `relevant.appliesToScanTruncated` |
| GET      | `/api/outstanding-items`                         | 分頁列出 tracked 專案的未結項；可帶 `projectId`、`status`、`sourceSessionId`、`q`、`page`、`pageSize` |
| GET      | `/api/outstanding-items/ids`                     | 依項目 ID 順序列出符合篩選的項目 ID（「全選」用），附每筆的 `versions`；可帶同一組篩選、`cursor`、`limit`（至多 5,000） |
| PATCH    | `/api/outstanding-items/:itemId`                 | Web 更新未結項狀態（pending／completed／not_needed），追加狀態稽核紀錄；可帶 `expectedStatus` 與 `versions`，核對方式同下一列 |
| PATCH    | `/api/outstanding-items/batch`                   | 一次更新 1–100 個不同項目；整批同一交易、逐筆稽核，可帶 `expectedStatus` 與 `versions` 說明畫面看到的內容；有項目之後被改過時整批回 `409`，`details` 列出 `invalidItemIds` 與這些項目目前的內容 `items`，Web 排除它們後重送，並列出是哪幾筆 |
| GET      | `/api/search?q=...`                              | Work history search（與 MCP `work_recall` 同一個排序引擎，只查 Session，最多 20 筆；可帶 `from`／`to`）；1.8.0 起回 `{ outcome: "search", hits, confidence, completeness }`（之前是只有結果的陣列），命中超過 20 筆時另帶 `omitted`（`[{ section: "sessions", count, high, approximate?, readWith }]`），索引還在建立或還沒追上時 `completeness.state` 是 `pending`；有紀錄的內容讀不出來時 `reason` 是 `skipped`，`skippedRecords` 是筆數   |
| GET      | `/api/backfill/metadata/preview?projectRoot=...` | 唯讀掃描 metadata 缺口                                                                 |
| GET/POST | `/api/backfill/metadata-requests`                | 建立或查詢 Agent metadata 回補請求                                                     |
| GET      | `/api/backfill/metadata-requests/:id/context`    | 取得受控 metadata 回補 context：`cursor?`、`limit?`（1–68）；依請求存下的順序列出仍有缺口的 Session，`completeness.nextCursor` 讀下一頁（1.8.0 起，取代 `limit` 1–500 與 `truncated`） |
| POST     | `/api/backfill/metadata-requests/:id/cancel`     | 取消 pending／processing metadata 回補請求                                             |
| GET      | `/api/imports/handoffs/preview`                  | 唯讀預覽 tracked 專案的歷史 handoff：`projectRoot`（必填）、`handoffDirectory`（預設 `.openspec/handoffs`）、可重複的 `excludePath`、`maxFiles`（1–500，預設 100）；列出每個檔案能否匯入與原因（具名管道等非一般檔案為 `excluded`／`not_regular_file`，不會被讀取；記錄的日期不在日曆上，或沒有日期而檔案修改時間超出 UTC 0000–9999 年時為 `excluded`／`invalid_date`，`detail` 引用那個日期或時間），不寫入資料 |
| POST     | `/api/imports/handoffs`                          | 匯入預覽中勾選的 handoff：body 同預覽參數（`excludePaths` 為陣列），另加 `sourcePaths`（最多 500 個）；每個來源檔案以穩定 idempotency key 建立 Session，重試回傳 `already_imported`；`positions` 與 `imported`、`skipped`、`failures` 逐項對應，是該項在 `sourcePaths` 裡的位置（從 0 起算），指到同一檔案的路徑併成一項 |
| POST     | `/api/backfill/metadata`                         | Agent 回寫已確認的 Session metadata；`failures[].code`（`duplicate_session`、`not_found`、`invalid_path`、`commit_unconfirmed`、`stored_value_unreadable`、`failed`，`reason` 是原句）、`skipped[].cause`、`notices[]`（寫入成功的 Session 的提醒）；帶 `requestId` 而請求的專案已不能寫入（例如暫停或忽略）時，整批回 `outcome: "skipped"` 與原因，什麼都沒寫入；找不到請求時回 `outcome: "not_found"` 與 `requestId`，什麼都沒寫入；請求存著的工作清單讀不出來時沒有 `remaining`，`request` 帶 `unreadable: ["sourceSessionIds"]` |
| GET      | `/api/reports?period=week&date=YYYY-MM-DD`       | 日/週/月/季/年工作報告，可加 `projectId`、`knowledgeCounts=true`；形狀見下方「報告頁的讀取」 |
| GET      | `/api/reports?from=YYYY-MM-DD&to=YYYY-MM-DD`     | 自訂期間工作報告（最長 366 天，`period` 為 `custom`）；`/api/reports/export` 同樣接受 |
| GET      | `/api/reports/lists/:list`                       | 逐頁讀報告的一張清單（`sessions`、`unverified`、`startedEarlier`、`continuedLater`、`updatedInPeriod`、`inProgress`、`pendingDecisions`、`decidedDecisions`、`evidence`）：期間與篩選同 `/api/reports`，另可帶 `cursor`；見下方「報告頁的讀取」（1.8.0 起） |
| GET/POST | `/api/reports/synthesis-requests`                | 建立或查詢 Agent 報告提煉請求                                                          |
| GET      | `/api/reports/synthesis-state`                   | 一段日期在檢視者日曆下的報告提煉狀態：`period`、`date` 或 `from`／`to`、`projectId`（省略為全部專案）、`timeZone`（檢視者時區，不帶時為 server 時區）；見下方說明（1.8.0 起） |
| POST     | `/api/reports/synthesis-requests/:id/cancel`     | 取消 pending／processing 報告提煉請求                                                  |
| GET      | `/api/reports/synthesis-requests/:id`            | 讀取單一報告提煉請求的狀態（Web 等待 Agent 完成時輪詢）                                 |
| POST     | `/api/reports/synthesis-requests/:id/retry`      | 將失敗／逾時的提煉請求建立為新的 pending attempt；body `{ "timeZone"?: "<IANA>" }` 只在原請求沒有保存日曆時使用（1.8.0 起）。一個請求只會被重試一次：再次重試（包括兩個連線同時重試）不建立新請求，回 `duplicate: true` 與第一次重試建立的請求 |
| GET      | `/api/reports/synthesis-requests/:id/context`    | 取得受控、可追溯的提煉 Context                                                         |
| GET      | `/api/reports/summaries`                         | 查詢目前或歷史 Agent 報告摘要                                                          |
| POST     | `/api/reports/summaries`                         | Agent 回寫摘要與來源 Session；區塊引用的 Session 不在頂層來源時回 200 `report_summary_sources_incomplete` 且不儲存 |
| DELETE   | `/api/reports/summaries/:id`                     | 移除任一報告版本，包含目前版本（1.8.0 起）                                             |
| POST     | `/api/work/finalize`                             | REST 形式的 finalize                                                                   |

## 列表搜尋上限

`GET /api/sessions` 帶 `cursor` 或 `limit`（1–100，預設 50）時改用游標讀取：同樣的篩選與排序，不帶 `page`／`pageSize`（帶了回 400），回應是 `{ outcome: "sessions", items, completeness }` 而沒有 `pageInfo`（不計總數，成本不隨深度成長）。`completeness.state` 為 `partial` 時，用 `completeness.nextCursor` 讀下一頁，直到 `complete`；游標綁定篩選，換篩選或亂寫的游標回傳 `{ outcome: "invalid_cursor", reason }`（200）。游標依顯示順序（完成時間新到舊）前進：讀取途中被再次完成的 Session 會換位置，可能在後面的頁重複出現或不再出現。要逐筆走完全部 Session 而不能漏的程式，用依建立時間排序的 walk（`store.walkSessionIds`），不要用完成時間排序的游標。帶 `q` 時走完各頁得到的 Session 和頁碼清單相同，不論單筆大小。Web 列表仍用頁碼與 OFFSET。

`GET /api/sessions/:sessionId/adjacent`（唯讀）接受與清單相同的篩選：`q`、`projectId`、`agent`、`voided`、`verification`、`openItems`、`from`、`to`、`timeZone`（`page`／`pageSize` 不適用，會被忽略）。清單順序是 `(completedAt, 寫入序號)` 由新到舊，與分頁無關。回應 `{ outcome: "adjacent", previousId, nextId, position, total }`：`previousId` 是清單中排在它前面的一筆、`nextId` 是後面一筆（頭尾為 `null`），`position` 從 1 起算，所在頁是 `⌊(position − 1) / pageSize⌋ + 1`。Session 不存在或不在這組篩選內回 `{ outcome: "not_found" }`，專案不在記錄中回 `outcome: "skipped"`（兩者都是 HTTP 200）。有 `q` 時與分頁清單一樣比對每一筆，不受單筆搜尋上限限制，所以 `position`、`total` 一律是實際數字。

### 驗證結果篩選

`GET /api/sessions`（頁碼與游標兩種模式）與 `/api/sessions/:sessionId/adjacent` 的 `verification` 與畫面上的驗證標籤一一對應，每筆 Session 恰好屬於一個值：`passed` 是通過且沒有列出未驗證範圍（`verification.gaps`）、`partial`（部分驗證）是通過但列出了未驗證範圍、`failed`、`in_progress`、`not_run`（回報未執行）、`not_supplied`（沒有回報或內容讀不出來）。清單、`total`、游標與上一筆／下一筆用同一個條件；游標綁定這個值，換值回 `invalid_cursor`。其他值回 400；空字串視為沒有條件。

### 還有下一步

`GET /api/sessions`（頁碼與游標兩種模式）與 `/api/sessions/:sessionId/adjacent` 的 `openItems=only` 只列至少有一件未結項還是 `pending` 的 Session，和 `GET /api/outstanding-items` 預設列出的項目是同一個條件：項目全部完成、不需要或由後續工作取代之後，Session 就不再列出；重新打開一件就回來。MCP `work_list_sessions` 用同一個參數。可以和其他篩選、頁碼、`total`、游標一起用。已作廢的 Session 沒有未結項，所以 `voided=include` 不會多列，`voided=only` 是空的。不帶時沒有這個條件；其他值回 400，空字串視為沒有條件。

`GET /api/sessions` 與 `GET /api/knowledge` 的 `q` 以空白分隔成詞（`"引號片語"` 保持完整），每個詞都必須出現在某個文字欄位。比對不分大小寫，也不分全形半形，任何文字都一樣（`foldForSearch`）；沒有成對的引號只去掉字詞頭尾的，字詞中間的照原樣比對，所以照原文貼上一段一定找得到。1.6.27 起最多採用前 8 個詞，每個詞最多比對前 200 個字元；詞比對改用 `instr()`（結果與先前的 `LIKE '%詞%'` 相同，但不再從每個儲存位置重試整個詞）。每一筆都讀來比對，不論多長，沒有總量上限，成本隨筆數線性成長；`GET /api/sessions` 的頁碼與游標兩種模式、`adjacent` 都一樣。截短的詞與被略過的詞寫在回應的 `warnings: string[]`，HTTP 狀態仍是 200；一般查詢不會出現這個欄位。只有 Agent 的搜尋（MCP）略過超過單筆上限的記錄（Knowledge 256 KiB、Session 4 MiB，都高於寫入上限允許的最大列），並在回應說明略過幾筆，見 [mcp-tools.md](mcp-tools.md)。

## 敏感資料遮蔽

新建記錄的寫入路徑會先移除 `<private>…</private>` 包住的內容（區塊必須有結尾標籤，沒有結尾的 `<private>` 會照原文保存；類型為 `private_block`；整欄更新已保存的 Session 時只移除選取的區塊，而且隱藏是照內容比對：這個 Session 其他欄位與由欄位長出的列（未結事項、決定、標題與 verification 的歷史列）裡文字相同的區塊一併隱藏，改寫過字句的內容不會被找到；Web 編輯器儲存本來就帶 `baseVersion`，不需另附版本；匯出與匯入不會新增 `private_block` 標記，被匯入碰到的標題歷史除外，見[安全政策](../SECURITY.md#敏感資料遮蔽)），再依固定規則遮蔽常見 API token、私鑰、JWT、連線字串密碼及指定變數值。支援的成功寫入回應可能包含 `redactions: { total, byKind }`；欄位只回報數量，不含原始文字或 token 片段。Session detail/list 則會包含 `redactionCount`。可攜式 JSON 匯出會遮蔽既有內容，匯入時也會再次遮蔽；一個儲存欄位當成一份文件遮蔽，命中跨過同一欄位的幾個字串時，每個被蓋到的字串各換成一個標記，不會跨到另一個欄位；鍵名、Session id、列舉值、時間與 Knowledge 頁章節標題這類名稱，命中只是跨過時照原文保留；`redactions.total` 等於新增的標記數。JSON 欄位只改寫被遮到的文字值，不會刪掉或合併欄位與陣列項目，數字、重複的鍵與空白照原文保留，寫入時已遮蔽的值匯出與匯入不會再改變；要整理目前資料庫內的歷史內容，請依[安全政策](../SECURITY.md#敏感資料遮蔽)使用 `pnpm db:redact`。

報告提煉請求與摘要查詢可使用 `period`、`date`、`projectId`／`scopeType`；指定自訂區間時傳入 `period=custom&from=YYYY-MM-DD&to=YYYY-MM-DD`，`from` 與 `to` 必須同時提供且最多 366 天。自訂區間以起訖日期共同識別。1.8.0 起，提煉請求建立時保存它的日曆（各日與時段的起點），一份報告的版本群組是相同專案範圍、期間、起訖日與日曆：同一段日期在日曆不同的時區是不同的日子，各有一份目前版本；別名（例如 `Asia/Calcutta` 與 `Asia/Kolkata`）日曆相同，屬於同一群組。每次發布記下它取代了哪些版本；目前版本是沒有被任何仍存在的版本取代的版本中，`createdAt` 最新者（同時間依 ID）。`currentOnly=false` 依這個順序列出所有版本，`isCurrent` 標出目前版本。`GET /api/reports/summaries` 每頁 1–100 筆（預設 20）；還有下一頁時 `completeness.nextCursor` 帶回 `cursor` 讀下去，篩選不同的游標回 200 `{ outcome: "invalid_cursor", reason }`。`currentOnly=false` 的第一頁另回 `total`，是符合篩選的版本總數；只列目前版本時沒有 `total`，因為要讀完每一個版本才知道有幾組。任一版本都可以刪除；刪除目前版本後，由它沒有取代的最新版本接手，沒有其他版本時這段日期就沒有摘要。每筆摘要與請求帶 `calendarKey`（日曆的識別，群組的最後一欄）與 `timeZone`（請求建立時的 IANA 時區，只是標籤：兩個時區名稱可以是同一個日曆，例如 `Europe/Berlin` 與 `Europe/Paris`，要判斷是不是同一群組請比較 `calendarKey`）；1.8.0 之前建立的請求沒有保存日曆，省略 `timeZone`（時區未記錄），升級時尚未完成的這類請求改為 `failed`，可重新提煉。`GET /api/reports/synthesis-requests/:id` 另帶 `summaryCount`（這個請求發布過且仍存在的版本數；兩台電腦各自完成同一個請求時可能大於 1）。已完成的請求不再接受發布：重送同一份摘要回傳原結果，原版本已刪除時回 200 `report_summary_request_not_ready`。建立請求的 JSON 格式例如 `{ "period": "custom", "from": "2026-09-01", "to": "2026-09-14" }`。

`GET /api/reports/synthesis-state` 回傳 `{ outcome: "report_synthesis_state", calendarKey, summary?, request?, otherSummaries }`。`calendarKey` 是這段日期在 `timeZone` 下的日曆，也就是檢視者的群組；`summary` 是這個群組的目前版本，群組沒有版本時是「時區未記錄」群組（1.8.0 之前的版本）的目前版本；`request` 是這個群組進行中（pending／processing）的請求，沒有時是它最新的請求，群組沒有任何請求時是「時區未記錄」群組最新的請求；`otherSummaries` 是同一段日期其他日曆群組的目前版本，新到舊。每一項都直接以群組欄位查詢，與版本列表的筆數上限無關。Web 以這個回應決定預設顯示的版本與狀態，不比較時區名稱。不合法的區間回 200 `invalid_range`，未追蹤的專案回 `skipped`。

## 未結項

- `GET /api/outstanding-items` 預設只列 `pending` 項目；可用 `status=pending|completed|not_needed`、`projectId`、`page` 與 `pageSize` 篩選及分頁。省略 `projectId` 時只涵蓋目前 tracked 的專案。`sourceSessionId`（完整 id）只列該 Session 的項目，依 `position` 排序；id 不存在，或 Session 不屬於 `projectId` 指定的專案時回 `{ outcome: "not_found", argument: "sourceSessionId" }`（200），Session 屬於未追蹤專案時回 `skipped`。`q` 只留下每個字詞都出現在項目文字或來源工作標題（`sourceSessionTitle`）的項目，拆詞規則與 `GET /api/sessions` 的 `q` 相同；沒用到或截短的字詞寫在 `warnings`。
- 每筆資料帶穩定 `id`、文字、狀態、來源 Session id／標題、專案及建立／更新時間。來源 Session 被作廢後不再出現在清單中。
- `from`／`to` 是來源 Session 完成日期的含首尾日篩選（`YYYY-MM-DD`，`timeZone` 的日曆日，不帶時為伺服器時區；有日期篩選時回應帶 `timeZone`）；非法日曆日期或倒置範圍回傳 `400 invalid_input`。REST 清單維持頁碼分頁（Web 要跳頁與總數）；MCP 的 `work_list_outstanding_items` 只用游標（1.8.0 起 `work_list_sessions` 與 `work_search_knowledge` 也一樣，REST `/api/sessions`、`/api/knowledge` 照舊用頁碼）：`completeness.state` 是 `partial` 時，把 `nextCursor` 當作 `cursor` 再讀，直到 `complete`，每頁裝到回應上限為止（見 [MCP 工具](mcp-tools.md#work_list_outstanding_items)）。
- 已完成與不再需要的項目帶 `closedBy`，由讓它進入目前狀態的稽核事件推得，取不晚於項目 `updatedAt` 的最新一則：`source_session`（Agent 更新來源 Session 自己的 nextSteps 時移除）、`self_reported`（來源 Session 自己說做完了，沒有後來的工作確認）、`later_session`（其他 Session 結案）、`user`（Web 操作，包含在 Web 編輯 Session 工作摘要而移除；雖記錄該 Session 為 actor，但視為人的決定；匯入時一份還待處理、一份只是從清單拿掉才結案，由人選了已結案的那一份，也算人的決定，留一則 `from` 與 `to` 都是 `not_needed` 的事件，兩台做同樣選擇時是同一則）、`cleanup_review`（Agent 提交整理判定時直接結案，稽核事件 source 為 `agent`，連到 request 與 proposal；使用者可在 Web 重新開啟）、`migration`（遷移回填）、`unknown`（找不到事件，或兩台電腦在同一時刻各自結案而說法不同）。待處理項目沒有此欄位。`GET` 可帶 `closedBy`（單一值或逗號分隔的多個值，例如 `later_session,user`）只保留這些結案方式；未知值、重複空值，或搭配 `status=pending` 回傳 `400 invalid_input`。MCP 清單不接受此參數，只回傳欄位。
- `later_session` 與 `self_reported` 另帶 `closedBySession: { id, title, completedAt, verification }`，都是那筆 Session 現在的值；`verification` 與工作清單的篩選值相同（`passed`、`partial`、`failed`、`in_progress`、`not_run`、`not_supplied`）。`cleanup_review` 另帶 `closedByReview: { acknowledged, evidenceCount }`：是否只列為已知限制，以及當時依據幾筆 Session。
- `closingDoubt` 表示紀錄指不出一個還算數的結案者：`no_event`（沒有紀錄）、`several`（兩台電腦同時結案）、`closer_not_here`（結案的 Session 不在這台電腦上，此時沒有 `closedBySession`）、`voided`（結案的 Session 已作廢，或整理判定的依據已不成立）。沒有這個欄位不表示測過，驗證要看 `closedBySession.verification`。
- `GET /api/outstanding-items/ids` 使用 `GET /api/outstanding-items` 的篩選（`projectId`、`status`、`closedBy`、`sourceSessionId`、`q`、`from`、`to`），不分頁，回傳 `{ outcome: "outstanding_item_ids", itemIds, versions, completeness }`（`versions` 是每個 ID 對應的 `version`），依項目進入清單的順序排序，與 MCP 清單是同一條走訪與同一種 cursor。這個順序不會被任何寫入改變，所以「全選」跟著 `completeness.nextCursor` 讀到 `complete` 時，中途被別處完成的項目不會讓其他項目漏掉；走到一半才新增的項目可能不在其中，需要重新全選。`cursor` 綁定篩選，換篩選或亂寫的 cursor 回傳 `{ outcome: "invalid_cursor", reason }`（200）。整理請求保護的項目仍會列出：保護只限制 Agent 的寫入，Web 人工更新照舊可用。
- Web 可呼叫 `PATCH /api/outstanding-items/:itemId`，JSON body 為 `{ "status": "completed" }`、`{ "status": "not_needed" }` 或 `{ "status": "pending" }`。狀態轉換會追加稽核事件；恢復為 `pending` 可重新開啟。這個 API 不提供建立或刪除項目的能力。
- 專案不是 tracked 時回傳 `skipped`；無效的篩選或狀態回傳 `400 invalid_input`。找不到項目回傳 `not_found`，不揭露其他專案是否曾有該項目。
- `PATCH /api/outstanding-items/batch` body 為 `{ "itemIds": ["id1", "id2"], "status": "completed" }`。ID 必須非空且不重複，每批最多 100；不存在或來源已作廢時整批回傳 `400 invalid_input`。含未啟用記錄的專案時整批 `skipped`，不讀內容、不部分更新。成功回傳 `outstanding_items_updated`，`updatedItemIds` 僅包含實際變更者；相同狀態不新增稽核。
- 未結項的 `version` 是文字與「狀態最後設定時間」的摘要值：文字被換過、狀態被改過，或關掉後又重開，都會不同；改專案名稱、存別的 Session 不會。清單、`/ids`、寫入的回應與整理提案（`itemVersion`）都帶它。寫入時把畫面看到的放在 `versions`（`{ "<itemId>": "<version>" }`），`expectedStatus` 放畫面看到的狀態；Server 在寫入的同一個交易裡核對，任何一筆不同就整批回 `409 conflict`、`details.reason: "status_conflict"`，不寫入。帶了 `versions` 卻漏掉的項目，算是沒看過。「已經是要求的狀態」也要先核對，所以重送舊的請求不會改回別人的決定。兩者都沒帶時不核對。
- 復原可傳 `status: "pending"` 與 `expectedStatus: "completed"`（或 `"not_needed"`）。任何一筆狀態已改變，整批回傳 `409 conflict` 並維持原狀；每筆狀態變更與稽核在同一個交易中完成。

## 脈絡

同一件事分幾次做完、用「接續」關聯串起來的一組 Session。四個路由都只讀取，每個請求在一個讀取交易內完成。網頁「關聯」的「脈絡」分頁讀的就是這四個路由，不自己從時間軸算連通分量。

- **上游與起點**：一筆的上游是它建立的有效接續關聯中、這台電腦最早收到的那一條所指的 Session（只看追蹤中專案的 Session）；反覆取上游直到沒有為止就是起點。遇到走過的 Session（環）就停止，從任何成員打開都是同一條脈絡。其他上游列在該列的 `alsoContinues`。最新一筆的驗證缺口多到「還欠什麼」第一頁裝不下時，該列另有 `gapCount`（缺口總數）。
- **成員**：起點相同的 Session。已作廢的照樣穿過，不顯示，另計在 `voidedCount`。顯示中的成員少於兩筆就不是脈絡。`startSessionId` 是完成時間最早的顯示成員，`latestSessionId` 是最新一筆；脈絡屬於最新一筆的專案。
- **清單**（`threads_page`）：依最新一筆的完成時間由新到舊。`projectId` 依最新一筆的專案篩選；`q` 只留下每個字詞都出現在起點或最新一筆標題裡的脈絡，拆詞規則與 `GET /api/sessions` 的 `q` 相同（見[列表搜尋上限](#列表搜尋上限)）。每列有 `startSessionId`、`startTitle`、`latestSessionId`、`latestTitle`、`latestAt`、`latestVerificationStatus`（最新一筆在畫面上的驗證狀態，值同下面的 `verification` 篩選：通過但列出未驗證範圍是 `partial`）、`projectId`、`projectName`、`sessionCount`、`voidedCount`、`owedCount`；有成員的驗證讀不出來時另帶 `unreadableSessions`（幾筆，每筆都算在 `owedCount` 裡）。每一頁都帶 `total`：同一組篩選下全部脈絡的筆數，和這一頁的列讀自同一個快照。
- **列**（`thread.rows`，依完成時間由舊到新，最多 23 列）：23 筆以內全部展開；超過時展開起點、最新一筆，以及依 `layer`、完成時間新到舊選出的 10 筆。`layer`：0 起點與最新；1 還欠事情（驗證 `failed`、`not_run`、`in_progress` 或讀不出來，有待確認的決定，或有開著的未結項）；2 有被推翻的決定；3 有兩筆以上接在後面；4 留下使用中的知識；9 其他（不展開）。沒有提供驗證狀態不算還欠。每個成員的 `verificationStatus` 同樣是畫面上的六種值（含 `partial`）；`partial` 不算還欠。
- **收起的段**（`kind: "fold"`）：兩個展開列之間的兩筆以上（只隔一筆時直接列出）。`count`、`owedCount`（其中幾筆還有事）、`setbackCount`（驗證失敗或有被推翻決定的筆數）、`unreadableSessions`（驗證讀不出來的筆數，沒有時不帶）、`lastAt`、`allSmooth`（全部是第 9 層）。
- **工作資料夾**（`workspace`）：`{ kind: "main" }`、`{ kind: "worktree", name }`、`{ kind: "unrecorded" }`；不回路徑。
- **還欠的事**：`owed` 是逐件的清單，依所屬 Session 由新到舊，不受列數限制。`kind`：`verification`（驗證 `failed`、`not_run`、`in_progress`，`text` 是這個狀態；讀不出來時是 `unreadable`）、`gap`（最新一筆說自己沒驗的一件事，`text` 是那件事；較早的筆可能已由後來的人接著驗，不列）、`decision`、`outstanding`（`text` 是決定或未結項的文字）。`thread_owed_page` 帶 `total`，有讀不出來的驗證時另帶 `unreadableSessions`。
- **成本**：各筆數都是整條脈絡的實際數字，沒有讀取上限。單條脈絡的讀取隨它的成員數成長；清單的 `total` 在索引裡數全部「接續」關聯的起點，資料沒有寫入時沿用；每一頁依最近時間讀到滿頁為止，再讀這一頁脈絡的成員資料，讀的列不隨全部關聯成長。帶 `q` 時會讀每一條脈絡起點與最新一筆的標題。
- **結果**：`GET /api/threads/:id` 回 `thread` 或 `no_thread`（只有一筆）；Session 不存在或專案未追蹤回 404，`segment` 的 `after`／`before` 不是成員時也是 404。cursor 不適用回 200 `{ outcome: "invalid_cursor", reason }`。

## 未結項整理與人工審核

| 方法 | 路徑 | 參數 |
| --- | --- | --- |
| POST | `/api/outstanding-cleanup/requests` | JSON `{projectId,idempotencyKey}`，建立固定 pending 快照 |
| GET | `/api/outstanding-cleanup/requests` | `projectId?`、`status?`（pending／awaiting_review／completed／cancelled／elsewhere）、`page?`、`pageSize?`（1–100） |
| GET | `/api/outstanding-cleanup/requests/:requestId/context` | `cursor?`（上一頁 `completeness.nextCursor`）；每頁放到約 24,000 字元為止，先放快照項目、再放之後完成的 Session；第一頁另帶 `completedAfterRequest`（請求開立後才完成的 Session 指標，至多 10 筆，只有 `id`、`title`、`completedAt`，附 `total`）。`elsewhere` 的請求回 200 `request_not_open` 與 `reason`，只帶 `request`，不帶項目與 Session |
| GET | `/api/outstanding-cleanup/requests/:requestId/proposals` | `reviewStatus?`（accepted 表示已套用；pending 只存在於匯入的舊資料）、page、pageSize（1–100）；每筆帶 `kind`（`resolution`／`acknowledged`）與項目目前的 `itemStatus` |
| POST | `/api/outstanding-cleanup/requests/:requestId/proposals` | `{idempotencyKey,examinedItemIds,proposals}`；path requestId 為準。每筆 `status` 為 `completed`、`not_needed` 或 `acknowledged`（記錄為已知限制，存成 not_needed，只需理由、不附證據 Session）；提交即直接改變項目狀態並寫稽核事件，任一筆過期或不合格則整批拒絕、不寫入（過期為 409；證據不合格為 400 `invalid_input`，details 帶 `reason: invalid_evidence`、`itemIds` 與逐筆原因 `evidenceIssues: [{ itemId, sessionId, code }]`）。證據 Session 可在請求開立後才完成，但須同專案、未作廢、finalized、已完成、晚於項目來源且不在未來。同一請求中先前只標記已檢查、沒有判定的項目，之後仍可補上判定（重新檢查資格與證據）；全部項目都檢視過後請求即完成，再提交回 409 `request_closed`（details.hint 提示開新請求）。沒有接受／拒絕端點；使用者以 `PATCH /api/outstanding-items/batch` 把項目改回 pending 來重新開啟 |
| POST | `/api/outstanding-cleanup/requests/:requestId/cancel` | JSON `{}`；已完成或 `elsewhere` 的請求回 `request_closed`；已套用的判定與未結項狀態維持不變 |

建立與提交成功為 201，policy skipped／not_needed／not_found 為 200；其他讀取與決策成功為 200。相同 key 的建立重試回傳原請求，另一個 key 遇到仍開放請求時回 409。context 無法在保留識別欄位下符合 24,000 字元預算時為 400 `invalid_input`（details.reason 為 `context_too_large`）；格式或 ID／證據不合格為 400 `invalid_input`；stale_proposal、already_examined、idempotency_conflict、request_closed／active_request_exists 為 409 `conflict`，details 含 reason 與適用的 itemIds／requestId。未知例外固定 500 `internal_error`，不回傳資料庫或 Session 內容。

提交以單一 immediate transaction 重新核對 snapshot／來源／證據；任一無效則 proposal、item、audit 整批維持原狀；同 key 重試不增加稽核。取消不刪除記錄，也不改未結項。所有寫入沿用 JSON、Host／Origin 驗證與無資料 SSE changed 通知。提案欄位及時間範圍見 [MCP 整理契約](mcp-tools.md#未結項整理建立讀取與提交-operation)。

## Agent 審查請求與推翻

| 方法 | 路徑 | 參數 |
| --- | --- | --- |
| POST | `/api/agent-review-requests` | JSON `{projectId,idempotencyKey}`，為專案待處理的決策、Knowledge 候選與有疑慮的 Knowledge 建立固定快照 |
| GET | `/api/agent-review-requests` | `projectId?`、`status?`（pending／processing／completed／failed／cancelled／elsewhere）、`page?`、`pageSize?`（1–20，預設 5）；已完成的請求附 `knowledgePages`：`{slug,title,reasons,state}`，清單在請求完成時存下，`state` 讀取時計算（`pending` 仍在更新佇列、`updated` 完成後存過新版本、`checked` 曾排入佇列後離開佇列且沒有新版本、`unchanged` 其餘）；`knowledgePagesTotal` 是完成時受影響的頁共幾頁，與清單一起存下，清單最多 12 頁；`null` 表示不知道（1.8.0 之前完成的請求只存了清單，或清單是在頁面狀態還沒跟上時算的）。`knowledgePagesCompleteness` 在超過 12 頁時為 `partial`（`unresumable.window` 為 `agentReview.completionPages`），頁面狀態還沒跟上紀錄時為 `pending`，清單可能漏頁、`state` 可能是舊的 |
| GET | `/api/agent-review-pending` | 無參數；每個 tracked 專案目前待處理的項目數：`projects: [{projectId,projectName,decisionCount,candidateCount,knowledgeCount}]`，沒有待處理項目的專案不列出；數量與新請求的快照一致（最多 500 筆） |
| POST | `/api/agent-review-requests/:requestId/cancel` | JSON `{}`；已完成或 `elsewhere` 的請求回 `request_closed`；已處理的結果保留，未處理的項目回到使用者的待確認清單；取消後不帶 `failureReason`（先前逾時的原因一併清掉） |
| POST | `/api/session-decisions/:decisionId/overturn` | JSON `{projectRoot,expectedRequestId}`；只接受 Agent 處理過的決策；`expectedRequestId` 是清單上該決策的 `reviewRequestId`；清單上沒有 `reviewRequestId`（來源電腦的審查還沒結束就匯入）時省略它 |
| POST | `/api/knowledge/candidates/:candidateId/overturn` | JSON `{projectRoot,expectedRequestId}`；只接受 Agent 處理過的候選；`expectedRequestId` 是清單上該候選的 `reviewRequestId`；清單上沒有 `reviewRequestId`（來源電腦的審查還沒結束就匯入）時省略它 |
| GET | `/api/agent-review-knowledge` | `projectRoot?`、`limit?`（1–200，預設 50）、`cursor?`；Agent 處理過、結果仍有效的 Knowledge，依處理時間新到舊、同時間時 id 大者在前（1.8.0 起以游標分頁，之前最多 200 筆） |
| POST | `/api/knowledge/:knowledgeId/overturn` | JSON `{projectRoot,expectedRequestId,expectedKnowledgeRevision}`；只接受 Agent 處理過的 Knowledge；兩個值取自 `GET /api/agent-review-knowledge` 該筆的 `requestId` 與 `knowledgeRevision` |

- 每個專案同時只有一個開放（pending、processing 或 failed）的請求。建立成功為 201；專案已有開放請求或相同 key 重試時回傳原請求並帶 `duplicate: true`。專案沒有待處理項目回 200 `agent_review_not_needed`，專案不是 tracked 回 200 `skipped`。不能完整判斷哪些 active Knowledge 之後又有相關變更（路徑索引還沒跟上，或有記錄無法放進索引）時，建立的請求另帶 `unchecked`（`completeness` 與說明怎麼做的 `reason`）；索引跟上、而且目前的請求完成或取消後，再開的請求才會納入這類 Knowledge；索引由較新版本建立（`newer_version`）時要先更新 App。沒有項目能放進快照、又不能完整判斷時回 200 `agent_review_unchecked`（`projectId`、`unchecked`），不是 `agent_review_not_needed`（1.8.0 起）。
- 回應的請求含 `itemCount`、`omittedCount`（超過 500 筆上限、未納入快照者；不含沒算出是否過時的 Knowledge）、`decisionCount`、`candidateCount`、`knowledgeCount`、`appliedCount`、`skippedCount`、`openCount`，以及 failed 或因項目全部被刪除而 cancelled 時的 `failureReason`。
- `GET /api/session-decisions` 的 `status` 另接受 `agent_reviewed`；`GET /api/knowledge/candidates` 另接受 `reviewedBy=agent`（搭配 `status=accepted` 或 `rejected`）。處理過的項目帶 `reviewedBy`、`reviewReason`、`reviewRequestId`，理由是 Agent 提供的未信任文字。
- `GET /api/agent-review-knowledge` 回 `outcome: "agent_reviewed_knowledge"`、`items`、`completeness`（還有下一頁時 `nextCursor`），第一頁另帶 `total`（範圍內結果仍有效的筆數，不受分頁影響；帶 cursor 的呼叫只回傳清單）；cursor 綁定專案範圍，換範圍或亂寫的 cursor 回 200 `{ outcome: "invalid_cursor", reason }`。每筆含目前的 `knowledge`、Agent 的 `verdict`（`confirm`、`archive` 或 `supersede`）、`reason`（未信任文字）、`reviewedAt`、`requestId`、`knowledgeRevision`（這筆 Knowledge 最後一次寫入的不透明標記，任何寫入都會改變它；它也帶著資料庫識別，所以還原資料庫之後，還原前讀到的標記一律視為已變更（`knowledge_changed`）），supersede 另帶 `successor`。同一筆 Knowledge 有多個 Agent 結果時只列目前有效的一個：依處理時間、同一毫秒內依本機處理順序、最後依 id 取最新且未推翻的一筆。專案不是 tracked 回 200 `skipped`；`projectRoot` 為空字串時視同未提供，列出全部專案；超過長度上限回 400 `invalid_input`。
- Knowledge 推翻回 `outcome: "agent_review_overturned"` 與 `reviewedKnowledge`，其 `action` 為 `confirmation_withdrawn`（撤回這次確認，之後的確認時間與複查狀態由剩下的回報算出）、`restored`（封存的 Knowledge 回到 active）或 `unchanged`（Knowledge 在 Agent 處理後又被改過）。supersede 的推翻會封存 Agent 建立的新 Knowledge、還原舊的，新 Knowledge 的結果在 `knowledge.action`。那次封存若拿掉了專案慣例標記，`restored` 另帶 `reviewedKnowledge.convention`：`restored`（標記連同原本的時間一起恢復）、`convention_limit_reached`（專案慣例已滿）、`needs_review`（需要複查）、`text_changed`（目前的標題或內文不是當初標記的那一份，或無法確認）或 `not_active`；後四種只恢復 Knowledge。原本沒有標記，或之後使用者取消過、它又被指出矛盾過，沒有這個欄位。推翻後該 Knowledge 不再進入之後的審查請求。
- 推翻封存或取代時，只有目前的封存狀態就是那次裁決造成的才還原（以裁決 ID 對照變更歷程）；之後有人還原又重新封存、改選回前一版，或狀態是匯入的另一台造成的，回 `action: "unchanged"`，Knowledge 不變。兩台電腦在同一個版本時間寫出同樣狀態時分不出是誰寫的，同樣回 `unchanged`，請手動還原。
- 推翻取代、決策提升或候選採納時，那次裁決建立的 Knowledge 若仍為 active，而且之後被人接手（使用者確認過、由使用者採納或提升、設為慣例，或改過標題、內文、封存過又還原），整筆拒絕、什麼都不寫：回 409 `conflict`（details.reason 為 `created_knowledge_kept`，`knowledgeId` 是那一筆）。畫面訊息是「這筆裁決建立的規則之後被改過、確認過或設為慣例，所以沒有推翻。要還原舊規則，請先封存新規則。」（英文："The rule this verdict created was changed, confirmed or made a convention since, so nothing was overturned. To bring the old rule back, archive the new one first."）。要還原舊規則，先封存 `knowledgeId` 那一筆，再推翻一次。變更歷程沒有記是誰改的，所以 Agent 用一般工具改過那一筆的內文也會擋下。
- 推翻封存時，那一筆 Knowledge 的變更歷程讀不出來，就無法確認封存是不是這次裁決造成的：回 409 `conflict`（details.reason 為 `history_unreadable`），什麼都不寫，項目留在清單；使用者可以在 Knowledge 頁自行還原。還原成功但慣例標記的歷程讀不出來時，`reviewedKnowledge.convention` 是 `unreadable`，請使用者再確認一次慣例標記。
- `POST /api/knowledge/:knowledgeId/overturn` 與 `/api/knowledge/candidates/:candidateId/overturn` 路徑段數不同，不會互相比對。
- 候選與決策的推翻把項目送回待確認，並在 Agent 建立的 Knowledge 仍為 active 時封存它。回應 `outcome: "agent_review_overturned"`，`knowledge.action` 為 `archived`、`unchanged` 或 `missing`。項目不是 Agent 處理的回 409 `conflict`（details.reason 為 `not_agent_reviewed`）。決策與候選省略 `expectedRequestId` 時：項目其實記著請求就回 409 `decision_changed` 並附 `requestId`；推翻後再送一次回 `not_agent_reviewed`，沒有 `duplicate`。Knowledge 必須帶 `expectedRequestId`，缺少回 400 `invalid_input`；還沒結束的審查處理過的 Knowledge，要等那次審查結束後再匯入才會列出（1.8.0 起）。
- 推翻只撤銷清單上看到的那一個 Agent 結果，並在寫入交易內核對：該結果已推翻時回同樣的成功並帶 `duplicate: true`，不寫入；目前有效的是另一個結果時回 409 `conflict`（details.reason 為 `decision_changed`，`requestId` 是目前有效結果的請求）；Knowledge 在清單讀取後被寫入過（人工編輯、匯入、永久刪除來源 Session 等）回 409 `conflict`（details.reason 為 `knowledge_changed`）。兩種衝突都不寫入，請重新讀取清單。推翻成功時，同一項目若還有較早的 Agent 結果，它恢復有效並出現在清單上，回應的 `standing` 列出它（`requestId`、`verdict`、`decidedAt`），可再推翻。Knowledge 推翻缺 `expectedKnowledgeRevision` 回 400 `invalid_input`。
- 狀態碼：request_not_open、request_closed、idempotency_conflict、not_agent_reviewed、decision_changed、knowledge_changed、created_knowledge_kept、history_unreadable 為 409 `conflict`；格式不合格為 400 `invalid_input`；policy skipped、not_needed、not_found 為 200。未知例外固定 500 `internal_error`。

pending／awaiting_review 整理快照中的項目受 Agent 寫入防護：finalize 完成／取代與來源 nextSteps 編輯不能直接結案。Web 逐筆／批次人工操作仍可使用；若改動來源或項目，原建議會由版本核對判為過期。取消或完成整理請求後恢復正常 Agent 收尾結案。

新增五個 project-data 表與 audit 關聯參與匯出、匯入、敏感資訊遮蔽與永久刪除；舊 schema bundle 預設空表與 null 關聯。整理理由是審核資料，不加入搜尋索引；原項目與來源仍由 Session 搜尋。遮蔽或重新匯入可能改變指紋，待審建議會保守視為過期，需要重新核對。

## Metadata backfill

當既有 Session 顯示 Verification 待回報、明確 not_run，或沒有 changed-files metadata 時，可以先預覽缺口，再由 Agent 提供已確認的資料批次回填。

- MCP：透過 `work_read` 執行 `work_preview_metadata_backfill` operation；可選 projectRoot 與 limit。
- 「管理 → 補上缺的資料」按下「看看缺哪些」後，若找到缺口，WorkLog 會在中央 SQLite 建立一筆 pending metadata backfill request；不會猜測，也不會直接修改 Session。
- UI 會顯示請求狀態與要對 Agent 說的那句話；使用者只需要在目前的 Codex 或 Claude 對話輸入：`請處理我剛在 Work Intelligence 找到的缺資料。` 也可以不掃描，直接請 Agent 補齊；沒有待處理請求時 Agent 會用 `work_request_metadata_backfill` 自己建立一筆。
- MCP Agent 會自動找最新的 pending／processing request，取得 bounded context，依 project policy 檢查對應 tracked project 的 handoff、worktree 或 diff，再透過 `work_write_overwrite` 執行 `work_apply_metadata_backfill` operation。使用者不需要提供 requestId、JSON 或工具順序。
- MCP：Agent 檢查對應的 handoff、worktree 或 diff 後，透過 `work_write_overwrite` 執行 `work_apply_metadata_backfill` operation，updates 內只放明確確認的 sessionId 與 metadata；帶入 requestId 時，所有缺口完成後 request 才會標為 completed，部分回補則保留為 processing 並回傳 remainingItems。
- REST：GET /api/backfill/metadata/preview?projectRoot=tracked-project-root
- REST：POST /api/backfill/metadata-requests 建立待 Agent 處理請求；GET /api/backfill/metadata-requests 查詢狀態；GET /api/backfill/metadata-requests/:id/context 取得受控 context。一筆請求最多收 500 個 Session；建立的回應帶 `notCollected`：同一範圍現在仍缺資料、但不在這筆請求裡的筆數（只算記錄中的專案）。請求完成後，回填的回應與 context 的第一頁也帶它。
- REST：POST /api/backfill/metadata，body 為 { updates: [...] }。
- UI：「管理 → 補上缺的資料」可以掃描並查看缺口、建立 pending request、複製給 Agent 的句子，再開啟來源工作；UI 不會替 Agent 猜測或自動寫回。
- 預覽不會讀取或猜測檔案變更；回填逐筆檢查 project policy，不建立新 Session，也不改變原本的 idempotencyKey、summary 或 events。
- 同一批次重複 sessionId 會回報 failure；paused、ignored、unregistered 專案會安靜 skipped。
- 以 `projectId` 建立或查詢 project-scoped 回補時，policy skip 回應會保留 `projectId`；unknown id 也不會被錯誤放進 `projectRoot` 欄位。

## 報告頁的讀取

`GET /api/reports` 的每個數字都對整個期間計算，不受列出幾筆影響。清單只帶前幾筆與總數，其餘用游標往下讀，期間有多少 Session 都可以讀到最後一筆。

- `lists` 對 `sessions`、`startedEarlier`、`continuedLater`、`updatedInPeriod`、`inProgress` 各給 `{ total, nextCursor? }`；沒有 `nextCursor` 就是已經列完。`sessions` 前幾筆在頂層，跨期三張在 `spanning`，進行中在 `inProgress.sessions`。
- 其餘清單不在報告裡，直接讀 `GET /api/reports/lists/:list`：`unverified`（改了檔案但沒有完整驗證的 Session）、`pendingDecisions`（等待確認的 Agent 自主決策）、`decidedDecisions`（其他決策）、`evidence`（有來源證據的 Session，各附它的證據）。`evidenceKind` 與 `evidenceQuery` 只篩選 `evidence` 這張清單；`evidenceQuery` 的每個字詞都要出現在證據本身、來源工作標題或專案名稱裡，拆詞規則與 `GET /api/sessions` 的 `q` 相同（見[列表搜尋上限](#列表搜尋上限)）。
- 每一頁是 `{ outcome: "report_list", list, items, total?, completeness }`。`total` 只在第一頁（沒帶 `cursor`）出現；`evidence` 的 `total` 是證據筆數，不是 Session 數。`completeness.nextCursor` 讀下一頁，篩選很少命中時一頁可以是空的而仍有下一頁。
- 游標記著它讀到的資料：期間、專案或篩選不同時回 `{ outcome: "invalid_cursor", reason: "other_query" }`，資料在兩頁之間變了回 `reason: "data_changed"`，兩者都從第一頁重讀。Web 遇到後者會連報告一起重讀，並讀回原本顯示的筆數。
- 決策只在這兩張清單，報告頁的回應沒有 `decisions`；`notes` 是 `{ total, items }`：`items` 是期間內最新 8 筆 Agent 寫的結語與備註，`total` 是全部的筆數。
- `risks[]` 每筆有 `code`（`failed`、`not_run`、`not_supplied`、`gaps`、`no_handoff`、`no_files`、`hotspot`）、`sourceSessionCount`、`newestSessionId`，不帶 Session id 清單；驗證類風險另有 `withoutFiles`（其中沒有改檔案的 Session 數），熱點另有 `failedCount`。`projects[]` 同樣只有數量。`days` 是期間內有完成工作的日子，各附驗證狀態的數量。

## 報告匯出

報告頁可以下載目前選定範圍的 Markdown 或 JSON。匯出內容與報告頁使用同一份 deterministic report data，不會重新推測或修改任何 Session。

- REST：GET /api/reports/export?period=week&date=YYYY-MM-DD&format=markdown
- REST：GET /api/reports/export?period=month&format=json&projectId=tracked-project-id
- MCP：透過 `work_read` 執行 `work_export_report` operation，format 可填 markdown 或 json
- markdown 會包含期間摘要、上一期比較、主要完成事項、Verification、風險、決策、工作結語與備註、跨期工作、「進行中（未計入完成）」、趨勢、專案分布與來源證據。
- markdown 的標題、欄位、狀態、風險與來源證據文字依請求的語言（`?locale=zh-TW|en-US`，沒帶時依語言標頭、記錄的語言、系統語言）；專案名稱、Session 標題與摘要、檔案路徑、來源引用與 Agent 寫入的內容照原文。json 與回應的 `report` 只有 `periodSummary` 依語言，風險與來源證據固定是繁體中文。
- `GET /api/reports` 的 `risks`（含熱點）的固定文字也依請求的語言；`evidenceQuery` 比對繁體中文原文（使用者寫的內容照原文），所以兩種語言留下相同的列。
- json 會保留完整的 WorkReport 結構，適合後續自動化或外部保存。`inProgress` 為 `{ total, sessions }`：Verification 為 `in_progress` 的開工記錄不計入 `totals`，改列在這裡；`totals.verification.in_progress` 固定為 0。
- 匯出列出期間的每一個 Session、證據、跨期與進行中的工作，沒有筆數上限；檔案大小隨期間增加。totals、verification、風險、專案分布、期間比較、`trends` 與 `timeSlots` 以每個 Session 計算，各桶加總等於 `totals`。`decisions` 是 `{ total, items }`，匯出時 `items` 列出期間的每一筆決策，各附來源 Session、`origin` 與 `reviewStatus`。`notes` 也是 `{ total, items }`，匯出時 `items` 列出期間內每一筆 Agent 寫的結語與備註，不含伺服器自己寫的註記。`timeSlots` 只在日報（`period` 為 `day`）回傳六個四小時時段，各含 `startHour`（0、4、…、20）、`sessions` 與 `events`，依 Session 完成時間的伺服器本機時間計算；其他期間為空陣列。Markdown 的日報另有「時段分布」表。
- 專案範圍仍遵守 tracked-only policy；unregistered、paused、ignored 會安靜回傳 skipped。
- 可加 `evidenceKind`、`evidenceQuery` 只匯出部分來源證據（期間、專案與 `totals` 不變）。有篩選時 markdown 在「來源證據」下多一行（依 `locale`）註明列出幾筆，json 與回應的 `report` 多一個 `evidenceFilter`（`{ kind?, query? }`）；沒有篩選時兩者都不出現。篩選後的筆數可能多於未篩選：沒有關鍵字時，事件只列每個 Session 的第一筆。

## 備份與匯出

- REST：GET /api/backups 列出備份（檔名、種類、時間、大小，及手動／自動的保留份數 `keep`／`automaticKeep`）；POST /api/backups（body `{}`）建立手動備份。
- 自動備份以 server 的本機日曆日為單位每天最多建立一份，預設保留最近 3 份；手動備份另有獨立的 3 份保留額度，不會影響自動備份排程或刪除自動備份。每種備份各自計算份數，互不擠掉：整理前（種類 `maintenance`）、還原前（`restore`，檔名 `pre-restore-` 開頭）與刪除專案前（`deletion`）的份數同手動備份（`keep`），匯入前（`import`）同自動備份（`automaticKeep`），刪除 Session 前固定 3 份，升級前固定 2 份。
- REST：POST /api/export（body `{}`）即時產生整份資料的 SQLite 快照，以 `application/vnd.sqlite3` 下載，暫存檔在傳送後刪除。可攜式 JSON 使用 `{"projectIds":["<id>", …]}`，1 到 5,000 個專案合成一個檔案，要全部就列出全部的 id；空清單回 400 `invalid_input`，不會變成整份匯出。重複的 id 算一次，檔頭的 `scope.projectIds` 依 id 排序；有任何一個 id 不存在就回 404 `project_not_found` 並列出每一個找不到的 id。1.8.0 起不再接受 `scope` 與 `projectId`（1.7 匯出的檔案仍可匯入）。檔案上限為 256 MiB，超過回 413。所選專案裡讀不出來、以遮蔽後的原文寫進檔案的格數，寫檔時一併數出，放在回應的 `X-Work-Intelligence-Unreadable-Cells` 標頭（沒有時是 `0`），畫面與命令列匯出後會說出來。匯出在背景子行程直接寫成暫存檔再串流下載，記憶體不隨檔案大小增加。
- REST：可攜式 JSON 匯出超過匯入端的上限時回 413 `payload_too_large`，不傳回任何檔案：所有資料表合計超過 200,000 筆，檔案超過 256 MiB，或有一個值超過 2,000,000 個字元。`error` 依 `x-work-intelligence-locale`（`zh-TW`／`en-US`）說明是哪一項與可行的做法；只選一個專案時不會建議分成幾次匯出。
- 可攜式 JSON 帶 29 種資料。以下六種留在原本的電腦：報告的請求、摘要、改寫與版面、取代紀錄，metadata 回補請求，提醒的顯示偏好；整份 SQLite 快照會保留它們。1.7 匯出的檔案可能有這六種列，匯入時略過，預覽與結果以 `notCarried` 回報各資料表筆數（沒有時省略）。工作關聯要兩端的 Session 都在所選專案裡才會寫進檔案。
- 寫檔之前，匯出在同一份快照裡核對每一列和它的上層：上層要存在，兩邊寫的專案與編號要相同。有任何一列不符就停止，回 409 `export_incomplete`，不寫檔也不改資料。
- `GET /api/export/projects` 回 `{ projects: [{ projectId, sessions, voidedSessions, knowledge, knowledgePages }] }`，依 id 排序；`sessions` 是匯出與永久刪除會帶到的全部，`voidedSessions` 是其中已作廢、清單不列出的。`POST /api/export/preview` 收 `{ projectIds }`，回 `{ projectIds, counts: { sessions, knowledge, knowledgePages }, linksLeftOut: [{ projectId, links }], editedReports }`：`linksLeftOut` 依沒選的專案列出仍有效、因為另一端沒選而不會寫進檔案的工作關聯筆數，`editedReports` 是最新版本有手動改寫、匯出檔不會帶走的報告份數（所選專案的報告，加上引用到所選專案 Session 的全部專案報告；只改版面的不算）；手動修改或引用的 Session 有一格讀不出來、所以判斷不了的報告不算在內，另以 `unreadableReports` 回份數（沒有時省略）。數字和匯出用同一組條件、在同一份快照計算，空清單與不存在的 id 的回應也和匯出相同。預覽不核對每一列的上層，所以預覽成功後匯出仍可能回 `export_incomplete`。
- 匯出內容裡有匯入收不下的值（遮蔽後超過 2,000,000 字元、JSON 超過 100 層，或一列超過 32 MiB）時同樣回 413 `payload_too_large`、不傳回任何檔案。`error` 依語言給總數，並列出前 20 筆：工作記錄標題（遮蔽後）、資料表、列序（從 0，與匯入訊息相同）與欄位、目前大小與上限；`pnpm db:export` 顯示同一段文字且不覆蓋既有檔案。請縮短或刪除這些內容後再匯出，或改用整份備份；列出的都是沒有編輯入口的記錄（例如事件、更新紀錄）時，`error` 只寫刪除該筆記錄或改用整份備份。匯出一遇到第一個超過的上限就停：列數或檔案大小先超過時，只說明那一項，不列超限的值；處理後再匯出一次才會列出。
- 沒有任何專案時，`scope: "all"` 的匯出回 404 `project_not_found`、不傳回任何檔案，`error` 依語言為「目前沒有可匯出的專案。」或 “There is no project to export yet.”；`pnpm db:export --all` 顯示同一段文字且不留檔。匯入本來就拒絕沒有專案的檔案。
- REST：POST /api/import/preview 與 POST /api/import 都接受 `{ "bundle": <可攜式匯出>, "projectId"?: "<id>", "remap"?: [{"from":"<舊路徑>","to":"<新路徑>"}], "strategy"?: "merge" | "newer-wins", "takeBack"?: ["<專案 id>"] }`。`takeBack` 是要放回的專案，見下方；`projectId` 可從多個專案的匯出檔挑選單一專案（同一個檔案分幾次匯入時，另一端的 Session 已在本機的工作關聯會一起匯入，順序不影響結果；在這台移除過的關聯不會恢復，但其中一個專案在這台刪除、再用 `takeBack` 放回時會加回來，計入預覽的 `additions`）；`remap` 可重複多筆，以完整路徑片段比對、Windows 路徑不分大小寫，並依新路徑轉換分隔符號。只有匯入端點把 request body 上限提高至 256 MiB；超過回 413（宣告的 Content-Length 已超過時不讀 body），格式錯誤回 400，磁碟可用空間不足 body 大小的 2.5 倍時回 507 `database_disk_full`。body 先串流存到資料庫旁專用資料夾 `.work-intelligence-transfer/import-*`，再由背景子行程逐列讀取驗證，記憶體隨列數而非檔案大小增加；每個資料表最多 200,000 列，超過時錯誤訊息會指出是哪個資料表。匯出檔為 `formatVersion` 2（1.8.0 起，多了已退役決策、已撤回確認與已移除 Session 連結的狀態欄位，以及 Knowledge audit 在同一 Knowledge 內的寫入順序 `sequence`）；可匯入 `schemaVersion` 31 到目前版本、`formatVersion` 1 或 2 的匯出檔，`formatVersion` 1 的檔案缺少的狀態欄位視為空，audit 的 `sequence` 視為 0（同一毫秒內改依 ID 排列）。1.7 以前的版本會拒絕 `formatVersion` 2 的檔案且不寫入。之後 migration 新增的欄位以匯入預設值補上（例如 schema 33 的候選 `overlaps_json` 為空），較舊匯出檔沒有的資料表視為空。比目前程式新的匯出檔回 400 `unsupported_schema`，訊息請使用者先更新 Work Intelligence；早於 31 的匯出檔也以同一代碼拒絕。
- REST（1.6.48 起，Web UI 使用）：POST /api/import/staged?strategy=<merge|newer-wins> 以匯出檔本身作為 request body（`Content-Type: application/json`，不包在 `{bundle}` 裡），上限與磁碟檢查同上。伺服器存檔、在背景子行程驗證一次，回 201 `{ stagingId, expiresAt, header: { schemaVersion, exportedAt, scope, projects: [{id, name, rootPath}] }, preview }`；`preview` 是以該 strategy、未選專案與未轉換路徑時的預覽。之後以 POST /api/import/staged/:stagingId/preview 與 POST /api/import/staged/:stagingId 帶 `{ projectId?, remap?, strategy?, takeBack? }` 預覽與匯入（匯入時另有 `choices?`，見下方），不必再上傳；DELETE /api/import/staged/:stagingId（body `{}`）取消。`stagingId` 是 32 bytes 隨機值，只回給上傳的請求；暫存檔在匯入成功、取消、上傳後 30 分鐘或下次啟動時刪除，驗證失敗的檔案不保留。同時最多保留 2 份：再上傳時刪除最舊且未使用中的一份，兩份都在使用中時回 409。過期或不存在的 id 回 404 `not_found`（「暫存的匯入檔已過期或不存在；請重新選擇檔案。」）。
- 相同專案 ID 已存在但根路徑不同時，自動以本機根路徑轉換該專案的根路徑與 handoff 來源路徑，結果列在 `autoRemaps`（`projectId`、`from`、`to`、`snapshots`）。
- 這台的證據仍是作廢、匯入檔裡同一筆解除作廢、摘要不同，而且檔案裡有把它更正成該摘要的事件，因而形成衝突時，衝突原因會註明「歷程說已更正，這台的證據仍是作廢」：更正的事件是只追加的歷史，可能已經匯入，證據本身要改用 `newer-wins` 或在這台更正。
- `strategy` 預設 `merge`：只新增本機沒有的列。`newer-wins`：同 ID 內容不同的列，檔案那一份能證明接在本機之後時才覆寫；兩種策略都不拿較舊的一份覆寫，只追加的歷史表與本機專案列永不覆寫。
- 誰接在誰之後（schema 96 起，`sessions`、`evidence`、`knowledge`、`session_decisions`、`knowledge_pages` 的標題與提問、`session_diagrams`、`knowledge_candidates`、`outstanding_items`）：每一列的 `vv` 記著每台電腦改過它的內容幾次（`{"<作者碼>": 次數}`；升級前的內容與沒有 `vv` 的舊檔案，以內容與時間算出、開頭是 `~` 的碼記一次；Session 的碼包含收尾時附的圖表與每個決策的出處與留下的未結項），只比次數，不比時間，所以時鐘不準不會讓一份蓋掉另一份。檔案的每個次數都不小於本機的，而且至少一個較大，就是接在本機之後：`newer-wins` 覆寫，`merge` 列為 `newer_content` 衝突。反過來就保留本機，不算衝突。兩邊有同一個 `~` 碼時，其餘的 `~` 碼不比。兩邊各有對方沒有的次數（有共同的碼是兩邊都改過；沒有共同的碼是升級到 schema 96 之前就不同，或兩台各自建立）時判斷不出先後，由人選，見下一項。接在本機之後、但含有這台電腦會遮蔽的文字時列為 `blocked` 衝突，兩種策略下都保留本機。使用者隱藏過文字的列不保留 `~` 碼，所以之後再匯入一份仍含原文的舊檔會再列出一次。檔案的列被這台的規則遮蔽時，次數照檔案的，不另外加一；由人選過的除外。內容相同時不論次數與時間都不是衝突：兩邊的次數合併（每個作者取較大的，兩邊的 `~` 碼都留），`newer-wins` 時另外取較晚的時間。合併次數也是寫入，所以 `writesData` 是 `true`，但不計入 `updates`。本機這一列存著的 `vv` 讀不到時（schema 98 起），判斷不出先後：內容不同就由人選，內容相同就直接合併；資料庫同時換一個新的作者碼，本機那一份從 `{"<新碼>": 1}` 算起。匯出的檔案一定讀得到：這種列在檔案裡帶一個只用一次的新碼，資料庫不變。檔案裡的 `vv` 讀不到時仍拒絕整份檔案。
- 判斷不出先後的列由人選（schema 96 起，兩種策略都一樣）：有這種列時，預覽帶 `differences`：`{ digest, preselected, groups: [{ projectId, table, origin, newer, count }] }`，沒有時省略。它們不算在 `additions`、`updates`、`keptLocal` 與 `conflicts` 裡。`origin` 是 `both_changed`（兩邊從同一份各自改過）或 `order_unknown`（沒有共同的碼）；`newer` 是修改時間較晚的一邊（`file`、`local`，缺時間或時間相同時是 `null`），只供參考；`preselected` 是畫面先選的（`newer-wins` 是 `newer`，`merge` 是 `undecided`）。
- 差異清單：POST /api/import/staged/:stagingId/differences 帶 `{ options, projectId?, table?, cursor? }`，`options` 是那次預覽的選項加上它的 `planDigest`（放在 `expectedPlanDigest`）。每頁 50 筆，每筆有兩邊的修改時間與內容不同的欄位；狀態、種類這類欄位是代碼，由畫面換成文字。用來分辨同名資料的標示：關聯以外的列帶 `mark: { time, shortId? }`，`time` 是那筆資料的時間（決策是所屬工作的完成時間）；`shortId` 只在整份差異裡同一種資料的名稱與時間（到分鐘）相同時才有，取 ID 開頭至少 4 個字元，仍分不開再加長。`session_links` 列改帶 `link: { local, file }`，每一份是 `{ from, to, relation, removed }`，`from`、`to` 是 `{ id, title, time, shortId? }`（`from` 接續自 `to`）；它的 `direction` 欄位值是起始那一端的工作 ID。預覽時把清單寫成暫存檔旁的一個檔案，所以翻一頁的成本不隨總筆數增加；它和暫存檔一起刪除。預覽之後資料改變時回 409 `import_plan_changed`。
- 選擇：匯入的 `choices` 是 `{ digest, rules: [{ projectId, table, take }], picks: [{ table, id, side }] }`。先看 `picks`（`side` 是 `file` 或 `local`），再看該專案與資料表的 `rules`（`take` 是 `newer`、`local`、`file` 或 `undecided`；`newer` 遇到 `newer` 為 `null` 的列等於 `undecided`）。`digest` 和目前資料算出的不同回 409 `import_plan_changed`；有差異而沒有帶 `choices` 回 409 `import_choices_required`；缺少某一格的 `rules` 或 `picks` 指到不在清單裡的列回 400 `invalid_input`；都不寫入。選了的一邊寫成接在兩邊之後的一次修改，所以另一台下次匯入時直接取它，不再列出；工作紀錄的收尾圖表跟著該紀錄的選擇。`undecided` 不改本機那一列，下次匯入再列出；預覽的 `differences.ties`（沒有時省略）是 `[{ waiting, on }]`，每筆是 `{ projectId, table, id, newer }`，`on` 的另有 `name`（同 `rows` 的名稱）與 `mark`：`on` 的每一筆都選了邊，`waiting` 的選擇才會存，否則算 `undecided`。兩邊寫的決策出處不同、而所屬工作紀錄還沒選時就是這樣；檔案裡新的歷史列（稽核、事件）照常新增。結果以 `taken: { file, local, undecided }` 回報筆數，沒有差異時省略。
- 收尾時附的圖表是 Session 內容的一部分：`work_finalize_session` 的 `diagrams`（每個位置的標題、種類、格式版本、原始碼、有沒有作廢與作廢原因）有變時，Session 的次數加一，一次交易最多一次；作廢與還原這些圖表也算，但不改 Session 的內容時間。摘要列出的每個決策是誰做的（`origin`）、留下了什麼（`session_decisions.left_json`，存的是同一個 Session 的未結項 id，schema 97 起）也是 Session 內容的一部分：整個值跟著留下的那一份 Session，不逐筆合併；兩邊同字的未結項併成一筆時，裡面的 id 換成留下的那一筆。舊檔案沒有這一欄時保留這台的值；這個檔案同時帶來這台沒有的未結項時，改為分不出來。只有它不同、而且要由人選時，列出的是那個決策，Session 的次數在同一個 Session 的這種決策全部回答之後才變，不論選哪邊都只加一次。另外附加的圖表和 Session 無關，只看自己的次數。Session 取檔案的那一份時，這些圖表整組換成檔案的，包含作廢狀態；兩台各自改過（例如一台重畫、另一台作廢）時只列出那個 Session，兩台各自保留自己的整組。兩台在同一個位置各自畫了一樣的圖不算衝突。檔案裡一個 Session 的這種圖、決策或未結項有一筆無法匯入時，整個 Session 都不匯入、次數不合併，並列為 `dependency`。
- 不列入內容比較的有時間、清單裡的位置、各機自行衍生的欄位（例如 Session 的 `updated_at` 與 `redaction_count`；更新 Session 時 `redaction_count` 取兩邊較大的值，所以不會少報，但兩邊各自遮蔽過不同的值時可能不是總和）。作廢與否、是否退役要相同，作廢的時間不用。決策與候選的 `knowledge_id`（成為哪一筆 Knowledge）兩邊都有值而且不同時是內容不同；只有一邊有值時不是，次數較新的一邊說了算，分不出時取有值的。比 schema 81 舊的匯出檔，其 `content_updated_at` 不採用（1.7 以前不是每次修改都更新它）。`outstanding_items` 是否在清單裡、位置與文字跟著匯入後保留的那份 Session 摘要，狀態仍逐列比較；例外是另一邊因為自己的清單拿掉該項才標為 `not_needed`、而保留的清單仍列著它時，取保留清單那一邊的狀態。比較前以相同規則遮蔽本機文字、忽略 changed-file provenance 的合併順序。注意事項偏好（`attention_preferences`）不逐欄比較、也不比新舊：本機已有那一列（同 ID，或同一組專案、類型與來源）時整列保留、計入 `skipped`，本機沒有時新增為可見。Session 關聯以「一對 Session」比較，不看 ID 與方向：每一對只有一列，使用者或 `work_link_sessions` 設定的勝過 finalize 自動建立的；方向、關係與有無移除相同時就是同一份。不同時先比次數（同上）：接在另一份之後的那一份成立；兩邊都是設定的、又證明不了先後時，由人選（見上方「選擇」），`origin` 同樣是 `both_changed` 或 `order_unknown`。其餘情形，兩邊都是自動的先取接續、再取較早者，同一時間以移除為準，再依方向、關係、ID 決定。所以用 `newer-wins` 時，兩台電腦互相匯入的先後不影響結果；`merge` 先收到哪一份就留哪一份，依序匯入幾個檔案時結果會隨順序不同，沒有取的每次都會列出；`merge` 只處理同一時間的兩份，檔案較新時列為 `newer_content` 衝突。所以被隱藏或延後的，一定是在這台電腦看過、按過的版本。`knowledge_page_versions` 撞號時依（建立時間, 版本 id）將該頁所有版本重新編號後並存，匯入後的現行版本排最後，並把頁面版本計數器移到最新版本。知識頁分成兩組各自合併：正文（章節、來源、版號、`sourced_through`、`last_author`、涵蓋範圍）由重新編號後版號最大的歷史版本決定，匯入後現行頁面的章節順序、章節標題、內容與來源 Session ID 一定等於版號最大的歷史版本，頁面標題與提問依上面的次數；審閱游標（`checked_through_session_id`）獨立合併。更新請求（`knowledge_page_update_requests`，schema 94）每筆一列，依 ID 取聯集，不看時間也不看策略：任一邊回答過就是已回答，兩邊都回答時 `answered_by` 取較小的值；所以互相匯入後兩台相同，回答過的不會回到待處理，沒人看過的也不會消失。頁面內容衝突時，請求照樣合併；頁面本身沒匯入時，它的請求列為 `dependency` 衝突。schema 94 以前的檔案每頁只有一格 `update_requested_at`，匯入時換成一列，ID 是 `page:<頁面 ID>:<請求時間>`，和升級資料庫時相同；`merge` 之下請求可能已回答而正文仍是舊的。`sessions.receipt_revision` 與 `knowledge_pages.reviewed_through_revision`（schema 46）是本機專用欄位：不匯出、不進匯入計畫與 `planDigest`。匯入新增的 Session 取匯入當下的本機修訂，讓每個知識頁把它視為晚到資料（完成時間早於頁面游標也是）；匯入新增的知識頁以匯入後的本機修訂為已審查修訂，更新既有頁面時保留本機的值，所以同一份檔案重匯不會再產生待核對的 Session。知識頁紀錄可另帶 `lateSessionCount`（已含在 `newSessionCount` 內）。版本的順序是（建立時間, 版本 id）；儲存時版本的建立時間一定晚於該頁已有的版本，所以同一毫秒的兩版由 id 決定先後，兩版都留在歷史。任一台顯示的正文不是它自己歷史中最晚的一版時（1.7 留下的頁面可能如此），無法判斷哪一份較新，列為 `content` 衝突，正文與歷史都不動；兩台正文相同，或檔案沒有新版本、也沒有本機目前的那一版時，不算衝突；`merge` 遇到匯入檔正文較新時同樣列為 `newer_content` 衝突、不套用。整份物件匯入與檔案串流匯入的規劃結果相同。報告版本的取代紀錄（`report_summary_replacements`，1.8.0 起）只會累加：兩邊的紀錄取聯集，檔案只帶它所含版本所在群組的紀錄。匯入時以檔內請求的日曆重算日曆鍵；沒有日曆的請求（較舊的檔案）視為時區未記錄，尚未完成的改為 `failed`。較舊檔案的 `is_current` 在匯入時轉成紀錄：群組內只有一個版本標為目前、且它不是最新者時，其他版本記為被它取代。
- 匯入覆寫一列時，被換掉的值在產品原有的歷史裡讀得到。在這台做的更正本來就留下歷史（標題、起訖時間、commit 與 branch、佐證摘要的 `note` 事件，驗證歷史，Knowledge 歷史），匯入不重寫。沒有歷史的情況是兩台各自完成同一筆開始紀錄：這時 Session 的標題、開始與完成時間、commit 與 branch 由匯入各留一筆 `note` 事件，和匯入在同一個交易（`details.previous` 是原值，讀出來的 `details.replacedBy` 是 `import`）。原本沒有值、只有遮蔽規則造成的差異、或既有的 `note`（含檔案帶來的）已有同一個值時不寫，所以同一份檔案重匯不增加歷史。進行中的記錄還沒有完成時間，它的 `completedAt` 被換掉時不記。之後就地完成這筆開始紀錄，也不會刪掉帶有 `details.previous` 的歷史事件。
- 匯入後的標題歷史不會帶回已隱藏的內容：舊標題裡的 `<private>` 區塊，只要新標題裡看不到原樣的同一段，就先換成 `[REDACTED:private_block]` 再存（分不出是隱藏還是改寫時一律換掉；標籤沒有成對時，換掉從它到標題開頭或結尾的整段）。這筆記錄被匯入更新或得到新事件時，它的每一筆標題歷史都照同一條規則處理，不論是匯入留下的，還是在哪一台更正標題留下的。所以只改寫、沒有隱藏的標籤文字，在這筆記錄下次被匯入碰到時也會變成標記；只在這台改標題而沒有匯入時，更正歷史保留原字。匯入前自動建立的備份保存的是匯入前的狀態，仍含當時的原文。branch 名稱在這些歷史裡會依憑證規則遮蔽，被遮掉的 branch 名稱無法從歷史復原。已知限制：在驗證的歷史裡，另一台電腦已存下的舊值不受這條規則處理；佐證摘要、Knowledge 與知識頁的歷史，不論在哪一台隱藏都會保留改寫前的文字。這台 Agent 自己送的事件不算歷史，不受這條規則處理；匯出檔不帶事件的來源，所以原事件在這台被就地完成換掉、又經另一台匯回來後，會被當成歷史保留。規則只認產品寫出的事件格式，自製的檔案可以用別的寫法避開。這些事件照一般規則遮蔽、匯出、匯入與永久刪除。匯入換掉摘要或工作摘要時，原本的文字留在歷史，標籤照同一條規則處理：舊文字裡沒有成對的標籤，會讓從它到開頭或結尾的整段換成標記，所以那一段找不回來（已知限制：寧可少留，也不露出隱藏的內容）。變更檔案、決策列、連結的關係、圖表內容、審查項目，以及 Agent 名稱、模型與外部工作階段 ID 的原值目前不留，只能從匯入前的備份取回。
- 匯出檔那一台還在進行中的 Agent 審查、清理與 Knowledge 整理請求（含可重試的 failed 審查與整理），匯入後的狀態是 `elsewhere`（在另一台電腦進行中），它的項目、提交、提案、證據與稽核事件一起帶入。這種請求在這台只能在清單裡查看：不能讀取內容來處理、領取、提交或取消，不逾時、不提醒、不算涵蓋 Session，也不擋新請求。回補與報告提煉的請求不論狀態都不帶入（見上方 `notCarried`）。已經有候選或摘要，或項目全部有結論（未取消）的請求視為已完成。兩邊都有同一筆請求、項目或提案時，`merge` 與 `newer-wins` 都取鍵較大的一份，不算衝突：先比請求的層（`elsewhere` < 進行中 < failed／cancelled < completed；可重試的 failed 算進行中），再比時間。所以那台後來做完的結果再匯入一次就會進來，本機已完成的請求不會被改回。帶入的審查與清理請求以自己的 id 當 `idempotencyKey`；鍵不拿來比較，本機建立的請求保留原本的鍵。檔案裡沒有請求的決策與候選照常匯入、只是不帶 `review_request_id`，請求之後帶入時再補上。
- `knowledge` 與 `knowledge_candidates` 的 `applies_to_json` 只要是文字陣列就讀得出來。寫入限制（30 筆、1,000 字元）只管新的寫入，不管已經存下的值：遮蔽憑證時標記可能比原文長，舊版也可能存過較長的值；超過寫入限制的項目照原樣匯入、保存與顯示，也和其他項目一樣比對、計入比對預算（1.8.0 起；之前超過 100 筆或單筆 4,096 字元回 400）。不是文字陣列的清單照下一條當成讀不出來的格匯入，不拒絕整份檔案（1.8.0 起；之前回 400）。只有一種情況仍拒絕：檔案裡讀得出來的格，遮蔽憑證後變成讀不出來（例如章節標題變長、超過標題的上限），preview 與匯入都回 400 `invalid_input` 並指出位置，因為照收會把好的資料變成讀不出來。寫入、匯出與匯入用同一組界線：每個值 2,000,000 字元、JSON 100 層、一列 32 MiB、整份 200,000 列。寫入超過或讓超限值變大時整筆拒絕（413 `stored_value_too_large`），匯出遇到超限值時不寫檔並一次列出，所以新寫入的資料匯出後兩條匯入路徑都收得回。整列超過 32 MiB 的訊息為「匯入檔格式錯誤：tables.<表>[i] 超過單筆資料 32 MiB 的大小上限。」（串流匯入為 413），層數超限為「tables.<表>[i].<欄> 的巢狀層數不可超過 100 層。」。修正前存下的超限資料仍可讀、可編輯、可縮短；不能編輯的舊事件內容只能把那筆 Session 作廢後永久刪除，或改用整份備份。寫入端的 `appliesTo` 檢查仍在遮蔽之前，形狀像憑證的項目可能存成超過寫入限制的長度，照樣讀得出來。`sessions.changed_files_json` 沒有自己的匯入上限（metadata 的 merge 模式累加沒有總數），匯入只把字串清單存成緊湊 JSON。任何值超過 2,000,000 字元時，`error` 為「匯入檔格式錯誤：tables.<表>[i].<欄> 超過每個值 2,000,000 字元的大小上限。」
- 匯入檔裡某一個 JSON 欄位讀不出來時（不是 JSON，或不是這一欄的形狀，例如該是文字清單的是數字）只影響那一欄：同一列的其他欄照樣匯入，讀不出來的那一格遮蔽憑證後照原文存下，畫面與各項讀取會標示讀不出來，不會當成空的。預覽與結果以 `unreadableCells` 回報檔案帶來的這種格數（沒有時省略）。同一版匯出的檔案一定匯得回來。由這台自己重算的欄位（Knowledge 的 `review_json`）不算在內。欄位的型別、必填與 `vv` 照舊檢查，不合時 preview 與匯入都回 400 `invalid_input`、不寫入任何資料，`error` 以 `tables.<表>[<第幾列，從 0 起>].<欄>` 指出位置。長度也不在這裡限制（`applies_to_json` 除外，見上一條），因為遮蔽憑證可能讓文字變長。JSON `null` 只代表「沒有」：可以是空值的欄位會存成資料庫的空值。存進來的每個讀得出來的 JSON 欄位都是 `JSON.stringify(JSON.parse(v))` 的寫法，所以同一個鍵寫兩次時，查詢與畫面讀到的都是最後一個；這也表示超過 2^53 的整數會被四捨五入、`1e400` 會變成 `null`、`-0` 會變成 `0`。已經在資料庫裡、手改出來的值不會改寫。孤立代理字元與超過 2^53 的整數仍可能被資料庫查詢和畫面讀成不同的值，不在匯入時檢查。
- 兩邊都有同一列、而其中一邊有一格讀不出來時（讀不出來的格不是內容，不會蓋掉讀得出來的內容）：
  - 檔案那一份接在本機之後，而它有一格讀不出來、且和本機那一格不同：整列保留本機的，`vv` 也不動，列為 `blocked` 衝突，原因寫出是哪一格。Session 的收尾圖表與決策留下的未結項讀不出來時也一樣。
  - 兩邊是同一版，只差讀不出來的格：`newer-wins` 用讀得出來的那一份補上，不問；`merge` 不寫，列為 `newer_content` 衝突。兩邊都讀不出來時留本機的。
  - 由人選一邊時：每一格用選的那一邊；那一格讀不出來就用另一邊讀得出來的，兩邊都讀不出來留本機的。工作摘要從哪一邊來，未結項與決策的清單就跟哪一邊。
  - 本機沒有這一列：照檔案收下並標示。
  - 沒有 `vv` 的列（歷史、報告、知識頁的各版）寫入後不再改變，所以同一個 ID 視為同一版。
  - 本機讀不出來的內容被換掉時，原文（遮蔽憑證後）留下來：Session 與跟著它刪除的紀錄（事件、驗證與工作摘要的修改紀錄、決策、圖表、知識回饋）留在那筆 Session 的 `note` 事件，其他的留在這次匯入的紀錄；永久刪除 Session、知識頁或專案時，跟著被刪除的那一列一起消失。預覽與結果以 `unreadableReplaced` 回報換掉幾格，沒有時省略。
- Preview 只讀取並回傳 `planDigest`（見下方「預覽與確認綁定」）、`strategy`、`writesData`（套用後是否會寫入任何資料，與正式匯入回應的 `changed` 一致）、各資料表 `additions`／`updates`／`keptLocal`／`skipped`／`conflicts`／`renumbered`／`replacedLocal` 筆數、`conflictGroups`（依資料表、`category`：`path`／`newer_content`／`content`／`blocked`／`unique`／`dependency`／`missing_parent` 與原因彙總的筆數及最多 5 個範例 id）與最多 100 筆 `conflictDetails`；preview 不寫入任何東西，連備份也不寫。除了「本機過時決策」（Session 的決策是整組改寫，匯入檔的決策與該 Session 摘要一致、本機卻不一致時，本機多出的過時決策列：已審核或仍在 Agent 審核中的列改為退役保留；清單沿用本機那份時，清單放不下的本機列也改為退役保留；其餘才刪除）與「收工附的圖表」（整組跟著勝出的那份 Session 內容；檔案那份勝出時，本機那一組裡檔案沒有的圖表會刪除，另外附加的圖表不動）之外不刪除既有資料；`replacedLocal` 計算這些退役與刪除的決策列，移出 Session 清單的本機未結項（紀錄與狀態保留），以及上述刪除的圖表。`updates` 不計只因清單改寫而換位置或文字的未結項。且重複匯入可冪等略過：同一份檔案再次預覽、匯入或重送都是 0 新增、0 更新、0 衝突，且不寫入資料。比對同 ID 的歷史版本時忽略匯入後重新指派的 `version` 欄位，內容欄位不同仍列為衝突。排序用的時間欄位（Session 的完成與開始時間、Knowledge 的建立與更新時間、候選的建立與決定時間、Agent 審核決定時間、Knowledge 稽核與回饋時間）一律存成 UTC、含毫秒的 `YYYY-MM-DDTHH:mm:ss.sssZ`：匯入檔寫成其他時區或沒有毫秒時，改寫成同一時刻再比對，preview 以 `instantsRewritten` 回報整份檔案改寫的值數（與遮蔽計數一樣以整份檔案計算，只匯入單一專案時也含其他專案的列；為 0 時省略）。兩條匯入路徑（整份 JSON 與串流上傳）都在逐列處理的第一步改寫，之後才遮蔽並檢查每個值不超過 2,000,000 字元，所以檢查的就是要存下的文字；沒有時區的時間會被拒絕。schema 91 以前的匯出檔可能有引用其他專案 Session（或檔案中不存在的 Session）的 Knowledge：匯入照 1.8 升級（migration 61）的同一條規則只移除這個引用（`session_id` 變成 NULL；`last_confirmed_session_id` 是這種引用時，它與 `last_confirmed_at` 一起變成 NULL，無法復原），Knowledge、取代它的 Knowledge 與稽核紀錄照常匯入，preview 與匯入結果以 `knowledgeSessionCleared` 回報這次匯入會從本機拿走引用的這種 Knowledge 筆數：新增的列都算；以較新者覆蓋的列，只在本機那一列原本在被清除的欄位有引用時才算（為 0 時省略；同一份檔案再匯入一次時為 0）。檔案中引用本機已永久刪除 Session 的列照常匯入，引用先留空（見下方 `takeBack` 之後一項）。
- `missing_parent`（1.6.29 起）：列所屬的專案或 Session 不在匯入檔中，這些列永遠不會匯入，現在計入 `conflicts` 並在 `conflictGroups` 說明原因，不再從筆數中消失；本機已有完全相同的列時算 `skipped`。從全專案匯出檔只挑一個專案時，其他專案的列屬於範圍外，不列入。匯入哪些列與先前相同。
- `conventionsBrought`（沒有時省略）：匯入檔標成專案慣例、匯入後在這台也是專案慣例的 Knowledge 筆數，含這次新增的。這台已有的 Knowledge 只在四項都成立時帶入：這台目前沒有標記，也沒有人在這台取消、封存或取代過它、沒有因為被指出矛盾而撤回（Agent 封存或取代、內文變更、匯入或 5 筆上限拿掉的可以帶入）、匯入後使用中且不需複查、匯入後的標題與內文和檔案相同、專案還有名額。名額依設定的時間由舊到新補，這台原有的不讓位；帶入的時間照檔案。
- `conventionsKeptLocal`（沒有時省略）：這台已有、設定與匯入檔不同而維持這台設定的 Knowledge 筆數：檔案標成專案慣例而這台沒有帶入（含因名額沒帶入的），或使用者在另一台取消、封存或取代過而這台仍是專案慣例。另一台只是沒有標記的不算。這些 Knowledge 的慣例設定不寫入任何東西。
- `knowledgeForks`（沒有時省略）：匯入後會被不只一條規則取代、需要使用者決定的 Knowledge 筆數；只算這次新出現的分岔，或既有分岔多出新規則的情況。`merge` 策略下，這些 Knowledge 若列在 `conflictGroups`，`reason` 也會寫明。匯入不會封存其中任何一條；檔案裡「都保留」的裁決會一起帶入，已裁決過的不再問（見「規則分岔」）。兩台對同一組規則的決定相反時，那一組這次不匯入，列在 `conflictGroups`（`category: "content"`），詳見「規則分岔」。
- `deletedHere`、`deletedAlone`：在這台永久刪除過的專案、Session、知識頁，以及它們底下和一起刪除的資料，不會被匯入加回，merge 與 newer-wins 都不寫入，也不計入 `conflicts`。筆數依資料表分成兩份：隨專案刪除的在 `selectedProjects[].deletedHere`，不論放回哪個專案都不會回來的（單獨刪除的，以及隨不在這個檔案裡的專案刪除的）在 `deletedAlone`。檔案裡所選範圍的列數等於各動作的筆數加上這兩份。只以 id 判斷，所以另一台電腦之後用同一個鍵或 slug 新建的紀錄（不同 id）照常匯入。判斷依據是本機不含內容的刪除紀錄；它不會匯出、不在任何回應裡，也不會讓另一台電腦刪除資料。升級前刪除的專案、Session 與知識頁由既有的刪除稽核補上。
- `takeBack`：要放回來的專案 id 陣列。Preview 對因刪除而沒有匯入的專案帶 `selectedProjects[].deletedHere`（依資料表的筆數）；把它的 id 放進 `takeBack` 重新預覽，結果就是這個專案與和它一起刪除的資料照常匯入。先前單獨刪除的 Session 與知識頁仍不匯入。Preview 不改刪除紀錄，正式匯入才在同一個交易裡移除那個專案的紀錄。沒刪除過的 id 不影響結果。檔案的專案在這台曾用另一個編號、那個專案已永久刪除，而檔案的編號不在這台時，同樣視為刪除過：放回之前一筆都不匯入，也不建立空專案。
- 引用的對象不在這台時（例如 Knowledge 的來源 Session 已刪除），這一列照常匯入，欄位存成 NULL，原本的值另外記住並隨匯出檔帶出；對象之後匯入這台時，引用自動補回。
- 正式匯入（1.6.29 起）先在讀取快照上計算匯入計畫；計畫會新增或更新資料時（1.6.30 起），才在寫入前建立並檢查整份 SQLite 快照（`pre-import-` 開頭，備份種類 `import`），回應帶 `backupFileName`。所有資料都已存在的匯入不建立快照、不帶 `backupFileName`，回應 `changed: false`（有寫入時為 `true`）；計畫階段就失敗的匯入（例如所選專案不在檔案中）也不建立快照，所以這些嘗試不會擠掉先前真正改過資料的匯入快照。寫不出快照時不匯入，回 503 `project_backup_failed`（資料庫忙碌、唯讀或磁碟已滿仍回原本的代碼）。這類快照獨立保留，份數與自動備份相同（預設 3 份），不佔用手動、刪除前或 migration 備份的額度。in-memory 資料庫沒有檔案可備份，直接匯入、不帶 `backupFileName`。計畫在讀取交易裡計算，快照與寫入在同一個寫入交易裡：交易一開始先確認資料庫的 schema 版本仍是這個程序的版本（不是時回 503 `server_restart_required`，不寫快照、不刪舊快照），再確認資料版本（`data_revision`）沒變，有變就在交易內重新計算；計畫會寫入資料時，在第一筆寫入之前建立快照，接著寫入。舊快照在寫入提交後才依保留份數刪除。交易失敗時資料庫不變；能確認資料庫與快照相同時刪掉這份快照，無法確認時保留，兩種情況都不刪舊快照。
- 匯入、匯入預覽與可攜式匯出的回應依每次請求的語言（`x-work-intelligence-locale`，或 `?locale=`；沒帶時依記錄的語言、系統語言）：錯誤的 `error`，以及 `conflictDetails`、`conflictGroups` 的 `reason`。`code`、`category` 與 `planDigest` 不隨語言改變，所以同一份暫存檔可以換語言重看再確認。
- 預覽與確認綁定：每個預覽回應（`POST /api/import/preview`、`POST /api/import/staged` 的初始預覽、`POST /api/import/staged/:stagingId/preview`）都帶 `planDigest`，是 server 對這份計畫算出的 SHA-256：包含排序後每一列的（資料表、id、動作），非新增列在本機當下的版本時間，來源檔摘要，策略、所選專案、要放回的專案與路徑轉換，本機未結項會改變的清單位置與文字，以及檔案只帶某 Session 的未結項、沒帶 Session 時該本機 Session 的版本。正式匯入（`POST /api/import`、`POST /api/import/staged/:stagingId`）可選帶 `expectedPlanDigest`（64 位小寫十六進位字串，格式不符回 400）：server 在計畫階段與寫入鎖內重新計算（資料版本 `data_revision` 沒變時沿用已算好的計畫），與 `expectedPlanDigest` 不同就回 409 `import_plan_changed`，不寫入、不建立匯入前快照，暫存檔保留，使用者可直接重新預覽。只有件數相同但新增或更新的列不同、動作同為更新但本機那一列在預覽後被改過，也算不同；只更新無關專案不會改變摘要。不帶 `expectedPlanDigest`（例如 CLI）時行為不變。Web 一律帶上最後顯示的預覽的 `planDigest`，收到 `import_plan_changed` 後保留選項、自動重新預覽並提示再確認一次。`planDigest` 只在預覽與同一個資料狀態下有意義，不是穩定的檔案識別。
- 匯入歷程：`GET /api/import/history` 回 `{ items, hasOlder }`，是本機已提交匯入的最近 10 筆，新的在前；`hasOlder` 表示還有更早的。每筆有 `importedAt`、`sameSourceAsPrevious`（匯入檔與專案、路徑轉換、策略等選項都和前一次相同）、`additions`、`skipped`、`conflicts`（依資料表的筆數），以及 `strategy`、`updates`、`keptLocal`、`renumbered`、`replacedLocal`、`changed`、`taken`（內容不同的紀錄各取哪一份：`{ file, local, undecided }`；沒有不同的紀錄時也是 `null`）、`deletedHere`（隨這台永久刪除過的專案留在外面的筆數，各專案合計，收回的專案不算）與 `deletedAlone`（單獨刪除過的筆數）；沒有記錄或記錄受損時為 `null`，不是 0。無法解析的紀錄只有 `importedAt`、`sameSourceAsPrevious` 與 `unreadable: true`。回應不含來源雜湊、紀錄 ID 或路徑；歷程不在可攜式匯出裡。
- 匯入檔的解析、驗證、備份、計畫與寫入都在背景 worker 執行，主執行緒只負責接收 request body、回應與 SSE，所以匯入期間 `/api/health` 與其他請求不會被卡住；資料版本改變照常觸發 `changed` 事件，搜尋索引由背景追平。每條路徑（REST、worker、CLI、直接呼叫 store）都只驗證一次完整檔案。單一專案匯出會一併帶入引用該專案 Session 的跨專案報告請求、摘要與 metadata 回補請求。新專案以 `paused` 狀態加入，既有專案狀態不變；匯入會留下摘要稽核紀錄，變更佇列讓搜尋索引在背景追平。服務不必停止。
- 可攜式 JSON 未加密，請妥善保管。整份 SQLite 快照與可攜式匯出都要求 `Content-Type: application/json`，跨站表單無法觸發；下載回應只含檔名，不會出現暫存檔路徑。
- in-memory 資料庫回傳 409 `backup_unavailable`。
- 還原不提供 REST：要取代資料庫時不能有其他連線開著它，請用 `pnpm db:restore`（見 README「備份與換電腦」）。桌面 App 在還原前的比較（#568）同樣沒有 REST 端點，`db:restore` 也不做比較。

## 系統狀態

- 網頁把這些資料分在「管理」清單的「系統狀態」「Agent 連線」「Agent 讀過什麼」「偏好設定」呈現（`/system-status?section=`）；這次改版沒有改端點、欄位或權限。
- REST：GET `/api/system/status` 回傳程式版本與支援的 schema 版本；`database` 含目前資料庫路徑、檔案大小、可讀狀態與實際 schema 版本；`backups` 含備份可用狀態、最新自動備份、份數與總大小；`maintenance` 含最近一次維護結果與安全錯誤代碼；`userService` 唯讀回報目前使用者的登入服務管理器、安裝／執行／啟用狀態、服務設定路徑、資料庫、備份目錄與日誌路徑；`sseConnections` 是目前開啟的即時更新連線數；`sqlite` 是 `{ version, walResetFixed, fixedIn?, searchRankingDrifts? }`，`version` 為執行環境 `SELECT sqlite_version()`，`walResetFixed` 為 false 代表該版本可能受 WAL-reset 資料庫損毀問題影響（修正於 3.51.3、3.50.7、3.44.6；Web 會顯示警告。官方 Node.js 24.24.0 以上都已修正，只有使用系統 SQLite 的 Node.js 可能出現）；`searchRankingDrifts` 只在 SQLite 低於 3.54 時出現，值為 true，代表搜尋排序會隨記錄更新慢慢偏移，資料不受影響（#673）。 `agents.codex` 與 `agents.claudeCode` 顯示 MCP 註冊狀態（`registered`／`missing`／`unknown`）、skill 複本狀態及 hook 狀態；Codex TOML 無法解析時回報 `unknown`，不會修改設定檔；`mcp.restartRequired` 保留 A3 的重新連線判斷。
- `desktop`（1.6.49 起）只在桌面 App 以子行程執行後端時出現，獨立執行（`pnpm start`、`work-intelligence start`）時沒有這個欄位：`{ managed: true, legacyService?: { running: "running"|"stopped"|"unknown", removeCommand?: string, fallbackRemoveCommand: string } }`。`legacyService` 由 App 透過私有的父子協定（`start` 訊息的選填 `desktop` 欄位，不使用環境變數）告知，代表舊的 pnpm bootstrap 登入服務也可能在使用同一份資料庫；Web 會顯示警告與移除指令。
- POST `/api/desktop/open-agent-setup`（body `{}`，須 `application/json`）：在桌面模式只向 App 傳送 `{ "type": "open-agent-setup" }`，請它開啟 App 視窗的「Agent」分頁，回 202 `{ "ok": true }`；不會寫入任何 Agent 設定。每秒最多傳送一次，較密集的呼叫同樣回 202 但不再傳送。非桌面模式回 404 `not_found`。Host／Origin 檢查與其他路由相同。
- POST `/api/desktop/open-port-settings`（body `{ "preferences"?: object, "route"?: string }`，嚴格 JSON，須 `application/json`）：在桌面模式向 App 傳送 `{ "type": "open-port-settings", preferences, route }`，請它開啟連接埠設定；App 在新位址重新開啟頁面。`preferences` 只保留白名單（語系、主題、編輯器、專案政策提示、側欄寬度），`route` 只接受單一 `/` 開頭、不含 `//`、`\`、`?`、`#`、`:` 的 ASCII 路徑（最長 512），不合者改為 `/`；兩者都不寫入日誌。未知欄位回 400 `invalid_input`；非桌面模式回 404 `not_found`；Host／Origin 檢查與其他路由相同。`GET /api/system/status` 的 `desktop` 另含 `activePort` 與 `storageRisk`（`{ risk, migrationBlocked }`），由 App 的目前事實即時讀取。
- `userService` 以非同步方式查詢；成功結果快取 30 秒，並行請求共用同一次查詢，失敗結果不快取。
- Agent 與登入服務診斷只讀取設定檔或查詢作業系統服務管理器，回傳狀態而不回傳 Agent 設定值或內容；端點不寫入設定、不安裝／啟動／停止服務、不執行 setup 或 hook，也不執行資料庫 `integrity_check`。完整環境診斷請在專案目錄執行 `pnpm check`。
- 端點受到 loopback `Host` 與 `Origin` 檢查保護；只有系統狀態頁需要的 `database.path` 會回傳完整本機路徑，備份資料仍只回傳檔名。

## Agent 用量

- REST：GET `/api/usage/projects` 回傳 `{ items: [{ id, name, current, sources: { claudeFolders, codexFiles }, problem? }], groups: [{ projects: string[], claudeFolders, codexFiles }] }`，`groups` 是共用同一個上層資料夾（例如 monorepo 根目錄）的專案組，只有專案 id 與數量，沒有路徑；列出記錄中的專案與各自偵測到的 Claude Code 資料夾數與 Codex rollout 檔數；`current` 是最近寫入過紀錄的專案（沒有則都是 false）；`problem` 為 `claude-dir-missing`、`codex-dir-missing`、`permission-denied` 或 `none-found`。
- POST `/api/usage/scan`（嚴格 JSON）：body `{ projectIds?: string[]; all?: boolean; manualFolders?: string[]; range: "7d"|"30d"|"custom"; since?: ISO; until?: ISO }`。`all` 優先於 `projectIds`；未記錄的專案會安靜略過；`manualFolders` 最多 20 個、必須是絕對路徑，只讀取、不寫入，也不會出現在回應；`custom` 才使用 `since`／`until`，7d／30d 以現在往前推算。至少要有一個記錄中的專案或手動資料夾。
- 回應（`UsageScanResponse`，定義在 `@work-intelligence/core`）只有次數、token 總和、ISO 時間、安全的工具名稱、`work_*` 操作 id、`session-N` 標籤與通過白名單的模型 id：`totals`、`tokens`、`models`、`daily`、`blocks`、`operations`、`sessions`（依 `primary` 排序）與 `otherTools`（依次數排序）都是 `{ total, items }`，`items` 只列前 20 名、`total` 是全部的個數，`forAgentText`（伺服器端產生、可直接貼給 Agent 的純文字）、`cache`（reused／appended／parsed／parentProbes；`parentProbes` 是起日之前、只為了扣除分叉重播而補讀的父對話檔數，不算在 `parsed` 裡）、`durationMs`、`range`、`problems`、`unreadableFiles`（沒有讀完的壓縮紀錄數，用量可能不準確）、`forkParents`（`{ unreadableFiles, unverifiedForks }`：補讀卻沒讀完的較早父對話檔數，以及找不到完整父對話、重播用量可能沒有扣除的分叉對話數；後者大於 0 時用量可能偏高）、`unattributedFiles`（整台電腦上無法讀取、所以判斷不了專案的壓縮 Codex 紀錄數；指定起日時只算起日之後寫入的；不計入任何專案，回應不含路徑）。不會出現訊息內容、工具輸入、檔案路徑、cwd、分支或 Claude 資料夾名稱。`forAgentText` 的語言依介面語言：語言標頭（`x-work-intelligence-locale`），沒帶時依記錄的語言或系統語言；不看 `Accept-Language`。
- 數字的基準：主要數字 `primary` = 全新輸入（`input`）+ `output`；快取讀取（`cacheRead`）與快取寫入（`cacheCreation`）另外列出，永遠不加進 `primary`。`tokens.cacheReadShare` = `cacheRead` / (`input` + `cacheRead` + `cacheCreation`)，也就是輸入端 token 中來自快取的比例（0 到 1，沒有輸入端 token 時為 `null`）；紀錄沒有逐次請求的命中或未命中，所以這不是命中率。沒有金額、價格或估算倍率，也不會連網查詢。
- `models`：依 Agent（`claude-code`／`codex`）與模型分組的 token、`primary` 與回應數（Claude Code 為 assistant 訊息、Codex 為計入的 token 差值），`primary` 高者在前。模型 id 取自 Claude Code 的 `message.model`、Codex 的 `turn_context`（或 `session_meta`）`model`，且只接受白名單格式（長度 96 以內、最多兩段以 `/` 分隔、每段以英數字開頭，其後最多 63 個 `A-Za-z0-9._:@+-`；含 `..`、磁碟機代號或看似路徑根目錄的 `users`、`home`、`tmp` 等開頭一律捨棄）；不合格或沒有時 `model` 為空字串，畫面顯示「未標示模型」。
- `daily`：以伺服器本機時區的日曆日（`YYYY-MM-DD`）統計每天的 token，由舊到新，沒有用量的日子省略；沒有時間戳的紀錄不計入任何一天。
- `allocation`：在專案上層資料夾開啟的對話（共用來源）如何分給專案；只有選取範圍內有專案的組才會出現。每個對話只計一次，只用來比對、不輸出：先依對話中 Work Intelligence 呼叫的 `projectRoot`（取最多的，次數相同則看下一項），再依 Claude 檔案工具的檔案路徑，再依各行 `cwd`（Codex 為 session_meta 與 turn_context）；後兩項要超過組內命中數的一半且至少 3 次。`groups[]` 有 `projects`（專案 id）、`allocated[]`（`projectId`、`included`、`conversations`、`tokens`、`primary`、`byBasis: { projectRoot, filePaths, cwd }`）與 `unallocated`（`included`、`conversations`、`tokens`、`primary`）。只選組內部分專案時，`totals`、`tokens` 等只含分到被選專案的對話（`included: true`）；選取整組時 `unallocated.included` 為 `true`，也計入總計。
- `blocks`：依 ccusage `blocks` 規則計算的 5 小時區塊。區塊從第一筆用量所在的本機整點起算、長 5 小時；與上一筆用量相隔 5 小時以上，或超過區塊結束時間，就開新區塊。每個 Agent 最多回傳一個、且只回傳掃描當下仍有效的區塊（現在早於結束時間，且距最後一筆用量不到 5 小時）；內容有 `startAt`、`endAt`、`firstActivityAt`、`lastActivityAt`、`tokens`、`primary`、`elapsedMs`、`remainingMs` 與 `primaryPerMinute`（自第一筆用量起每分鐘的 `primary`，資料不足 1 分鐘時為 0）。範圍有 `until` 且早於現在時為空陣列。伺服器只保留最近 24 小時的用量事件來計算，記憶體有上限。
- 掃描在背景子行程執行（單次上限 60 秒）；同時只有一個掃描，新的掃描會取消進行中的那個；客戶端中斷連線時也會中止。錯誤：504 `usage_timeout`（逾時）、499 `usage_cancelled`（已取消）、500 `usage_failed`（其他失敗，不含路徑或內部訊息）。增量快取存在資料庫旁的 `cache/agent-usage-cache.json`。
- 終端機：`pnpm usage:report`（standalone 為 `work-intelligence db usage`）以同一份快取在目前行程內掃描，支援 `--project <名稱或根目錄>`（可重複）、`--all`、`--since`、`--until`、`--json`、`--for-agent`；預設為目前資料夾所在的專案，找不到則為全部記錄中的專案。

## 永久刪除專案

- REST：DELETE `/api/projects/:id` 接受 JSON body `{ "confirmationName": "<專案名稱>" }`。名稱必須與 registry 中的專案名稱完全相同；輸入錯誤回 409，不存在回 404，輸入格式錯誤回 400。
- 刪除前會建立並檢查整份 SQLite 快照，回應 `backupFileName`；這類快照獨立保留，份數與手動備份相同（預設 3 份），不佔用手動備份的額度。備份失敗回 503 並保留專案；交易失敗回 500 並保留已建立的備份。in-memory database 無法建立必要備份，因此會拒絕刪除。
- 一個 SQLite transaction 會刪除專案、Sessions、events、handoff、Evidence、Knowledge、候選與請求、稽核記錄、verification／summary 修改紀錄、search index，以及任何一端連到目標 Session 的 Session 關聯。共享報告與回補請求只要引用目標 Sessions，也會整筆移除，避免留下相關內容或 ID；刪除筆數會回傳在 `deletedCounts`。跨專案報告的來源清單讀不出來時，無法判斷有沒有引用目標 Sessions：那份報告保留，刪除照常完成，並以 `undeterminedReports: { items, count }` 列出；沒有時不帶這個欄位。資料庫旁有之前還原時留下的舊資料庫（檔名含 `.replaced-`）時，另回 `keptByRestore: { folder, count }`：所在資料夾與組數，裡面可能仍有這個專案的資料；沒有時不帶這個欄位。
- `project_deletion_audit` 只留下時間、被刪除的 project id 與各類筆數，不保存專案名稱、路徑或被刪資料內容。專案 workspace 資料夾及原始檔案不會被 REST 操作觸及。
- 刪除提交後會重寫資料庫檔（`DELETE /api/sessions/:id` 與 `DELETE /api/knowledge-pages/:id` 相同），三者的成功回應都帶 `fileRewritten`；`false` 表示刪除已提交但檔案沒有重寫完成。刪除前的備份仍含原內容，由使用者自行刪除。範圍與限制見 [使用手冊](user-guide.md#永久刪除後哪些地方還可能留有資料)。
- 三種永久刪除都在背景 worker 執行，和匯入、備份、匯出依序進行，所以刪除期間 `/api/health` 與讀取照常回答。worker 中途結束時回 500；資料可能沒刪，也可能已經刪除，重送時回 404 就是已經刪除。
- REST：GET `/api/project-deletion-audits` 唯讀回傳依時間排序的紀錄，每筆只有 `deletedAt`、`projectId` 與 `deletedCounts`；不會回傳名稱、路徑或被刪資料內容。
- Web UI 的「管理 → 刪除紀錄」會列出時間、專案 id 與各類刪除筆數；專案清單的刪除動作仍要求輸入完整專案名稱。MCP 沒有刪除專案的工具。

## 選擇專案資料夾

瀏覽器拿不到資料夾的完整路徑，所以「加入專案」的「選擇資料夾」由本機 API server 叫出作業系統的對話框：macOS 用 `osascript`、Windows 用 PowerShell 的 FolderBrowserDialog、Linux 依序嘗試 `zenity` 與 `kdialog`。

- 回應為 `folder_picked`（`path`、`name`）、`folder_pick_cancelled`、`folder_pick_busy`（已有一個視窗開著），或 `folder_pick_unavailable`（沒有桌面環境或找不到對話框程式）。
- 指令與參數都是固定字串、不經過 shell，也不帶入任何請求內容；要求 JSON body，跨站表單無法觸發視窗。
- 視窗 5 分鐘沒有選擇即放棄；同一時間只開一個。

## 匯入位置與重新指定專案位置

- `GET /api/projects` 會附上衍生欄位 `folderStatus`：`found`、`missing` 或 `unavailable`。Server 僅檢查路徑是否為本機絕對路徑及 `stat` 資料夾狀態，不讀取資料夾內容。
- 可攜式匯入預覽會在每個 `selectedProjects` 項目附上 `sourceRootPath`（匯出時路徑）與 `folderStatus`；`rootPath` 是 remap 後的目標路徑。這些資料僅供本機 UI／CLI 預覽，不會用來開啟或讀取資料夾。
- `PATCH /api/projects/:id/location` 接受 `{ "rootPath": "<新資料夾>", "confirmedTrackedScope": true }`。新位置須存在且為目錄；tracked 專案需要 `confirmedTrackedScope: true`，並在一個交易內更新 registry 路徑、同專案 raw snapshot 的路徑前綴與不含路徑的稽核資料。與其他專案根目錄重疊時回 409；需要確認、位置無效與專案不存在分別回傳安全錯誤碼。
- `GET /api/projects` 也附上 `gitSource`：`followWorktrees`、使用者指定的 `checkoutRoot`（有設定時）與 `state`。`own` 是專案資料夾本身就是 Git checkout；`granted` 是使用者指定了包含它的 checkout，`subtree` 是專案在其中的相對位置；`invalid` 是有設定、但目前不成立；`none` 是兩者都沒有。狀態只由 `.git` 下的小檔案判斷，不啟動 Git，每次觀察時會再由 Git 確認。未追蹤的專案不讀取資料夾，因此沒有 `state`。這些資料只在 REST 提供，MCP 不回傳、也沒有工具能修改。
- `PATCH /api/projects/:projectId/git-source` 一次設定一項：`{ "checkoutRoot": "<包含專案的 Git checkout>" }`（`null` 解除），或 `{ "followWorktrees": true }`。成功回傳專案加上 `gitSource`。設定 `checkoutRoot` 時會在專案資料夾執行一次 `git rev-parse` 確認。錯誤代碼：404 `project_not_found`；409 `git_source_not_checkout`（位置不是 checkout）、`git_source_not_containing`（專案不在其中，或就是專案本身）、`git_source_not_witnessed`（Git 在專案資料夾回報的是別的 repository）、`follow_requires_own_checkout`（專案資料夾本身不是 checkout，或已指定 `checkoutRoot`）、`conflict`（檢查期間專案搬移或設定改變）。專案位置改變時兩項設定都會解除；`checkoutRoot` 改變時 `followWorktrees` 會解除。兩項設定只屬於這台電腦，不匯出，匯入也不寫入。
- `POST /api/import/preview` 與 `POST /api/import` 的 remap 行為相同；匯入本身仍不會讀取 remap 指向的檔案或資料夾。`POST /api/import` 失敗時的錯誤代碼同 preview，另加 503 `project_backup_failed`（見「備份與匯出」）。MCP 沒有重新指定專案位置或刪除工具。

## 即時更新串流

- REST：GET /api/events 回傳 `text/event-stream`。連線時先送出 `: connected` 與 `event: position`，之後 server 每 2 秒讀一次 `change_revisions`；包括 Agent 的 MCP 在內，任何連線寫入專案資料後，都會推送 `event: changed`，只有 Agent 讀取紀錄改變時推送 `event: agent-reads-changed`。這個 server 回過「索引落後或建立中」的答案後，等那個索引追平，也會對每條串流推送一次 `event: changed`，讓畫面重問。每 15 秒送一次 `: keep-alive`。同時最多 32 條串流，超過時回 503 與 `Retry-After: 5`。
- `changed` 與 `agent-reads-changed` 不帶任何資料或路徑，只是「有變化」的訊號；Web 收到後重新載入目前頁面，分頁在背景時會關閉串流，回到前景再補抓一次。
- `position` 的 `data` 是 `資料庫識別:版本號`，這條串流會告知版本號在它之後的變更。每個 API 回應的 `x-work-intelligence-position` 標頭用同一種寫法，記下讀取之前的版本號。Web 收到的回應比串流開始的位置舊，或來自另一個資料庫，就代表中間有沒被告知的變更，會補讀一次；兩者相同時不多讀。
- 與其他端點一樣檢查 `Host` 白名單與 `Origin`；沒有連線時停止輪詢。


## 版本化架構圖

`diagrams`／`work_attach_diagram` 支援 `kind: "architecture"`、`formatVersion: 1` 與 JSON 字串 `source`。新增寫入只接受明確指定的原生格式與版本；歷史 Mermaid 僅讀取／匯入並顯示原始碼。完整欄位、限制、冪等與資料生命週期見[架構圖格式](architecture-diagram-format.md)；Agent 先讀 `work-intelligence://agent/architecture-diagram-v1`。

## 提醒聚合

`GET /api/attention` 接受 `projectId`、`kind`、`view`（`visible` 或 `suppressed`，預設 `visible`）、`rows`（1–10,000）、`limit`（1–50）與 `cursor`（上一頁的 `completeness.nextCursor`）。`rows` 一次讀回清單的前幾列，全部出自同一份快照，收起的再多也不會提早結束；三個都不給時等於 `rows=50`。`rows` 不能和 `limit` 或 `cursor` 一起用，回 400。只給 `cursor` 時一頁 20 列。`sourceId` 只取一筆記錄的那則提醒：必須同時給 `projectId` 與 `kind`，不能和其他參數一起用（否則回 400）；`items` 是 0 或 1 則，形狀和清單裡的相同，沒有 `total` 與 `suppressedCount`。已延後、已隱藏、已不需要處理或查無此筆時都是空的。這樣取不受清單長度影響，也不會因為別處寫入而失敗。未知參數及無效值回 400 `invalid_input`，不能用的游標回 200 `{ outcome: "invalid_cursor", reason }`：`malformed`、`other_query`、`other_version`、`other_database`，或 `data_changed`（第一頁之後有資料寫入，請從第一頁重讀；`view=suppressed` 不會回這個原因）。1.8.0 起 `page` 與 `pageSize` 不再接受。kind 為 synthesis、backfill、decision、knowledge、knowledge_page、outstanding 或 metadata。省略專案時只列 tracked 專案；指定不可見專案回 200 `skipped`。全域請求中有任一來源 Session 不存在、作廢或所屬專案不可見，該請求不列出。

Knowledge 的提醒 `reason` 是 `review`、原因是來源 Session 已作廢（不是被回報不成立）時，帶 `sourceVoided: true`。

回應 `outcome: attention` 包含 `items`、`completeness` 與 `groups`，第一頁另有 `total` 與 `suppressedCount`。`items` 的一列是一則提醒，或一組提醒。decision、knowledge 與 knowledge_page 的提醒，同一種類、原因與專案有兩則以上時合成一組：`{ id, kind, reason, projectId, count, updatedAt, preview }`，`id` 是 `kind:reason:projectId`，`count` 是這一組還在等、沒有收起的實際數量，`updatedAt` 是其中最新一則的時間，`preview` 依清單順序列出前 3 則提醒。只有一則時直接回那則提醒；同時指定 `projectId` 與 `kind`，或 `view=suppressed` 時一律逐則列出。提醒是有界來源指標：穩定 tuple ID、kind／sourceId／projectId、最多 500 字標題、reason、可用數量、updatedAt、sourceRevision 與固定種類 target；決策另有 `sessionId`，指向做出它的工作；沒有任意 URL、workspace root、來源全文或內部例外。查看或聚合都不結案，原領域依既有契約處理審閱／確認／取消。

順序固定為（優先序、時間由新到舊、種類、寫入順序由新到舊、決策在 Session 裡的位置），一組排在它最新一則沒有收起的提醒的位置。`limit` 算的是列數，逐頁讀到 `completeness.state` 為 `complete` 就是全部，沒有上限，每列只出現一次，各列提醒數的總和等於 `total`。游標帶著第一頁的資料版本，途中有寫入（包括收起提醒）時下一頁回 `data_changed`。以 `limit` 或 `cursor` 逐則列出時，一次請求最多檢查 5,000 則提醒，所以連續很多則都已收起時，一頁可能是空的但仍有 `nextCursor`，帶著它繼續讀即可。

`total` 是清單裡的提醒數，一組以它的每一則計，不含已收起的；`suppressedCount` 是已收起的數量。兩者都是實際數字，延後是否到期在讀取當時判斷，之後各頁沿用第一頁的時刻。`groups` 逐類回 `state`，第一頁另有該類的 `total`：`complete` 是全部都在；`pending` 是這一類的索引還在整理，可能有提醒沒列出，稍後再讀；`failed` 是這一類讀取失敗，整類不列出也不計入總數，不回錯誤正文，其他類照常。第一頁讀不到的類別記在游標裡，之後各頁照樣整類不列，`groups` 標 `failed`；某一類到後續頁才讀取失敗時，只有從那一頁起標出，所以畫面要把讀過各頁的 `failed` 合起來看。未結項與 metadata 缺口每個專案各一則，count 是該專案的項目數或 Session 數，所以總數是提醒數，不是全部問題數。

今天頁（網址 `/dashboard`）的 URL 使用 attentionProject、attentionKind 與 attentionView；週列的每日筆數取自 `/api/insights/activity`（扣掉進行中的，和點進去的日報相同），今天完成取自 `/api/dashboard` 的 `recentSessions`（最多 6 筆，進行中的不列），沒有另外的請求。右欄依提醒種類讀一筆或一頁來源（`/api/sessions/:sessionId`、`/api/knowledge/:id/history`、`/api/knowledge-pages`、`/api/outstanding-items`、`/api/reports/synthesis-requests/:requestId`、`/api/backfill/metadata-requests?requestId=`、`/api/backfill/metadata/preview`），右欄只讀選中的那一筆。可能不成立的 Knowledge 另讀讓它存疑的那次工作與它的來源工作（`/api/sessions/:sessionId`，兩者相同只讀一次），專案唯一的未結項另讀留下它的那次工作。清單裡只剩一件未結項的專案列會先讀一次 `/api/outstanding-items`（每個專案一次），好把那件事寫成標題；右欄沿用同一份結果。工具列的確認、修改與標記完成沿用既有寫入（`PATCH /api/knowledge/:id`、`PATCH /api/outstanding-items/batch`）。Knowledge 的來源深連結為 `/knowledge/list?project=<id>&knowledge=<id>`，知識頁使用 knowledgePage，補填頁 `/projects/backfill?project=<id>&backfillRequest=<id>`；整理請求不再出現在提醒中（cleanupRequest 只用於整理側面板）。

知識畫面的 `/knowledge/decisions` 與 `/knowledge/candidates` 開同一個「待確認」分頁；分頁的數字取自 `GET /api/knowledge/waiting`：待確認決策、可能過時的知識與待審候選的全部筆數，減去提醒已收起的筆數，範圍是所選專案，沒選就是全部專案。已收起的仍列在分頁裡，清單標題寫「其中 n 項已收起」，那幾列標「已延後」或「已隱藏」，兩者取自同一個回答的 `putAway`；閱讀區的「第 n 筆，共 N 筆」以列出的全部計。分頁另以 `GET /api/knowledge?status=active&possiblyStale=true&pageSize=50`（可帶 `projectId`）列出可能過時的知識。

報告頁的網址是 `/reports/<章節>`（`overview`、`work`、`trend`、`risks`、`raw`、`evidence`），查詢參數 `period`、`date`、`from`、`to`、`project`；沒有章節時寬畫面顯示總覽、窄畫面顯示章節清單。歷程頁網址另外接受 `verification`（值與 Sessions 清單的 `verification` 參數相同）。

### 規則分岔

兩條 Knowledge 取代同一筆時（兩台電腦各自取代再互相匯入，或在同一台取代兩次），兩條都保留有效，原本那筆維持封存；沒有任何流程會依時間自動封存其中一條。

- 分支：直接取代原記錄、而且自己或後續改版仍有效的那一條。有兩個以上分支，而且沒有一次「都保留」涵蓋全部分支時，就是還沒裁決。
- 提醒：`GET /api/attention` 的 `kind` 是 `knowledge`、`reason` 是 `forked`，`sourceId` 是原記錄，`count` 是目前有效的規則數，`target.knowledgeIds` 列出其中最多 3 筆。可以延後或隱藏；出現沒看過的規則（包括其中一條改版）才會再出現。原記錄同時需要核對時，先列分岔；分岔裡的某一條自己需要核對時，那則提醒帶 `forked: true`。
- 只列標題的回應也會說：`POST /api/work/finalize` 的 `knowledgeToReview` 與 `unreportedKnowledge.items`，以及 `GET /api/agent-review-knowledge` 的 `successor`，那一筆在未裁決的分岔上時帶 `forked: true`，否則沒有這個欄位。`knowledgeToReview` 最多列 3 筆，`knowledgeToReviewTotal` 是全部的筆數；帶 `knowledgeToReviewTruncated: true` 時沒有查完，總數是「至少」。
- 幾條記錄互相取代成一圈時（只有手動改過的檔案才會這樣），圈上的取代關係不算，圈外的照算。
- `GET /api/knowledge/:id/fork` 回 `{ outcome: "knowledge_fork", replaced, open, branches, ruleIds, rules }`；不能完整判斷可能過時時另帶 `completeness`。`replaced` 是原記錄；`open` 表示還沒裁決；`branches` 每項是 `{ id, ruleIds }`，一個分支可能有不只一條有效規則；`ruleIds` 是全部有效規則的 id；`rules` 是前 20 筆的完整內容；沒有列完時帶 `rulesTruncated: true`，其餘依 `ruleIds` 逐筆讀取。找不到回 `not_found`。
- 裁決有三種。封存其中一條：`PATCH /api/knowledge/:id`。寫一條新的取代兩者：`POST /api/knowledge` 以 `supersedesId` 指向其中一條，再封存其他幾條。都保留：`POST /api/knowledge/:id/fork/keep`，`ruleIds`（至少 2 筆；筆數沒有另設上限，每個 ID 最長 300 字元，和儲存與匯入相同）要和目前全部有效規則完全相同，順序不限。`seenRules` 可省略，每項是規則的 `id` 加上畫面顯示的內容（欄位同 `basedOn`）；帶了就在寫入交易內逐條核對。
- 「都保留」成功回 `{ outcome: "knowledge_fork_kept", knowledgeId, ruleIds, duplicate }`；已經裁決過時 `duplicate: true`，不寫入。清單或內容不同回 409 `knowledge_fork_changed`，不寫入。
- 裁決寫在原記錄的歷程（`changedFields: ["keptSuccessorIds"]`，存的是當時顯示的分支與有效規則 id），跟著匯出檔走，匯入的電腦不會再問。它對原記錄和它底下的分岔都有效：每一支本身或其取代者有任一筆在清單裡，就不再問。之後某一支再改版不再問；出現清單裡沒有任何一筆的分支才再問。都保留之後直接編輯某一條的內文不會再問，即使改完和另一條相反。
- 兩台決定相反時，匯入不替你選。「同一組」是指用取代關係連在一起的記錄。一邊都保留、另一邊沒看過這個決定就封存了其中一條，或兩邊各封存對方那一條、匯入後這個分岔一條都不剩，整組的規則與歷程都維持本機，衝突的 `reason` 會說明；沒有依時間選任何一邊。在任一台封存或恢復其中一條（等於回答）後再匯入即可。回答前每次匯入都會列出同樣的衝突。只有一邊做過決定、兩邊決定相同、或封存的一方看過都保留之後才封存，都照平常匯入。

### 依據舊畫面的寫入

人在網頁上送出的編輯、確認、封存、恢復與專案慣例，可以說明它依據哪一份內容。Server 在寫入的同一個交易裡核對，內容不同就不寫。

- `basedOn`：畫面顯示的內容。`kind`、`title`、`body`、`tags`、`references`、`status`、`appliesTo` 必填；畫面上有慣例標記或撤回紀錄時，另帶 `conventionConfirmedAt`、`conventionWithdrawal`（和讀到的相同，含時間）。每種操作只核對自己依據的欄位，同時做兩種時兩邊都核對：

| 操作 | 代號 | 核對的欄位 |
| --- | --- | --- |
| 編輯 | `edit` | 這次送來要覆寫的欄位 |
| 確認 | `confirm` | `title`、`body`、`appliesTo` |
| 封存、恢復 | `status` | `title`、`body`、`status` |
| 設為、取消專案慣例 | `convention` | `title`、`body`、`appliesTo`、`conventionConfirmedAt`、`conventionWithdrawal` |

- 不同時回 200 `{ outcome: "version_conflict", reason, knowledge }`，`knowledge` 是目前的內容，不寫入。讓人看過後，用新內容當 `basedOn` 再送。
- 「已經是要求的狀態」也要依據相同才回成功：別人先做了同一件事時回 `version_conflict`，不當成這次做的。
- 被引用、被另一個分頁確認、來源作廢這些不改核對欄位的變動，不算不同。
- 確認時讀到後才新增的矛盾回報不會被結掉，也不擋下確認；`seenContradictions` 沒帶時一筆都不結。
- 沒帶 `basedOn` 時不核對，照寫；知識頁的 `baseVersion` 也是這樣。
- `operationId`：這一次操作的 UUID。沒收到回答時用同一個值重送，已寫入過就回第一次的結果並帶 `duplicate: true`，不會多一次確認。必須和 `basedOn` 一起帶，否則回 400。同一個值用在另一個操作上回 200 `{ outcome: "idempotency_conflict", reason }`，不寫入。
- `operationId` 說的是「是不是同一次操作」，`basedOn` 說的是「看的是哪一版」，兩者各自核對：先認出重送，再比內容。
- 專案的 `repositoryUrl` 與 tracking status，以及 Session、Evidence、圖表的作廢與還原，沒有 `operationId`，重送會再套用一次：中間若有人改掉，會蓋過他的決定（`expectedRepositoryUrl` 擋得住網址已不同，分不出改了又改回）。沒收到回答時，先讀目前狀態，再決定要不要重送。

### 存著的內容讀不出來

存著的 JSON 內容壞掉或型別不對時，伺服器不會把它當成空的。

- 讀到的 Session（單筆、清單、儀表板、報告，以及寫入後回傳的 `session`）帶 `unreadable: ["workSummary"]`；知識頁的內容帶 `unreadable: ["sections"]`，這時 `sections` 是空陣列，而 `needsReview` 是 `true`；不含內文的知識頁清單同樣標示那一頁。有這個欄位就不能把缺少的內容當成沒有；讀得出來時沒有這個欄位。
- 只送其中一部分時（`workSummary` 的幾段、`changedFilesMode: "merge"` 的檔案清單）不寫入，回答 `{ outcome: "stored_value_unreadable", field, reason }`；`field` 是 `workSummary`、`changedFiles`、`changedFilesProvenance`、`changedFileChanges` 或 `sections`。`/api/sessions/:id/edits` 與 `/api/sessions/:id/work-summary` 回 409，結果放在 `details`；`/api/sessions/:id/metadata` 回 200。
- 請求存著的來源清單讀不出來時，報告摘要的保存與 Knowledge 候選的送出都不寫入，請求維持原狀，同樣回 `stored_value_unreadable`，`field` 是 `sourceSessionIds`（`POST /api/reports/summaries` 回 409）：無法確認引用的工作是不是它的來源。讀取這種請求的 context 時，`notice` 已先說明。請取消這個請求，再建立新的。
- 送完整內容時照常寫入（工作摘要是五段都送），讀不出來的原文留在歷史事件的 `details.previous.unreadable`，憑證已遮蔽。知識頁整頁重存不留損壞的原文，已保存的版本仍在。
- `PATCH /api/sessions/:id/verification` 換掉讀不出來的驗證時，回應沒有 `previous`，帶 `unreadable: ["previous"]`；`PATCH /api/sessions/:id/work-summary` 換掉讀不出來的工作摘要時帶 `unreadable: ["previousWorkSummary"]`。
- 用來辨認重送的內容讀不出來時不寫入，回 `idempotency_conflict` 與 `cause: "unconfirmed"`，`reason` 說明無法確認：完成 Session 時同一個 `idempotencyKey` 的紀錄驗證讀不出來、記錄 Knowledge 時同一個 `idempotencyKey` 的建立紀錄讀不出來、更新 Knowledge 時同一個 `operationId` 存下的內容讀不出來，或儲存知識頁時同一個 `idempotencyKey` 存下的版本讀不出來。
- 被換掉的工作摘要讀不出來時，新清單沒列到的都先留著：未結項仍待處理，決策離開清單但留在紀錄裡。回答帶 `keptUnlisted: { items, decisions }`，重送同一個值時相同。
- 匯入時，工作摘要讀不出來的那一邊，以它目前在清單上的未結項與決策為清單，不會因此移走任何一筆。這台讀不出來某個決策還剩哪些工作時，只有那個決策不匯入，列在 `conflictDetails`（`category: "blocked"`）。
- 沒有送的欄位一個字元都不動。
- 報告的 `totals.unreadableSessions` 是 `{ changedFiles?, verification? }`：變更檔案清單或驗證讀不出來的 Session 各有幾筆。它們算在 Session 數裡，但沒有算進變更檔案數與 `verification` 的任何一桶，所以那兩個數字是少算的；沒有這種 Session 時不帶。
- 其他讀取也照同一個規則：那一筆照列，`unreadable` 列出讀不出來的欄位，其他欄位照給。例如時間軸、工作串、常改檔案、圖的節點與結案的工作帶 `["verification"]`（這時 `verificationStatus` 或 `verification` 是 `not_supplied`，不代表沒有回報），檔案清單是 `["changedFiles"]`，圖表是 `["source"]`，搜尋與回想找到的 Session 是 `["workSummary"]`。
- 數量說出少算了多少，沒有少算時不帶：Session 清單與它的上一筆／下一筆用 `verification` 篩選時的 `unreadableSessions.verification`，與用 `q` 搜尋時的 `unreadableSessions.searchedText`（工作摘要或檔案清單讀不出來、這次又沒有列出的 Session 數，要找的字可能在裡面；上一筆／下一筆回 `not_found` 時也帶）、`GET /api/reports/lists/:list` 的 `unverified` 與 `evidence` 第一頁的 `unreadableSessions: { changedFiles?, verification? }`（清單與 `total` 可能少列的 Session 數）、檔案歷史的 `totals.unreadableSessions`（`workSummary?`、`verification?`）、關聯圖第一頁的 `unreadableSessions.changedFiles`（節點與邊的總數可能少算那些清單裡的檔案）、報告 `comparison.changedFiles.previousUnreadable`（上一期沒有算進去的 Session 數）與 `days[].unreadable`（那一天驗證讀不出來的 Session 數，不在當天任何一種驗證狀態裡）、時間軸每日的 `unreadable`、metadata 缺口的 `totals.changedFilesUnreadable` 與 `totals.verificationUnreadable`（不在 `changedFilesMissing`、`verificationMissing` 裡）、知識頁搜尋的 `unreadablePages`（段落讀不出來、標題也沒符合的頁數）。
- 報告裡最後一次驗證讀不出來的工作，`state` 是 `unknown`，不帶 `verification`；任何一筆驗證讀不出來的工作都不會是 `done`。
- 報告呈現的來源清單讀不出來時帶 `unreadable: ["sources"]`，`sources` 是空陣列，不代表沒有來源；報告呈現與一般報告匯出成檔案時，文字裡也會寫明讀不出來的部分。
- 相關工作的檔案清單讀不出來時，`reason` 是 `files_unreadable`。
- 候選請求與報告彙整請求的來源清單讀不出來時，請求帶 `unreadable: ["sourceSessionIds"]`，`sourceSessionIds` 是空陣列，不代表沒有來源。
- 知識的 `tags`、`references`、`appliesTo` 讀不出來時，修改歷史的 `before`、`after` 裡那個欄位是 `{ unreadable: "原文" }`，不是空清單。

### 相關工作提示

`GET /api/sessions/:sessionId/related` 為唯讀端點；未知 query 被拒絕。限記錄中專案、未作廢來源、已確認且 1–20 個檔案。缺失／停用／作廢來源回傳 `state: unavailable` 與 `reason: source_unavailable`，不洩漏標題。其他 reason 為 `files_unconfirmed`／`no_files`／`files_unreadable`（檔案清單讀不出來）／`too_many_files`；清單只有一部分讀得出來時照讀得出來的找，另帶 `unreadable: ["changedFiles"]`。

最多五筆，排序為共同檔數、Jaccard、完成時間、ID；每筆最多三個共同路徑。既有雙向 Session 關聯排除，絕不新增關聯。候選由檔案路徑索引（`session_paths`）取得，沒有筆數上限；`coverage.partial` 表示索引還沒收完這個專案的變更，答案可能不完整，`examined` 是索引指出可能共用檔案的 Session 數，全部列入比較。沒有新增 MCP 操作。


## 報告段落呈現

`GET /api/reports/summaries/:id/presentation` 回傳 summaryId、revision、state 與 Web 修改歷程分頁 `history`（`{ items, completeness, total }`，最近 20 筆 revision；`total` 是全部頁面合計的筆數，只在第一頁）；還有更早的 revision 時 `history.completeness` 為 `partial`，以 `GET /api/reports/summaries/:id/presentation/history?cursor=...`（`limit` 1–100，預設 20）讀下一頁，回應為 `{ outcome: "report_presentation_history", summaryId, items, completeness }`，無效的 cursor 回 200 `{ outcome: "invalid_cursor", reason }`，未知欄位回 400。state 包含 pinned（釘選順序）、hidden（隱藏群組）及 overrides（section、原始 ordinal、title、detail）；七種 section 為 themes、highlights、verification、comparison、risks、decisions、nextSteps。沒有修改時 revision 為 0。回應的 `sources` 逐筆列出「不能確認自報告開始讀取後沒有變動」的來源 `{ sessionId, reason }`（依報告的來源順序；空陣列代表都沒有變動）：`changed`（內容或作廢狀態之後在這個資料庫寫入過，改回原樣、還原、遮蔽也算）、`voided`（已作廢）、`missing`（不在這台電腦，例如永久刪除）、`untracked`（專案目前不在追蹤中）、`unknown`（無法確認：報告不是在這個資料庫讀取的，例如匯入而來，或 1.8 之前的報告）。判斷用資料庫自己的寫入順序，不用時鐘。

`PATCH /api/reports/summaries/:id/presentation` 接受嚴格的 `{expectedRevision,state}` JSON。未知欄位、重複身份、不存在的段落或空群組操作回 400；每筆 title 最多 300、detail 最多 4000 字元，全部改稿合計最多 8000。相同狀態不建立新 revision。版本不符回 409 `conflict`，客戶端保留草稿並取得最新狀態供明確比較及套用。

原始 ReportSummary 與 sourceSessionIds 不受修改。每次讀寫均檢查基底及全部來源存在、未作廢且所屬專案為 tracked；不可見來源或版本回 404，不返回報告內容。仍遵守 JSON Content-Type、Host／Origin 邊界與未知例外遮蔽。


## 報告呈現 Markdown 預覽

`GET /api/reports/summaries/:id/presentation/export?revision=0&locale=zh-TW` 回傳 `outcome`、`summaryId`、`revision`、`filename` 與純文字 `content`。revision 必填且為非負安全整數；locale 為 zh-TW 或 en-US（省略採 zh-TW）；未知欄位回 400。來源核對與呈現讀取使用同一 SQLite read snapshot，避免不同版本混合。只有報告本身不存在、不可見或格式不符（例如來源屬於別的專案）回 404；來源作廢、不在這台、有變動或無法確認時照常匯出，寫出每種原因各幾筆；修訂與請求不同回 409，不偷偷匯出新版。呈現的讀取與 PATCH 同樣只在報告本身不可用時回 404（1.8.0 起；之前任一來源作廢或不可見就回 404）。

整理版沿用 UI 的投影，隱藏群組不含正文，改稿標示為使用者改稿；來源只寫總筆數，不列編號：這份 Markdown 是給人看的，編號對方打不開。Markdown 語法與 HTML 特別字元以純文字逸出。基本版重用既有 `/api/reports/export`，沒有寫入 Session 或新 MCP 工具。前端先取得預覽，再於獨立點擊中立即呼叫剪貼簿；失敗提供可選取文字與下載。

### 提醒顯示偏好

`GET /api/attention?view=suppressed` 逐頁列出已收起（延後中或不顯示）而且仍然收著的提醒，最近收起的在前。

`PATCH /api/attention/preferences` 接受 `projectId`、`kind`、`sourceId`、`sourceRevision`、`expectedRevision` 與 `action=snooze|hide|restore`。七天期限由伺服器時計算。交易內重核 tracked 專案、來源及偏好修訂；過期來源或修訂回 409，無來源回 404，停用專案安靜 skipped。跨專案的全域請求不提供偏好操作。這是 Web 顯示意圖，不會結案、取消或修改來源資料，也沒有對應 MCP 寫入工具。

migration 30 保存每個專案／類型／來源一筆最新偏好。一則隱藏或延後中的提醒要同時符合三件事才繼續藏著：延後還沒到期、提醒自己的內容沒變、現在和它有關的紀錄都在按下當時看過的紀錄裡。紀錄按「哪一次」分：知識頁的更新請求按頁面版本與請求時間，Session 按完成時間，待辦按回到待處理過幾次，知識頁的待核對項目另按該段最後一次核對與來源作廢、還原過幾次；決策與 Knowledge 另記 Agent 的判定被推翻過幾次，所以同一個請求再提一次、同一個 Session 接續做完一次、項目重新打開、來源核對後又改，都算新的。和提醒無關的紀錄、紀錄改文字、作廢或刪除，不會讓它重新出現。各類的內容與相關紀錄：Knowledge 是標題、內文、適用範圍，以及仍有效的衝突 Session 與之後改到同一批檔案的 Session；規則分岔是目前有效的規則；知識頁是標題、問題、段落，以及更新請求、來源、待核對項目與確定相關的等待 Session；未結項與補資料是專案裡的那些項目；整理與補資料請求是狀態；決定沒有自己的內容，只看被推翻過幾次。升級不讀也不改偏好列：1.8 之前存的值不是這個格式，所以升級後，之前藏起來的提醒會再出現一次，再藏一次即可。匯入這類檔案或還原舊備份也一樣。

分不出是否和提醒有關的紀錄不會讓提醒重新出現；item 在這種情況帶 `undetermined`：真正的筆數，沒有就沒有這個欄位。知識頁算的是不知道改了哪些檔案的等待 Session。Knowledge 算的是路徑索引還沒處理到或略過的 Session，只算同一個專案、在這筆 Knowledge 最後一次確認之後完成、還沒作廢，而且提醒沒有已經列為相關的；Knowledge 自己或專案的名稱、路徑還沒處理到時，之後的每一筆都算。索引正在重建，或由較新版本寫成時還算不出來，值是 `"pending"`，不是 0。Knowledge 清單單次讀取的預算用完時，隱藏或延後中的記錄會逐筆重新比對。相關紀錄只在有偏好的項目與按下去的那一則才讀，所以 `undetermined` 只出現在有偏好的項目上。`sourceRevision` 由不必讀相關紀錄的彙總值組成（筆數與最新寫入序號等），同一專案裡和該提醒無關的寫入也可能讓它過期而回 409。

來源刪除觸發器與專案 cascade 清除偏好。偏好留在這台電腦，不在可攜式匯出裡；1.7 匯出檔裡的偏好列匯入時略過。


## 固定來源分頁

GET /api/reports/synthesis-requests/:requestId/context 以游標分頁：`limit`（1–474，預設 24）是一頁的來源 Session 數，`cursor` 是上一頁的 `completeness.nextCursor`，`maxHandoffCharacters` 是該頁原始 handoff 的總長。來源依請求保存的順序列出，每個 Session 帶自己的 evidence；第一頁（不帶 `cursor`）另有報告區塊與 coverage（建立請求時的來源數、目前可用／不可用數與即時整期統計），之後的頁只有該頁的來源。1.8.0 起不再讀 `sessionPage`、`evidencePage`、`maxSessions`、`maxEvidence`。REST 保留完整回應，MCP agent 字元預算不套用 REST。
