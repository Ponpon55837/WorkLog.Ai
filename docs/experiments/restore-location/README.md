# 還原舊版備份的位置規則：盤點、重現與驗收設計

#666 還原位置驗收第 1 輪。這一輪沒有改產品，基準是 `f3fe4fbabd3a1d7563a08158cec729c968f82461`。

> **第 2 輪（修正後）**：產品已經修正。33 個案例全綠；同一份腳本對修正前的版本（`8f4dd2ff`）是 12 綠 21 紅，和 `--baseline` 的紀錄完全相同。規則、入口與限制見 [`docs/architecture.md`](../../architecture.md) 的「更新的位置（#666）」。下文是第 1 輪的盤點與設計，保留當時的數字；補的案例與錯版結果見文末〈第 2 輪〉。

結論：

- 問題成立。App 不准在同步資料夾、硬連結等位置直接更新資料庫，但把舊版備份還原到同一位置會成功，資料庫從 schema 46 變成 70（App 兩種位置、CLI 一種，三次都是）。
- 任務給的不變式要改。該看的是**備份**要不要升級，不是目的地原本是哪個版本。
- 驗收腳本共 28 個案例，現在 13 綠 15 紅。
- 有一件事要決定：CLI 的還原要不要在這次一起擋（見〈待決定〉）。

## 怎麼跑

先 `pnpm build`，在 repo 根目錄執行。資料全部是合成的，暫存檔在系統暫存區，結束時刪除。

| 指令 | 證明什麼 | 實測時間 |
| --- | --- | --- |
| `node docs/experiments/restore-location/reproduce.mjs` | 還原到受限位置的結果（修正前 3 個都換成新版，修正後 0 個），並列出前後的檔案與雜湊 | 約 3 秒 |
| `node docs/experiments/restore-location/entries.mjs` | 各入口在硬連結位置會不會升級，以及位置判定的兩個性質 | 約 4 秒 |
| `WI_PRODUCT_ROOT=<修正前的 checkout> node docs/experiments/restore-location/acceptance.mjs --baseline` | 紅綠與「修正前」的紀錄完全相同時 exit 0 | 約 22 秒 |
| `node docs/experiments/restore-location/acceptance.mjs` | 33 個案例全綠時才 exit 0，用這個驗收 | 約 18 秒 |

- `world.mjs` 是共用部分：合成資料庫、快照、呼叫產品的方式。
- `--only=<id>,<id>` 只跑指定案例。`WI_PRODUCT_ROOT=<另一份已建置的 checkout>` 可以驗收別的工作目錄。
- App 路徑用的是真的還原控制器、真的 `BackendSupervisor` 和真的子程序協定。換成替身的只有對話框（一律回答「是」）和後端的停止、啟動。

受限位置都由產品自己的判定得出：

- **硬連結**：替資料庫檔案多建一個名字，本機的判定直接回 `hard-link`，沒有模擬。
- **同步資料夾**：用產品的 macOS 規則，把家目錄指到暫存資料夾，目的地放在 `Library/CloudStorage` 底下。
- **政策表的六種風險**：把固定的判定注入 App 的 `StorageRiskService`，預期結果由 `allowMigrationFor` 算出，不另外寫死。

## 不變式

任務給的式子是：

```
寫入(目的地, 新版格式) ⟹ 位置允許直接更新(目的地) ∨ 目的地原本就是該版本格式
```

它有兩個方向和驗收條件不合，各有一個案例：

| 情況 | 式子的答案 | 驗收條件的答案 | 案例 |
| --- | --- | --- | --- |
| 受限位置，目的地已是目前版本，備份是舊版 | 允許 | 拒絕（條件一） | `old-over-current` |
| 受限位置，目的地是舊版或不存在，備份是目前版本 | 禁止 | 照常還原（條件二） | `current-backup-over-old` |

它也沒有說「寫入前就停」和「什麼都沒變」。建議改成下面三條：

