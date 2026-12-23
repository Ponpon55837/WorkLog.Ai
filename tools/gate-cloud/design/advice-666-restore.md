# 顧問意見：#666 還原位置，設計紅隊處置（第 1 輪）

**結論：方向與式子可以照處置實作，H 0、M 3；三項 M 都是處置寫得不夠細、實作者會自己猜的地方，寫任務書前要先定案。**

唯讀，HEAD `831d6fb2`（S/w-ci）。沒有跑建置與測試，下列都是讀碼；需要實測的地方另外標出。

## M 級發現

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

## 六題答案

**1. M1 的出路有沒有補上根因**
- 有。還原會換新的 `database_id`（`stamp`），舊頁面以 `(database_id, revision)` 為鍵，不會被當成最新。目的地沒有舊檔，所以 revision 只比來源大 1，靠的是 id 不同，不是計數。
- App 流程每一步，以及換成還原後的情況：

| 步驟 | 現在 | 換成還原後 |
| --- | --- | --- |
| 目標資料夾判斷 | `isPositiveRisk(classify(目標))` | 改用與還原同一個核准函式，得到 `a`；`a` 為 null 就是 `target-risky`。少一個述詞 |
| 確認 | 文字是「複製資料庫」 | 文字要改成還原備份到本機 |
| 空間檢查 | 來源＋WAL＋max(64 MB, 10%) | 低估：46→70 實測檔案變 1.54 倍，另有暫存副本與升級日誌。失敗會落在 `no-space`，不傷資料，列 L |
| 選目標 | `uniqueCopyTarget` | 可用。失敗後會留 0 位元組的 `.name-lock`，不影響下次選名 |
| 日誌 | `change-db` 加 `copyPath` | 可用。中途被殺會多留 `.wi-<pid>-….tmp/`，下次還原或建庫才清 |
| 寫檔 | 複製並回 identity | 見 M-A |
| 切換 | `allowSchemaMigration: true` 啟動 | 檔案已是新版，啟動不再升級，這個值沒有作用 |
| 失敗回復 | `removeCopy`，再啟動原資料庫 | 可用，前提是 M-A 補上 identity |
| 舊資料庫 | 留在原位置不動 | 相同。沒有安全備份，因為沒有東西被換下 |
| 下次啟動 | 設定指向本機新檔 | 相同 |

- 沿用複製流程而帶來的既有行為（L）：沒有另外設定備份資料夾時，備份位置跟著資料庫換到本機，App 的備份清單看不到原位置的備份；還在執行的 Agent 仍指向舊路徑。
- 沒有堵住的同類路徑（L）：修復頁可以把備份檔當成候選資料庫瀏覽，再按「複製到本機磁碟並改用」，那條路仍沿用 `database_id`。它是既有行為，建議記到 #666。

**2. M2 的快取**
- 探測結果何時過期：macOS 的 `diskutil` 結果在同一掛載點換了另一顆磁碟時過期；Windows 的 PowerShell 結果在同一磁碟代號換了裝置時過期；`mount` 輸出在任何掛載變動時過期。同步資料夾的根目錄不是探測得來的（家目錄規則與環境變數），不受快取影響；OneDrive 根目錄來自行程啟動時的環境變數，拿掉快取也看不到變動。
- 若要留快取，鍵是探測的輸入加裝置：`(掛載點或磁碟代號, st_dev)`。`st_dev` 每次都重讀，換磁碟就換鍵。
- 建議整個拿掉。理由：
  - 呼叫次數是使用者動作的頻率：啟動一次、每個候選一次、每次還原兩次，其餘各一次。
  - 慢的探測只發生在非系統磁碟（Windows）與非開機磁碟（macOS），正是答案最容易變的位置。快取只在最不該用的地方省時間。
  - Linux 只讀 `/proc/mounts`，紅隊實測 0.36 ms，沒有東西可省。
- 唯一要顧的是首次設定同時判斷多個候選。如果實測太慢，只保留「進行中合併」：同一個鍵的探測還沒回來時共用同一個 Promise，回來就移除。壽命等於一次探測，沒有過期問題。
- `tests/desktop-core/storage-risk.test.ts` 有斷言快取的案例（`keeps the cache per real path`、`the verdict cache`），屬於契約變更，要跟著改。

**3. M3 改鎖名，新舊版本同時跑**
- 結論：會有兩個鎖名，但只發生在舊算法本來就算錯的配置。其他配置下新舊算出的鎖檔是同一個檔案，互相看得到。照 M-C 的定案，一般路徑連字串都不變。
- 最小反例：`/data` 是連結，指向 `/cloud/Provider/app`；`/data/db.sqlite` 是連結，內容 `../db.sqlite`。舊版鎖檔是 `/db.sqlite.name-lock`（文字展開），新版是 `/cloud/Provider/db.sqlite.name-lock`。升級後還沒重啟的舊版 MCP 在前者持有 S，新版還原在後者取得 X，名稱鎖互相看不到。
- 後果有界：還原在 X 之內還有一次對外探測（`heldOutsideTheLock`，D3-B），本來就是為「不認得名稱鎖的舊版」而設；舊連線開著時還原會被拒。剩下的是探測之後才開檔的視窗，`docs/architecture.md` 已列為既有殘餘。
- 不修更糟：舊算法在這個配置下會把備份還原到別的檔案。列 L，寫進限制。

**4. 會讓遷移發生的呼叫點**

搜尋：`grep -rnE 'restoreDatabase\b|initializeWorkIntelligenceDatabase|initializeStaging|new WorkIntelligenceStore' apps packages scripts`（排除 dist 與測試）。

