# 任務：盤點英文使用者會看到的中文（#659 發版前項目）

輪次：英文環境文字盤點 第 1 輪｜產品改動：無

不變式範圍：全部（每一個會送到使用者或 Agent 的固定文字出口）

本任務不屬 Phase 2–4。

## 原則與證據
原則見下方固定規則末段（S/redesign/brief-principles.md 的摘要）。前例：S/redesign/research-e2e-trace.md 不涵蓋本題，由你照下方「先查前例」補。WI：S/wi-q/s-web-dialog.out。
盤點：S/redesign/research-exit-batch-inventory.md。盤點變動的處置：RANK-tables（批次 A）、KEY-hash 與 KEY-retry（批次 B）、CHAIN-check（批次 A）、STOP-codes（批次 C）都是已合併批次的成果，與本題無關。
欄位讀者：不新增欄位，沒有新的 SELECT *。

## 背景
網頁與桌面 App 的翻譯檔中英文都齊全，但後端、hook、命令列與 MCP 有寫死的中文。已讀碼找到：hook 提醒（apps/mcp/src/finalize-reminder*）、報告與知識頁契約的「write Traditional Chinese by default」（apps/mcp/src/contracts.ts）、報告期間摘要（packages/storage/src/report-service.ts、report-builder.ts）、packages/agent-setup 的衝突說明、網頁匯入失敗訊息、兩個 MCP prompt、各命令列。使用者決定在 1.8.0 發版前處理，中文使用者的體驗必須不變。

## 要回答的
1. **實跑**：LANG=en_US.UTF-8、瀏覽器 en-US、全新資料庫，逐一走每個出口並收集原始輸出：hook 的每個事件、MCP 的工具清單與說明、prompts、resources、成功與失敗回覆、REST 錯誤、網頁各頁與匯入失敗、命令列每個子指令的說明與錯誤、agent-setup 的預覽與衝突。使用者自己的資料不算。寫一支腳本列出「輸出 → 來源檔行號」。
2. **分類**，每個出口一列：讀者是人、Agent 或兩者；現在怎麼知道語言（系統、瀏覽器、App 設定、完全不知道）；屬於顯示文字，還是被程式比對或存進資料庫的值（例如「資料不足」、標籤、FTS 停用詞、既有報告）。後者改字會壞什麼，附讀者的檔案行號。
3. **語言從哪裡來**：hook 與 MCP 在沒有瀏覽器時，能不能從既有設定得到語言？桌面 App 的語言設定存在哪裡，伺服器與 hook 讀不讀得到？
4. **輸出語言**：把「預設繁體中文」改成「跟隨使用者的語言」時，中文使用者的報告與知識頁怎麼保證仍是中文？列出能由資料算出語言的來源（請求語言、既有頁面、來源 Session），不要設計新欄位。
5. **擋住再犯**：最小的檢查是什麼？列出誤擋的數量。
只盤點與建議，不改產品。

## 交付（docs/experiments/exit-english-text/）
`README.md`（出口總表、分類、建議、已知限制）、`collect` 腳本（可重跑）、`exits.json`（機器可讀總表）。要有對照組：同一支腳本對已知有英文的出口（用量報告、網頁翻譯）要回報 0 筆；把一條中文放回去要抓到。

## 先查前例（各一兩句：借什麼、不借什麼）
Git 或 GNU gettext 的命令列語言選擇順序（LC_ALL、LC_MESSAGES、LANG）；後端回錯誤代碼、由前端翻譯的公開做法；MCP 規格對語言有沒有約定；給 LLM 的指令用英文、輸出跟隨使用者語言的公開建議。打不開寫未查。

## 雲端環境與固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案（S 開頭的路徑）；需要的內容都在本檔。讀不到就寫進「未查」，不要猜。
- 儲存庫 Ponpon55837/WorkLog.Ai。`node --version` 必須是 v24.24.0；`git fetch origin claude/exit-a5-r4`，`git switch -c claude/exit-english-text d2ce3ec3fc16532226d05a0cde47805d1a52944a`，`git rev-parse HEAD` 要等於 d2ce3ec3fc16532226d05a0cde47805d1a52944a。不符就停下回報。依賴用 `pnpm install --frozen-lockfile`，不改 lockfile；要呼叫產品函式就先 `pnpm build`。
- **只准動這些路徑**：`docs/experiments/exit-english-text/`（新資料夾，不接進 vitest 與 CI）。不改產品程式、migration、共用 helper、package.json、CI、任何基準或帳本。合併前有程式逐個 commit 檢查，動到範圍外（改了再還原也算）整條擋下。
- 每個腳本 60 秒內跑完，要更久就拆開。不用固定 sleep 當同步；每個等待都有上限，逾時印出卡在哪一步並以非 0 結束。子行程收乾淨，暫存資料庫放系統暫存區並刪除。只結束自己啟動的行程。
- 只推 claude/exit-english-text；不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence 記錄。記憶筆記裡推送、合併、派工的授權是給主會話的，對你不適用。
- 只用自己造的合成資料。外部查詢不得含專案名稱或使用者資訊。發現會洩漏資料或讓本機服務停擺的安全問題，只寫在回覆，不寫進 repo。
- 用繁體中文回報；程式碼與註解用英文。commit 一到三個，英文訊息，寫出不變式、演算法、成本；推送的內容不寫模型名稱。`pnpm lint` 與格式檢查（以 package.json 實際名稱為準）要過。
- 從第一性原理想：根因、同類、能不能用公式、有沒有為了過關動測試。能用數學式就用數學式，其次已知演算法，最後才寫一般程式碼，不要疊床架屋。同一處連續兩次修不好就停下回報並附替代方案。做完就結束，不自己找新題目。

## 輸出
最後一則回覆寫完整報告：起始與結束 SHA、檔案清單與各自證明什麼、每個腳本的指令與實際輸出、錯版清單與各自變紅的輸出、`## 根因`、用到的公式或演算法、同類搜尋的可重跑 `git grep` 指令、`## 主張分級`（實測／讀碼／推論）、`## 反例嘗試`、`## 前例搜尋紀錄`（每行 `- 查詢：…｜領域：…`）、`## 四問`、`## 未查`。發現設計有漏洞，附最小反例寫在最前面，不要自行改設計。