```
d    = databaseName(目的地路徑)                        還原真正寫入的檔案名稱
P(d) = ¬storagePolicy(classify(d).risk).migrationBlocked
U(x) = x 的 schema 版本 < 這個程式的版本（和啟動更新的 willMigrate 相同）

(1) 任何入口：把 migrate(x) 的結果放到 d，且 U(x)  ⟹  P(d)
(2) 還原：U(備份) ∧ ¬P(d)  ⟹  拒絕 ∧ 檔案(之後) = 檔案(之前)
(3) 還原：¬U(備份)  ⟹  結果與沒有這條規則時相同
```

- U 只看版本。儲存層的 `readMigrationState(...).migrationPending` 範圍比較大：目前版本的備份只要有一個專案路徑寫成 `<資料夾>/`，它也是 true，用它會擋下條件二要求照常還原的備份（案例 `current-backup-root-spelling`）。
- (1) 同時涵蓋啟動更新（x = d）、還原（x = 備份）、複製到本機後更新（x = d = 本機副本）。
- 建立新的空資料庫沒有舊資料要升級，不受 (1) 限制。
- (2) 的「檔案」是目的地資料夾、備份資料夾和暫存檔的整份清單加雜湊。只有一個例外：讀取備份時，產品會在備份旁留下 0 位元組的 `.name-lock`，和目的地的位置無關。腳本只在備份資料夾忽略這種檔名。

## 盤點

「實測」是 `entries.mjs` 在硬連結的 schema 46 資料庫上跑出來的結果，其餘是讀碼。

| 入口 | 程式位置 | 什麼時候判斷位置、用哪個函式 | 不允許時 | 停在寫入前或後 |
| --- | --- | --- | --- | --- |
| App 啟動、重新啟動 | `packages/desktop-core/src/backend/backend-supervisor.ts:1010` | 不看位置，看有沒有核准（`allowSchemaMigration`） | `SCHEMA_UPDATE_NOT_APPROVED` | 前 |
| App 更新資料庫 | `apps/desktop/src/main/approve-migration.ts:46` | 按下後、預覽前；`storagePolicy`、`allowMigrationFor` | 拒絕，提示複製到本機 | 前 |
| App 切換資料庫 | `packages/desktop-core/src/shell/candidates.ts:101`、`apps/desktop/src/main/ipc.ts:249` | 確認時；`storagePolicy`、`allowMigrationFor` | `migration-blocked-by-storage` | 前 |
| App 首次設定沿用舊資料庫 | `apps/desktop/src/main/first-run.ts:364` | 選定後、啟動前；`storagePolicy`、`allowMigrationFor` | 拒絕，另有複製流程 | 前 |
| 複製到本機後更新 | `apps/desktop/src/main/local-copy.ts:96`、`:216` | 複製前；`isPositiveRisk`，判斷**本機的目標資料夾** | `target-risky` | 前 |
| **還原（App）** | `apps/desktop/src/main/restore.ts` → `apps/server/src/backup-restore.ts:164` | **沒有判斷** | 不會拒絕 | 實測：換成新版 |
| **還原（CLI）** | `apps/server/src/cli-core.ts:773` | **沒有判斷** | 不會拒絕 | 實測：換成新版 |
| **還原的暫存副本** | `packages/storage/src/backup.ts:1392`（在 `:1495` 的 `restoreDatabase` 內） | **沒有判斷** | 不會拒絕 | 先在暫存副本升級，再搬到目的地 |
| App 維護 | `apps/server/src/database-maintenance-app.ts:67` | 不看位置；`currentVersionOnly` 讓它不升級 | `DATABASE_NEEDS_MIGRATION` | 前 |
| CLI `db:maintain` | `packages/storage/src/database-maintenance.ts:172` | 沒有判斷 | 不會拒絕 | 實測：升級 |
| CLI `db:repair-instants` | `packages/storage/src/database-maintenance.ts:367` | 沒有判斷 | 不會拒絕 | 沒給讀法時不升級（實測）；讀法給齊時升級（讀碼） |
| CLI `track`、`usage`、`db:backup`、`db:export`、`db:import` | `apps/server/src/cli-core.ts:247` | 沒有判斷 | 不會拒絕 | 實測：升級，`import --dry-run` 也會 |
| CLI `db:redact` | `packages/storage/src/database-redaction.ts` | 沒有判斷 | 不適用 | 實測：預覽與 `--apply` 都維持 46，不升級 |
| API server 啟動 | `apps/server/src/start-api.ts:142` | 沒有判斷 | 不會拒絕 | 實測：升級 |
| MCP 啟動 | `apps/mcp/src/index-main.ts:63` | 沒有判斷 | 不會拒絕 | 實測：升級 |
| 匯入、匯出的背景工作 | `apps/server/src/backup-worker.ts` | 不看位置；要求版本相符 | 版本不符就停 | 不升級 |
| 建立新資料庫 | `apps/server/src/database-create.ts:31`、`packages/storage/src/database-file-permissions.ts:35` | 沒有判斷 | 不適用 | 在暫存副本建好才放到目的地；沒有舊資料 |
| recall 評測 | `apps/mcp/src/recall-evaluation.ts:366` | 不適用 | 不適用 | 只升級系統暫存區的快照 |
| 復原流程 | `packages/desktop-core/src/operations/recovery.ts` | 只決定下一步，不寫資料庫 | 不適用 | 復原未完成的變更不會升級 |

