# 備份身分 第二輪回報

- 基準：`20c12781a3843b8fe8aa8d24aa278221a13238da`（已用 `git rev-parse origin/claude/backup-identity` 核對）；起點：`cc89b5496`
- 產品分支：`claude/backup-identity-2`，末端 `64516fb0f1b81f17d73f0c17c4948456832aa34e`
- 全部使用合成資料。沒有開 PR、沒有在 GitHub 留言、沒有建立其他工作階段。

## 結論

- **建議收。** 三份驗收清單全部達成；最終版 `64516fb0f` 的 GitHub 檢查全部通過（含 Windows、macOS、Ubuntu 的 storage 與效能）。
- 1.5 GiB 資料庫在 1,200 MiB 限制下，Node 峰值 128 MiB、Electron 峰值 171 MiB，都升級成功；基準在同樣條件被系統殺掉。
- 產品碼淨減 36 行。
- 代價：重試要多讀、多比對一次檔案。1 GiB 在本機約 4–5 秒（起點約 2.4–3 秒），GitHub 的 Windows 執行機約 13–16 秒。
- 沒有未解的紅燈。沒驗到的事在「## 未查」。

做法一句話：升級前先把備份寫進暫存夾，再和現有的升級前備份比對大小、SHA-256、`quick_check`；相同就用現有的、刪掉剛寫的，不同才發佈。資料庫不再整份讀進記憶體，備份檔也不再加封印。

## 提交

| 完整 SHA                                   | 內容                                                   | 產品碼（packages、apps） |
| ------------------------------------------ | ------------------------------------------------------ | ------------------------ |
| `885ac766ca43a42c6bd036c002be7605eef34c29` | 現用檔不算備份（M1、L1），比較前先擋同一個檔           | +27 −4                   |
| `de3fefbb894a6ec962de9106d44c05722e110ce4` | 先副本再比對，刪除封印整套（M2、L2、L4）               | +66 −168                 |
| `63138d4da7a57819af2c0d604d44d503c84699e6` | 空間前檢、後檢（M3）                                   | +42 −21                  |
| `398090cde745f4354585f25bcffebf7f83491b61` | 中英文訊息                                             | +42 −20                  |
| `76435a843d827f1d50f4a6240c59bdc788365b3c` | 補 L6 測試缺口、`.serialize(` 掃描                     | 只有測試                 |
| `baefc7c481583e4a4a0f27bb71e83563f2ad4381` | 錯版平行跑                                             | 只有工具                 |
| `10d3ca7923e6ac0ebd5b814ad1e780d0e848f022` | 歷史工具不把暫存夾算成被刪的備份                       | 只有工具                 |
| `64516fb0f1b81f17d73f0c17c4948456832aa34e` | 更新說明補 #665 例外（中英）；一句空間訊息去掉巢狀括號 | +1 −1                    |

產品碼合計（`git diff 20c12781 --numstat -- packages apps`）：7 檔 +172 −208，**淨減 36 行**。全部 26 檔 +912 −425。

### 每個提交單獨檢查

在兩個獨立 worktree 依序切換提交，各自執行 `pnpm build`、`pnpm typecheck`、`tsc -p tsconfig.e2e.json --noEmit`、該提交改動檔的 eslint、相關測試（storage：backup、upgrade-space、database-initialization、live-file、restore；server：upgrade-stop、backup；desktop-core：schema-update、i18n）。數字是結束碼。

```
885ac766 build 0 typecheck 0 e2e 0 lint 0 storage 0 server 0 desktop-core 0 |  Tests 418 passed | 1 skipped (419); Tests 84 passed (84); Tests 564 passed (564);
de3fefbb build 0 typecheck 0 e2e 0 lint 0 storage 0 server 0 desktop-core 0 |  Tests 412 passed | 1 skipped (413); Tests 84 passed (84); Tests 564 passed (564);
63138d4d build 0 typecheck 0 e2e 0 lint 0 storage 0 server 0 desktop-core 0 |  Tests 423 passed | 1 skipped (424); Tests 84 passed (84); Tests 564 passed (564);
398090cd build 0 typecheck 0 e2e 0 lint 0 storage 0 server 0 desktop-core 0 |  Tests 423 passed | 1 skipped (424); Tests 84 passed (84); Tests 565 passed (565);
76435a84 build 0 typecheck 0 e2e 0 lint 0 storage 0 server 0 desktop-core 0 |  Tests 432 passed | 1 skipped (433); Tests 84 passed (84); Tests 565 passed (565);
baefc7c4 build 0 typecheck 0 e2e 0 lint 0 storage 0 server 0 desktop-core 0 |  Tests 432 passed | 1 skipped (433); Tests 84 passed (84); Tests 565 passed (565);
10d3ca79 build 0 typecheck 0 e2e 0 lint 0 storage 0 server 0 desktop-core 0 |  Tests 432 passed | 1 skipped (433); Tests 84 passed (84); Tests 565 passed (565);
64516fb0 build 0 typecheck 0 e2e 0 lint 0 storage 0 server 0 desktop-core 0 |  Tests 432 passed | 1 skipped (433); Tests 84 passed (84); Tests 565 passed (565);
```

