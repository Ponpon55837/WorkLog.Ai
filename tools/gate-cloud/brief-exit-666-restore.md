# 實作任務書：還原與升級都看位置（#666 第一批，雲端）

輪次：#666 第 1 輪｜產品改動：有

不變式範圍：全部（會把舊版資料庫升級的每個入口；這批守住的與後續守住的見對照表）

共用狀態：有（位置結論 last／storageRisk，存在分類器與候選項目裡；入口見下方對照表）

本任務不屬 Phase 2–4。不加 migration、欄位、表、索引；工作量帳本與凍結的預算檔不可變。
欄位讀者：不新增欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*|SELECT [a-z]+\.\*" -- packages/storage/src`。

基準：8f4dd2ffc20ba85dbbe58b9fc05f9a67eb5cc0e3（分支 claude/exit-b3-d）。從它開分支 claude/exit-666-restore，只推這一條。

## 原則與證據
S/redesign/brief-principles.md 的重點：第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭與 redesign/ 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
- 設計紅隊：redesign/rt-restore-location-design.md（H 0、M 3，都已處置）；顧問：redesign/advice-666-restore.md；定案：redesign/advice-666-restore-disposition.md。
- 前例：S/redesign/research-prior-art-gaps.md。
- 盤點與模型：redesign/research-666-prestart-inventory.md、redesign/inv-666/location.model.out。你讀得到同一份：`git fetch origin claude/exit-inv-666`，看該分支 docs/experiments 下的盤點資料夾。處置：盤點列若有變動，以基準的程式為準重找一次入口並在回報列出，入口的分派不變。
- 儲存庫裡已有的重現與驗收腳本：docs/experiments/restore-location/。
- WI：S/wi-q/s-exit1.out、S/wi-q/s-exit2.out。

## 根因與不變式
位置能不能升級的結論被存起來重用，而且還原與複製根本沒有問位置。
```
migrate(x) 放到 d ∧ U(x)  ⟹  P(d)，P 在動手當下計算
還原：拒絕 ⟺ U(備份) ∧ T(p) ≠ a      a = 當下獲准的位置名稱，或 null
T(p) = p 是連結 ? resolve(realpath(dirname p), readlink p) : resolve(p)
拒絕或失敗 ⟹ 原檔不變 ∧ 沒有留下自己建的新檔
```
一條規則：**做決定的一律重新 classify，last 只供顯示。**

## 定案（由新到舊；衝突時下面第一張表優先）
### 開工前盤點的處置（12-24 00:08，優先於上文）

來源：research-666-prestart-inventory.md（H 0 M 4，雲端 3376c50c）。我重跑模型：設計加建議反例 0／728,768 狀態、12 個錯版全紅；16 條盤點與 46426db4 相符。M-1、M-2、M-3 的程式依據已讀碼核對，重現沒有自己重跑；M-4 只看報告。

| 項 | 定案 |
|---|---|
| M-1 首次設定 | 採。M-B 的決定點加上 first-run.ts 三處（沿用的兩個判斷與複製按鈕）；重新判斷的結論寫回該來源，出路按鈕用同一次判斷 |
| M-2 複製目標 | 採。目標在確認後、寫檔前與啟動升級前再 classify；不允許就移除自己建的新檔並回 target-risky；不寫死允許升級。同一條式子，不加規則 |
| M-3 結果不明 | 採。失敗或不明都移除自己剛建的新檔（沒有 identity 走孤兒副本的移除）；移除沒成功就不關操作記錄，交給啟動復原。取代 M-A「失敗就移除」那句 |
| M-4 存不下的時間 | 採。出路改為原樣複製到本機、不升級，再對副本執行 repair-instants；App 訊息與 repair-instants 的拒絕訊息都寫出步驟 |
| storageRefused | 是決定；startOnce 本來就非同步，改成等 classify |
| 分派 | 這批：還原（App、CLI）、更新、切換、首次設定、複製、出路。後續守住：API server、MCP、CLI 其他指令，仍在 #666 內、1.8.0 前完成 |
| 限制 | 最後一次判斷到開檔之間位置改變而名稱不變，寫限制 |

任務書的共用狀態：有（位置結論 last／storageRisk；入口見盤點表）。開工時以當時 HEAD 刷新盤點即可，不再重做。

