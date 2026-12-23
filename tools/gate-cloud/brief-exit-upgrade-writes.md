# 任務：舊版資料升級後，走新的寫入流程是否正確（#659 Phase 1 最終驗收素材）

輪次：升級後寫入驗收素材 第 1 輪｜產品改動：無

不變式範圍：全部（每一份升級樣本 × 每一種會碰到舊列的寫入）

本任務不屬 Phase 2–4。

## 原則與證據
原則見下方固定規則末段（S/redesign/brief-principles.md 的摘要）。依據：S/redesign/rt-a5.md 的「未查」（從真實舊檔逐版升級後的重送沒有驗過）、S/redesign/advice-a5-v2.md 的舊列規則。前例：S/redesign/research-a45-refresh.md。WI：S/wi-q/s-receipt.out。
盤點：S/redesign/research-exit-batch-inventory.md。盤點變動的處置：RANK-tables（批次 A）、KEY-hash 與 KEY-retry（批次 B）、CHAIN-check（批次 A）、STOP-codes（批次 C）都是已合併批次的成果，讀現在的程式即可。
欄位讀者：不新增欄位，沒有新的 SELECT *。

## 背景（已定案，不要重新設計）
`tests/fixtures/upgrade/` 有 schema 31 到 46 的真實舊檔，`tests/storage/upgrade-samples.test.ts` 已守住「升級不改資料」。**沒有守住的是升級之後的寫入**：1.8 改了同一個 idempotencyKey 的判定、完成收口、匯入的版本先後與巢狀交易，舊列缺少新欄位的值（例如 `sessions.request_fingerprint` 是 NULL）。使用者只用正式發布版，會從 schema 46（1.7.36）一次升到最新，舊備份可能更早。

舊列規則（NULL 指紋）：已完成且摘要相同 → 重播、零寫入；已完成且摘要不同 → `idempotency_conflict`、零寫入；進行中的原樣重送會改寫一次，之後重播（已接受）。

## 要回答的
1. 對每一份樣本升級後，走**真正的 MCP 與 REST 入口**，對舊列做：原 key 重送（相同、不同摘要、進行中）、metadata 更新、摘要更新、驗證更新、作廢與還原、未結項判定、Knowledge 接受與取代、知識頁儲存、交接預覽與匯入。結果與 1.7.36（tag v1.7.36，另一個 worktree 建置）在同一份 schema 46 檔上的結果比，差異逐項分類：預期的 1.8 行為變更（指出 CHANGELOG 或 docs 哪一句）／未記載的變更／錯誤。schema 31–45 的樣本先各自升級，再驗同一組不變式（不必和舊版比）。
2. 不變式：被拒的寫入整庫不變；重播不動 `data_revision`；失敗後重試可補上；每次寫入後外鍵檢查與 integrity_check 乾淨；匯出再匯入到新庫後，再匯一次零寫入。
3. 升級後的檔匯出 → 匯入到全新的 1.8 庫；1.7.36 的匯出檔（`merge`、`newer-wins`、檔案與串流）→ 匯入 1.8 庫：筆數、取代鏈、預覽數等於實際數。
4. 升級途中中斷（子行程在 migration 之間被結束）後再開，結果和沒中斷相同；升級前的備份檔可用 1.7.36 開。

## 交付（docs/experiments/exit-upgrade-writes/）
- `truth.mjs`（不變式的純謂詞）、逐題的 `run-*.mjs`、差異分類表 `differences.json`（每列：入口、舊結果、新結果、分類、依據）、baseline、`README.md`。
- 之後會再加 migration（目前最新是 71），所以腳本用執行時的最新版本，不寫死；最終驗收會用同一套重跑。
- 錯版至少四個，各自讓它破壞的不變式變紅：NULL 指紋一律當衝突；NULL 指紋一律當重播；升級順手填入指紋；失敗時不退回。

## 先查前例（各一兩句：借什麼、不借什麼）
Django 或 Rails 對舊資料升級後行為的測試做法、Bitwarden 或 Home Assistant 的升級樣本測試、SQLite 官方對舊檔相容性的測試。打不開寫未查。

## 雲端環境與固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案（S 開頭的路徑）；需要的內容都在本檔。讀不到就寫進「未查」，不要猜。
- 儲存庫 Ponpon55837/WorkLog.Ai。`node --version` 必須是 v24.24.0；`git fetch origin claude/exit-a5-r3`，`git switch -c claude/exit-upgrade-writes a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6`，`git rev-parse HEAD` 要等於 a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6。不符就停下回報。依賴用 `pnpm install --frozen-lockfile`，不改 lockfile；要呼叫產品函式就先 `pnpm build`。
- **只准動這些路徑**：`docs/experiments/exit-upgrade-writes/`（新資料夾，腳本用 `.mjs`，不接進 vitest 與 CI）。不改產品程式、migration、共用 helper、package.json、CI、任何基準或帳本。合併前有程式逐個 commit 檢查，動到範圍外（改了再還原也算）整條擋下。
- 每個腳本 60 秒內跑完，要更久就拆開。不用固定 sleep 當同步；每個等待都有上限，逾時印出卡在哪一步並以非 0 結束。子行程收乾淨，暫存資料庫放系統暫存區並刪除。只結束自己啟動的行程。
- 只推 claude/exit-upgrade-writes；不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence 記錄。記憶筆記裡推送、合併、派工的授權是給主會話的，對你不適用。
- 只用自己造的合成資料。外部查詢不得含專案名稱或使用者資訊。發現會洩漏資料或讓本機服務停擺的安全問題，只寫在回覆，不寫進 repo。
- 用繁體中文回報；程式碼與註解用英文。commit 一到三個，英文訊息，寫出不變式、演算法、成本；推送的內容不寫模型名稱。`pnpm lint` 與格式檢查（以 package.json 實際名稱為準）要過。
- 從第一性原理想：根因、同類、能不能用公式、有沒有為了過關動測試。能用數學式就用數學式，其次已知演算法，最後才寫一般程式碼，不要疊床架屋。同一處連續兩次修不好就停下回報並附替代方案。做完就結束，不自己找新題目。

## 輸出
最後一則回覆寫完整報告：起始與結束 SHA、檔案清單與各自證明什麼、每個腳本的指令與實際輸出、錯版清單與各自變紅的輸出、`## 根因`、用到的公式或演算法、同類搜尋的可重跑 `git grep` 指令、`## 主張分級`（實測／讀碼／推論）、`## 反例嘗試`、`## 前例搜尋紀錄`（每行 `- 查詢：…｜領域：…`）、`## 四問`、`## 未查`。發現設計有漏洞，附最小反例寫在最前面，不要自行改設計。
