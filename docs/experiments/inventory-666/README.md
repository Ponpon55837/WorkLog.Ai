盤點結論：H 0 M 4

# 資料庫升級與還原只在允許的位置發生：開工前盤點（#666）

基準：46426db49341716bbc571c5b36b3b9981e178332

- **沒有找到資料錯或遺失（H 0）。** 每個失敗案例的原檔都沒變。
- **用舊結論做決定的地方不只三處。** 第四處是首次設定的「沿用這個資料庫」，已在基準上重現升級（M-1）。第五處是「複製到本機」：確認前判斷過目標資料夾，之後固定允許升級（M-2）。
- **另外兩個漏洞在出路。** 複製的答覆沒有回來時，會在本機留下沒人清的資料庫（M-3）。資料裡有升級存不下的時間時，設計的出路走不通（M-4）。
- **模型：** 照設計原文做完，仍有 7 種反例，都屬於上面四項。加上本報告的建議後反例為 0，搜尋走完；12 個錯版全部變紅。
- **會觸發升級的入口：** App 的還原、更新、切換、首次設定、複製，加上 CLI 還原，應列入這批。API server、MCP 和 CLI 的其他指令列為後續守住，它們現在會在不允許的位置直接升級（實測 46→72）。

用語：`d` 是資料庫的名稱解開連結後的位置；`P(d)` 是「此刻的位置分類允許升級」；`U(x)` 是「檔案 x 的 schema 比程式舊」。不允許的位置有網路磁碟、卸除式磁碟、雲端同步資料夾、硬連結；分類不出來（`unknown`）依現行政策算允許。

## 入口對照表

「判斷用什麼」欄的「當下」指按下時重新分類，「上次」指沿用存下的結論。「同一個交易」欄問的是：判斷位置和改檔案有沒有綁在一起。代號與模型的操作名稱相同。

