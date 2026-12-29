# 英文補完：盤點、設計與匯入對照表（#724）

基準 `97ad8d1`。前三節是動工前的盤點與設計，「做完的樣子」是結果。匯入檔案還沒有改，等第二步照下面的對照表做。

## 盤點：顯示端 → 文字來源

「英文環境看到什麼」標「實跑」的是在 `LANG=en_US.UTF-8`、`?locale=en-US`、合成資料下取得，其餘是讀碼。

| 顯示端 | 文字來源 | 英文環境看到什麼 | 處理 |
| --- | --- | --- | --- |
| 系統狀態頁 MCP 一列、系統健康提示 | `packages/shared/src/mcp-runtime.ts` 的 `message` | 實跑：「尚無可監測的 MCP 連線。」 | 改網頁：四個欄位就能決定是五句中的哪一句 |
| 關係圖路徑：找不到、步驟、範圍不完整 | `graph-path-search.ts`、`graph-derivation.ts` | 實跑：「這個範圍內找不到節點（…）：session:x、session:y。」 | 改後端：語言放進查詢選項 |
| 匯入畫面：檔案格式錯誤 | `project-data-*.ts` | 實跑：「匯入檔格式錯誤：…」 | 只交對照表（見下） |
| 匯入畫面：暫存檔、太大、磁碟滿、背景處理失敗 | `staged-imports.ts`、`http.ts`、`transfer-workspace.ts`、`server.ts`、`sqlite-errors.ts` | 實跑：「暫存的匯入檔已過期或不存在；請重新選擇檔案。」 | 改後端 |
| 匯入預覽的衝突原因 | `project-data-transfer.ts`、`project-data-references.ts` | 中文 | 只交對照表 |
| 結果的 `reason`（報告、補充資料、知識、待結項、Session、交接） | storage 各服務 | 中文 | 改後端：REST 出口換字 |
| 選資料夾的系統對話框標題 | `apps/server/src/folder-picker.ts` | 中文 | 改後端 |
| 一般 REST 錯誤 | `routes/*.ts` | 有代碼的由網頁語系檔顯示英文，本文的中文不顯示 | 不改，列進檢查的筆數清單 |
| `db:maintain`、`db:redact`、`db:projections`、升級與開啟失敗、`db:restore` 驗證失敗 | `database-*.ts`、`projector/maintenance.ts`、`backup.ts` | 實跑：「找不到已建立的資料庫；…」後面接英文用法 | 改後端 |
| `pnpm eval:recall` | `apps/mcp/src/eval-recall-core.ts` | 實跑：「不支援的選項：--bad」 | 不改：只有開發者會看到 |
| 請求失敗原因、事件摘要、預設知識頁標題 | 已存進資料庫 | 中文 | 照原文 |
| MCP 工具回應與說明 | `apps/mcp`、storage 的提示 | 中文 | 既有決定，不改 |

## 誰在哪一刻知道語言

- REST：`requestLanguage(request, url)` 在每個請求開始時算出，放在 `RouteContext.language`。
- 命令列：每個命令的入口取一次 `processLanguage()`。
- MCP：不問語言，固定中文。
- 儲存層：不知道，也不讀環境。

## 設計

1. **MCP 狀態**：網頁依 `monitoringAvailable`、`restartRequired`、`updateAvailable`、`activeProcesses` 選語系檔的句子。
2. **錯誤**：沿用 `StoredValueTooLargeError.describe(language)` 的寫法。錯誤帶兩種語言的文字，`message` 仍是現在的中文，所以 MCP 不變；命令列和 REST 在出口呼叫 `describe(language)`。
3. **結果的固定 `reason`**：storage 一張雙語字表，服務用中文欄，REST 出口把頂層 `reason` 換成同一列的英文。MCP 不經過這個出口。
4. **關係圖**：`language` 放進路徑查詢的選項，照 `getReport({ ...data, language })` 的寫法。

