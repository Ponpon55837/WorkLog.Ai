# 任務：備份輪替只刪能證明是自己的檔（#700）

輪次：exit-p1-backup 第 1 輪｜產品改動：有

不變式範圍：單點（備份輪替的刪除條件、保留份數的傳遞、今天是否該自動備份）

共用狀態：無（鎖的位置、圈定後才取名與刪除的順序都不變；只收緊刪除條件，保留的集合只會變大）
欄位讀者：新增的讀取只取 schema_migrations 最舊一列的三個欄位；核對指令 `git grep -nE "SELECT \*" -- packages/storage/src`，不新增。

本任務是第一階段結案稽核後的補件，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-p1-backup。

不做前例研究：理由是這張 issue 已有前例研究與設計（見「依據」），本任務只照裁定實作。

## 根因
輪替用檔名判斷「這份備份是不是我的」。同檔名的另一個資料庫共用備份資料夾時，會互相刪掉對方的備份，也會讓對方當天不做自動備份。另外還原與 App 整理只傳資料夾、不傳保留份數，用預設的 3 份去刪使用者設定要保留的檔，連正在還原的來源都可能刪掉。

## 式子
```
同組(b, P, c)   ⟺ prefix(b) = prefix(P) ∧ bucket(b) = c                       既有的檔名解析
自己的(b, P)    ⟺ lineage(P) ≠ ⊥ ∧ 檔頭(b) 是 "SQLite format 3\0" 且第 18、19 位元組 = 1、1
                 ∧ lineage(b) = lineage(P) ∧ 讀完後 b 的檔名仍指向開著的那個檔（namesHeldFile）
Own(P, c)       = [ b : 同組(b,P,c) ∧ 自己的(b,P) ]，依 listDatabaseBackups 的既有順序（新到舊）
可刪(b, P, c)   ⟺ b ∈ Own(P,c) ∧ rank(b) > K_c − 1 ∧ (dev,ino)(b) ≠ (dev,ino)(還原來源)
lineage(x)      = schema_migrations 版本最小那一列的 (version, name, applied_at)；沒有或讀不到 = ⊥
今天該自動備份(P) ⟺ Own(P, automatic) 的第一份不存在，或它的本地日期 ≠ 今天
成本：候選 b ≤ K_c − 1 時開 0 個檔，否則 b 個，每個約 5 ms
```

## 要做
1. `packages/storage/src/backup.ts` 的 `holdStale` 改用上面的式子。P 的血統從傳進 `writeBackupFile` 的那條連線讀（待定組是另開的唯讀連線；還原是被換掉那一組的 `holder`；`backupDatabaseBeforeMigration` 開頭的預先清理從 `db` 讀）。`lineage(P) = ⊥` 時什麼都不刪，不可退回檔名。
2. 每個候選的步驟：`openSync` 取 fd → 讀檔頭 → 檔頭對才以 `openDatabaseConnection(path, { readOnly: true })` 讀血統（`DatabaseSync` 只能在 `database-open.ts` 建立）→ 關連線 → `namesHeldFile(path, fd)` 仍為真才算。任何一步丟錯都當作「不是自己的」並關 fd。沒被圈定的 fd 當場關；圈定的照舊交給 `removeHeld`／`letGo`。讀不到或不是自己的不刪、也不佔名額。
3. 血統只留一個定義：讀法放 storage，`apps/server/src/database-preflight.ts` 的 `readLineageId` 改呼叫它，回傳值不變。
4. `restoreDatabase` 的 `backupDirectory?: string` 改成 `backup?: BackupRetentionOptions`，`swapIn`、`holdKept` 一路傳到輪替。三個入口傳手上已有的整組：`apps/server/src/cli-core.ts`（db:restore）、`backup-restore.ts`、`database-maintenance-app.ts`，後兩個用 `{ ...backupOptionsFromEnvironment(path), directory }`，與 `start-api.ts` 同式。
5. 還原來源不輪替：在圈定時用 bigint 的 (dev, ino) 比，不比路徑；它仍照常佔名額。
6. `isBackupDue`（呼叫端 `store.ts`、`backup-export-store.ts`）改用同一個述詞，新到舊找第一份自己的；`lineage(P) = ⊥` 時用現行檔名判斷，否則會每次都備份。
7. 文件：`docs/user-guide.md`、`docs/architecture.md`、`docs/releases/1.8.0-notes.md`（中英）寫明行為與限制：`cp` 出來的複本同檔名、同資料夾仍共用一組；認不出的舊備份不自動清，要手動刪；`WORK_INTELLIGENCE_BACKUP_KEEP` 要對每個會碰資料庫的行程都設，系統服務與從圖形介面開的 App 讀不到，固定 3 份。規則 G 的註解跟著改。
8. 查清楚一格：App「啟動前升級」時，升級前備份拿到的資料夾是不是使用者設定的那個。只回報，不修。