### 顧問意見的處置
| 項 | 定案 |
|---|---|
| M-A 出路 | 採。`createCopyRunner` 收一個寫檔函式；出路的寫檔 = 建資料夾 → 還原到新檔 → 預覽取 identity → 失敗就移除自己剛建的新檔 → 整理成複製的回覆格式。`runCopyToLocal` 不改。狀態對照表寫進測試 |
| M-B 過期的結論 | 採根因，範圍比顧問大一點：**一條規則「做決定的一律 classify，last 只供顯示」**，套用所有決定點（approve-migration.ts:46、unfinished-change.ts:41、ipc 切換資料庫、還原兩次判斷）。不把其中兩處寫成限制，因為是同一個根因、同一種一行改法。同步介面（index.ts 的 storageRefused）由實作者先查它是決定還是顯示；若是決定又不能改成非同步，停下回報 |
| 第 2 題快取 | 採：拿掉分類器的結論快取。慢探測只共用「進行中的同一次」，而且要先量到多個候選真的太慢才加 |
| M-C databaseName | 採：只改連結分支，`T(p) = resolve(realpath(dirname p), readlink p)`；一般路徑一字不變（鎖名與開庫成本不變）。「資料夾連結在送出後約 0.25 秒內改指」寫限制 |
| 第 3 題兩個鎖名 | L，寫限制：只在舊算法本來就算錯的配置出現 |
| 第 4 題 | 還原以外的入口（CLI 其他指令、API server、MCP 一開就升級）是 #666 本身的範圍，與這批同一個不變式 `migrate(x) 在 d ⟹ P(d)`；實作任務書要把它們列成同一張表，逐列寫「這批守住／後續守住」，不可只寫已知限制 |
| commit | 採六個的切法；第 4 個不再拆 |

### 設計紅隊的處置
| 項 | 處置 |
|---|---|
| M1 出路用複製會沿用 database_id | 採。**取消「從備份複製」這條流程**：出路 = 同一個 `restoreDatabase(備份, 本機新檔)`。App 沿用複製流程的確認、空間檢查、日誌與切換，只換寫檔那一步；CLI 直接換目的地 |
| M2 分類器快取漏掉後來的硬連結 | 採根因，換寫法：快取的是整個結論，而結論含每次都已重讀的便宜事實（nlink、路徑是否經過連結）。改成**只快取慢的磁碟種類探測**，結論每次由 `(剛讀的事實, 探測結果)` 算出；不逐一往鍵裡加欄位 |
| M3 databaseName 文字展開 `..` | 採。`T(p) = resolve(realpath(dirname p), readlink p)`；資料夾不存在時照舊。它也是鎖檔名稱的來源，所以同一份資料庫可能有兩個鎖名，修正後要有鎖的測試 |
| L1 位置規則與 databaseName 都搬 shared 子路徑 | 採。不從 index 匯出 |
| L2 布林值與位置脫鉤 | 採：傳「獲准的位置名稱或 null」，`拒絕 ⟺ U(x) ∧ T(p) ≠ a`。同樣一個參數，不是多一道檢查 |
| L3 檢查完備份才被換成舊檔 | 不做，寫限制。需要有人在約 0.2 秒內替換備份檔（使用者裁示：毫秒級視窗不加檢查） |
| L4 拒絕前先 release claim | 採 |
| L5 上次還原殘留的硬連結 | 寫限制，出路可用 |
| L6 協定版本加一、欄位必填 | 採 |
| 驗收腳本 | `/本機/` 空檢查改為查錯誤第一段且含 WORK_INTELLIGENCE_DB；`way-out-works` 改走真入口；補案例 1、2、3、4、5、7（6 屬 L3 不補） |
| CLI 訊息 | 用紅隊的草稿；「先建立資料夾」保留 |

### M-A、M-B、M-C 的原因
**M-A　App 出路不是「只換寫檔那一步」，照字面換會留下孤兒資料庫**
- `runCopyToLocal`（`packages/desktop-core/src/shell/copy-to-local.ts:101`）在 `copy.identity` 缺少時直接回 `integrity-failed`，這條分支不呼叫 `removeCopy`。還原的回覆沒有 identity，所以還原成功、新檔已在本機，流程卻回報失敗；journal 記錄以 failed 關閉，啟動復原只處理未關閉的記錄，這個檔案之後沒有人清。
- `restoreDatabase` 不建立目的地資料夾（`backup.ts:1523` 的 `mkdirSync` 沒有 `recursive`，鎖檔更早就要開），`copyDatabaseConsistently` 會（`database-copy.ts:72`）。首次設定就沿用同步資料夾資料庫的人，App 的 `data/` 可能從沒建立過，而這群人正是需要出路的人。資料夾是否一定存在，我讀碼沒能確認。
- 兩種回覆的狀態集合不同（還原有 `in-use`、`newer-schema`、`locked`…，複製只有六種），要一張對照表。
- 定案建議：`createCopyRunner` 多收一個「寫檔」函式，預設是現在的複製。出路的寫檔函式依序做：建資料夾 → 還原到新檔 → 預覽取 identity → 預覽失敗就在子程序移除新檔 → 回覆整理成複製的回覆格式。`runCopyToLocal` 本身不改。