### 疊合時要併哪些（第 6 項）

| 原本紅的提交 | 紅的測試                  | 併入                           |
| ------------ | ------------------------- | ------------------------------ |
| `7f6fda9b4`  | upgrade-kill-process 1 條 | `3b6bfe415` 裡改這條期望的部分 |
| `a3f6ac2f6`  | zh-TW 目錄測試 1 條       | `3b6bfe415` 裡改這條期望的部分 |

兩者到 `3b6bfe415` 才轉綠。這輪沒有改寫歷史。另外 `09b608e27`（封印）與 `de3fefbb8`（刪封印）疊合後會互相抵消，若要整理歷史可一起併。

## #676 驗收清單

- [x] **狀態沒變時重試多次，資料夾逐檔不變、不多留一份。** `backup-identity.test.ts`「writes one backup for any number of attempts on an unchanged file」（WAL、DELETE 各一）；m3 三次都進得了升級，資料夾維持 1 份；隨機歷史 500 段每一步都從檔案核對。
- [x] **沒提交時逐檔相同；沿用前雜湊與 quick_check 都過；兩個行程同時升級不遺失。** 同檔「writes another when a stored letter…」「…a byte past the first block…」「both finish, with one backup of the state they started from」；錯版 `prune-without-commit`、`prune-before-write`、`discard-on-failure` 都紅。
- [x] **記憶體不隨資料庫增加。** 1,538 MiB 檔、cgroup 上限 1,200 MiB，Node 與 Electron 都升級成功，峰值 124–171 MiB；基準在同樣條件被系統殺掉。表在下面。
- [x] **Windows 超過 1 GiB 的測試自動跑；1 GiB 重試一次幾秒。** 「keeps one backup of a file past the lock-byte page」在 `Quality (windows-latest, storage)` 自動執行並通過；實際時間見「Windows 與 macOS」。本機 Linux：起點 2.4／3.0 秒，本輪 4.8／4.2 秒。

## #667 驗收清單

- [x] **第二次失敗後較舊的備份還在。** `backup.test.ts` 的 #667 群組；歷史規則「未提交⟹刪除次數 0」500 段 0 失敗。
- [x] **提交後同歸屬只留 2 份且含這次那份。** `backup-identity.test.ts`「keeps two after the upgrade commits, one of them the backup it used」；錯版 `reused-is-ranked`、`reused-room-k`、`prune-ignores-lineage` 都紅。

## #665 驗收清單

- [x] **schema 44 以後的備份原本有違規能還原。** m4：44、46 都是 `restored, violations 2`（起點四個版本都拒絕）。
- [x] **新增、互換的違規被拒絕；筆數看得到。** `restore-violations.test.ts`；錯版 `violations-by-count`、`violations-not-checked`、`violations-by-rowid`、`violations-without-row-key` 都紅。
- [x] **例外寫進 CHANGELOG 與更新說明（中英）。** CHANGELOG 第 104 行原本就有；`docs/releases/1.8.0-notes.md` 原本沒有 #665，本輪補上中英各一段（`64516fb0f`）。

## 記憶體與時間

容器：4 核、Linux、合成資料。峰值是整個行程的最大常駐記憶體。

### 1.5 GiB 資料庫（1,538 MiB），cgroup 上限 1,200 MiB

| 版本 | 執行環境                                            | 第一次（升級刻意失敗） | 重試並提交      |
| ---- | --------------------------------------------------- | ---------------------- | --------------- |
| 基準 | Node 24.24.0                                        | 被系統殺掉（SIGKILL）  | —               |
| 本輪 | Node 24.24.0                                        | 4.5 秒，124 MiB        | 6.9 秒，128 MiB |
| 本輪 | Electron 45.8.2（內含 Node 24.24.0、SQLite 3.54.1） | 4.5 秒，162 MiB        | 7.9 秒，171 MiB |