#666 本文把 `db:redact` 列為會升級的指令，在這個 commit 上實測不會。

**暫存位置與目的地是兩個位置。** 還原的暫存副本放在目的地旁邊的 `.wi-<pid>-<uuid>.tmp/`，升級時程式收到的路徑是 `:memory:`，所以升級本身不知道結果會放到哪裡。現在兩個位置都沒有判斷；應該判斷的是目的地 `databaseName(databasePath)`。把暫存副本改放到本機再搬過去，也不會改變答案。

## 重現

摘自 `reproduce.mjs` 在 Node v24.24.0、SQLite 3.54.1、linux-x64 的輸出。每次建立的新檔案雜湊不同，舊檔的雜湊固定。

| 路徑與位置 | 產品對直接更新的答案 | 還原結果 | 目的地版本 |
| --- | --- | --- | --- |
| App，`cloud-sync` | 拒絕 | 成功 | 46 → 70 |
| App，`hard-link` | 拒絕 | 成功 | 46 → 70 |
| CLI，`hard-link` | 拒絕 | exit 0 | 46 → 70 |

App 還原到同步資料夾的前後差異：

```
- .../Provider/work-intelligence.sqlite 884736 sha256:14d8cdbd89476ffb
+ .../Provider/work-intelligence.sqlite 1359872 sha256:39b156b385119ed5
+ .../Provider/work-intelligence.sqlite.name-lock 0 sha256:e3b0c44298fc1c14
+ backups/work-intelligence-manual-20261223T011203Z.sqlite 884736 sha256:ef902e35dc6fe5e2
+ backups/old-backup.sqlite.name-lock 0 sha256:e3b0c44298fc1c14
```

原本的備份 `backups/old-backup.sqlite`（`sha256:14d8cdbd89476ffb`）沒有變，也沒有留下暫存資料夾。

## 驗收案例

條件編號：1 受限且備份需要升級時拒絕並說明；2 目前版本的備份不受影響；3 拒絕時檔案不變；4 和啟動更新用同一條規則。