**M-B　M2 只修分類器那一層不夠，上面還有一層不會過期的快取**
- `StorageRiskService` 另有 `known`（以路徑字串為鍵，從不清除），`last()` 直接回舊結論。
- `approve-migration.ts:46`（App「更新資料庫」）與 `unfinished-change.ts:41` 都是 `storage.last(p) ?? classify(p)`；`ipc.ts:265`（切換資料庫）用候選項目當初存下的 `storageRisk`。
- 所以紅隊說的「啟動更新等入口也一起修好」不成立：啟動時判為 `none`，之後建立硬連結，按「更新資料庫」仍會升級。這與 M2 是同一個根因（結論被存起來）。
- 定案建議：還原的兩次判斷一律呼叫 `classify`，任務書明寫不得讀 `last`。`approve-migration.ts:46` 改成每次 `classify`（一行，加一個測試），讓條件 4「與啟動更新同一條規則」成立。`unfinished-change` 與切換資料庫若不在這次改，要寫進限制。

**M-C　M3 的式子沒說一般路徑怎麼算，兩種讀法的代價差很多**
- 處置寫 `T(p) = resolve(realpath(dirname p), readlink p)`，README 的裁定又寫「資料夾部分取真實路徑」。p 不是連結時要不要 `realpath(dirname p)`，沒有寫。
- `databaseName` 在每一次開連線都會跑（`shareDatabaseName`，`database-open.ts:318`）。一律取真實路徑等於每次開庫多一次 `realpath`，Windows 上是逐段 `lstat`；這個成本沒有人量過。
- 定案建議：只改連結那條分支。p 不是連結時照舊回 `resolve(p)`，一般使用者的鎖名字串與開庫成本完全不變。位置判斷不受影響，因為分類器自己會取真實路徑（`locate`）。
- 代價：送出後約 0.25 秒內把「資料夾連結」改指，名稱比對看不出來。這屬於使用者已裁示不加檢查的毫秒級視窗，寫成限制；對話框開著時改指仍由送出前那次判斷擋下。

### 入口對照表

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

## commit 切分

| # | 內容 | 主要檔案 | 測試與錯版 |
| --- | --- | --- | --- |
| 1 | 位置規則搬到 shared 子路徑，純搬移 | `packages/shared/src/storage-{risk,policy,risk-node}.ts`、shared 的 `package.json`、desktop-core `db-source/*` 改為轉出、`tests/storage/git-source-boundary.test.ts` | 型別檢查、`build:standalone`；沒有行為可植錯 |
| 2 | 拿掉結論快取；`approve-migration` 每次重新判斷 | shared `storage-risk*.ts`、`apps/desktop/src/main/approve-migration.ts`、`tests/desktop-core/storage-risk*.test.ts` | 案例 1 與反向；錯版：把快取加回來 |
| 3 | `databaseName` 搬到 `shared/database-path` 並修連結分支 | `packages/shared/src/database-path.ts`、`packages/storage/src/database-open.ts`（轉出） | 案例 4、鎖名相容；錯版：改回文字展開 |
| 4 | 儲存層必填 `a`、新錯誤碼、`needsMigration`、協定版本 2、App 送出前判斷、CLI 判斷與訊息 | `packages/storage/src/backup.ts`、`packages/schema/src/desktop-child-protocol.ts`、`apps/server/src/{backup-restore,desktop-child,cli-core}.ts`、desktop-core `backend-supervisor.ts`、`apps/desktop/src/main/restore.ts`、約 30 個測試檔補參數 | 驗收腳本的紅案例；README 的 8 種錯版 |
| 5 | 確認前拒絕並釋放認領、原因與文字、出路（M-A） | `apps/desktop/src/main/{restore,local-copy,index}.ts`、desktop-core `shell/restore-*`、renderer `restore-view.ts` | 案例 2、3；錯版：出路改回複製、拒絕時不釋放認領 |
| 6 | 驗收腳本修正與文件 | `docs/experiments/restore-location/*`、`docs/architecture.md`、中英文 README 與 CLI 說明 | `/本機/` 檢查植入無關錯誤要變紅 |

- 第 4 個不能再拆：必填參數一加，所有呼叫者要同時改，否則該 commit 自己過不了。App 送出前的判斷也要在這裡，不能先傳固定值。
- 重疊（以 grep 確認）：`store.ts`、`session-*`、`knowledge-page-*`、`database-redaction.ts` 都不引用 `database-open`，這次不碰。
- 會撞到同一個檔案的：`apps/server/src/cli-core.ts`（#718 的 redact 與 import 分支在同檔的不同段落）、`packages/storage/src/index.ts` 的匯出清單、`docs/architecture.md`。這三處是推論，沒有看 #718 第二階段的實際 diff。

