# 安全政策

## 安全邊界

Work Intelligence 是本機優先的單機工具。API 預設只綁定 loopback（`127.0.0.1`）；Host 與 Origin 檢查限制瀏覽器請求來源，正式 Web 另使用內容安全政策與安全標頭。這些限制是為了降低網頁跨站請求與 DNS rebinding 風險，不是用來取代作業系統帳號權限。

專案預設為 `unregistered`。只有使用者明確切換為 `tracked` 後，Agent 才能透過受控流程讀取專案 handoff、Git 或來源檔案並保存工作記錄。暫停、忽略或未註冊的專案會被略過。檔案路徑在讀取前會經過專案根目錄邊界檢查；回應不會揭露暫存匯出檔等 server 內部路徑，也不會把內部例外或 stack trace 當成錯誤訊息回傳。

Web UI 與本機 API 會使用你明確註冊的專案根目錄，以便顯示及管理該專案；Work Intelligence 本身不會把路徑或工作記錄送往遠端服務。使用 MCP 時，Agent host 可能會依其供應商與帳號設定，把工具結果送至遠端模型；該資料處理由 Agent host 的政策決定。未經明確同意，不要把 SQLite、備份、匯出 JSON、Agent transcript 或專案內容附加到公開 issue。可攜式 JSON 未加密。

本機同一個作業系統帳號及可連到 loopback 的本機程式屬於信任邊界。若電腦或帳號已遭入侵，Work Intelligence 無法保護本機資料免受該帳號權限所及的存取。請使用可信任的裝置與磁碟備份，並為系統帳號設定適當權限。

## 敏感資料遮蔽

寫入 Session、Evidence、Knowledge 候選／Knowledge、Agent 報告摘要及可攜式 JSON 匯入時，Work Intelligence 會用固定規則遮蔽 GitHub、OpenAI、Anthropic、Slack、Google、AWS 憑證、PEM 私鑰、JWT、連線字串密碼，以及 `API_KEY`／`SECRET`／`TOKEN`／`PASSWORD` 等常見指定值；使用者不希望保存的文字可用 `<private>…</private>` 包住，整段會在保存前換成 `[REDACTED:private_block]`（區塊必須有結尾標籤，沒有結尾的 `<private>` 會照原文保存；程式碼區塊內的區塊也會移除；讀取 handoff 檔案時會在截斷長度前先移除區塊）。遮蔽不呼叫 LLM；寫入工具回應只會列出各類型的數量，不會回傳憑證片段。Session 面板會顯示該筆記錄累積的遮蔽數量。JSON 欄位只改寫被遮到的文字值，其餘字元（數字、重複的鍵、空白）照原文保留；鍵名是 `password`、`token`、`access_key`、`authorization`、`cookie` 這類憑證名稱時（鍵名中間夾 `_`、`.`、`-` 也算），寫入當下就把整個值遮蔽，值跨多行或很長也一樣；一個儲存欄位（一段文字，或一個 JSON 欄位裡的所有字串）當成一份文件遮蔽：私鑰的開頭與結尾、連線字串的密碼與 `@` 分在同一欄位的不同字串時，被蓋到的每個字串各換成一個標記，鍵名與項目數量不變；遮蔽不會跨到另一個欄位。`[REDACTED:…]` 標記不會被後續規則切開，遮蔽結果再遮一次不會改變，寫入、匯出、匯入與 `db:redact` 對同一個欄位的結果相同，`redactions.total` 等於新增的標記數（同一個物件裡兩個鍵名被遮成同一個標記時，寫入只留後一個屬性，計數多一筆）。鍵名、Session id、狀態這類列舉值、時間與 Knowledge 頁的章節標題是名稱：命中只是跨過它們時照原文保留，名稱本身含有祕密時照樣遮蔽。私鑰標頭與標尾分在同一欄位不同層的字串時，中間的內文也會遮蔽，這是 1.7.28 寫入與匯出都不遮的情況。1.7.28 匯出時就會遮的跨字串內容（包括誤遮，例如 `http://localhost:5173` 後面的值有 `@`，或私鑰標頭與標尾分在 workSummary 不同段落時中間的條目），現在寫入當下就遮，資料庫不保留原文。下列情況不會遮蔽，請用 `<private>…</private>` 包在同一段文字裡：`<private>` 的開頭與結尾分在不同的字串、鍵名與值分在不同字串（例如 `{"name":"password","value":"…"}`、`["PASSWORD=", "…"]`）、祕密被拆開而中間一段單獨落在鍵名或名稱裡。