| 代號 | 入口（檔名:行號） | 操作 | 判斷用什麼 | 存下什麼 | 在不在同一個交易 | 設計有沒有涵蓋 |
|---|---|---|---|---|---|---|
| E1 | `apps/server/src/start-api.ts:142` | API server 啟動（沒有 App 時；App 的子程序也走這裡） | 不看位置。由 App 啟動且預覽到要升級時，帶一個布林值的許可 | 原地升級，升級前備份 | 升級本身是；位置沒判斷 | 有，後續守住 |
| E2 | `apps/mcp/src/index-main.ts:63` | MCP 啟動 | 不看位置 | 原地升級，升級前備份 | 同上 | 有，後續守住 |
| E3a | `apps/server/src/cli-core.ts:247`（`withStore`） | CLI `track`、`usage`、`backup`、`export`、`import`（含 `--dry-run`） | 不看位置 | 原地升級，之後才做指令本身的事 | 同上 | 有，後續守住 |
| E3b | `apps/server/src/cli-core.ts:442` → `packages/storage/src/database-maintenance.ts:172` | CLI `maintain` | 不看位置 | 備份、原地升級、重建索引 | 同上 | 有，後續守住 |
| E3c | `apps/server/src/cli-core.ts:455` → `packages/storage/src/database-maintenance.ts:367` | CLI `repair-instants` | 不看位置；讀法給齊才升級 | 改寫時間並原地升級；沒給讀法時不變 | 同上 | 有，後續守住；與出路的關係沒寫（M-4） |
| E4 | `apps/desktop/src/main/index.ts:682`、`packages/desktop-core/src/backend/backend-supervisor.ts:1013` | App 一般啟動、重試、自動重啟 | 要升級而沒有許可就停；位置在當下分類，但只供顯示和停用網路磁碟 | 不升級 | 不適用 | 不需要 |
| E5 | `apps/desktop/src/main/approve-migration.ts:46` | App「先備份再更新資料庫」 | **上次**（`last ?? classify`） | 原地升級 | 否：許可是布林值，子程序不再看位置 | 有，這批 |
| E6 | `apps/desktop/src/main/ipc.ts:265`，結論存於 `apps/desktop/src/main/candidate-offer.ts:13` | App 切換資料庫 | **上次**（加入候選時存下） | 原地升級並改設定 | 否 | 有，這批 |
| E7 | `apps/desktop/src/main/first-run.ts:362`、`:374` | App 首次設定「沿用這個資料庫」 | **上次**（偵測時存下，整個工作階段只偵測一次） | 原地升級並寫設定 | 否 | **沒有（M-1）** |
| E7′ | `apps/desktop/src/main/first-run.ts:384` | 首次設定「複製到本機」能不能按 | **上次**（同一個舊結論） | 決定有沒有出路 | 不適用 | **沒有（M-1）** |
| E8 | `apps/desktop/src/main/local-copy.ts:96`、`:216`；`apps/desktop/src/main/first-run.ts:397` | App「複製到本機並改用」 | 目標在確認前分類一次，之後固定 `allowSchemaMigration: true` | 本機新檔，啟動時升級；失敗移除 | 否 | **部分（M-2、M-3）** |
| E9 | `apps/desktop/src/main/restore.ts:215` → `apps/server/src/backup-restore.ts:164` | App 還原 | 不看位置 | 暫存副本升級後換上；原檔先做安全備份 | 換檔在名稱鎖內；位置沒判斷 | 有，這批 |
| E9 | `apps/server/src/cli-core.ts:773` | CLI 還原 | 不看位置 | 同上 | 同上 | 有，這批 |
| E10 | 現況沒有 | 出路：把備份還原到本機新檔 | 設計：同一個核准函式 | 本機新檔，已是新版 | 設計：在 `restoreDatabase` 內比對名稱 | 有；M-2、M-3、M-4 也適用 |
| E11 | 現況只有手動：複製檔案後用 E3c | 有存不下的時間時的出路 | 無 | 本機副本升級 | 不適用 | **沒有（M-4）** |
| E12 | `apps/desktop/src/main/recovery-startup.ts:120` | 啟動復原：清孤兒副本 | 只看還沒關閉的操作記錄 | 移除副本 | 移除在名稱鎖內 | 部分（M-3） |
| N1 | `apps/desktop/src/main/unfinished-change.ts:41` → `apps/server/src/database-preflight.ts:356` | 撤銷沒有完成的變更（hot journal） | **上次** | 還原到上一個完成的交易；不升級 | 否 | 有，這批（同一種改法） |
| N2 | `apps/desktop/src/main/index.ts:361` → `apps/desktop/src/main/backend.ts:239` | 網路磁碟不啟動 | **上次** | 不啟動；不升級 | 不適用 | 設計留給實作者查；答案見下 |
| N3 | `apps/server/src/database-maintenance-app.ts:67` | App 維護 | 只收目前版本（`currentVersionOnly`） | 整理與重建索引；舊版直接拒絕 | 不適用 | 不需要 |
| N4 | `packages/storage/src/database-redaction.ts:706` | CLI `redact` | 不看位置 | 改內容；不升級（預覽實測 46→46） | 不適用 | 不需要 |
| N5 | `apps/server/src/backup-worker.ts:57`、`:69`；`packages/storage/src/backup-export-store.ts:47` | 背景備份、匯出、匯入 | 要求版本相符 | 不升級 | 不適用 | 不需要 |
| N6 | `packages/storage/src/database-file-permissions.ts:54` | 建立新資料庫 | 沒有舊資料 | 新檔 | 不適用 | 不需要 |
| N7 | `apps/mcp/src/recall-evaluation.ts:366` | recall 評估 | 來源唯讀 | 只升級系統暫存區的快照 | 不適用 | 不需要 |
| N8 | `apps/server/src/database-preflight.ts:126`、`apps/server/src/database-inspection.ts:78`、`apps/server/src/backup-restore.ts:195` | 啟動前檢查、健康檢查、列出備份內容 | 唯讀 | 不變 | 不適用 | 不需要 |
| N9 | `packages/storage/src/backup.ts:1066`、`:1349` | 還原時探測有沒有別的連線、持有換下來的舊檔 | 可寫連線，但不做升級 | 不改內容 | 在名稱鎖內 | 不需要 |
| N10 | `scripts/run-recall-eval-example.mjs:46`、`scripts/verify-backup-worker-build.mjs:28` | 開發腳本 | 自己建的暫存資料庫 | 不碰使用者資料 | 不適用 | 不需要 |

