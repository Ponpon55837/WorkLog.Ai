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
| `--tests` | `layout-tests.txt` 的 19 檔，兩棵樹各跑一次，紅的集合要完全相同 | 約 4 分 |
| `--all-tests` | 整套 storage、mcp、server 與 scripts，兩棵樹各跑一次 | 估約 2 小時（搬後那棵實測 62 分；兩棵都跑還沒實測） |

連同 `--tests` 整趟 510 秒，不含測試約 4.5 分。時間在 4 核心、套件已在本機快取的容器量得。結果在 `<資料夾>/logs`，摘要是 `summary.txt`，分卡是 `<資料夾>/cards.md`。

## 要人看的地方

**只有每一步都綠才以 0 結束。** 有紅就以非 0 結束，最後列出是哪幾步。紅的測試要與基準當場跑出的完全相同，多一個、少一個都算紅；相同時逐一列出。遇到要人決定的事會停下，要人看一眼的印 `LOOK`。同一個資料夾一次只能跑一趟，第二趟會直接停下；上一趟被中斷留下的鎖會移除並印出來。

| 情況 | 人要做的事 |
| --- | --- |
| `every file has a folder` 停下 | 有新檔。`logs/new-files.tsv` 每檔一列，附它讀寫的表、誰用它、它用誰。選好資料夾，把那列加進 `table.tsv`，重跑 |
| `rows whose file is gone` | 檔案已刪或改名。改名的要改 `table.tsv` 的檔名 |
| `prepare` 紅 | 量測工具被改過，三方合併有衝突。在 `moved` 看衝突，更新 `prepare.patch` |
| `verify` 紅 | 有參照指到別的檔，看 `verify.log` |
| `same code` 紅 | 有產品檔的程式變了，不只是路徑，或被搬的檔用了 `import.meta`、`__dirname`。看 `same-code.txt`。程式檔真的存著路徑的，逐檔列進 `prove/same-code.mjs` 的 `EXCEPT` 並寫理由 |
| `boundaries` 紅 | 搬移提交多出跨領域存取，或有檔沒有分類、有匯入跟不到。看 `boundaries.txt` |
| `repair` 有 `LOOK … 0` | 那個測試或文件的寫法變了，規則沒對到。改 `after-move.mjs` 的規則 |
| `LOOK … which is now …` | 有腳本自己組路徑載入建置檔，還指著舊位置。改用 `built-storage.mjs` |
| `LOOK after`（只在搬後紅） | 多半是新寫死的位置。改測試的位置，不改行為的期望值，並把規則加進 `after-move.mjs` |
| 每次都要看 | `table.tsv` 的分類、`cards.md` 裡 `session-paths.ts` 那張（要先設計） |
| `LOOK before`（只在搬前紅） | 搬移讓一個紅的測試變綠，原因要說得出來。先看那個測試在 `base` 的失敗訊息 |
| `cannot tell which tests of … fail` | 這一輪沒有可信的報告：沒寫出、寫到一半、少了測試檔，或程序失敗但報告裡沒有失敗項目。不能當成綠。看同名的 `.log`，重跑 |

`--tests` 只跑已知跟位置有關的 19 檔。它**不能取代**整套：新的測試也可能寫死位置，合併前要跑一次 `--all-tests`。結果在 `logs/tests.txt`。

## 檔案

