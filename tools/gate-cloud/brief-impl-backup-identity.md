# 任務：升級前備份認得自己是哪個狀態的副本，還原只和備份當時比（雲端）

輪次：backup-identity 第 1 輪｜產品改動：有

不變式範圍：全部（每一個會寫、沿用、刪除升級前備份的地方，以及每一條還原驗證）

共用狀態：無（不新增資料表欄位或游標；身分寫在備份檔尾）；第三階段之外的獨立產品項目，不屬 Phase 2–4。

欄位讀者：`git grep -nE "foreign_key_check|discardBackup|settleBackup|MIGRATION_BACKUP_KEEP|SELECT \*" -- packages apps` 列全並逐一說明。

基準：cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb
分支：claude/backup-identity（從基準開，只推這個分支）
原型：claude/backup-identity-proto @ 300a2047d6d7b7feb09e5d6f30c937d0db51a068（可以取用，但要照提交切法重整，逐行讀過，不要整包搬）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動已在基準裡，不影響。
設計紅隊：S/redesign/rt-backup-identity-design-disposition.md；前例研究：S/redesign/research-backup-identity.md；入口盤點：S/redesign/research-backup-identity-inventory.md（表列在下面的逐入口處置）。先前 WI：S/wi-q/issue-census-1226.out。你讀不到 S/，需要的都寫在本檔。

## 最終規格（設計紅隊交付，主會話重現後採用）

#### 式子
```
I(S)    = SHA-256(serialize(製作副本的讀取連線))，在升級寫入鎖內、第一次寫入前；取不到 ⟹ 沒有身分
封印(B) = 備份檔尾 "wi-backup-source-1 <I(S)> <SHA-256(B 的頁面)>\n"，發佈前寫入並 fsync
沿用 B  ⟺ 封印.source = I(S) ∧ 封印.pages = SHA-256(B 現在的頁面) ∧ quick_check 通過
沒有身分 ⟹ 照常做副本；頁面與某份既有升級備份相同就沿用那份、不發佈
其他任何疑問 ⟹ 寫新的
沒有提交 ⟹ 備份資料夾刪除次數 = 0
提交後   ⟹ 這次用的那份必留，同歸屬的其他升級備份再留 K−1 份（K = 2）
還原成立 ⟺ integrity_check = ok ∧ 升級成功 ∧ V(還原後) ⊆ V(備份原檔)
V        = 多重集合 {(子表, 父表, 欄位對應, 外鍵值, 主鍵)}
```

- 身分包含 WAL 的內容，所以不再需要「WAL 為空」這個前提。
- lock-byte page 由 SQLite 回傳為零，不必自己跳過。
- 「大小相符」已包含在頁面雜湊裡。
- `quick_check` 在頁面雜湊相同時是多餘的，但依使用者的決定保留。

#### 為什麼用檔尾封印
- SQLite 依檔頭的頁數讀檔，忽略尾端位元組；還原用的 `VACUUM INTO` 會把它丟掉。
- 1.7.36 實跑：列出、檢查、還原、開啟帶封印的備份都正常。
- 不多一個檔案，所以不會和 #700 的歸屬判斷、備份列表或清理互相影響。
- 沒有用 `application_id`：它只有 32 位元，放不下雜湊，也會改到還原內容。

#### 逐入口處置

| 入口 | 行為 | 處置 |
|---|---|---|
| `store.ts:834`（App、伺服器、CLI 開庫） | 寫 | 走新流程 |
| `database-maintenance.ts:188、385` | 寫 | 走新流程，持獨占鎖時用原連線 |
| `database-file-permissions.ts:56` | 建新檔 | 不備份，不改 |
| `backup-restore.ts:193`、`cli-core.ts:218` | 還原副本的升級（`:memory:` 名稱） | 不備份，改用新的違規比對 |
| 提交後 `keep()` | 刪 | 唯一的自動清理點；只刪同歸屬（#700），不刪這次用的那份 |
| 寫入前清理、`discardBackup`、`settleBackup` | 刪 | 從升級路徑移除 |
| `PendingBackup.discard()` | 刪 | 保留，匯入與刪除前的備份仍在用 |
| `deleteDatabaseBackup`（CLI、Web、store） | 使用者刪除 | 不改；刪掉後下次升級會重寫 |
| `listDatabaseBackups` 的讀者（store、CLI、`backup-restore.ts:87`、`database-connection.ts:101`） | 列出 | 不改 |
| `desktop-core/.../last-backup.ts:30`、`shared/database-path.ts:185` | 只看檔名 | 不改 |
| `planUpgradeSpace` | 估算空間 | 多一個 `writesBackup` 參數 |
| MCP、唯讀開啟 | 不升級 | 不改；#666 是另案 |