| 呼叫點 | 會升級既有資料 | 受這條規則管 |
| --- | --- | --- |
| `apps/server/src/backup-restore.ts:164`（App 還原） | 會，升級暫存副本 | 是 |
| `apps/server/src/cli-core.ts:773`（CLI 還原） | 會 | 是 |
| `cli-core.ts` 還原後的 `syncSearchIndex` | 不會，檔案已是新版；被拒時走不到 | 不需要 |
| `packages/storage/src/store.ts:725`（每次開 store） | 會 | 否 |
| 　經由 `start-api.ts:142`、`mcp/index-main.ts:63`、`cli-core.ts:247`（track、usage、backup、export、import 含 `--dry-run`） | 會 | 否，歸 #666 單一負責者 |
| 　經由 `backup-worker.ts:57`、`:69` | 不會，要求版本相符 | 不需要 |
| `database-maintenance.ts:172`、`:367`（CLI maintain、repair-instants） | 會 | 否，歸 #666 |
| `database-file-permissions.ts:56`（建立新資料庫） | 沒有舊資料 | 不需要 |
| `recall-evaluation.ts:366` | 只升級系統暫存區的快照 | 不需要 |
| App 更新資料庫、切換、首次設定 | 會，由 `allowMigrationFor` 管 | 同一張表，但讀的是舊結論（M-B） |

- 還原本身沒有繞過的入口：產品只有兩處呼叫 `restoreDatabase`，參數必填，漏傳編譯不過。
- 繞得過的都在還原之外：把舊檔放到受限位置後，任何 CLI 指令、API server 或 MCP 一開就升級。這是裁定第 4 點明講不在這次的範圍。
- 呼叫者可以傳錯 `a`（例如無條件傳 `T(p)`）。建議 `a` 用只有核准函式能產生的型別，做法與 `DatabaseName` 相同，測試用 helper 產生。成本只在編譯期。列 L。

**5. 更簡單的做法**
- 拿掉分類器的快取（第 2 題），連鍵的設計都不需要。
- 出路的 `targetFolderRisky` 併進核准函式，少一個述詞（`isPositiveRisk` 與 `migrationBlocked` 本來就是同一欄）。
- `T` 只改連結分支，不新增第二個「含真實資料夾的名稱」函式（M-C）。
- `a` 用名稱不用布林值，值得保留。它擋的主要不是毫秒級視窗，而是呼叫者替甲位置取得核准、卻還原到乙位置；出路正好會同時出現兩個位置。參數數量相同。
- 不建議刪的：儲存層的判斷（CLI 與 App 兩個入口靠它不會漏）；確認前的那次判斷（少了就要等後端停下才知道被拒）。

**6. commit 切分**：見下節。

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

## 必要的測試清單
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

## 參考資料對照
| 論點 | 來源 |
| --- | --- |
| 三條式子與判斷點 | 必讀 4 第 1、2 點；必讀 7 README〈不變式〉〈判斷點〉 |
| M1、出路改用還原 | 必讀 3〈M1〉；必讀 2 表格第 1 列；`docs/architecture.md` 規則 V1 與其限制 |
| M-A | 必讀 7：`copy-to-local.ts:96–113`、`local-copy.ts:87–165`、`database-copy.ts:62–94`、`backup.ts:1495–1540` |
| M2、M-B | 必讀 3〈M2〉；必讀 7：`storage-risk.ts:356–369`、`apps/desktop/src/main/storage-risk.ts`、`approve-migration.ts:46` |
| M3、M-C、第 3 題 | 必讀 3〈M3〉；必讀 7：`database-open.ts:104–127`、`:316–322`；`docs/architecture.md`「名稱只正規化一處」「D3-B」 |
| 第 4 題的表 | 必讀 5〈盤點重點〉；必讀 7 README〈盤點〉；本輪 grep |
| 毫秒級視窗不加檢查 | 必讀 2 的 L3；任務書〈原則與證據〉 |
| 不疊床架屋、能用式子就用式子 | 必讀 1 |
| 位置政策的由來 | 必讀 6（1.6.50、1.6.51 的紀錄） |

## 主張分級
- **讀碼**：M-A、M-B、M-C 的現況、第 1 題的步驟表、第 4 題的表、鎖檔路徑的推導、shared 已有的子路徑。
- **引用他人實測，本輪未重跑**：46→70 檔案變 1.54 倍、Linux 探測 0.36 ms、送出到回覆約 250 ms、M1–M3 的重現。
- **推論**：拿掉快取後 macOS 與 Windows 的實際耗時；一律 `realpath` 的開庫成本；App 的 `data/` 是否一定存在；與 #718 的檔案衝突；WAL 模式下舊連線閒置時 D3-B 一定探得到。

## 反例嘗試
- **成立**：M-A（還原成功卻回報失敗並留檔）；M-B（硬連結後仍可更新資料庫）；第 3 題的兩個鎖名。
- **不成立**：
  - 出路之後舊頁面仍被接受：id 已換，不成立。
  - 被拒後 CLI 的 `syncSearchIndex` 仍升級：例外先丟出，走不到。
  - 無 `..` 的相對連結造成兩個鎖名：字串不同，但作業系統解到同一個鎖檔。
  - 出路在啟動時再升級一次：副本已是新版。
- **沒有試**：Windows 的短檔名與大小寫、macOS 的 `realpath` 正規化、Electron 畫面。

## 四問
1. 根因：是。三項 M 都是「答案沒有跟著對象走」的延伸，沒有另加規則。
2. 同類：找過結論被存起來的地方（`last`、候選的 `storageRisk`）與所有遷移呼叫點，指令在第 4 題。
3. 公式：沿用 `拒絕 ⟺ U(x) ∧ T(p) ≠ a`；快取改為不存，或鍵為 `(探測輸入, st_dev)`。
4. 測試：本輪唯讀，沒有動任何測試。