REST 路由沒有還原、維護或升級的操作；MCP 工具也沒有，MCP 只在啟動開庫時升級。`backups` 列出與刪除只動備份資料夾。

### 會觸發升級的入口：這批守住／後續守住

| 入口 | 分派 | 基準上的實測（硬連結位置） |
|---|---|---|
| App 還原、CLI 還原（E9） | 這批守住 | CLI 46→72；App 走同一個函式（讀碼） |
| App 更新資料庫（E5） | 這批守住 | 啟動後才建立硬連結，46→72 |
| App 切換資料庫（E6） | 這批守住 | 候選檢查放行，許可為 true |
| App 首次設定沿用（E7、E7′） | **這批守住（設計要補列）** | 46→72 |
| App 複製到本機並改用（E8） | **這批守住（設計要補列）** | 目標改成不允許後，副本仍 46→72 |
| 出路：還原到本機新檔（E10） | 這批新增 | 現況沒有 |
| API server（E1） | 後續守住 | 46→72 |
| MCP（E2） | 後續守住 | 46→72 |
| CLI `track`（只看預覽也會）、`usage`、`backup`、`export`、`import --dry-run`（E3a） | 後續守住 | 全部 46→72 |
| CLI `maintain`（E3b） | 後續守住 | 46→72 |
| CLI `repair-instants`（E3c） | 後續守住 | 沒給讀法 46→46；給齊讀法會升級（在一般位置實測） |

後續守住要先知道兩件事：

- **`WorkIntelligenceStore` 的建構子是同步的，位置分類是非同步的。** 所以判斷要由呼叫者先做，再把核准的名稱傳進去，和還原的 `a` 同一種做法。
- **`export` 和 `backup` 也會先升級，擋下後就不能當出路。** 走得通的是 `restore <原檔>` 到本機的新位置，已實測：來源雜湊不變，新檔是 72。目的地資料夾要先建好，否則只回 `unable to open database file`。

### 用上次結論做決定的地方：不只三處

| # | 位置 | 會不會決定升級 | 設計 |
|---|---|---|---|
| 1 | `apps/desktop/src/main/approve-migration.ts:46` | 會 | 已列 |
| 2 | `apps/desktop/src/main/unfinished-change.ts:41` | 不會，決定能不能撤銷 | 已列 |
| 3 | `apps/desktop/src/main/ipc.ts:265` | 會 | 已列 |
| 4 | `apps/desktop/src/main/first-run.ts:362`、`:374`、`:384` | 會，也決定出路能不能按 | **沒列（M-1）** |
| 5 | `apps/desktop/src/main/local-copy.ts:216`、`apps/desktop/src/main/first-run.ts:397` | 會，依據是確認前的目標判斷 | **沒列（M-2）** |
| 6 | `apps/desktop/src/main/index.ts:361`（`storageRefused`） | 不會，決定網路磁碟能不能啟動 | 留給實作者查 |

第 6 項的答案：它是決定，不是顯示。呼叫它的 `startOnce` 本來就是非同步，所以可以改成等 `classify`，不必停下回報。

只把 `last` 換成 `classify` 還不夠，分類器自己也快取結論。實測：同一個服務先判為 `none`，建立硬連結後再分類一次仍是 `none`；新開的服務才回 `hard-link`。設計已定案拿掉這層快取，兩件事要在同一批做。

### 兩種找法與對帳

- **方法甲（由升級函式往外找）：** 從唯一會升級的 `initializeWorkIntelligenceDatabase` 找呼叫者，再找開庫、換檔、複製的底層函式。
- **方法乙（由對外入口往內追）：** 從 CLI 指令、API 啟動、REST 路由、MCP 啟動、App 的 IPC 通道、啟動復原、腳本往內追到開庫。

