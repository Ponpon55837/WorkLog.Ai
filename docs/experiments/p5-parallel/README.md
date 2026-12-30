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
| 檢查 | 型別、lint、格式、未用匯出、邊界、`cards.md`、`first-wave.md`、`waves.md`，同時跑 | 約 3 分 |
| `--tests` | `layout-tests.txt` 的 19 檔，兩棵樹各跑一次，紅的集合要完全相同 | 約 4 分 |
| `--all-tests` | 整套 storage、mcp、server 與 scripts，兩棵樹各跑一次 | 估約 2 小時（搬後那棵實測 62 分；兩棵都跑還沒實測） |

連同 `--tests` 整趟 605 秒。時間在 4 核心、套件已在本機快取的容器量得。結果在 `<資料夾>/logs`，摘要是 `summary.txt`，分卡是 `<資料夾>/cards.md`，哪些能同時做是 `<資料夾>/waves.md`。

## 要人看的地方

**只有每一步都綠才以 0 結束。** 有紅就以非 0 結束，最後列出是哪幾步。紅的測試要與基準當場跑出的完全相同，多一個、少一個都算紅；相同時逐一列出。遇到要人決定的事會停下，要人看一眼的印 `LOOK`。同一個資料夾一次只能跑一趟，第二趟會直接停下；上一趟被中斷留下的鎖會移除並印出來。

| 情況 | 人要做的事 |
| --- | --- |
| `every file has a folder` 停下 | 有新檔。`logs/new-files.tsv` 每檔一列，附它讀寫的表、誰用它、它用誰。選好資料夾，把那列加進 `table.tsv`，重跑 |
| `rows whose file is gone` | 檔案已刪或改名。改名的要改 `table.tsv` 的檔名 |
| `prepare` 紅 | 量測工具被改過，三方合併有衝突。在 `moved` 看衝突，更新 `prepare.patch` |
| `verify` 紅 | 有參照指到別的檔，看 `verify.log` |
| `same code` 紅 | 有產品檔的程式變了，不只是路徑，或被搬的檔用了 `import.meta`、`__dirname`。看 `same-code.txt`。程式檔真的存著路徑的，逐檔列進 `prove/same-code.mjs` 的 `EXCEPT` 並寫理由 |
| `boundaries` 紅 | 搬移提交多出跨領域存取，或有檔沒有分類、有匯入跟不到。看 `boundaries.txt`。寫著 `SQL that neither the source nor ran.json shows` 的，照下面「看不到的 SQL」重錄 |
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
| `cards.mjs` | 產生分卡：搬符號的卡（S）與改用法的卡（R） |
| `waves.mjs <搬完的樹> <cards.md> <first-wave.md> [<甲.ts>+<乙.ts> …]` | 由寫入檔集合與先後算出哪些卡能同時做、幾波、要多久。後面給檔名對時，只答那幾對能不能同時與原因。`redo.mjs` 會跑它 |
| `first-wave.mjs <搬完的樹> <cards.md>` | 逐個符號量：放進合規的新家會多出什麼違規；另列低層讀高層的欄位（約 10 秒）。`redo.mjs` 會跑它 |
| `new-files.mjs` | 還沒分類的檔與線索 |
| `split-core.mjs` | core 的 `index.ts` 拆成 7 個檔；分類輸入是檔頭的 `WORDS`。不在 `redo.mjs` 裡，另外跑：`node …/split-core.mjs <樹>` |
| `cards/*.patch` | 四張示範卡，套在搬完的樹上：先 `1-*`，再 `2-*`，用 `git apply` |
| `test-run.mjs` | 跑一次測試，只信這一輪寫出的完整報告；`redo.mjs` 用它 |
| `trials/*.patch` | 三項試做與清單裡的檔名，在 `0ffbd3907cd6656b580cecd7159d0fe996822692` 搬完的樹上依編號套。結果在 `before-wave-1.md` |
| `uncounted.txt` | 逐筆列名、只減不增的：25 筆共用檔、17 筆 wiring、6 筆 `store.ts` 自己的 SQL、4 個跨領域的觸發器、298 筆 platform 的用法、126 句看不到的 SQL |
| `prove/stale-report.mjs` | 上一輪留下綠燈報告、這一輪中斷時，會停下而不是讀到舊的（用替身程序，約 1 秒） |
| `prove/same-code.mjs <搬前> <搬後>` | 搬移沒有改行為。兩棵樹進（資料夾或 `<repo>@<提交>`）、差異清單出。每個檔一對一，程式檔逐個 token 相同；匯入、`package.json`、打包設定、`.json`、`.sql` 指到的檔經對照後要相同，其餘位元組相同（約 9 秒）。不含 `docs`、`scripts`、`tests`、`tools` 與 bench。`redo.mjs` 會跑它 |
| `review/proof-plants.mjs <建置過的樹>` | 23 種植入差異（獨立審查的 17 種，加上 `import.meta`、`package.json`、`.sql`），都要被上一支或測試報告的判讀抓到；其中 2 個只改路徑的對照要綠（約 20 秒） |
| `review/boundary-plants.mjs <建置過的樹> [--checker=<模組>]` | 58 種植入，問邊界檢查：獨立審查的 54 種，加上 4 種試做時才發現的。現在答錯 0（約 30 秒） |
| `review/runtime-plants.mjs <建置過的樹> --checker=review/runtime-checker.mjs` | 獨立審查的執行期植入 20 列，問同一套判讀。答錯 0；其中 6 列的答案照設計與審查原稿不同，理由寫在檔裡的 `DESIGN` |
| `review/second-plants.mjs <建置過的樹>` | 第二輪獨立審查的 41 列，原樣放進來。答錯 0（約 30 秒） |