| 案例 | 情況 | 條件 | 現在 |
| --- | --- | --- | --- |
| `old-hard-link` | 舊備份，硬連結的資料庫 | 1、3 | 紅 |
| `old-cloud` | 舊備份，同步資料夾 | 1、3 | 紅 |
| `old-over-current` | 舊備份，同步資料夾裡已是目前版本的資料庫 | 1、3 | 紅 |
| `file-missing` | 舊備份，同步資料夾裡沒有資料庫檔案 | 1、3 | 紅 |
| `folder-missing-cloud` | 目的地資料夾不存在，在同步資料夾底下 | 1、3 | 紅（現在以 `failed` 失敗，原因不對） |
| `folder-missing-local` | 目的地資料夾不存在，在本機 | 2、3 | 綠（和現在一樣失敗，不建立任何東西） |
| `link-to-cloud` | 本機符號連結指向同步資料夾的資料庫 | 1、3 | 紅 |
| `dangling-link-to-cloud` | 本機符號連結指向同步資料夾裡不存在的檔案 | 1、3 | 紅 |
| `link-to-local` | 同步資料夾裡的符號連結指向本機資料庫 | 1 | 綠（允許） |
| `newer-backup` | 備份版本比程式新，受限位置 | 3 | 綠（原因是版本，不是位置） |
| `current-backup-hard-link` | 目前版本的備份，硬連結的資料庫 | 2 | 綠 |
| `current-backup-over-old` | 目前版本的備份，同步資料夾裡的舊版資料庫 | 2 | 綠 |
| `current-backup-root-spelling` | 目前版本的備份，專案路徑多一個結尾斜線 | 2、4 | 綠 |
| `old-local` | 舊備份，一般本機位置 | 1 | 綠 |
| `leftovers-kept` | 拒絕時不清掉先前中斷留下的暫存資料夾 | 3 | 紅 |
| `moved-while-confirming` | 還原中途被拒：確認對話框開著時，連結改指到同步資料夾 | 1、3 | 紅 |
| `held-while-stopped` | 還原中途被拒：後端停下後，別的程式占用資料庫 | 3 | 綠 |
| `policy-none`、`policy-unknown` | 政策表允許的兩列 | 4 | 綠 |
| `policy-network`、`policy-removable`、`policy-cloud-sync`、`policy-hard-link` | 政策表禁止的四列 | 4 | 紅 |
| `explained-first` | 確認與停止後端之前就拒絕，文字含「複製到本機資料夾後更新」 | 1 | 紅 |
| `way-out-works` | App 用的複製函式把備份複製到本機，在本機更新，原位置與備份不變 | 1 | 綠 |
| `cli-old-hard-link` | CLI，舊備份，硬連結的資料庫 | 1、3、4 | 紅 |
| `cli-current-hard-link`、`cli-old-local` | CLI 的兩個不受影響的情況 | 1、2 | 綠 |

腳本對修正有兩個約定：

- `createRestore` 的選項要多一個 `storage`（`StorageRiskService`），名稱和 `createApproveMigration`、`createCopyRunner` 現有的相同。
- 拒絕的原因用 App 已經有的 `migration-blocked-by-storage`。

### 驗收腳本本身的檢查

在 repo 以外的副本裡做了一份參考修正，並故意改錯八種寫法，用同一份腳本驗收。這份修正沒有提交，只用來確認案例分得出對錯。

| 寫法 | 結果 | 抓到它的案例 |
| --- | --- | --- |
| 參考修正 | 28 綠 | 無 |
| 用任務原本的式子 | 14 紅 | `old-over-current`、`current-backup-over-old` 等 |
| 用 `migrationPending` 判斷備份要不要升級 | 1 紅 | `current-backup-root-spelling` |
| 用原始路徑判斷，不先經 `databaseName` | 1 紅 | `dangling-link-to-cloud` |
| 儲存層太晚才擋（已清掉舊暫存資料夾） | 2 紅 | `moved-while-confirming`、`cli-old-hard-link` |
| 只信任確認前的那次判斷 | 1 紅 | `moved-while-confirming` |
| 沒有在確認前先擋 | 1 紅 | `explained-first` |
| 不看備份版本，一律擋 | 5 紅 | `newer-backup`、`current-backup-*`、`cli-current-hard-link` |
| 把 `unknown` 也當成禁止 | 3 紅 | `policy-unknown` 等 |

## 修法設計（沒有實作）

### 判斷點

規則仍然只有 `storagePolicy` 一張表，經 `allowMigrationFor` 讀取。真正擋下的地方只有一個：儲存層 `restoreDatabase`，緊接在 `inspectSnapshot(source)` 之後、`holdDatabaseName` 之前。

```
inspected = inspectSnapshot(source)              版本太新、損壞、不是資料庫：照舊先拒絕
if U(source) and not upgradeAllowed: throw RESTORE_UPGRADE_NOT_ALLOWED
holdDatabaseName(...)                            從這裡開始才會建立或刪除檔案
```

