# 任務：升級前備份第二輪——先寫副本再比對，不把資料庫讀進記憶體（雲端）

輪次：backup-identity 第 2 輪｜產品改動：有

不變式範圍：全部（每一個會寫、沿用、刪除升級前備份的地方，以及每一條還原驗證）

共用狀態：無（不新增資料表欄位或游標；第三階段之外的獨立產品項目，不屬 Phase 2–4）

欄位讀者：`git grep -nE "listDatabaseBackups\(|findMigrationBackup\(|holdOwnBackup\(|holdStale\(|isOwnBackup\(|deleteDatabaseBackup\(|sourceKey\(|SELECT \*" -- packages apps` 列全並逐一說明。

基準：20c12781a（claude/backup-identity 的末端；用 `git rev-parse origin/claude/backup-identity` 核對完整 SHA）
分支：claude/backup-identity-2（從基準開，只推這個分支）。S/ 開頭的檔案你讀不到，需要的都在本檔；紅隊報告全文（含重現程式）在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/backup-identity-rt.md`，顧問意見全文在同資料夾 `backup-identity-advice.md`，**兩份先整份讀完**。
盤點處置：S/redesign/research-backup-identity-inventory.md 的入口與現況相同，另補一列 `compareBackup`；W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動已在基準裡，不影響。
設計與紅隊：S/redesign/rt-backup-identity-design-disposition.md、S/redesign/rt-backup-identity-disposition.md（H 0、M 4、L 7；M1–M4 主會話都已重現）；研究 S/redesign/research-backup-identity-r2.md；顧問 S/redesign/advice-backup-identity-r2.md；裁定 S/redesign/ruling-backup-identity-r2.md；先前 WI：S/wi-q/issue-census-1226.out。

## 根因
1. 狀態的名字取自和備份不同的位元組，所以要整份讀進記憶體、要封印把兩者連起來、取不到名字時還有另一條路（M2、M3、L2、L4）。改成：**狀態的名字就是它的標準副本的內容**。
2. 憑檔名認定「這是備份」，但那個名字可能就是現用檔（M1、L1）。
3. 觸發器假設專案存在（M4）：**這輪不修**，已另開議題。

## 式子
```
清單      listDatabaseBackups 不含 (dev, ino) 等於現用檔的項目（stat 判斷，不開檔；ino 為 0 或讀不到就不排除）
C         = 清單中種類為升級前備份者
副本      = 寫入鎖內、第一次寫入前，由做備份的連線 VACUUM INTO 到暫存夾，通過現有檢查；它的 SHA-256 每次都算一次
same(f)   ⟺ f 是單檔資料庫 ∧ size(f) = size(副本) ∧ SHA-256(f) = SHA-256(副本) ∧ quick_check(f) 通過 ∧ 名字仍指向剛讀的那個檔
沿用 f    ⟺ f 是 C 中最新且 same(f) 者；副本不發佈
空間（每顆磁碟各算；b̂ 副本估計、T SQLite 暫存、J 升級的 WAL、H 64 MiB）
  前檢（寫任何東西之前）  F ≥ H + max(b̂, b̂·[C = ∅] + T + J)
  後檢（比對後、發佈前，用當下實測的 F′）  F′ ≥ H + T + J；max_page_count 由這裡算；不過就刪暫存副本，資料夾逐檔不變