### 要改的函式簽名

| 部分 | 函式 | 個數 |
| --- | --- | --- |
| 網頁與 App | `folderDialogCommands`、`windowsPickerScript`、`pickFolder`、`knownFailure`、`databaseUnavailableMessage`、`stepReason`、`coChangedEdge` | 7 |
| 資料庫命令列 | 建構式 `DatabaseInitializationError`、`DatabaseMaintenanceError`、`DatabaseRedactionError`、`RestoreDatabaseError`；`needsRecovery`、`recoveryDetails`、`restoreWithoutApp`、`leftoverJournalNote`、`filledVolume`、`missingParentsBehind`、`describeMissingParents`、`scopeError` | 12 |
| `eval:recall` | `parseArguments`、`assertFileInput`、`assertOutputIsSeparate`、`describeValidationError` | 4 |
| 合計 | | 23 |

## 做完的樣子

- 改了 21 個簽名：表中前兩列的 19 個，加上帶參數的句子在產生處選語言所需的 `sendStagedImportError` 與 `StagedImportError` 建構式。`eval:recall` 的 4 個沒有做。
- 固定的 `reason` 在 `packages/storage/src/result-reason-text.ts`，依 `outcome` 列出；使用者或 Agent 寫的理由照原文。中文和英文各是一個常數，MCP 不載入英文那一份。
- 資料庫停止時的句子在 `database-error-text.ts` 與 `upgrade-stop-text.ts`，錯誤用 `LanguageError` 帶兩種語言；維護、整理與重建命令的句子另成 `COMMAND_STOP`，MCP 不載入。
- 盤點時漏了一處：知識頁「需確認的來源」把後端的「來源無法存取」當連結文字，現在由網頁語系檔顯示。
- `tests/scripts/interface-language.test.ts` 擋新增的寫死中文、只有一種語言的字表，以及兩個不同的中文共用一句英文。剩下的中文逐檔列在那裡，並寫明誰看得到。

## 匯入檔案：句子 → 英文

接法：`ProjectDataTransferError` 同樣帶兩種語言，出口呼叫 `describe(language)`；衝突的 `reason` 是固定句，由上面第 3 點的 REST 出口換字，命令列的預覽用同一張表。「匯入檔格式錯誤：」後面接的句子也要從表取字，所以欄位檢查要交出字表的鍵，不能先組成中文。

### project-data-export.ts

| 中文 | 英文 |
| --- | --- |
| 請至少選擇一個要匯出的專案。 | Select at least one project to export. |
| 一次最多匯出 {n} 個專案。 | At most {n} projects can be exported at once. |
| 找不到要匯出的專案：{ids}。 | Projects to export not found: {ids}. |

### project-data-import-parents.ts

| 中文 | 英文 |
| --- | --- |
| 上層資料屬於另一個專案。 | The parent record belongs to another project. |
| Session 不可與自己建立關聯。 | A Session cannot be related to itself. |
| 清理稽核事件必須同時引用請求與提案。 | A cleanup audit event must reference both a request and a proposal. |
| 清理稽核事件必須對應已接受且狀態一致的提案。 | A cleanup audit event must match an accepted proposal in the same state. |

### project-data-import-stream.ts

| 中文 | 英文 |
| --- | --- |
| {table} 超過 {n} 列的上限。 | {table} exceeds the limit of {n} rows. |
| 匯入檔格式錯誤：{issue} | The import file is not valid: {issue} |
| 欄位驗證失敗。 | A field failed validation. |
| 內容結構異常或過於龐大。 | Its structure is malformed or too large. |

### project-data-json-shapes.ts