下列呼叫端寫入的文字也經過同一套遮蔽：變更檔佐證的引用（`changedFilesProvenance[].references`）、Agent 回報的 client 名稱與模型 id（`agentClient`、`agentModel`）、Agent 審查回報的結果與完成清單，以及報告摘要的 `promptVersion`。名稱先遮蔽再取前 100 字；依 client 名稱篩選 Session 時用同一個函式處理條件，所以用原本的名稱仍找得到。

照原樣保存、不遮蔽的有：伺服器要拿來和外部的值逐字比對的 `idempotencyKey`、`externalSessionId`、Knowledge 頁 slug、專案名稱、專案根目錄、repository URL、分支名稱、commit SHA、變更檔清單與佐證裡的 `path`、handoff 檔案的路徑與檔名；Agent 讀取稽核裡的 client 名稱；伺服器寫入的工作事件裡的變更檔路徑（匯出與 `db:redact` 會遮蔽）；以及少數由伺服器用固定值與 id 寫入的欄位（只有手動改過的匯入檔能在裡面放其他文字）。請不要把憑證放進這些值。

每條規則與 `<private>` 掃描都在輸入長度的線性時間內完成，異常或惡意構造的長文字不會讓遮蔽卡住 API／MCP。規則依格式、邊界與長度篩選，避免把常見 UUID、commit SHA 與明確佔位字串當成憑證；但規則不是完整的秘密掃描器，未知格式、二進位資料或沒有被列出的憑證可能不會被發現。若需要其他格式，請先在本機確認，不要把真實憑證放進 issue 或測試原始碼；測試假憑證必須在執行期組合。

`pnpm db:redact` 以唯讀模式掃描既有資料，只輸出各類型數量與受影響 Session 數，不輸出文字。先停止 Work Intelligence server 並關閉會啟動 MCP 的 Agent 對話，再執行 `pnpm db:redact --apply`；命令會取得獨佔鎖、先建立人工保留備份，再以單一交易改寫資料並清除舊搜尋片段、標記索引重建。資料庫以外的既有備份、先前匯出的 SQLite／JSON，以及這次遮蔽前建立的安全備份仍含原始文字；請到「專案 → 資料備份」檢視並自行處理不再需要的備份，也重新匯出需要分享的可攜式 JSON。1.7.29 之前，匯出、匯入與 `db:redact` 可能把 JSON 欄位裡跨兩個值的內容（例如分在不同項目的私鑰頭尾）連同中間的欄位一起換成一個標記，造成段落遺失；這類已遺失的段落無法自動復原，請從來源資料庫重新匯出，或從 `db:redact --apply` 之前的備份取回。1.7.29 之前寫入的事件明細在憑證鍵名下仍是明文，分成多個字串的私鑰與連線字串也是；升級後請執行 `pnpm db:redact` 檢視並用 `--apply` 遮蔽。請參閱[使用者指南的備份、匯出與匯入說明](docs/user-guide.md#備份匯出與匯入)。

## 回報安全問題

請勿在公開 issue、討論區或 pull request 張貼可利用細節、資料庫、真實 Session、專案路徑、憑證或完整 transcript。

若 GitHub repository 的 Security 頁面提供 **Report a vulnerability**，請以私密漏洞回報提交重現步驟、受影響版本、作業系統／Node.js 版本、影響範圍與可行的修正建議。若該功能不可用，請私下聯絡 repository 維護者（GitHub 帳號 `@Ponpon55837`），並先提供不含使用者資料的摘要，再依維護者回覆傳送必要細節。

目前未承諾固定回覆或修補時程。請先給維護者合理時間確認與修補，再公開披露問題。