## 17 個紅測試的修法

`prepare.patch` 修 equivalence-endpoint 用的量測工具、`project-data-fields`、`result-reason-text`；`after-move.mjs` 修其餘：backup-identity 資料夾裡每支自己載入建置檔的腳本、`window-registry` 的文件表格、`finalize-drawings` 的鍵、`page-anchors`、`deletion-record`、`search-columns`、`backup-identity` 的兩個路徑，以及 `write-callers`、`row-versions`、`query-contract-inventory` 三份清單的排序。都只改位置與順序，沒有放寬期望。

## 邊界檢查怎麼判斷「新增」

`check.mjs --against <提交> --table table.tsv`，單獨跑約 42 秒，兩棵樹都在內。比較對象是 `HEAD` 與那個提交的共同祖先。

- 一個元素＝（來源領域、目標表或目標領域、讀／寫／值匯入／型別匯入），數量＝原始碼裡的使用次數。
- 綠 ⟺ 每個元素的數量都沒有比較多，（來源領域、目標表.欄位）的集合沒有新成員，而且沒有新的「看不到的 SQL」。換檔名、改寫句子不影響數量。
- 匯入以名字計；`import *` 與 `export *` 展開成名字。
- 分類由同一張表決定，搬前搬後都用它。檔案換領域要在表的第三欄寫理由；從 platform 或 assembly 移出（變嚴）會自動過，並印出來。
- 沒給比較對象、兩邊都是空的：紅。沒有分類的檔、不是 `.ts` 的檔、跟不到的匯入：紅。

### SQL 讀寫什麼，由 SQLite 回答

1. `call-sites.mjs` 找出每個把 SQL 交給 SQLite 的呼叫（1,272 個，其中 107 個看不到）。
2. 由原始碼算出它可能收到的每一句；算不出的查 `ran.json`，也就是測試執行時實際收到的句子。914 個由原始碼算出，251 個由 `ran.json` 得到。
3. 每一句交給 SQLite 編譯，用 `setAuthorizer` 讀出表與欄位。`SELECT *` 就是當時的每一欄。
4. 每一欄歸給寫出那個欄位名（或整張表的 `*`）的檔；沒有人寫欄位名時，歸給寫出表名的檔。base 的共用函式收到表名或條件時，歸給傳入的那個檔。一個呼叫會收到幾個檔的句子時，逐句分開判斷。
   別人用 base 的函式做出、由表的主人公布的條件，算主人的。同名但不是那張表的欄位（`AS 名稱`、子查詢的欄位）不算。
5. 資料庫結構裡的觸發器，做的事歸它所在的表，不歸觸發它的句子。程式新建的觸發器與 view 會真的建起來用一次，內文做的事算寫它的檔。

### 看不到的 SQL

看不到的現在有 126 句，逐筆列在 `uncounted.txt`，不讓基準變紅；**比次數，多一句就紅**，和原有的一模一樣也算：