#### 健康頁與還原結果（#665）
- 不需要新增資料庫欄位。
- 完整性檢查時多跑一次 `PRAGMA foreign_key_check`，筆數寫進 doctor 既有的 `detail` 文字。91 MiB 的庫約 41 ms，同庫 `integrity_check` 為 433 ms。
- 還原結果增加 `foreignKeyViolations: number`，顯示方式比照 `remappedProjects`。

#### 提交切法
1. 違規多重集合、還原比對與結果筆數（#665）。
2. `backup-source.ts`：身分、封印與驗證。
3. 升級流程：沿用、空間預檢順序、移除未提交時的刪除、訊息，以及同一批測試（#676、#667）。這些必須一起進。
4. 健康頁與還原訊息顯示筆數。

#### 必測反例
- WAL 與 DELETE 模式各重試多次，仍只有 1 份備份。
- WAL 讀取者卡住，新內容只在 WAL 裡，必須寫新的一份。
- 備份改一個字母、截短、清空、少封印、換成連結，都要寫新的。
- 另一行程在鎖內嘗試寫入，必須得到 locked 且沒有遺失。
- 未提交時資料夾內容完全不變；提交後只留 K 份且含這次那份。
- 違規「一筆消失、一筆新增」與「兩筆互換」都要拒絕；重建資料表但違規相同要接受。
- `tests/storage/backup-identity.test.ts` 有一支超過 1 GiB 的測試，在 Windows 檢查時自動執行：
  - 需要約 2.2 GiB 暫存磁碟、1.1 GiB 記憶體，上限 300 秒。
  - Linux 已實跑通過；Windows 需要多久未知。

#### 錯版清單
共 20 個：18 個錯版都被抓到，1 個等價，1 個是應該通過的變體。隨機歷史的起始種子會影響多快抓到，請用下列種子。

| 錯版 | 抓到的 seed |
|---|---|
| 不比雜湊一律沿用 `no-hash-compare` | 9001 |
| 不比頁面雜湊 `no-page-hash` | 5008、1037 |
| 頁面雜湊與 `quick_check` 都拿掉 | 1037 |
| 沒提交就清理 `prune-without-commit` | 9001 |
| 寫入前清理 `prune-before-write` | 9001 |
| 失敗就刪備份 `discard-on-failure` | 9000 |
| 沿用的那份也被排名 `reused-is-ranked` | 9001 |
| 沿用時多留一份 `reused-room-k` | 9001 |
| 清理不看歸屬 `prune-ignores-lineage` | 9009 |
| 身分只看大小 `identity-by-size` | 9001 |
| 身分直接讀主檔 `identity-of-main-file` | 1018，另有兩行程檢查 |
| 沒有身分時一律發佈 `nameless-always-publishes` | 9001 |
| 從不沿用 `never-reuse` | 9001 |
| 違規只比數量 | 9004 |
| 違規必須為零 | 7007 |
| 違規不檢查 | 9002 |
| 違規用列號 | 9010 |
| 違規不含主鍵 | 9021 |

- 只「拿掉 `quick_check`」抓不到，因為它是等價版：頁面雜湊相同，檢查結果必然相同。
- `nameless-must-pass` 模擬沒有身分的情況，60 段 0 失敗，符合預期。

#### 要改的既有測試
以下都是規格改變：

| 檔案 | 改動 | 理由 |
|---|---|---|
| `database-initialization.test.ts` | 「第二次失敗刪掉最舊備份」改為兩次資料夾相同 | 未提交不刪、同狀態沿用 |
| 同上 | 磁碟滿、回滾 ×2：從「刪除備份」改為「保留」 | 使用者決定一 |
| `migration-interruption.test.ts` | 四次被殺後固定 1 份 | 沿用 |
| `upgrade-space.test.ts` | 份數、訊息，以及還回的空間要扣掉備份 | 備份保留 |
| `upgrade-fingerprints.test.ts` ×2 | 份數多 1 | 備份保留 |