### 超過 1 GiB 重試一次（1,056 MiB，不限記憶體）

| 版本          | 第一次 | 重試                        | 提交   | 峰值            |
| ------------- | ------ | --------------------------- | ------ | --------------- |
| 起點          | 2.1 秒 | 2.4／3.0 秒（每次多寫一份） | 2.2 秒 | 122–125 MiB     |
| 基準          | 7.8 秒 | 3.0／3.1 秒                 | 2.9 秒 | 1,162–1,184 MiB |
| 本輪 Node     | 2.9 秒 | 4.8／4.2 秒                 | 4.5 秒 | 124–128 MiB     |
| 本輪 Electron | 2.9 秒 | 4.0 秒                      | —      | 160–162 MiB     |

重試比起點多約 2 秒，花在兩次 SHA-256 與一次 `quick_check`，是「沿用前雜湊與 quick_check 都要過」的代價。

## Windows 與 macOS

最終版 `64516fb0f`，GitHub 檢查執行編號 51923145672：全部通過。

| 項目                                                                                      | 結果                                                                                 |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Windows storage                                                                           | 473 檔過、2 檔略過；6,325 過、81 略過、1 個預期失敗                                  |
| macOS storage                                                                             | 475 檔過；6,355 過、51 略過、1 個預期失敗                                            |
| Windows 超過 1 GiB 的測試                                                                 | 自動執行並通過，整條 36.2 秒；重試一次 **13.0 秒**（前一次執行是 41.0 秒與 15.6 秒） |
| `backup-live-file.test.ts`                                                                | Windows、macOS 都是 12 條全過，沒有略過；硬連結與符號連結都實際測到                  |
| `upgrade-space.test.ts`                                                                   | 兩個平台各略過 8 條，都是要掛載 Linux tmpfs 或限定 Linux 的（其中 1 條是本輪新增）   |
| Ubuntu storage、三個平台的 rest、Node 24.24.0、Node 26、SQLite 壓力測試、三個瀏覽器的 E2E | 全部通過                                                                             |

前一次執行（`76435a843`，執行編號 51919160547）有兩項沒過：

- **Ubuntu 效能**：`importProjectData (all projects, already present)` p90 1,635 ms，上限 1,500 ms。同一次執行裡，和本輪無關的案例也慢約 1.5–1.8 倍，判斷是執行機慢。沒有改上限或測試，最終版重跑通過。
- **macOS SQLite 壓力測試**：20 分鐘內沒有開始執行任何步驟就被取消。最終版重跑通過。

## m1–m4 改前改後

|                                                 | 起點             | 基準                                                        | 本輪                   |
| ----------------------------------------------- | ---------------- | ----------------------------------------------------------- | ---------------------- |
| m1 現用檔是備份的另一個名字，兩個行程           | 兩個都 committed | `DATABASE_MIGRATION_FAILED disk I/O error`、`DATABASE_BUSY` | 兩個都 committed       |
| m2 峰值記憶體                                   | 133,208 kB       | 1,045,892 kB                                                | 129,720 kB             |
| m3 磁碟剛好放得下一份備份加升級，連試三次       | 三次都進得了升級 | 第 2、3 次 `DATABASE_DISK_FULL`                             | 三次都進得了升級       |
| m4 有孤兒 Session 的備份，schema 40、43、44、46 | 四個都拒絕       | 40、43 拒絕；44、46 還原，違規 2 筆                         | 與基準相同（這輪不修） |

m3 已改成測試（`upgrade-space.test.ts`，三次都進得了升級）。

## 錯版表

歷史工具：`node tests/backup-identity/run-mutants.mjs`，42 秒，0 個不如預期。

| 錯版                                                                                                                  | 結果                                                                                       |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| same-by-size、same-by-schema-version、same-by-newest、never-reuse、copy-left-beside-the-reused                        | 紅                                                                                         |
| prune-without-commit、prune-before-write、discard-on-failure、reused-is-ranked、reused-room-k、prune-ignores-lineage  | 紅                                                                                         |
| violations-by-count、violations-must-be-none、violations-not-checked、violations-by-rowid、violations-without-row-key | 紅                                                                                         |
| no-quick-check                                                                                                        | 綠，等價：與「剛通過檢查的副本」位元組相同的檔必定也通過。裁決要求保留這一步，所以產品照做 |