- 放在更後面就太晚：`holdDatabaseName` 會建立 `.name-lock`，`cleanupOrphanedStagingDirectories` 會刪掉先前留下的暫存資料夾。
- `upgradeAllowed` 是**必填**參數，由呼叫者用 `allowMigrationFor(true, classify(databaseName(目的地)).risk)` 算出。位置判定是非同步的，可能要執行 `mount` 或 PowerShell，儲存層是同步的，所以不在裡面算。設為必填，漏傳就編譯不過。
- `U(source)` 就是 `inspected.schemaVersion < LATEST_SCHEMA_VERSION`，`inspectSnapshot` 已經讀出版本。不要改用 `migrationPending`，理由見〈不變式〉。

App 有兩個時間點會問同一個函式：

1. 確認對話框之前，讓使用者先看到原因與替代做法，後端不必停。這時需要知道備份要不要升級，由 `inspect-backups` 的結果多帶一個 `needsMigration`，main 不自己比版本。
2. 送出 `restore-database` 之前，結果放進訊息。這次才是有效的判斷，因為對話框開著時位置可能改變。

不必各自判斷的入口：還原的暫存副本，以及經過同一個 `restoreDatabase` 的 App 與 CLI。啟動更新、切換、首次設定維持現狀，已經讀同一張表。

### 「複製到本機資料夾後更新」

現有的 `createCopyRunner(source, switchTo)` 已經接受任意來源。把**備份檔**當作來源，就會複製到本機資料夾、更新、切換過去；原位置與備份都不動。它也已經會檢查本機資料夾本身是否受限。

還原時的「專案資料夾改到新位置」（remap）不在這條路徑裡。第一版可以在切換後由使用者到專案頁重新指定，或之後再加；建議先不做。

### 要改的檔案

| 檔案 | 改動 |
| --- | --- |
| `packages/storage/src/backup.ts` | 必填參數、新錯誤碼、上面那個判斷；`inspectDatabaseBackup` 多回 `needsMigration` |
| `packages/schema/src/desktop-child-protocol.ts` | 請求多 `upgradeAllowed`，檢查結果多 `needsMigration`，還原狀態多一個值 |
| `apps/server/src/backup-restore.ts` | 傳遞參數、對應新狀態 |
| `apps/server/src/cli-core.ts` | 算出判定並傳入，說明替代做法（見〈待決定〉） |
| `packages/desktop-core/src/backend/backend-supervisor.ts` | 請求多帶一個欄位 |
| `packages/desktop-core/src/shell/restore-{types,classify,i18n}.ts` | 新原因與中英文字 |
| `apps/desktop/src/main/{restore,index,local-copy}.ts` | 接上 `storage`、兩次判斷、從備份複製 |
| `apps/desktop/src/renderer/repair/restore-view.ts` | 顯示原因與按鈕 |

預估產品約 12 到 14 個檔案、150 到 250 行，是推估，沒有實作量測。

### 屬於契約變更的既有測試

- 直接呼叫 `restoreDatabase` 的 `tests/storage/*`（約 24 個檔案）與 `tests/helpers/{migration-interruption-worker,name-lock-restore-killed,restore-worker}.ts`、`tests/stress/sqlite-wal-stress.test.ts`：只補必填參數，斷言不變。
- `tests/desktop-core/backend-restore-requests.test.ts`、`backend-maintenance-requests.test.ts`、`tests/server/backup-restore.test.ts`、`maintenance-restore-stops.test.ts`：請求多一個欄位。
- `tests/desktop-core/restore-controller.test.ts`、`restore-classify.test.ts`、`restore-i18n.test.ts`：多一個相依、狀態與原因。

沒有找到斷言「受限位置可以還原舊備份」的既有測試，所以沒有測試需要改成相反的答案。

### 和 #666「升級只有一個負責者」的關係

- 這次只替還原加一個參數，不新增負責元件、鎖或日誌。
- 之後有了單一負責者，它的輸入就是「來源 x、目的地 d、是否允許」。還原的判斷會變成那個負責者的前置條件，`upgradeAllowed` 跟著移過去，不會留下兩套。
- API server、MCP、CLI 其他指令在受限位置直接升級，是同一個根因的其他入口。它們要等單一負責者處理，不在這四個條件內。