| 種類 | 句數 |
| --- | ---: |
| 呼叫：原始碼算不出，`ran.json` 也沒有 | 107（platform 60、其他 47） |
| 片段：句子知道，但原始碼裡有一段寫到表名或欄位名，沒有任何句子含有它 | 15 |
| 文字：是 SQL，但沒有呼叫用它 | 4 |

其中 46 句全是 platform 自己寫的，另外 80 句寫在 `cards.md` 的最前面，附上對應的卡與可能讀到的欄位。數量比上一版的 70 多，是因為現在也列片段，也列 platform 自己的句子。

`ran.json` 的鍵是「組成這句 SQL 的所有原始碼」的雜湊，所以句子一改就查不到，不會拿到舊答案。這時有兩條路：把 SQL 寫成原始碼看得出來的樣子，或重錄：

```
mkdir <空資料夾>
RAN_OUT=<空資料夾> node_modules/.bin/vitest run --config scripts/storage-boundaries/record.config.ts <跑到那句的測試檔>
node scripts/storage-boundaries/ran.mjs <空資料夾> . <table.tsv>
```

沒有改到的句子會留著，所以只要跑相關的幾支。實測：三項試做套上後有 10 句要重錄，挑 26 支測試、3 分鐘，剩 2 句還要再挑別的測試。整套 storage 錄一次約 78 分鐘。

`ran.json` 是 0.73 MB。同一個呼叫裡只差名字的句子，存成一個樣板加各句的名字（原本 1.13 MB；逐句還原比對過，內容相同）。剩下的句子結構不同，不再硬壓。

### 現在的筆數

`0ffbd3907cd6656b580cecd7159d0fe996822692` 的搬移提交：兩邊都是**要清的 188 筆**、另列的 wiring 17 筆、共用檔 25 筆與 platform 298 筆、126 句看不到，新增 0。報表第一行就是要清的筆數，也等於 `cards.md` 裡各卡的合計；各卡合計對不上時，`cards.mjs` 會停下。下面的 346、315、234、209 與 205 都還含那 17 筆 wiring。

**209 → 205（第二輪審查之後）：** 少的 4 筆是 `sessions.verification_json`，由 `knowledge-page-state.ts`、`report-lists.ts`、`report-service.ts`、`report-synthesis-service.ts` 使用。那個條件是 work-record 公布的，所以算主人的。要清的因此由 192 變 188。

**346 → 315（裁定 2 與展開 `*`）：** 少 31 筆是 `sessions.title`、`knowledge.title` 公開；多 1 筆是寫在 `WITH` 裡、原本漏掉的 `evidence.reference`；少 1 筆是 `raw_snapshots.*` 展開後與原有的重複。

**315 → 234（換成現在的判讀），再把共用檔 25 筆移到另一行，成為 209：** 相同的 161 筆，消失 154 筆，多出 73 筆。

| 差異 | 筆數 | 原因 |
| --- | ---: | --- |
| 少 | 64 | 動態表名。現在算得出實際的表，算不出的列進「看不到」 |
| 少 | 42 | `sessions.*` 這類記法。舊判讀看不出欄位就記整張表；現在是實際的欄位 |
| 少 | 34 | 舊判讀認錯：同名欄位屬於別的表，或讀的是主人公布的欄位 |
| 少 | 8 | `session-parts.ts` 讀 Knowledge。欄位清單寫在 `session-record-codecs.ts`，改記在那裡（下面多的 6 筆；另 2 筆是認錯） |
| 少 | 6 | **仍然存在**，但那幾句現在看不到：`graph-builder.ts` 3、`attention-streams.ts` 3（呼叫在 `attention-sources.ts`）。`cards.md` 最前面那張表會列出這幾句與欄位；`attention-sources.ts` 沒有卡，標成「先看要不要開卡」 |
| 多 | 43 | base 的共用檔讀寫領域的表，原本記成動態表名 |
| 多 | 11 | `store.ts` 自己的 SQL，原本沒有掃 |
| 多 | 6 | `session-record-codecs.ts`，見上 |
| 多 | 13 | 原本漏掉的讀取：`void-impact.ts` 7，另外 6 個檔各 1 |

### 共用檔 25 筆

職責就是走遍每張表的 base 檔，不算進要清的數，但報表另列一行，而且只減不增。它們自成一組來比：共用檔少一次，不能讓 base 的別的檔多一次。名單與理由寫在 `scan.mjs` 的 `SHARED`。