未提交    ⟹ 備份資料夾刪除次數 = 0（暫存夾不算備份）
提交後    ⟹ 這次用的那份必留，同歸屬的其他升級備份再留 K − 1 份（K = 2）
還原      式子不變
```
使用者的五條裁決一字不變：確認沒變也保留備份；每次升級在寫入鎖內算一次 SHA-256；沿用前做 quick_check；同歸屬留 2 份；沒有提交就不刪。

## 要做的事（各自獨立提交，先有會紅的測試；產品碼應淨減）
1. 現用檔不算備份：判斷放在 `listDatabaseBackups` 一處；`compareBackup` 在最前面加 `pathsReferToSameFile`（比照 `restoreDatabase`）。行為測試：現用路徑是連到備份的符號連結、備份名稱是現用檔的硬連結，各測沿用、清理、手動刪除、列出、自動備份到期。Windows 沒有權限建連結時怎麼測要寫清楚，不可整組跳過而不說。
2. 改成「先副本再比對」：刪 `readBackupSource`、`sealBackup`、`sealOf`、`isSealedCopyOf`、`SEAL`、`SEAL_BYTES`、`findReusableBackup`、`UpgradeState`、`BackupFileOptions.source` 與它們的測試、錯版、文件。封印版沒有發佈過，不留相容。
3. 空間兩段檢查：`planUpgradeSpace` 的 `writesBackup` 改三個值（會留下、暫時、沒有），一個函式一條式子。顧問意見第 3 題的邊界表每列一條測試；紅隊的 m3 改成測試（三次都進得了升級）。
4. 訊息（中英文）：照顧問意見第 3 題。同一顆磁碟時**不可**建議刪更新前備份（刪了沒用）；不叫使用者執行指令；「不會再寫一份」改成「資料庫沒變動時會沿用這一份，不會多留一份」。
5. 紅隊 L6 的 11 個測試缺口補齊；和封印有關而消失的那幾個寫明原因。加一條掃描：產品碼不得出現 `.serialize(`。
6. `7f6fda9b4`、`a3f6ac2f6` 兩個中間提交原本是紅的：這輪不改寫歷史，在報告列出疊合時要併哪些。

### #676 驗收清單
- [ ] 狀態沒變時重試多次：備份資料夾逐檔不變、不多留一份（比對用的副本寫在暫存夾，比完就刪）
- [ ] 沒提交時備份資料夾逐檔相同；沿用前雜湊與 quick_check 都過；兩個行程同時升級不遺失
- [ ] 記憶體不隨資料庫大小增加：1.5 GiB 資料庫在 1,200 MiB 限制下升級成功，Node 與 Electron 都量，貼峰值
- [ ] Windows 超過 1 GiB 的測試在 Windows 檢查自動跑，回報實際時間；1 GiB 重試一次要幾秒（起點與本輪）

### #667 驗收清單
- [ ] 第二次失敗後較舊的備份還在；提交後同歸屬只留 2 份且含這次那份

### #665 驗收清單
- [ ] schema 44 以後的備份原本就有違規時能還原；新增、互換的違規會被拒絕；筆數看得到；schema 43 以前且有孤兒 Session 的例外寫進 CHANGELOG 與更新說明（中英）

## 測試與驗收
- 紅隊的 m1–m4（報告裡有全文）改前改後各跑一次貼結果；m4 維持原樣。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都 0；storage、server、mcp、desktop-core 的 `test:coverage` 逐一跑；`tests/mcp/mcp-language.test.ts`。每個提交單獨過建置與相關測試。
- 隨機歷史 500 段（新種子）0 失敗，動作要含「兩次嘗試之間資料改掉又改回」；錯版表更新後都要紅，平常檢查只跑一分鐘內的量。
- Node 24.24.0 與 26.15.1 都跑相關測試；長 TMPDIR 也跑一次。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 在基準與本分支各跑一次，差異應為 0；帳本、上限不可改。
- 推上分支後看 Windows 與 macOS 的 storage 檢查結果；紅了就修，逐項列出。
- 既有測試只改因規格改變而失效的，逐條寫理由。

## 四問（逐題有根據地回答）
根因、同類、公式、有沒有為了過關動測試。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料；提交結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。

## 輸出
寫進報告檔，繁體中文，標題「# 備份身分 第二輪回報」：結論；各提交與完整 SHA；三份驗收清單逐條證據；產品碼增減行數；記憶體與時間表；Windows 與 macOS 結果；錯版表；改過的既有測試與理由；訊息中英文全文；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
## 交回方式（五行）
- 完整報告寫成 `report-backup-identity-2.md`，只推到分支 `claude/backup-identity-2-report`（從產品分支另開，不可混進產品分支），標題與段落照「## 輸出」。推之前自己檢查：不寫模型名稱、其他專案名稱、個人資料或真實資料。
- 最後一則回覆只寫五行：結論；完整 SHA（產品、報告）；紅燈與沒驗的；需要裁定的事（每件說清楚影響與你的建議）；報告檔名。會改變「收不收」的事都要在這五行裡。