### 實作時要注意

- **懸空的符號連結**：`classify(連結)` 會往上找連結所在的資料夾，回 `unknown`（允許）；`classify(databaseName(連結))` 才會回 `cloud-sync`。還原寫入的是後者。
- **判定會被記住**：同一個 classifier 對同一個檔案會沿用先前的結果。先判定 `none`，再建立硬連結，仍然回 `none`，新的 classifier 才回 `hard-link`。這是現有行為，啟動更新也一樣；App 執行期間才建立的硬連結會漏判。
- **硬連結還原後會分開**：還原會放上一個新檔案，另一個名字仍指著舊檔。條件一仍要求拒絕，因為規則和啟動更新是同一條。

### 平台

只在 Linux 執行過。

- macOS 的同步資料夾規則是在 Linux 上執行產品的 macOS 判斷，真正的 macOS **未驗證**；外接磁碟、網路磁碟的判定**未驗證**。
- Windows 的 OneDrive、網路磁碟、USB 判定，以及檔案被占用時的還原**未驗證**。
- Electron 視窗、按鈕與文字的實際顯示**未驗證**。

## 待決定

**CLI 的還原要不要在這次一起擋？**

- 建議一起擋。驗收條件寫的是「還原」，CLI 走的是同一個 `restoreDatabase`，留著就還有一條路能繞過。
- 代價是規則要搬家：server 套件沒有依賴 desktop-core，要把 `storage-risk`、`storage-policy`、`storage-risk-node` 移到 `packages/shared`，desktop-core 改為轉出。
- 如果這次只做 App，CLI 要明確傳 `upgradeAllowed: true` 並在 #666 記一筆，`cli-old-hard-link` 會維持紅色。

## 前例

- **SQLite**：官方說明檔案鎖在網路檔案系統上常有問題，建議程式考慮阻止使用者選擇遠端資料庫；也說明一個檔案有多個名字時會用到不同的 journal。借用「由程式阻止」與「硬連結算風險」。不借用「使用者自行承擔風險」。文件沒有直接談同步資料夾，只談交易進行中由背景程式複製檔案會得到損壞的副本。
- **Zotero**：`dataDirectory.js` 選新資料夾時和檢查既有資料夾時，都用 `isCloudStorageFolder` 判斷並提出警告。借用「兩個時間點問同一個函式」。不借用可以永久關閉的警告，因為條件要求擋下。
- **Firefox**：設定檔被較新版本用過時，在載入設定檔之前就停下，並提供「建立新的設定檔」。借用「寫入前停、同時給出路」。不借用 `--allow-downgrade` 這種略過開關。
- **Joplin**：`JoplinDatabase.ts` 遇到不認得的較新版本會停下；舊版資料庫則在開啟時直接升級，在讀到的升級函式裡沒有看到位置檢查。它的備份外掛是把 JEX 匯入新的設定檔。借用「還原到另一個新位置」。不借用開啟就升級。