| 只在一邊出現 | 原因 | 處理 |
|---|---|---|
| 只有乙：E7、E7′、E8 的決定 | 許可是布林值，經過子程序訊息才到開庫。由升級函式往外只會停在 `start-api.ts` | 用 `allowSchemaMigration:` 的賦值處再找一次，兩邊相符 |
| 只有乙：`track` 的預覽、`usage`、`import --dry-run` | 都藏在同一個 `withStore` 後面，甲只看到一處 | 拆成 E3a，逐一實測 |
| 只有甲：N7、N9、N10 | 不是使用者操作的入口 | 列入並註明不需要守 |
| 只有甲：N6 | 建新庫也呼叫升級函式，但沒有舊資料 | 不需要守 |

對完帳後，兩邊的升級入口相同。

## 不變式

```
migrate(x) 放到 d ∧ U(x)  ⟹  P(d)，P 在動手當下計算
還原：拒絕 ⟺ U(備份) ∧ T(p) ≠ a      （a = 當下獲准的名稱，或 null）
拒絕或失敗 ⟹ 原檔不變 ∧ 沒有留下自己建的新檔
```

| 列 | 現況 | 照設計做完 |
|---|---|---|
| E1、E2、E3a、E3b、E3c | 不一致 | 設計之後才一致（後續守住完成時） |
| E4 | 一致 | 一致 |
| E5、E6 | 不一致 | 設計之後才一致 |
| E7、E7′ | 不一致 | **仍不一致：M-1** |
| E8 | 不一致 | **仍不一致：M-2、M-3** |
| E9（App、CLI） | 不一致 | 設計之後才一致 |
| E10 | 沒有這個入口 | **部分不一致：M-2、M-3、M-4** |
| E11 | 沒有 App 內的入口 | **沒有出路：M-4** |
| E12 | 一致，但只清得到記錄沒關的副本 | M-3 |
| N1、N2 | 不升級，不受第一式管；但讀舊結論 | 設計之後才一致 |
| N3–N10 | 一致 | 一致 |

## 模型與結果

檔案：`location.model.mjs`，輸出 `location.model.out`。純 JavaScript、去重的廣度優先搜尋，整支約 35 秒。

| 版本 | 反例種類 | 狀態數 | 有沒有走完 |
|---|---|---|---|
| 現況 | 10 | 見輸出檔 | 沒有，時間上限內走到第 8 層。單獨跑 50 秒到第 11 層，仍是同樣 10 種 |
| 設計原文（假設後續守住也做完） | 7 | 696544 | 走完，第 22 層 |
| 設計加本報告建議 | 0 | 728768 | 走完，第 26 層 |

輸出檔的「窮舉結果」那一行指的是第三個版本。它的 0 不代表現況或設計原文沒有問題。

- **狀態：** 連結指向、A 是否變成不允許、磁碟 B 掛上或卸下（卸下時同名路徑落在本機資料夾）、本機資料夾是否不允許、別的行程持鎖、備份新舊、有沒有存不下的時間、各處存下的舊結論、開著的對話框、沒關的操作記錄。
- **判準只看結果：** 比較操作前後的檔案物件，不看操作回報自己做了什麼。出路則實際往下搜尋產品操作，看使用中的檔案能不能變成新版並位在允許的位置。
- **錯版：** 12 個全部變紅，而且每個都紅在被改掉的那條規則上。
- **修過一次模型：** 第一次跑時，第三個版本有 1 個反例。追步驟後發現是模型記錯：已經是新版的檔案原樣複製，被算成在目的地升級。改正後重跑，「本機目標只在確認前判斷」的錯版仍然會紅，所以判準沒有被放寬。

沒放進模型的列：

| 列 | 原因 |
|---|---|
| N1、N2 | 不升級，守的是另一個條件（能不能撤銷、能不能啟動） |
| N3、N5 | 版本不符就拒絕，不會升級 |
| N4、N8、N9 | 不升級，或只讀 |
| N6、N7、N10 | 沒有使用者的舊資料，或只動暫存檔 |
| E3a–E3c | 併入 E1–E3 同一個操作：都是另一個行程直接開庫，差別只在升級後做的事 |