原始碼錯版（22 個，直接改產品碼再跑單元測試）：21 紅、1 綠。

| 錯版                                                        | 紅的條數                                         |
| ----------------------------------------------------------- | ------------------------------------------------ |
| L6-1、3–9、10a、10b、11                                     | 每個至少 1                                       |
| M1：清單含現用檔／比較不擋現用檔                            | 5／1                                             |
| 空間：沒有後檢／後檢只在沿用時／後檢只在發佈前              | 6／6／1                                          |
| 空間：沒有備份可比時也當暫時／前檢忽略副本                  | 1／2                                             |
| 訊息：同一顆磁碟也建議刪除／SQLite 暫存在備份磁碟仍建議刪除 | 1／1                                             |
| 產品碼出現 `serialize`                                      | 1                                                |
| L6-2 不看單檔標頭                                           | **綠**，等價：位元組與單檔副本相同，標頭必然相同 |

因封印刪除而消失的測試：`tests/storage/backup-source.test.ts` 整檔，與 `backup-identity.test.ts`「取不到名字」那條；它們測的函式已不存在。

## 其他檢查

最終版 `64516fb0f`。mcp、server 的覆蓋率是在只差一句空間訊息字串的狀態下跑的；最終版另由 GitHub 檢查重跑過。

| 檢查                                                                                                                          | 結果                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`check-unused-exports`、`tsc -p tsconfig.e2e.json --noEmit` | 都 0                                                                                                         |
| storage `test:coverage`                                                                                                       | 0；451 檔、6,337 過、39 略過、1 個預期失敗；行 97.49%                                                        |
| server `test:coverage`                                                                                                        | 0；1,334 過、15 略過；行 87.98%                                                                              |
| mcp `test:coverage`                                                                                                           | 0；1,063 過、2 略過；行 92.01%                                                                               |
| desktop-core `test:coverage`                                                                                                  | 0；3,460 過、9 略過；行 98.82%                                                                               |
| `tests/mcp/mcp-language.test.ts`                                                                                              | 7 過                                                                                                         |
| 隨機歷史 504 段（新種子 40000–40503）                                                                                         | 0 失敗；3,698 次升級、360 次提交、349 次被殺、1,415 次沿用。動作含「資料改掉又改回」（把寫入計數也放回原值） |
| 相關測試，Node 24.24.0                                                                                                        | 432 過、1 略過（上表末列）                                                                                   |
| 相關測試，Node 26.15.1                                                                                                        | 432 過、1 略過                                                                                               |
| 相關測試，TMPDIR 長 245 字元                                                                                                  | 432 過、1 略過                                                                                               |
| `WI_LARGE_DATABASE=1` 的 `backup-identity.test.ts` 等 2 檔                                                                    | 20 過、0 略過（上面略過的就是這條超過 1 GiB 的）                                                             |
| `read-paths.bench.mjs 5000 --work --check`，Node 26.15.1                                                                      | 基準與本分支都通過（115 項），輸出只差播種耗時，工作量差異 0；帳本與上限沒有改                               |
| 同一指令，Node 24.24.0                                                                                                        | 兩邊結束碼都是 1、各 139 行 FAIL 且完全相同：這版 Node 量不到 `vmSteps`，和本輪無關                          |

先前一輪 500 段（種子 30000–30503）有 2 段失敗（30366、30406），原因是歷史工具把清掉的暫存夾算成被刪的備份；修工具後，這兩個種子重跑 0 失敗，再用新種子重跑整套。

## 改過的既有測試與理由