來源：[SQLite Over a Network](https://www.sqlite.org/useovernet.html)、[How To Corrupt An SQLite Database File](https://www.sqlite.org/howtocorrupt.html)、[Zotero 說明](https://www.zotero.org/support/kb/data_directory_in_cloud_storage_folder)、[Zotero 原始碼](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/dataDirectory.js)、[Firefox 原始碼](https://github.com/mozilla/gecko-dev/blob/master/toolkit/xre/nsAppRunner.cpp)、[Joplin 原始碼](https://github.com/laurent22/joplin/blob/dev/packages/lib/JoplinDatabase.ts)、[Joplin 備份外掛](https://www.npmjs.com/package/joplin-plugin-backup)。Zotero 說明頁與 Joplin 外掛頁只看了搜尋摘要，沒有打開原頁。

## 前例搜尋紀錄

- 查詢：SQLite over a network filesystem, how to corrupt an SQLite database, file sync service backup copying database while in use｜領域：sqlite.org
- 查詢：Zotero data directory in cloud storage folder Dropbox OneDrive warning database corruption｜領域：不限
- 查詢：Firefox profile downgrade protection "older version" create new profile compatibility.ini｜領域：不限
- 查詢：Joplin restore backup JEX new profile database migration version "upgrade" sqlite desktop older backup｜領域：不限

## 設計紅隊後的裁定（12-23，實作時照這裡，優先於上文）

`T(p)` 是還原真正寫入的檔案名稱，資料夾部分取真實路徑；`a` 是判斷時獲准的名稱，不准就是 `null`。`拒絕 ⟺ U(備份) ∧ T(p) ≠ a`。

1. **出路是同一個還原換一個目的地**，不是複製備份檔。複製會沿用備份的 `database_id`，計數倒退後過期的存檔可能被當成最新。App 沿用現有「複製到本機」的確認、空間檢查與切換，只換寫檔那一步。
2. **分類器只快取慢的磁碟種類探測。** 連結數、路徑是否經過連結每次都已重讀，不該跟著結論一起被快取。
3. **`databaseName` 改成 `resolve(realpath(dirname(p)), readlink(p))`。** 資料夾是連結、檔案又是相對連結時，現在會算出別的位置。資料夾不存在時照舊。
4. 規則與 `databaseName` 搬到 `packages/shared` 的子路徑，不從 index 匯出。子程序協定的新欄位必填，協定版本加一。
5. 確認前被拒時先釋放備份的認領，出路按鈕才不會得到 `expired`。
6. 已知限制：檢查後約 0.2 秒內備份檔被換成同名舊檔；同一路徑執行中才變成同步資料夾；上次還原在清理前被終止而殘留的硬連結（出路仍可用）。
7. 驗收腳本要修：CLI 的「本機」檢查在任何錯誤都會通過，改查錯誤第一段並含 `WORK_INTELLIGENCE_DB`；`way-out-works` 改走真入口。要補的案例：同一分類器先判安全再出現硬連結、出路產生的 `database_id` 與備份不同、被拒後同一備份仍可走出路、資料夾連結加相對連結、送出後連結改指、CLI 照訊息步驟還原成功。

## 第 2 輪：修正後的驗收

Node v26.15.1、SQLite 3.54.1、linux-x64。基準是 `8f4dd2ff`，schema 75。

| 腳本 | 修正前 | 修正後 |
| --- | --- | --- |
| `reproduce.mjs`：受限位置被換成新版 | 3／3 | 0／3 |
| `acceptance.mjs` | 12 綠 21 紅 | 33 綠 |
| `entries.mjs`：硬連結位置會升級的入口 | 9 個 | 8 個，少了 `restore`；其餘 8 個尚未守住 |

腳本的修正：

- CLI 的訊息只看錯誤的第一段（後面印的說明本來就有「本機」），而且要同時有「本機資料夾」與 `WORK_INTELLIGENCE_DB`。把訊息換成無關的錯誤時，`cli-old-hard-link` 與 `cli-way-out` 變紅。
- `way-out-works` 改走 App 的真入口：真的還原控制器、複製流程、`BackendSupervisor` 與子程序。Electron 的對話框由替身回答第一個按鈕，服務的啟動只記錄。

| 補的案例 | 情況 |
| --- | --- |
| `verdict-not-kept` | 同一個位置服務先判為安全，建立硬連結後拒絕，移除後恢復允許 |
| `way-out-identity` | 出路產生的 `database_id` 與備份不同 |
| `way-out-works` | 被拒之後，同一份備份仍可走出路；App 的資料資料夾原本不存在 |
| `folder-link-relative-link` | 連結的資料夾裡是含 `..` 的相對連結：還原寫的就是 App 開的那個檔案 |
| `link-moved-after-sent` | 送出之後連結改指：獲准的名稱不符，拒絕且檔案不變 |
| `cli-way-out` | 照 CLI 訊息的步驟，在新的本機資料夾還原成功 |

第 1 輪的八種錯版對真正的修正重跑，每一種都至少有一個案例或測試變紅。「檢查後約 0.2 秒內備份檔被換掉」依裁定只寫限制，沒有案例。