模型沒有涵蓋的時間差：最後一次判斷到實際開檔之間，位置本身改變而名稱不變。例如判斷時磁碟 B 沒掛上，獲准的名稱是 `B/…`；判斷後才掛上，名稱仍相符。這是設計已接受的短暫時間差，但名稱比對擋不到，應寫進限制。

## 發現

### M-1　首次設定的「沿用這個資料庫」用偵測時的舊結論決定升級（第四處）

- **最小步驟（已重現）：**
  1. 沒有設定檔時開 App，偵測到一個 schema 46 的舊資料庫，位置判為 `none`。
  2. 替這個檔案建立硬連結。
  3. 在首次設定頁按沿用並同意更新。
- **結果：** 回報成功，檔案 46→72，硬連結的另一個名稱也變成 72。對照組先建硬連結再偵測，會被拒絕，檔案維持 46。
- **根因：** 結論存在來源項目裡，整個工作階段只偵測一次，按下時不重新判斷。與設計 M-B 同一個根因，但設計只列了三處。
- **同一個舊結論也管出路：** 第 384 行用它決定「複製到本機」能不能按。實測位置已變成硬連結，複製仍回 `invalid`。如果只修沿用那一處，兩個按鈕都會被拒，使用者要重新選同一個檔案或重開 App 才走得出去。
- **建議改設計：** advice-666-restore-disposition.md 的 M-B 列，「套用所有決定點」的清單加上「首次設定沿用與複製（`first-run.ts` 三處）」，並補一句：「重新判斷的結論要寫回該來源或候選，出路按鈕用同一次判斷。」

### M-2　「複製到本機」在確認前判斷目標，之後固定允許升級（第五處）

- **最小步驟（已重現，位置變化用合成的分類結果）：**
  1. 按複製到本機，目標資料夾判為 `none`，出現確認框。
  2. 確認框開著時，目標資料夾變成雲端同步。
  3. 按確認。
- **結果：** 整個流程只分類一次。副本在不允許的位置 46→72，並成為使用中的資料庫。來源沒有變。
- **根因：** 判斷在確認和複製之前（複製上限 10 分鐘），而且 `allowSchemaMigration: true` 是寫死的。目標檔名在確認後還會重新挑一次。
- **出路也會中：** 設計讓 E10 沿用這條流程，在同一個時間點取得 `a`。資料夾名稱沒變，所以名稱比對擋不住。
- **發生機會低：** 要剛好在確認或複製期間改變 App 自己的資料夾。
- **建議改設計：** M-A 列補一句：「目標位置在確認後、寫檔或啟動升級之前再 classify 一次，不允許就移除自己建的新檔並回 `target-risky`；不得寫死允許升級。」

### M-3　複製的答覆沒有回來時，本機留下沒人清的資料庫

- **最小步驟（已重現，子程序中斷用替身回覆）：**
  1. 按複製到本機並確認。
  2. 子程序已把副本放上正式名稱，但在回覆前逾時或中斷。
- **結果：** 回報 `copy-failed`，沒有呼叫移除，操作記錄以 failed 關閉。再試一次又多一份；兩次後留下 `work-intelligence-local.sqlite` 和 `work-intelligence-local-2.sqlite`。原檔雜湊不變。
- **根因：** `backend-supervisor.ts` 的 `runCopy` 把「不知道結果」回成 failed，`local-copy.ts` 因此關閉記錄。啟動復原只處理沒關閉的記錄。移除的結果（`kept`、`failed`）也沒有人看。
- **前例：** 同一個檔案裡的還原已經把 `failed`（要求沒送到）和 `unknown`（送出後沒有答覆）分開，見 `packages/desktop-core/src/backend/backend-supervisor.ts:122`。
- **建議改設計：** M-A 列的「失敗就移除自己剛建的新檔」改成：「失敗**或結果不明**都移除自己剛建的新檔；沒有 identity 時用孤兒副本的移除方式。移除沒有成功，就讓操作記錄留著，由啟動復原清。」

### M-4　有升級存不下的時間時，設計的出路走不通

- **最小步驟（已重現）：**
  1. 備份或資料庫是 schema 56，其中一筆時間是 `2026-02-30T12:00:00.000Z`。
  2. 位置不允許升級，所以改走出路，還原到本機新檔。