| 中文 | 英文 |
| --- | --- |
| 必須是文字清單。 | Must be a list of text. |
| 必須是最多 {n} 筆、每筆最多 {m} 字元的文字清單（遮蔽憑證之後計算）。 | Must be a list of at most {n} texts of at most {m} characters each (counted after credentials are masked). |
| 不是有效的工作摘要：必須是物件，outcomes、scope、decisions、verification、nextSteps 若有就是文字清單。 | Not a valid work summary: must be an object; outcomes, scope, decisions, verification and nextSteps, when present, are lists of text. |
| 必須是物件。 | Must be an object. |
| 不是有效的驗證結果：必須是物件，有文字的 status，summary 若有就是文字，gaps 若有就是文字清單。 | Not a valid verification result: must be an object with a text status; summary, when present, is text, and gaps, when present, is a list of text. |
| 不是有效的知識內容：必須是物件。 | Not valid Knowledge content: must be an object. |
| 不是有效的知識頁章節：必須是清單，每個章節有文字的 heading 和 content，sourceSessionIds 若有就是文字清單。 | Not valid Knowledge page sections: must be a list; each section has a text heading and content, and sourceSessionIds, when present, is a list of text. |
| 必須是清單。 | Must be a list. |
| 不是有效的檔案來源：必須是清單，每筆有文字的 path，sources 是文字清單，references 若有就是清單。 | Not valid file sources: must be a list; each entry has a text path, sources is a list of text, and references, when present, is a list. |
| 不是有效的檔案變更：必須是清單，每筆有文字的 path，previousPath 若有就是文字。 | Not valid file changes: must be a list; each entry has a text path, and previousPath, when present, is text. |
| 不是有效的待確認紀錄：必須是物件，at、sessionId 若有就是文字。 | Not a valid pending-confirmation record: must be an object; at and sessionId, when present, are text. |
| 不是有效的慣例撤回紀錄：必須是物件，at 是時間，by 和 reason 是文字。 | Not a valid convention withdrawal record: must be an object; at is a time, by and reason are text. |
| 不是有效的知識頁清單：每筆有文字的 slug 和 title，reasons 是清單。 | Not a valid Knowledge page list: each entry has a text slug and title, and reasons is a list. |
| 不是有效的審查結果：必須是清單，每筆有文字的 itemKind 和 itemId。 | Not valid review results: must be a list; each entry has a text itemKind and itemId. |

### project-data-overwritten.ts

四句「匯入時…原本的…保留在此事件。」會存進事件紀錄，照原文，不翻譯。

### project-data-references.ts