| 檔 | 內容 |
| --- | --- |
| `table.tsv` | 分類輸入：檔名與資料夾，299 列 |
| `tools.patch` | 新檔：搬移工具、邊界檢查與它們的測試 |
| `prepare.patch` | 搬移前就能改的：量測工具依檔名找檔、兩個測試認得子資料夾、呼叫點的鍵 |
| `after-move.mjs` | 搬移後才能改的測試與文件，位置由搬完的樹推出 |
| `cards.mjs` | 產生分卡：20 張提供者卡、59 張讀取卡、波數與每條的長度 |
| `first-wave.mjs <搬完的樹> <cards.md>` | 逐個符號量：放進合規的新家會多出什麼違規；另列低層讀高層的欄位（約 10 秒）。`redo.mjs` 會跑它 |
| `new-files.mjs` | 還沒分類的檔與線索 |
| `split-core.mjs` | core 的 `index.ts` 拆成 7 個檔；分類輸入是檔頭的 `WORDS`。不在 `redo.mjs` 裡，另外跑：`node …/split-core.mjs <樹>` |
| `cards/*.patch` | 四張示範卡，套在搬完的樹上：先 `1-*`，再 `2-*`，用 `git apply` |
| `test-run.mjs` | 跑一次測試，只信這一輪寫出的完整報告；`redo.mjs` 用它 |
| `trials/*.patch` | 三項試做與清單裡的檔名，在 `0ffbd3907cd6656b580cecd7159d0fe996822692` 搬完的樹上依編號套。結果在 `before-wave-1.md` |
| `uncounted.txt` | 裁定不計的 53 筆，逐筆列名：17 筆 wiring、36 筆 platform 與 base 的動態表名 |
| `prove/stale-report.mjs` | 上一輪留下綠燈報告、這一輪中斷時，會停下而不是讀到舊的（用替身程序，約 1 秒） |
| `prove/same-code.mjs <搬前> <搬後>` | 搬移沒有改行為。兩棵樹進（資料夾或 `<repo>@<提交>`）、差異清單出。每個檔一對一，程式檔逐個 token 相同；匯入、`package.json`、打包設定、`.json`、`.sql` 指到的檔經對照後要相同，其餘位元組相同（約 9 秒）。不含 `docs`、`scripts`、`tests`、`tools` 與 bench。`redo.mjs` 會跑它 |
| `review/proof-plants.mjs <建置過的樹>` | 23 種植入差異（獨立審查的 17 種，加上 `import.meta`、`package.json`、`.sql`），都要被上一支或測試報告的判讀抓到；其中 2 個只改路徑的對照要綠（約 20 秒） |
| `review/boundary-plants.mjs <建置過的樹> [--checker=<模組>]` | 獨立審查的 54 種植入，問邊界檢查。還有答錯的，見下 |

## 17 個紅測試的修法

`prepare.patch` 修 equivalence-endpoint 用的量測工具、`project-data-fields`、`result-reason-text`；`after-move.mjs` 修其餘：backup-identity 資料夾裡每支自己載入建置檔的腳本、`window-registry` 的文件表格、`finalize-drawings` 的鍵、`page-anchors`、`deletion-record`、`search-columns`、`backup-identity` 的兩個路徑，以及 `write-callers`、`row-versions`、`query-contract-inventory` 三份清單的排序。都只改位置與順序，沒有放寬期望。

## 邊界檢查怎麼判斷「新增」

`check.mjs --against <提交> --table table.tsv`，約 8 秒，兩邊各掃一次。比較對象是 `HEAD` 與那個提交的共同祖先。

- 一個元素＝（來源領域、目標表或目標領域、讀／寫／值匯入／型別匯入），數量＝原始碼裡的使用次數。
- 綠 ⟺ 每個元素的數量都沒有比較多，而且（來源領域、目標表.欄位）的集合沒有新成員。換檔名、改寫句子不影響數量。
- 匯入以名字計；`import *` 與 `export *` 展開成名字。`SELECT *` 展開成欄位；看不出欄位的洞仍記成 `.*`。
- 不計的 53 筆（wiring、platform 與 base 的動態表名）在同一個比較裡，多一次就紅。
- 分類由同一張表決定，搬前搬後都用它。檔案換領域要在表的第三欄寫理由；從 platform 或 assembly 移出（變嚴）會自動過，並印出來。
- 沒給比較對象、兩邊都是空的：紅。沒有分類的檔、不是 `.ts` 的檔、跟不到的匯入：紅。

`0ffbd3907cd6656b580cecd7159d0fe996822692` 的搬移提交：兩邊都是 315 筆、382 次使用、122 個欄位，新增 0。

**346 變成 315 的差異：**

| 差異 | 筆數 | 原因 |
| --- | ---: | --- |
| 少 | 31 | 裁定 2：`sessions.title`、`knowledge.title` 是公開欄位 |
| 多 | 1 | `outstanding-cleanup-service.ts` 讀 `evidence.reference`。讀取寫在 `WITH` 裡，原本被當成觸發器做的而漏掉 |
| 少 | 1 | `report-synthesis-service.ts` 讀 `raw_snapshots.*`。`*` 展開成實際欄位，那幾欄原本就各有一筆 |