- **結果：** 還原以 `DATABASE_UNREADABLE_TIMES` 停下，沒有新檔，來源不變。改走「複製到本機」，副本啟動升級時以同一個原因停下；依現行流程，副本接著會被移除（讀碼）。
- **根因：** 出路假設「換到本機就能升級」。唯一的修復指令 `repair-instants` 只處理設定指向的那個檔案，而且原地升級；後續守住完成後，它在不允許的位置也會被擋。
- **現在仍有手動的路：** 把檔案複製到本機，讓 `WORK_INTELLIGENCE_DB` 指向副本，再用 `repair-instants` 給讀法。對副本給讀法已實測可以升級。這需要開發工具，App 內沒有。
- **建議改設計：** M-A 列補一句：「備份或資料庫有升級存不下的時間時，出路改為原樣複製到本機、不升級，再對副本執行 `repair-instants`；App 至少要在訊息中寫出這個步驟。」後續守住的 `repair-instants` 也要在拒絕訊息中寫同一個步驟。

### 較小的項目（L，不計入 M）

- `track` 不加 `--yes` 時印「資料沒有變更」，`import --dry-run` 說明寫「不寫入資料」，但兩者都已把資料庫升級到 72（實測）。後續守住時一併處理文字或改成唯讀開庫。
- 分類逾時 5 秒會記成 `unknown`，依政策算允許。剛斷線的網路磁碟可能因此放行（讀碼）。
- App 的許可是布林值，核准到子程序開檔之間不再看位置。identity 比對擋得住檔案被換掉，擋不住這段時間才建立的硬連結（讀碼）。
- MCP 升級後被結束（SIGTERM），硬連結的另一個名稱仍讀到 46（實測）。推論是 WAL 只跟著開啟的那個名稱，這也說明硬連結為什麼列為不允許。

## 主張分級

- **實測（本輪，在基準上）：** M-1 的升級與出路被拒；M-2、M-3、M-4；更新資料庫與切換資料庫沿用舊結論；分類器快取；上表各入口在硬連結位置的 46→72 或不變；`restore` 原檔到本機新位置；模型的所有數字。
- **實測但有替身：** App 的測試用替身取代 Electron 與子程序，資料庫升級用真正的 store。M-2 的位置變化和 M-3 的中斷是模擬的，切換資料庫只測到許可的產生。
- **讀碼：** 入口表的其餘欄位；`runCopy` 逾時回 failed；App 還原與 CLI 還原走同一個函式；M-4 中副本啟動失敗後被移除；`startOnce` 可以改成等 `classify`。
- **前例：** `docs/experiments/restore-location/README.md`（分支 `claude/exit-restore-location`）的盤點與還原重現；還原的 `unknown` 結果（`packages/desktop-core/src/backend/backend-supervisor.ts:122`）。
- **推論：** M-2、M-3 在真實使用中的發生機會；macOS 與 Windows 上同樣成立。

## 反例嘗試

成立的：

- 偵測後才建立硬連結，首次設定仍升級（M-1）。
- 確認後目標資料夾才變成不允許（M-2）。
- 副本放上後子程序才中斷（M-3）。
- 存不下的時間讓出路停下（M-4）。

不成立的：

- **同一個服務重新分類就會看到硬連結：** 不會，分類器回快取。因此拿掉快取是必要的，不是最佳化。
- **App 維護會順便升級：** 不會，舊版直接拒絕（讀碼）。
- **REST 有繞過 App 的還原或升級：** 找不到。
- **CLI 被擋後沒有出路：** `restore <原檔>` 到本機新位置可行。
- **首次設定的「使用預設位置」會升級已存在的舊資料庫：** 不會，這條路沒有帶升級許可，會停在一般啟動的檢查（讀碼）。
- **失敗的還原會留下新檔：** M-4 的案例只留下名稱鎖檔（`.name-lock`），沒有資料庫檔。

## 四問