| 中文 | 英文 |
| --- | --- |
| 上層資料屬於另一個專案。 | The parent record belongs to another project. |
| 關聯的 Session 發生衝突或不存在。 | The related Session is in conflict or missing. |
| 關聯的 Knowledge 發生衝突或不存在。 | The related Knowledge is in conflict or missing. |
| 關聯的請求發生衝突或不存在。 | The related request is in conflict or missing. |
| 作廢紀錄的目標發生衝突或不存在。 | The target of the void record is in conflict or missing. |
| 作廢紀錄的 Session 與它的目標所屬的 Session 不一致。 | The void record's Session is not the Session its target belongs to. |
| Agent 審查資料對應的請求發生衝突或不存在。 | The request of this Agent review data is in conflict or missing. |
| 待結項必須關聯同一專案中可用的來源 Session。 | An outstanding item must reference an available source Session in the same project. |
| 待結項稽核事件的 actor Session 必須位於同一專案。 | The actor Session of an outstanding item's audit event must be in the same project. |
| 清理稽核事件引用的請求或提案發生衝突或不存在。 | The request or proposal the cleanup audit event references is in conflict or missing. |
| 清理稽核事件的請求、提案、項目必須屬於同一專案與請求。 | The request, proposal and item of a cleanup audit event must belong to the same project and request. |
| 清理稽核事件必須對應已接受且狀態一致的提案。 | A cleanup audit event must match an accepted proposal in the same state. |
| 清理快照項目必須引用同一專案中可用的待結項。 | A cleanup snapshot item must reference an available outstanding item in the same project. |
| 清理快照項目的來源 Session 必須位於同一專案。 | The source Session of a cleanup snapshot item must be in the same project. |
| 清理快照項目的提交紀錄必須屬於同一專案與請求。 | The submission of a cleanup snapshot item must belong to the same project and request. |
| 清理提案關聯的請求、快照項目或提交紀錄發生衝突或不存在。 | The request, snapshot item or submission of the cleanup proposal is in conflict or missing. |
| 清理提案及其關聯資料必須屬於同一專案與請求。 | A cleanup proposal and its related data must belong to the same project and request. |
| 清理提案證據 Session 必須位於提案所屬專案。 | An evidence Session of a cleanup proposal must be in the proposal's project. |
| 知識頁的已檢查游標必須指向同一專案中可用的 Session。 | A Knowledge page's reviewed-up-to cursor must point to an available Session in the same project. |
| 關聯的其中一端 Session 發生衝突或不存在。 | The Session at one end of the relation is in conflict or missing. |
| Knowledge 的最後確認 Session 發生衝突或不存在。 | The Session that last confirmed the Knowledge is in conflict or missing. |
| Knowledge 的 supersedes 目標發生衝突或不存在。 | The Knowledge this one supersedes is in conflict or missing. |
| 決策引用的 Knowledge 發生衝突或不存在。 | The Knowledge the decision references is in conflict or missing. |
| Knowledge 回饋對應的 Knowledge 不在匯入範圍內。 | The Knowledge this feedback is about is not part of the import. |
| Knowledge 回饋對應的 Knowledge 發生衝突或不存在。 | The Knowledge this feedback is about is in conflict or missing. |
| 知識頁版本對應的頁面不在匯入範圍內。 | The page of this Knowledge page version is not part of the import. |
| 知識頁版本對應的頁面發生衝突或不存在。 | The page of this Knowledge page version is in conflict or missing. |
| 待結項稽核事件對應的項目發生衝突或不存在。 | The item of the outstanding item audit event is in conflict or missing. |
| 待結項稽核事件必須屬於對應項目的專案。 | An outstanding item's audit event must belong to the item's project. |
| 清理提案提交對應的請求發生衝突或不存在。 | The request of the cleanup proposal submission is in conflict or missing. |
| 清理提案提交與請求必須屬於同一專案。 | A cleanup proposal submission and its request must belong to the same project. |
| 清理快照項目對應的請求發生衝突或不存在。 | The request of the cleanup snapshot item is in conflict or missing. |
| 清理快照項目與請求必須屬於同一專案。 | A cleanup snapshot item and its request must belong to the same project. |
| 清理快照項目的來源 Session 必須與待結項來源一致。 | A cleanup snapshot item must have the same source Session as its outstanding item. |
| 清理快照項目的提交紀錄發生衝突或不存在。 | The submission of the cleanup snapshot item is in conflict or missing. |
| 清理提案對應的快照項目必須已被檢視。 | The snapshot item of a cleanup proposal must have been reviewed. |
| 清理提案證據對應的提案發生衝突或不存在。 | The proposal of the cleanup proposal evidence is in conflict or missing. |
| Agent 審查項目的來源 Session 與它引用的決策所屬的 Session 不一致。 | The Agent review item's source Session is not the Session its decision belongs to. |
| Agent 審查項目引用的 Knowledge 發生衝突或不存在。 | The Knowledge the Agent review item references is in conflict or missing. |

知識頁更新請求的兩句（`PAGE_OF_REQUEST`）在併入時就寫成兩種語言，出口換字時一起接上。

### project-data-stored-lists.ts

| 中文 | 英文 |
| --- | --- |
| tables.{table}[{i}] 超過單筆資料 {n} MiB 的大小上限。 | tables.{table}[{i}] exceeds the {n} MiB limit for one record. |
| tables.{table}[{i}].{column} 的巢狀層數不可超過 {n} 層。 | tables.{table}[{i}].{column} cannot be nested more than {n} levels deep. |

