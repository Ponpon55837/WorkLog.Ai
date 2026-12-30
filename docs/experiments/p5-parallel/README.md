# 第五階段：搬移與分卡，換一個基準重做

`report.md` 是完整報告，量在 `c69eb4e8cd85d59cefd1b2cd6eea93ba05acb2b7`。第一波開工前要準備什麼、哪些不能同時，看 `before-wave-1.md`。這個資料夾放的是重做它的工具；搬移後的產品檔不在這裡，重做一次就有。

## 一個指令

```
node docs/experiments/p5-parallel/redo.mjs <提交> [--into <資料夾>] [--tests | --all-tests]
```

- 要先有：Node 26.15.1、pnpm、含完整歷史的 checkout（補丁要用舊基準的檔案做三方合併，淺層 clone 不行）。
- 它在自己的兩棵 worktree 裡做：`base`（原樣）與 `moved`（搬完）。只在 `moved` 本地提交兩次，不推送、不動目前的分支。再跑一次會從頭來。**同名的兩棵 worktree 會先被移除**，手改過的要先存走。
- 預設放在 repo 旁邊的 `p5-<提交前 9 碼>`。做完用 `git worktree remove --force` 移除那兩棵。

| 步驟 | 做什麼 | 實測 |
| --- | --- | ---: |
| 準備 | 套 `tools.patch`、`prepare.patch`，裝套件，建兩棵樹 | 約 50 秒 |
| 分類 | `new-files.mjs`：每個檔都要在 `table.tsv` 有資料夾 | 1 秒內 |
| 搬移 | 搬檔與改寫、核對、修正剩下的、排版、重建 | 約 95 秒 |
| 檢查 | 型別、lint、格式、未用匯出、邊界、`cards.md`、`first-wave.md`，同時跑 | 約 2 分 |
| `--tests` | `layout-tests.txt` 的 19 檔，兩棵樹都跑，列出只在搬後紅的 | 約 3 分 |
| `--all-tests` | 搬後跑整套 storage、mcp、server 與 scripts；紅的檔到 `base` 再跑，只在搬後紅的再單獨跑一次，分出負載造成的 | 約 62 分（storage 50、mcp 6、server 5） |

連同 `--tests` 整趟 453 秒，不含測試約 4.5 分。時間在 4 核心、套件已在本機快取的容器量得。結果在 `<資料夾>/logs`，摘要是 `summary.txt`，分卡是 `<資料夾>/cards.md`。

## 要人看的地方

腳本遇到要人決定的事會停下並印 `STOP`，要人看一眼的印 `LOOK`。

| 情況 | 人要做的事 |
| --- | --- |
| `every file has a folder` 停下 | 有新檔。`logs/new-files.tsv` 每檔一列，附它讀寫的表、誰用它、它用誰。選好資料夾，把那列加進 `table.tsv`，重跑 |
| `rows whose file is gone` | 檔案已刪或改名。改名的要改 `table.tsv` 的檔名 |
| `prepare` 紅 | 量測工具被改過，三方合併有衝突。在 `moved` 看衝突，更新 `prepare.patch` |
| `verify` 紅 | 看 `verify.log`。只有 `version-rank-scan.test.ts -> row-versions.ts 1 -> 0` 是已知誤報（那是說明文字裡的檔名）；其他都要查 |
| `repair` 有 `LOOK … 0` | 那個測試或文件的寫法變了，規則沒對到。改 `after-move.mjs` 的規則 |
| `LOOK … which is now …` | 有腳本自己組路徑載入建置檔，還指著舊位置。改用 `built-storage.mjs` |
| 只在搬後紅的測試 | 多半是新寫死的位置。改測試的位置，不改行為的期望值，並把規則加進 `after-move.mjs` |
| 每次都要看 | `table.tsv` 的分類、`cards.md` 裡 `session-paths.ts` 那張（要先設計）、公開欄位的裁定（`cards.mjs` 的 `PUBLIC`） |
| `red once after the move, green when run alone` | 負載造成的，不是搬移。同一個測試每次都出現才要查 |

`--tests` 只跑已知跟位置有關的 19 檔。它**不能取代**整套：新的測試也可能寫死位置，合併前要跑一次 `--all-tests`。結果在 `logs/tests.txt`。

## 檔案