| 檔 | 筆數 | 為什麼屬於這一類 |
| --- | ---: | --- |
| `stored-times.ts` | 19 | 依 core 的清單，讓每張表的每個時間欄位都是同一種寫法 |
| `project-data-fields.ts` | 4 | 說明專案資料檔帶的每張表、每個欄位是什麼 |
| `sqlite-fts.ts` | 1 | 清空任何一張交給它的全文索引表，並保留那張表的設定 |
| `database-open.ts` | 1 | 對檔案裡的第一張普通表試寫，證明真的拿到寫入鎖；哪張表都一樣 |

`stored-value-limits.ts`（13）不在這一類：它只讀 `sessions`，判斷的是一筆 Session 會不會大到匯不出去，寫不出「走遍每張表」的理由，所以照舊計入。`stalled-requests.ts`（4）與 `single-candidate.ts`（1）是放在 base 的領域規則，也照舊計入。

### platform 298 筆

platform 搬移、升級、重建每一張表，所以不算進要清的數，但逐筆列名，而且只減不增：把跨領域的 SQL 搬進 platform 不會變綠。代價是新的資料庫升級、或專案資料檔多帶一個欄位，也會紅，要由審查的人確認後接受。

### 已知看不到

- **189 個單一名稱：** base 與 platform 列著每張表、每個欄位的清單。清單裡沒有任何句子用到的名稱，不逐筆列出，只在報表寫出數量；多一個不會紅。
- 物件的鍵、`CREATE INDEX` 的文字：不列。鍵不是句子的文字，建索引不讀內容。
- 一個片段只要有任何一個呼叫的句子含有它，就算看過；另一個呼叫也用它、但從沒執行到，不會列出。

**照設計不判的：**

- 同一領域少一次讀取、又多一次讀同一張表已讀過的欄位，數量相同就是綠。
- 新的跨領域觸發器。兩邊用同一個資料庫結構比，所以看不出差別；現有的 4 個列在 `uncounted.txt`，新增觸發器要靠審查。
- storage 的公開方法若直接收外面傳入的 SQL 片段，不算看不到。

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

判定換成現在的做法之後，在同一個基準加 `--tests` 重跑：510 秒，以 0 結束。1,364 個檔（搬了 299 個）0 差異，跨領域存取新增 0；紅的測試兩邊相同，各 3 個（`call-sites` 1、`query-contract-inventory` 2）。

`first-wave.mjs` 接進 `redo.mjs` 之後，在同一個基準不加測試再跑過整趟：263 秒，全過。

SQL 改由 SQLite 判讀、加上 `waves.mjs` 之後，在同一個基準加 `--tests` 又跑一趟：605 秒，以 0 結束。跨領域存取新增 0，紅的測試同樣是那 3 個。

共用檔另列、`ran.json` 去重、看不到的 SQL 寫進 `cards.md` 之後再跑一趟：618 秒，以 0 結束；209 筆（含 wiring 17）加共用檔 25，新增 0，紅的測試仍是那 3 個。之後只改了報表的寫法：第一行是要清的 192 筆，wiring 移出那份清單。

修完第二輪審查的七項之後再跑一趟：655 秒，以 0 結束；要清的 188 筆，新增 0，紅的測試仍是那 3 個。整套仍等正式基準。

**更早那趟整套的報告是該輪寫的嗎？** 是。當時的 `redo.mjs` 沒有先刪舊報告，所以事後逐項核對：結果資料夾是那趟開始時（05:10:21 UTC）才建立的，5 份報告都在它之後第一次寫出，報告裡的開始時間接在前一步的結束時間後；四個套件報告的測試檔（698、154、135、26）與測試程式列出的檔名逐一相同；兩份以失敗結束的 storage 報告各有 7 個失敗項目，其餘三份是 0 失敗、正常結束。更早的 `1afae5aa75cc45a6fc1453fc30b20414f407689e` 那趟用過同一個資料夾，但兩份報告裡的開始時間都屬於後一次。

報告之後補驗到的：core 拆檔後建置通過，介面 0 差異，core 測試 400 項全過（報告的「未查」寫當時沒記下通過數）。

報告漏掉、這裡已補的：`tests/backup-identity/still-usable.mjs` 也寫死建置位置。它是手動執行的腳本，沒有測試會紅，報告的 diff (a) 沒有改到它。