### project-data-transfer.ts

| 中文 | 英文 |
| --- | --- |
| 確認前資料已變動，匯入計畫與你看到的預覽不同，資料沒有變更。請重新檢視預覽後再確認。 | The data changed before you confirmed, so the import plan differs from the preview you saw. Nothing was changed. Review the new preview, then confirm. |
| 相同 ID 的既有資料內容不同。 | Existing data with the same ID has different content. |
| 相同 ID 的既有資料屬於另一個專案或上層資料，不會被覆寫。 | Existing data with the same ID belongs to another project or parent record and will not be overwritten. |
| 匯入資料較新；選擇「較新者優先」即可更新本機資料。 | The imported data is newer; choose "Newer wins" to update the local data. |
| 匯入後會有多條規則取代這一筆，它們都保留有效，請到待處理清單決定。 | After the import several rules replace this one. All of them stay active; decide under "Needs attention". |
| 兩台電腦對這組規則的決定相反，這一組這次不匯入。… | 現有句子後半已附英文；拆成兩種語言時沿用那段英文 |
| 所屬專案不在匯入檔中。 | Its project is not in the import file. |
| 所屬 Session 不在匯入檔中。 | Its Session is not in the import file. |
| 知識頁已在本機刪除，匯入不會把它加回。 | The Knowledge page was deleted on this computer; the import does not put it back. |
| Session 已在本機永久刪除，匯入不會把它加回。 | The Session was permanently deleted on this computer; the import does not put it back. |
| 專案已在本機永久刪除，匯入不會把它加回。 | The project was permanently deleted on this computer; the import does not put it back. |
| 資料已在本機刪除，匯入不會把它加回。 | The data was deleted on this computer; the import does not put it back. |
| 無法判斷作廢與還原的先後，保留本機狀態。 | Cannot tell whether the void or the restore came first; the local state is kept. |
| 歷程說已更正，這台的證據仍是作廢。 | The history says it was corrected, but the evidence on this computer is still voided. |
| 唯一識別值已被另一筆資料使用。 | The unique identifier is already used by another record. |
| 匯入檔內有重複的唯一識別值。 | The import file contains a duplicate unique identifier. |
| 欄位驗證失敗。 | A field failed validation. |
| 匯入檔使用較新的 schema 版本 {v}，此程式最高支援 {max}。請先更新 Work Intelligence 再匯入。 | The import file uses the newer schema version {v}; this version supports up to {max}. Update Work Intelligence before importing. |
| 匯入檔使用 schema 版本 {v}，此程式可匯入 {min} 至 {max} 的匯出檔。 | The import file uses schema version {v}; this version can import exports from {min} to {max}. |
| 匯入檔無法處理：內容結構異常或過於複雜。 | The import file cannot be processed: its structure is malformed or too complex. |
| 匯入檔格式錯誤：{issue} | The import file is not valid: {issue} |
| 匯入選項格式錯誤：{issue} | The import options are not valid: {issue} |
| 匯入檔中沒有可匯入的專案。 | The import file has no project to import. |
| 所選專案不在匯入檔中。 | The selected project is not in the import file. |
| 無法判斷兩台電腦的版本先後，保留本機正文。 | Cannot tell which computer's version is later; the local text is kept. |
| 只有路徑不同；請確認路徑前綴轉換。 | Only the path differs; check the path prefix replacement. |
| 匯入檔中有重複的專案 ID。 | The import file contains a duplicate project ID. |
| 所屬專案發生衝突或不存在。 | Its project is in conflict or missing. |
| 所屬的工作紀錄沒有匯入。 | Its work record was not imported. |
| 資料衝突。 | Data conflict. |
| 匯入的 {table} 資料缺少 {column} 欄位。 | The imported {table} data has no {column} field. |
| 匯入前無法建立並檢查安全備份，資料沒有變更。 | A safety backup could not be made and checked before the import. Nothing was changed. |