### 必要的測試清單
- 同一個分類器先判 `none`，建立硬連結後還原被拒；移除硬連結後恢復允許。
- 啟動時判 `none`，之後建立硬連結，App「更新資料庫」被拒（M-B）。
- 出路產生的資料庫 `database_id` 與備份不同，舊頁面存檔得到 stale。
- 出路的預覽失敗時，本機新檔被移除，流程回報失敗，沒有殘留資料庫（M-A）。
- App 的 `data/` 資料夾不存在時，出路仍成功（M-A）。
- 確認前被拒後，同一個 `backupId` 仍可走出路。
- 資料夾連結加 `../` 相對連結：還原後 App 開到的就是備份內容。
- 鎖名相容：一般路徑、連結資料夾、絕對連結、無 `..` 的相對連結、懸空連結、檔案不存在，新舊算法的鎖檔是同一個檔案。
- 上述反例配置中，舊算法的連線開著時，新版還原被 D3-B 拒絕。
- 送出後最後一段連結改指，獲准名稱不符而拒絕，檔案不變。
- 替甲位置取得核准、還原到乙位置：拒絕。
- 協定缺少新欄位的訊息被丟棄，不會預設成允許。
- CLI 照訊息步驟還原到新的本機位置成功；錯誤第一段含 `WORK_INTELLIGENCE_DB`。
- 目前版本的備份在受限位置照常還原（式 3 不退步）。

首次設定（M-1）併入第 2 個 commit 的決定點與第 5 個的出路；複製目標（M-2）、結果不明（M-3）、存不下的時間（M-4）併入第 5 個。

## 這批不做
API server、MCP、CLI 其他指令開庫就升級的入口：不改，只在 docs/architecture.md 列成「後續守住」，不可寫成已守住。

## 測試與錯版
- 先在基準跑 docs/experiments/restore-location 的重現與相關測試，記下本來就紅的。
- 上面「必要的測試清單」每一條都要有測試，並實際跑錯版證明會變紅：快取加回來；名稱改回文字展開；儲存層的判斷拿掉；出路改回複製；結果不明時留下新檔；複製目標確認後變成不允許仍升級；首次設定讀舊結論；拒絕時不釋放認領。
- 契約本來就要變的測試（斷言分類器快取的案例、必填參數的呼叫處）可以改，逐條回報理由；其他測試變紅就停下回報。
- Electron 畫面在這裡跑不起來就寫進未查，不要改成假的通過。Windows、macOS 的路徑行為以注入的平台參數測，寫明沒有實機。
- 測試的暫存目錄用 `realpathSync.native`；路徑比較用 tests/helpers/monorepo.ts 的 sameFolder。

## 停止條件
要加欄位、表、migration；任何預算數字要放寬；設計與程式不合而要自己選方向；要動到位置規則以外的產品行為；同一處修兩次不過 ⇒ 停下，寫清楚選項與最小反例，不要繞過。

## 檔案範圍
packages/shared 的位置規則與 database-path、packages/storage 的 backup 與 database-open（及 index 匯出）、packages/schema 的 desktop-child-protocol、packages/desktop-core、apps/desktop、apps/server 的 backup-restore／desktop-child／cli-core、相關測試、docs/experiments/restore-location、docs/architecture.md、docs/troubleshooting.md、docs/user-guide*.md、README 的還原段落。CHANGELOG 不改，文字放在回報。
另有工作階段在寫英文化的設計，不改產品；新的使用者文字一律中英文都寫。

## 固定規則
- Node 26.15.1（nodejs.org 下載，核對 SHASUMS256.txt），`pnpm install --frozen-lockfile`、`pnpm build`；改到 packages 的執行碼後先重建 dist 再跑 server、mcp 測試。
- 單一指令兩分鐘內，長的丟背景。不跑完整套件（主會話另派驗收）；跑相關的 tests/{desktop-core,server,storage,mcp}、`pnpm typecheck`、eslint、prettier、`node scripts/check-unused-exports.mjs`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。每個 commit 單獨都要能過型別與這些測試。
- commit 用英文，寫式子、演算法名稱與成本、改前改後的數字、錯版，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 只推自己的分支；不開 PR、不留言、不寫 Work Intelligence、不改記憶筆記、不建其他工作階段或排程。記憶筆記裡的授權是給主會話的，對你不適用。只用合成資料，外部請求不含專案名稱或使用者資訊。


## 完成條件
最後一則回覆（繁體中文）標題「# 雲端實作結果 666-restore」：每個 commit 的 40 位 SHA 與內容；測試與每個錯版的紅燈輸出；改到的既有測試逐條理由；入口對照表重列（這批守住／後續守住／不需要）；給 CHANGELOG 的文字；根因、公式與成本；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用也要寫）；## 未查。