| 測試                                                  | 改了什麼                                                           | 為什麼是規格改變                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------ |
| `backup-source.test.ts`                               | 整檔刪除                                                           | 封印函式依任務書刪除                                   |
| `backup-identity.test.ts`「取不到名字」               | 刪除                                                               | 狀態一定有名字（副本的內容），沒有這條路               |
| `database-initialization.test.ts`（備份與空間那兩條） | 同狀態改為沿用；訊息字句                                           | 每次都比對；訊息依任務書改寫                           |
| `backup.test.ts` #667 群組                            | 兩次備份之間先改資料                                               | 狀態相同時不會有第二份，原本的準備方式造不出兩份       |
| `backup-ownership.test.ts`                            | 每次備份前先改 `data_revision`                                     | 同上                                                   |
| `upgrade-space.test.ts`                               | 假磁碟扣掉備份資料夾實際大小；兩份較早的備份改用改名產生；訊息字句 | 後檢看實際剩餘空間，固定數字的假磁碟不再代表真實情況   |
| `live-file-handles.test.ts`                           | 登記表少一列，另加 `.serialize(` 掃描                              | 那個開檔處已刪除                                       |
| `schema-update-offer.test.ts`                         | 只新增 1 條                                                        | —                                                      |
| `tests/backup-identity/histories.mjs`                 | 「刪了備份」不計暫存夾                                             | 式子寫明暫存夾不算備份；清理被殺行程的暫存夾是既有行為 |

## 欄位讀者

`git grep -nE "listDatabaseBackups\(|findMigrationBackup\(|holdOwnBackup\(|holdStale\(|isOwnBackup\(|deleteDatabaseBackup\(|sourceKey\(|SELECT \*" -- packages apps`

| 位置                                                                                                                                                                                                                                                                                                                                | 用途                                         | 影響                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------- |
| `backup.ts:164` `listDatabaseBackups`                                                                                                                                                                                                                                                                                               | 定義                                         | 現用檔在這裡排除，以下全部受惠                                       |
| `backup.ts:214`、`847`                                                                                                                                                                                                                                                                                                              | 回報清單                                     | 不列現用檔                                                           |
| `backup.ts:619`、`640`、`641` `holdOwnBackup`、`isOwnBackup`                                                                                                                                                                                                                                                                        | 開檔看歸屬                                   | 名稱都來自清單，不會開到現用檔                                       |
| `backup.ts:665`、`676`、`689`、`767`、`1002` `holdStale`                                                                                                                                                                                                                                                                            | 清理舊備份                                   | 不開、不刪、不計入現用檔                                             |
| `backup.ts:790`                                                                                                                                                                                                                                                                                                                     | 寫完後的清單                                 | 同上                                                                 |
| `backup.ts:805`、`817` `deleteDatabaseBackup`                                                                                                                                                                                                                                                                                       | 手動刪除                                     | 清單裡沒有現用檔，回「找不到」                                       |
| `backup.ts:922`、`932`、`976` `findMigrationBackup`                                                                                                                                                                                                                                                                                 | 找相同的升級前備份                           | 改為和副本比對                                                       |
| `backup.ts:1073`、`1075`                                                                                                                                                                                                                                                                                                            | 自動備份到期判斷                             | 現用檔不當成今天的自動備份                                           |
| `backup.ts:1786`、`restore-keys.ts:35`、`backup-compare.ts:56` `sourceKey`                                                                                                                                                                                                                                                          | 還原與比較的來源指紋                         | 不變；`compareBackup` 在開檔前先擋同一個檔（`backup-compare.ts:51`） |
| `database-connection.ts:101`                                                                                                                                                                                                                                                                                                        | 只取檔名寫進訊息                             | 不開檔                                                               |
| `database-initialization.ts:593`、`875`                                                                                                                                                                                                                                                                                             | 空間訊息的份數與大小；有沒有可比對的備份     | 本輪新增，只看清單                                                   |
| `store.ts:1143`、`apps/server/src/cli-core.ts:672`、`apps/server/src/backup-restore.ts:87`                                                                                                                                                                                                                                          | 服務、命令列、還原                           | 走同一份清單，行為不變；桌面 App 經由這些入口使用，自己沒有直接呼叫  |
| `timeline-repository.ts:144`、`317`                                                                                                                                                                                                                                                                                                 | 同名的另一個 `sourceKey`                     | 無關                                                                 |
| `SELECT *`：`agent-review-service`、`attention-service`、`diagram-service`、`hotspot-repository`、`knowledge-page-service`、`outstanding-cleanup-service`、`related-work-service`、`schema-migrations:1873`、`session-decision-service`、`session-record-service`、`store:2441`，以及 `packages/storage/bench`、`apps/server/bench` | 各自讀自己的資料表；bench 是合成資料的範本列 | 本輪沒有新增資料表欄位，都不讀備份，無關                             |

## 訊息全文

### 儲存層（中文；這一層原本就只有中文，桌面 App 另有中英標題與提示）