| 檔 | 內容 |
| --- | --- |
| `table.tsv` | 分類輸入：檔名與資料夾，299 列 |
| `tools.patch` | 新檔：搬移工具、邊界檢查與它們的測試 |
| `prepare.patch` | 搬移前就能改的：量測工具依檔名找檔、兩個測試認得子資料夾、呼叫點的鍵、掃描器不收的逗號連接 |
| `after-move.mjs` | 搬移後才能改的測試與文件，位置由搬完的樹推出 |
| `cards.mjs` | 產生分卡：20 張提供者卡、59 張讀取卡、波數與每條的長度 |
| `first-wave.mjs <搬完的樹> <cards.md>` | 逐個符號量：放進合規的新家會多出什麼違規；另列低層讀高層的欄位（約 10 秒）。`redo.mjs` 會跑它 |
| `new-files.mjs` | 還沒分類的檔與線索 |
| `split-core.mjs` | core 的 `index.ts` 拆成 7 個檔；分類輸入是檔頭的 `WORDS`。不在 `redo.mjs` 裡，另外跑：`node …/split-core.mjs <樹>` |
| `cards/*.patch` | 四張示範卡，套在搬完的樹上：先 `1-*`，再 `2-*`，用 `git apply` |
| `prove/inverse.mjs <樹> <提交>` | 讀取卡：把公布的欄位代回，每個敘述要跟那個提交相同（0.4 秒） |
| `prove/call-site-keys.mjs <樹>` | SQL 呼叫點的鍵，兩棵樹各跑一次用 `diff` 比（約 9 秒） |
| `prove/exports.mjs <樹甲> <樹乙> <core 或 storage>` | 兩份建置的公開介面相同（約 3 秒） |

## 17 個紅測試的修法

`prepare.patch` 修 equivalence-endpoint 用的量測工具、`project-data-fields`、`result-reason-text`；`after-move.mjs` 修其餘：backup-identity 資料夾裡每支自己載入建置檔的腳本、`window-registry` 的文件表格、`finalize-drawings` 的鍵、`page-anchors`、`deletion-record`、`search-columns`、`backup-identity` 的兩個路徑，以及 `write-callers`、`row-versions`、`query-contract-inventory` 三份清單的排序。都只改位置與順序，沒有放寬期望。

## 重跑紀錄

| 基準 | 結果 |
| --- | --- |
| `c69eb4e8cd85d59cefd1b2cd6eea93ba05acb2b7` | 搬完的樹與報告當時手工修好的樹只差介面示範卡；346 筆、20＋59 張卡都相同；型別、lint、格式、未用匯出全過。這次是在下面那條規則加入之前跑的，沒有加 `--tests` |
| `1afae5aa75cc45a6fc1453fc30b20414f407689e`（多 78 個提交） | 分類表與補丁不必改。筆數與分卡同上，靜態檢查全過。第一次有 1 個測試只在搬後紅：新檔 `matrix.mjs` 用同樣寫法寫死建置位置，所以把逐檔的補丁改成掃整個 `tests/backup-identity` 的規則。重跑後只在搬後紅的是 0，兩邊都紅的 3 個是基準原有（`call-sites` 1、`query-contract-inventory` 2） |
| `0ffbd3907cd6656b580cecd7159d0fe996822692`（再多 14 個提交） | 有 4 個新檔，在分類那步停下，全部歸 `platform` 後一次跑完。筆數與分卡同上，靜態檢查全過。`--all-tests` 共 3,968 秒：**只在搬後紅的 0 個**，負載造成的 0 個，兩邊都紅的 7 個（下表） |

`0ffbd3907cd6656b580cecd7159d0fe996822692` 搬後的整套結果：

| 套件 | 通過 | 紅 | 略過 |
| --- | ---: | ---: | ---: |
| storage | 11,109 | 7 | 11 |
| mcp | 1,873 | 0 | 2 |
| server | 1,918 | 0 | 15 |
| scripts | 478 | 0 | 0 |

基準本來就紅的 7 個：`call-sites` 1、`query-contract-inventory` 2、`report-agent-bytes` 4。失敗訊息在兩棵樹相同，只差檔案的資料夾；`call-sites` 的 1,293 個呼叫點鍵另外比過，拿掉資料夾後只差 1 個：`missing-parents.ts` 的逗號連接，是 `prepare.patch` 刻意改寫的。略過的都是測試自己的條件（Windows、root 身分、sqlite 編譯選項等），所以搬移對 Windows 專屬測試的影響沒有驗到。

`first-wave.mjs` 是在那次整趟之後才接進 `redo.mjs` 的，單獨在那棵搬完的樹上跑過；接好後沒有再跑整趟。

報告之後補驗到的：core 拆檔後建置通過，介面 0 差異，core 測試 400 項全過（報告的「未查」寫當時沒記下通過數）。

報告漏掉、這裡已補的：`tests/backup-identity/still-usable.mjs` 也寫死建置位置。它是手動執行的腳本，沒有測試會紅，報告的 diff (a) 沒有改到它。