## 不做
- 改 `listDatabaseBackups`、`deleteDatabaseBackup`、檔名格式、`backupOptionsFromEnvironment`；加設定檔；修清單、狀態、doctor、桌面殼的顯示（另開卡）。

## 要有的測試（每個都要單獨跑，證明拿掉對應改動會變紅，輸出貼進報告）
- 使用者設 10 份、已有 6 份、還原最舊的一份：剩 7 份且來源還在。設 3 份滿組時還原最舊的：來源在（4 份），下一次備份回到 3。
- 同檔名兩個資料庫共用資料夾：各留 3 份，再備份仍各 3 份。同路徑刪掉重建：舊資料庫的備份都還在。把別的資料庫還原到這裡：被換掉者的備份與安全備份都留。
- 手動複製的 WAL 檔、垃圾檔、截斷檔取了備份檔名：都留、資料夾不多出 -wal／-shm、不佔名額。
- server 層：三個入口在 `WORK_INTELLIGENCE_BACKUP_KEEP=10` 時都不刪到 3 份。
- B 今天備份過，同檔名的 A 仍然到期；A 沒有血統時照現行判斷。
- 從舊版 schema（31 到 46 的既有夾具）升級前後血統相同；升級前備份的血統等於升級後的。
- 錯版各自要紅：不比血統、還原只傳資料夾、不保護來源、讀不到的也刪、讀不到的佔名額、不看檔頭就開檔、到期只看檔名、App 整理只傳資料夾。
- 「最舊的備份」用 `listDatabaseBackups(...).at(-1)`，不要自己排序檔名。
- 既有測試若用假檔充當會被輪替的舊備份，換成真的備份，逐一列出；斷言方向不改。
- 既有斷言不為過關而改。契約真的改變才改，逐一列出是哪一個、為什麼。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並在 commit 寫出名稱與成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：issue #700 本文與留言（12-24 的留言說明舊設計作廢，以本檔為準）；裁定 redesign/advice-p1-backup-owner-disposition.md；工作記錄查詢 S/wi-q/s-700.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-p1-backup 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout` 的規範。
- 先寫出會失敗的測試，在基準上確認是紅的，再改產品。
- 三個提交：一、輪替只算自己的檔；二、還原與 App 整理收整組選項並保護來源；三、是否到期只看自己的，加文件。 每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出。每完成一個提交就推送。
- 先確認讀取量閘門會不會把讀備份檔的查詢算進去；會的話停下回報數字。
- 不改資料庫結構、不加 migration。不改 `packages/storage/bench/work-baseline.json` 與任何凍結的門檻檔（含工具清單與回應大小的上限）。數字變了，或新查詢需要登記，就停下回報數字。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、受影響套件各自的 `test:coverage`（逐套件跑，一個紅不要停）、tests/scripts、掃描原始碼的帳本測試（version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`node packages/storage/bench/scale.bench.mjs --tier=S,M --check`。
- 長測試放背景並每隔一段時間看一次；不要同時跑兩個套件的覆蓋率。
- 測試資料全部合成。只推 claude/exit-p1-backup；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3.5 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 備份輪替只刪能證明是自己的檔（#700）結果」：起始與結束 SHA；每個提交做了什麼；式子落在哪個檔案哪一行；issue 驗收條件逐條對照（成立／不成立／不適用與理由）；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令，路徑寫資料夾本身）；`## 測試`；`## 四問`；`## 未查`。