> 【同一顆磁碟、沒有可比對的備份（前檢）】
> 磁碟空間不足，無法安全更新資料庫：更新需要在資料庫所在磁碟暫時使用約 0.29 GiB（更新前的備份約 0.06 GiB，會保留下來；SQLite 的暫存資料夾也在這個磁碟上，建立索引時的暫存檔最多約 0.11 GiB，完成或取消後歸還；更新過程寫在資料庫旁的暫存最多約 0.06 GiB，完成或取消後歸還；另外留 0.06 GiB 給系統），這個磁碟只有 0.06 GiB 可用。請在資料庫所在磁碟再釋放約 0.23 GiB 後再試。Work Intelligence 尚未修改資料庫，也沒有留下任何檔案。
>
> 【同一顆磁碟、已有備份（前檢）】
> 磁碟空間不足，無法安全更新資料庫：更新需要在資料庫所在磁碟暫時使用約 0.23 GiB（更新前會先寫一份約 0.06 GiB 的備份和現有的比對，相同就不會留下，比對時用的也是這些空間；SQLite 的暫存資料夾也在這個磁碟上，建立索引時的暫存檔最多約 0.11 GiB，完成或取消後歸還；更新過程寫在資料庫旁的暫存最多約 0.06 GiB，完成或取消後歸還；另外留 0.06 GiB 給系統），這個磁碟只有 0.06 GiB 可用。請在資料庫所在磁碟再釋放約 0.17 GiB 後再試。Work Intelligence 尚未修改資料庫，也沒有留下任何檔案。
>
> 【備份在另一顆磁碟、沒有可比對的備份（前檢）】
> 磁碟空間不足，無法安全更新資料庫：更新前的備份需要在備份資料夾所在磁碟使用約 0.12 GiB（含留給系統的 0.06 GiB），這個磁碟只有 0.06 GiB 可用。請在備份資料夾所在磁碟再釋放約 0.06 GiB 後再試。Work Intelligence 尚未修改資料庫，也沒有留下任何檔案。
>
> 【備份在另一顆磁碟、已有備份（前檢）】
> 磁碟空間不足，無法安全更新資料庫：更新前會先寫一份約 0.06 GiB 的備份和現有的比對，相同就不會留下；備份資料夾所在磁碟需要約 0.12 GiB（含留給系統的 0.06 GiB），這個磁碟只有 0.06 GiB 可用。備份資料夾裡已有 1 份這個資料庫的更新前備份，共約 0.06 GiB，不再需要的可以刪除。請在備份資料夾所在磁碟再釋放約 0.06 GiB 後再試。Work Intelligence 尚未修改資料庫，也沒有留下任何檔案。
>
> 【寫好副本後不夠（後檢）】
> 磁碟空間不足，無法安全更新資料庫：寫好更新前的備份後重新確認，更新需要在資料庫所在磁碟暫時使用約 0.23 GiB（SQLite 的暫存資料夾也在這個磁碟上，建立索引時的暫存檔最多約 0.11 GiB，完成或取消後歸還；更新過程寫在資料庫旁的暫存最多約 0.06 GiB，完成或取消後歸還；另外留 0.06 GiB 給系統），這個磁碟只有 0.06 GiB 可用。請在資料庫所在磁碟再釋放約 0.17 GiB 後再試。剛才寫的備份已經刪除，Work Intelligence 尚未修改資料庫，也沒有留下任何檔案。
>
> 【暫存資料夾的磁碟不夠】
> 磁碟空間不足，無法安全更新資料庫：更新建立索引時，SQLite 會在暫存資料夾（<暫存>）寫入暫存檔，最多約 0.11 GiB，完成或取消後歸還；加上留給系統的 0.06 GiB，需要約 0.17 GiB，這個磁碟只有 0.06 GiB 可用。請在暫存資料夾所在磁碟再釋放約 0.11 GiB 後再試。Work Intelligence 尚未修改資料庫，也沒有留下任何檔案。
>
> 【升級途中磁碟滿】
> 磁碟空間不足，資料庫更新沒有完成：更新需要的空間比資料庫所在磁碟目前可用的多（SQLite 的暫存資料夾 <暫存> 也在這個磁碟上）。更新已整個取消，資料庫仍是更新前的版本，沒有任何變更。更新前的備份（約 0.06 GiB）已保留；資料庫沒有變動時，下次更新會沿用這一份，不會多留一份；比對時會暫時多用約 0.06 GiB。請釋放資料庫所在磁碟的空間後再試。
>
> 【升級因其他原因沒有完成】
> Work Intelligence 無法安全完成資料庫升級；升級已整個取消，資料庫仍是更新前的版本，沒有任何變更（更新前的備份已保留；資料庫沒有變動時，下次更新會沿用這一份，不會多留一份）。請更新 Work Intelligence。