1. **根因是什麼？** 位置的答案被存起來，之後用在另一個時間點（M-1、M-2）；「不知道結果」被當成「失敗」（M-3）；出路假設換位置就能升級（M-4）。
2. **同類都找過了嗎？** 找過 `last`、`storageRisk`、`allowSchemaMigration:` 的全部使用處，以及升級函式的全部呼叫者。查詢在最後的區塊，可以重算。
3. **能不能用一個式子守住？** 可以：`migrate(x) 在 d ⟹ P(d)`，P 在動手當下計算。設計的 `T(p) ≠ a` 是它在還原上的寫法；M-1、M-2 只要求同一個式子也用在另外兩個入口，不增加新規則。
4. **測試守得住嗎？** 現有測試沒有直接測首次設定的這條路，也沒有測複製結果不明。實作時每個 M 至少要有一個先紅後綠的案例，步驟照上面的最小步驟。

## 未查

- macOS 與 Windows 的實際行為，包括卸除式磁碟與雲端同步資料夾的真實切換。
- 打包後的 App 畫面，以及真正的子程序逾時（10 分鐘）。
- 外掛與 mcpb 的啟動器只讀碼確認走同一個 MCP 入口，沒有各自執行。
- 後續守住的 CLI、MCP、API server 要用什麼文字和錯誤碼。
- 首次設定同時分類多個候選、又沒有快取時的耗時。

臨時測試檔跑完已刪除，沒有提交。只跑了相關的單檔，沒有跑整套測試。

```inv
UPG-CALL	6	git grep -nE 'initializeWorkIntelligenceDatabase\(' -- 'apps/*/src/*.ts' 'packages/*/src/*.ts' | grep -v 'export function'
STORE-NEW	8	git grep -n 'new WorkIntelligenceStore(' -- 'apps/*/src/*.ts' 'packages/*/src/*.ts' scripts/run-recall-eval-example.mjs scripts/verify-backup-worker-build.mjs
RESTORE-CALL	2	git grep -nE '= restoreDatabase\(' -- 'apps/*/src/*.ts' 'packages/*/src/*.ts'
OPEN-CONN	21	git grep -nE '= openDatabaseConnection\(|return openDatabaseConnection\(' -- 'apps/*/src/*.ts' 'packages/*/src/*.ts'
WRITE-LOCK	1	git grep -n '= openWriteLock(' -- 'apps/*/src/*.ts' 'packages/*/src/*.ts'
ALLOW-SET	7	git grep -nE 'allowSchemaMigration: (true|false|allowMigrationFor)' -- 'apps/desktop/src/main/*.ts'
ALLOW-TRUE	2	git grep -nE 'allowSchemaMigration: true,?( }.*)?$' -- apps/desktop/src/main/local-copy.ts apps/desktop/src/main/first-run.ts
LAST-USE	4	git grep -n 'storage\.last(' -- 'apps/desktop/src/main/*.ts'
STORED-RISK	7	git grep -nE '(entry\.input\.group|check\.entry|entry)\.storageRisk' -- 'apps/desktop/src/main/*.ts' packages/desktop-core/src/shell/candidates.ts
CLASSIFY	9	git grep -nE '(storage|options)\.classify\(' -- 'apps/desktop/src/main/*.ts'
CLI-STORE	10	git grep -nE '(runWithStore|withStore)\(\(' -- apps/server/src/cli-core.ts apps/server/src/track-cli.ts apps/server/src/usage-cli.ts
CLI-CMD	10	git grep -nE 'command === "(track|usage|maintain|repair-instants|redact|backup|backups|export|import|restore)"\) \{' -- apps/server/src/cli-core.ts
VERSION-ONLY	1	git grep -n 'currentVersionOnly: true' -- 'apps/*/src/*.ts' 'packages/*/src/*.ts'
COPY-LOST	1	git grep -n 'copied.outcome === "checked"' -- apps/desktop/src/main/local-copy.ts
ORPHAN	1	git grep -n 'settleOrphanCopy({' -- 'apps/desktop/src/main/*.ts'
REST-NONE	0	git grep -nE 'restoreDatabase|maintainDatabase|repairStoredTimes|initializeWorkIntelligenceDatabase' -- apps/server/src/routes apps/server/src/http.ts
```