**這個規則照設計不判的：** 同一領域少一次讀取、又多一次讀同一張表已讀過的欄位，數量相同就是綠。

**還沒換掉的：** SQL 讀寫哪些欄位，目前仍由文字判讀，所以 54 種植入還有 19 種答錯（16 漏、3 誤報）。兩種換法的量測在 `before-wave-1.md` 最後一節，等裁定。

## 重跑紀錄

| 基準 | 結果 |
| --- | --- |
| `c69eb4e8cd85d59cefd1b2cd6eea93ba05acb2b7` | 搬完的樹與報告當時手工修好的樹只差介面示範卡；346 筆、20＋59 張卡都相同；型別、lint、格式、未用匯出全過。這次是在下面那條規則加入之前跑的，沒有加 `--tests` |
| `1afae5aa75cc45a6fc1453fc30b20414f407689e`（多 78 個提交） | 分類表與補丁不必改。筆數與分卡同上，靜態檢查全過。第一次有 1 個測試只在搬後紅：新檔 `matrix.mjs` 用同樣寫法寫死建置位置，所以把逐檔的補丁改成掃整個 `tests/backup-identity` 的規則。重跑後只在搬後紅的是 0，兩邊都紅的 3 個是基準原有（`call-sites` 1、`query-contract-inventory` 2） |
| `0ffbd3907cd6656b580cecd7159d0fe996822692`（再多 14 個提交） | 有 4 個新檔，在分類那步停下，全部歸 `platform` 後一次跑完。筆數與分卡同上，靜態檢查全過。`--all-tests` 共 3,968 秒：**只在搬後紅的 0 個**，單跑未重現的 0 個，兩邊都紅的 7 個（下表） |

`0ffbd3907cd6656b580cecd7159d0fe996822692` 搬後的整套結果：

| 套件 | 通過 | 紅 | 略過 |
| --- | ---: | ---: | ---: |
| storage | 11,109 | 7 | 11 |
| mcp | 1,873 | 0 | 2 |
| server | 1,918 | 0 | 15 |
| scripts | 478 | 0 | 0 |

基準本來就紅的 7 個：`call-sites` 1、`query-contract-inventory` 2、`report-agent-bytes` 4。失敗訊息在兩棵樹相同，只差檔案的資料夾；`call-sites` 的 1,293 個呼叫點鍵另外比過，拿掉資料夾後只差 1 個：`missing-parents.ts` 的逗號連接，是當時的 `prepare.patch` 刻意改寫的（現在已不改這句，產品檔 0 差異）。略過的都是測試自己的條件（Windows、root 身分、sqlite 編譯選項等），所以搬移對 Windows 專屬測試的影響沒有驗到。

判定換成現在的做法之後，在同一個基準加 `--tests` 重跑：510 秒，以 0 結束。1,364 個檔（搬了 299 個）0 差異，跨領域存取新增 0；紅的測試兩邊相同，各 3 個（`call-sites` 1、`query-contract-inventory` 2）。整套沒有重跑，等正式基準。

`first-wave.mjs` 接進 `redo.mjs` 之後，在同一個基準不加測試再跑過整趟：263 秒，全過。

**更早那趟整套的報告是該輪寫的嗎？** 是。當時的 `redo.mjs` 沒有先刪舊報告，所以事後逐項核對：結果資料夾是那趟開始時（05:10:21 UTC）才建立的，5 份報告都在它之後第一次寫出，報告裡的開始時間接在前一步的結束時間後；四個套件報告的測試檔（698、154、135、26）與測試程式列出的檔名逐一相同；兩份以失敗結束的 storage 報告各有 7 個失敗項目，其餘三份是 0 失敗、正常結束。更早的 `1afae5aa75cc45a6fc1453fc30b20414f407689e` 那趟用過同一個資料夾，但兩份報告裡的開始時間都屬於後一次。

報告之後補驗到的：core 拆檔後建置通過，介面 0 差異，core 測試 400 項全過（報告的「未查」寫當時沒記下通過數）。

報告漏掉、這裡已補的：`tests/backup-identity/still-usable.mjs` 也寫死建置位置。它是手動執行的腳本，沒有測試會紅，報告的 diff (a) 沒有改到它。