### 桌面 App（`packages/desktop-core/src/shell/i18n.ts`）

| 位置                   | 中文                                                                                                                                                                                           | 英文                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 磁碟空間不夠：標題     | 磁碟空間不夠更新資料庫                                                                                                                                                                         | Not enough disk space to update the database                                                                                                                                                                                                                                                                                      |
| 磁碟空間不夠：提示     | 更新前會先寫一份備份（已有相同資料的備份時會沿用那一份，不會多留一份），更新過程也需要暫存空間，完成或取消後歸還。請先釋放資料庫、備份資料夾與 SQLite 暫存資料夾所在磁碟的空間。               | The update first writes a backup (when a backup of the same data is already there, that one is used again and no extra one is kept) and also needs temporary space, which it gives back when it finishes or is cancelled. Free space on the disks that hold the database, the backups folder and SQLite's temporary folder first. |
| 更新沒完成、備份有保留 | 這次用的更新前備份留在備份資料夾，大小和資料庫差不多。同樣的資料再更新時會沿用這一份，不會多留一份；資料庫可以正常開啟後，可以在 Dashboard 的「專案 → 資料備份」刪除這份「資料庫遷移前」備份。 | The pre-update backup used by this attempt stays in the backups folder and is about as large as the database. An update of the same data uses it again and keeps no extra one. Once the database opens normally, you can delete that “Before database migration” backup under Projects → Data backup in the Dashboard.            |

## 四問

1. **從根因處理了嗎？** 是。根因是「狀態的名字取自和備份不同的位元組」，所以才需要整份讀進記憶體、封印、取不到名字時的另一條路。現在名字就是副本的內容，三者一起刪除（產品碼淨減）。M1 的根因是憑檔名認定備份，改在唯一的清單來源處理。M4 的觸發器依任務書不修。
2. **同類都找了嗎？** 找了，見「## 同類」與「## 欄位讀者」。
3. **能用式子嗎？** 用任務書的式子，沒有加條件。`planUpgradeSpace` 是一條式子、三個值：`H + max(b̂, b̂·[會留下] + T + J)`，後檢 b̂ = 0。
4. **有沒有為了過關動測試？** 沒有。改過的既有測試逐條列在上面。有兩次是測試擋下我寫錯的產品文字（固定句子在「無法確認」與「已升級」的狀態也說資料庫沒變），改的是文字。隨機歷史先前有 2 段失敗，原因是工具把「清掉被殺行程的暫存夾」算成刪備份；這和式子不符，所以改工具，並以新種子重跑整套。

## 同類

- 「名字可能是現用檔」：列出、沿用、清理、手動刪除、自動備份到期都從同一份清單拿名稱；不經清單的是使用者指定路徑的還原（原本就有 `pathsReferToSameFile`）與比較（本輪補上）。
- 只看檔名、不開檔的地方：desktop-core `last-backup.ts:30`、shared `database-path.ts:185`。會把現用檔的硬連結名稱當成備份顯示，但不會掉鎖或刪檔，這輪沒有改。
- 整份讀進記憶體：掃描測試確保產品碼沒有 `.serialize(`。

## 主張分級

| 主張                                                | 等級       | 依據                                                                                |
| --------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------- |
| 位元組相同則內容相同，所以沿用是安全的              | 推論       | 不依賴 SQLite 的任何保證                                                            |
| 同一狀態、同一版 SQLite 的 `VACUUM INTO` 位元組相同 | 實測       | 重試測試、500 段歷史；SQLite 文件沒有這項保證。若不成立，後果是多留一份，不是少一份 |
| 記憶體固定                                          | 實測       | 1,056 與 1,538 MiB 的峰值都在 124–128 MiB（Node）                                   |
| `J > b̂`，同一顆磁碟時比對不多要空間                 | 讀碼       | `journalBytesFor` 每頁多 24 位元組再加檔頭                                          |
| 開檔再關檔會掉同行程的鎖；stat 不會                 | 文件＋實測 | 見「前例搜尋紀錄」；m1                                                              |
| 換一版 SQLite，每版最多多留一份                     | 推論       | 檔頭記有版本號；沒有用兩個版本實測                                                  |