其他測試都不該動。`backup.test.ts` 與 `backup-ownership.test.ts` 曾因原型的頁面比對套用太廣而失敗，我改的是原型，不是測試。

#### 登記的讀取量
`packages/storage/bench` 裡沒有直接呼叫升級、備份或還原函式的項目，已是最新版的資料庫也會提前返回，所以預期不會動到登記值。讀取量檢查本身沒有執行，帳本與門檻未改。

#### 成本（合成資料，量測時有背景負載）

| 情境 | 原型 | 基準 |
|---|---|---|
| 216 MiB 首次失敗 | 972 ms，讀 1085 MiB，寫 217 MiB | 587 ms，讀 651，寫 217 |
| 216 MiB 重試 | 611 ms，讀 868 MiB，**寫 0、新檔 0** | 568 ms，寫 217 |
| 216 MiB 提交 | 1040 ms，讀 869 MiB，寫 1 MiB | 792 ms，讀 652，寫 218 |
| 1100 MiB 首次／重試／提交 | 4.7／3.6／4.1 秒，重試寫 0 | 未量 |


## 主會話補充
- 使用者的三個決定不變：確認沒變時也保留備份；每次升級在寫入鎖內算一次雜湊；沿用前做 quick_check。
- 絕對不可在行程內另外開啟或關閉現用主檔（已重現：另一個程式存成功的資料會消失、索引損壞）。加一條測試或 lint 規則，之後有人這樣寫會變紅。
- 健康頁與還原結果顯示既有違規筆數，中英文都要，用白話（「備份裡原本就有 3 筆資料指向不存在的項目，已照原樣還原」這類），0 筆就不顯示。頁面版面照現有的樣子，不另加區塊。
- 錯誤訊息不得叫使用者執行指令（App 使用者看得到）。
- 只有這個修正需要的地方才改；超過 2 GiB 的行為照規格，不另加設定。
- docs/user-guide.md、docs/releases/1.8.0-notes.md（中英）、CHANGELOG 各補一句：升級失敗重試不會多出備份、不會刪掉舊備份。

### #676 驗收清單
- 重試多次份數不變、寫入 0；沒提交時備份資料夾逐檔相同；沿用前內容雜湊與 quick_check 都過；兩個行程同時升級不遺失。Windows 超過 1 GiB 的測試在 Windows 檢查自動跑，回報實際時間。

### #667 驗收清單
- 第二次失敗後較舊的備份還在；提交後同歸屬只留 2 份且含這次那份。

### #665 驗收清單
- 備份原本就有違規時能還原；新增、互換的違規會被拒絕；筆數看得到。
- `git show 6d8d520f:tests/issue-census-core/` 的對應重現測試（設 CENSUS_RED=1）從紅變綠，並把該留的改成正式測試。

## 驗收
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都 0；storage、server、mcp、desktop-core、web 的 `test:coverage`；`tests/mcp/mcp-language.test.ts`。每個提交單獨過建置與相關測試。
- 隨機歷史 500 段（新種子）0 失敗；錯版 18 個都紅；原型的工具放在 tests/ 下，跑多久寫清楚，平常檢查只跑小量。
- Node 24.24.0 與 26.15.1 都跑相關測試。
- 推上 claude/backup-identity 後，用一般推送觸發的檢查看 Windows 與 macOS 的 storage 結果；紅了就修，逐項列出。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 在基準與本分支各跑一次，差異應為 0。帳本、上限不可改。
- 既有測試只改規格表列的那幾條，逐條寫理由；其他一條都不能動。

## 四問（逐題有根據地回答）
根因、同類、公式、有沒有為了過關動測試。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料；提交結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。

## 輸出
最後一則回覆，繁體中文，標題「# 備份身分 第一輪回報」：第一段寫結論；各提交與完整 SHA；三份驗收清單逐條證據；Windows 與 macOS 結果；錯版表；改過的既有測試與理由；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