## 反例嘗試

| 嘗試                                                                                             | 結果                                                                                 |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| 現用路徑是連到備份的符號連結；備份名稱是現用檔的硬連結；各測沿用、清理、手動刪除、列出、自動到期 | 基準會掉鎖、刪檔或把它列為備份，本輪都擋下                                           |
| 備份裡改一個字母（`quick_check` 看不到）                                                         | 雜湊不同，另寫一份                                                                   |
| 比對讀完後，名字被換成另一個檔                                                                   | 不沿用，另寫一份                                                                     |
| 兩次嘗試之間資料改掉又改回                                                                       | 資料庫內容完全相同（含寫入計數）時沿用第一份                                         |
| 前檢通過、寫好副本後空間不夠                                                                     | 刪副本、拒絕，資料夾逐檔不變                                                         |
| 發佈前與提交前任一步被殺                                                                         | 歷史 0 失敗；殘留的暫存夾下次清掉                                                    |
| 清單列完到開檔之間，把名字換成現用檔                                                             | **打得破**，但要剛好在那幾毫秒內換名；沒有辦法同時「確認」又「不開檔」，列為已知限制 |

## 與前例的差異

| 前例                                 | 差異                                                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| SQLite `VACUUM INTO`                 | 文件只說副本內容相同，沒說位元組可重現。本案只把位元組相同用在「少留一份」，不用在安全上                         |
| Litestream（快照帶校驗碼）           | 它把校驗碼另存在副本的格式裡；本案不另存，現場重算，所以沒有「記錄與檔案不一致」的狀況，代價是每次重試多讀一次檔 |
| Zotero、Jellyfin、Sonarr、pg_upgrade | 顧問意見已逐項比較，本輪採同一結論：它們認的是目標版本或時間，本案認內容；沒有提交就不刪                         |

## 前例搜尋紀錄

- [SQLite：VACUUM](https://www.sqlite.org/lang_vacuum.html)：`VACUUM INTO` 是線上備份 API 的替代；沒有承諾位元組可重現。
- [SQLite：How To Corrupt](https://www.sqlite.org/howtocorrupt.html) §2.2：`close()` 會取消同行程對該檔的所有 POSIX 鎖。
- [Litestream：How it works](https://litestream.io/how-it-works/)：快照與校驗碼。
- 找過行動端資料庫函式庫升級前備份的沿用做法，沒有找到可比的資料。
- 顧問意見裡的其他前例沒有重查原文。

## 已知行為與限制

- 重試要暫時多一份備份的空間。同一顆磁碟時不會多要（被升級本身的需求蓋過）；備份在另一顆磁碟時，那顆要放得下一份。
- 實際使用時，每次寫入都會累加資料庫裡的計數。使用者把值改回原樣，資料庫仍是另一個狀態，會多留一份備份；提交後照樣收回到 2 份。
- 後檢對只放備份的磁碟也要求剩 64 MiB。
- 備份資料夾不能寫、但已有同狀態備份時，升級會停在備份失敗（和起點相同；讀碼看，基準會直接沿用）。
- 檔案系統不給檔案編號（ino 為 0）時不排除，行為同基準。
- 同一顆磁碟的訊息不建議刪更新前備份。若已有兩份，刪較舊那份其實能騰出空間；訊息只是不提，沒有說錯。
- Windows 沒有建立符號連結的權限時，只略過符號連結那幾條，略過原因會寫出來；硬連結的測試各平台都跑。

## 未查

- 沒有用兩個不同版本的 SQLite 實際交替重試（Electron 內含 3.54.1），「每版最多多留一份」是推論。
- 1.5 GiB 加記憶體上限只在 Linux 量；macOS 沒有量記憶體，也沒有跑超過 1 GiB 的測試。
- 檔案編號為 0 的檔案系統沒有實測。
- 沒有開桌面 App 實際操作一次更新；桌面 App 的文字由單元測試涵蓋，Electron 只用它的執行環境跑儲存層。
- M4（schema 43 以前且有孤兒 Session）依任務書不修，只確認行為不變。
- 顧問意見裡的其他前例沒有重查原文。
- 量測用的暫存資料庫（約 15 GB）沒有刪除，留在這個容器裡，容器回收時一起消失；沒有推到任何地方。
