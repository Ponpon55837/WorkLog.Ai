H 0 M 2 L 4

受審 aa2c59bcd（基準 bcc984cc5）。沒有找到「搜尋總數、頁、續讀、前後一筆」和子字串述詞不同的輸入。兩個 M 都是讓人等：常見短詞比原本慢，永久刪除占住寫入超過 5 秒。

- 資料：M 級以下合成資料，/dev/shm，Node 26.15.1。「2 萬筆」＝每筆摘要約 1,500 字，全文索引 282 MB。
- 重現腳本在 `（主會話的暫存區）`（下稱 D），執行方式是 `cd D && node <腳本>`，讀 S/w-ps 的 dist。這是暫存區，要留就先複製。

## 發現

### M1 常見的一、兩個字，走索引比逐筆讀原文慢，續讀慢最多
`node short.mjs 20000`（毫秒；scan＝索引建好前，idx＝建好後；答案都相同）：

| 查詢 | 命中 | 頁 scan | 頁 idx | 續讀 scan | 續讀 idx | 前後一筆 idx |
|---|---|---|---|---|---|---|
| 的 | 20,000 | 79 | 346 | 2 | 186 | 322 |
| 的 一 | 20,000 | 114 | 1,151 | 2 | 623 | 1,113 |
| "一" "丁" "七" | 19,109 | 180 | 1,600 | 2 | 860 | 1,421 |
| 八個單字 | 6,563 | 450 | 1,882 | 5 | 1,141 | 2,388 |
| ，（全形逗號） | 20,000 | 72 | 1,191 | 1 | 551 | 1,791 |
| 一丁（少見） | 5,293 | 172 | 14 | 2 | 8 | 24 |

- 原因：短詞的成本是「出現次數」，不是命中筆數。「的」有 353,155 次，「，」有 1,412,732 次。總數和頁各掃一次；沒有長詞時列號沒有順序（`ordered = false`），`LIMIT` 停不下來，所以續讀要排全部。
- `lookUp` 已經用「出現次數比 Session 還多」排除一個 ASCII 字，但判斷的是字元種類，常見的中文字與全形標點是同一種情形。
- CHANGELOG 寫「its time follows the number of matches」，對短詞不成立。
- 最小改法：把那個理由寫成式子。`出現次數(詞) ≤ 2·|Session| ⇒ 查索引，否則 left`，用 `SELECT count(*) FROM (SELECT 1 … LIMIT 2N+1)` 問。`node probe.mjs` 量到問一次最多 8.6 毫秒。
- 交叉點（同一輸出）：每筆 1.8 次時 scan 109、idx 36；3.2 次時 103 對 82；5.7 次時 89 對 129；17.7 次時 76 對 237。係數 2 在交叉點之下。續讀的交叉點更低，要另外量。

### M2 永久刪除一筆 Session，別的行程寫入會失敗（database is locked）
`node del.mjs 20000 <模式>`。另一個行程每 20 毫秒寫一次，等待上限 5 秒，和產品相同：
```
without（沒有新索引） 3975 ms；optimize search_fts 1207            寫入者最長等 2935 ms，錯誤 0
with                  9516 ms；optimize session_text_fts 2792      寫入者 5013 ms 後 database is locked，錯誤 1
second（第二次刪除）  12048 ms；optimize session_text_fts 4060     錯誤 1
5,000 筆 second       3258 ms；optimize 837，最長等 2432 ms        錯誤 0
10,000 筆 second      4565 ms；optimize 1352，最長等 3638 ms       錯誤 0
```
- 原因：`afterDeletions` 在刪除交易裡 `optimize` 整個索引；提交後 `rewriteFile` 的 `VACUUM` 又重寫變大的檔。兩段各自持鎖。等待者撐過第一段又撞上第二段，這一點是推論，沒有分段量。
- 文件寫了 O(索引大小)，但沒寫別人會等超過 5 秒。每次刪除都會付，不只第一次。
- 改法（未實測，推論）：
  1. 最小的一步：交易與 `VACUUM` 之間留一段空檔（同 `gapAfter` 的規則），讓等待是兩段的最大值而不是總和。
  2. 根本的一步是讓交易內的重寫不隨整個索引變大。`secure-delete` 選項在 contentless_delete 表上能不能用沒有驗證。
  3. 至少把上限寫進文件。
- 關掉 `secure_delete` 對 `optimize` 沒有幫助：`node opt.mjs` 量到開 2,674、關 3,708 毫秒。

### L1 重建第一段超過預算：清空全文索引時把每一頁都寫成零
```
node reset.mjs 5000    delete-all 72 ms    重建第一段 204 ms   第二段 59 ms
node reset.mjs 20000   delete-all 412 ms   重建第一段 700 ms   第二段 79 ms
node reset3.mjs        第一段 533 ms = delete-all 336 + COMMIT 136；WAL 295 MB
node del.mjs 20000 rebuild   別的行程最長等 730 ms，沒有錯誤
```
- 哪一段：`runProjectionSlice` → `begin` → `resetProjection` 的 `delete-all`。它在同一個交易裡，不看 50 毫秒預算。
- 不是逐筆走訪：2 萬筆從空的建起共 551 段，最長 105 毫秒（`node slices.mjs`）。所以從 77 升級（索引是空的）不會遇到，版本變更或重建命令才會。
- 根因：連線開著 `PRAGMA secure_delete = ON`，釋放的每一頁都要寫零並進 WAL。
- 最小改法，已實測（`node fix.mjs`）：在 `resetProjection` 裡只包住 `delete-all`，先 `PRAGMA secure_delete = OFF`，`finally` 再開回。在交易內有效：第一段 782 → 162 毫秒，WAL 295 → 5 MB。
- 不破壞保證：docs/architecture.md「刪掉的內容不留在資料庫檔裡」寫明這個 PRAGMA 不在兩條保證式裡，檔層由刪除後的 `VACUUM` 保證。
- 刪影子表分批清空行不通：Node 26 預設拒絕（`node shadow.mjs`：`table f_data may not be modified`）。
- 702 毫秒那次是 L 級，我沒有重跑。機制是實測，「就是同一件事」是推論。

### L2 上限漏掉一種寫法：`././:12`、`././#L5`
- 重現：`node paths.mjs 77 45` → `bad: 9`；`node paths2.mjs 5 60` → `bad: 1`。印出的不符都有 `././:12` 或 `.\./#L7` 這類寫法。拿掉 `.` 與 `./` 之後，`node paths3.mjs` 兩個種子共 42,016 次詢問、154,436 個項目，`bad: 0`。
- 原因：`normalizePath` 去掉一個 `./`、切掉 `:12`，得到檔名 `.`；`pathExact` 去掉所有 `./`，存成 `:12`。`spellingRanges(".")` 只找 `.` 開頭的鍵，所以 b(s) = 0 < shared(s) = 1，而且 `partial: false`。
- 影響極小：產品自己的寫入會先去掉 `./`（`node dot.mjs` 看到存的是 `:12`，回 `no_files`），只有直接寫資料庫的資料會這樣；匯入路徑沒有試。
- 最小改法：`.` 不是檔案，在 `fileReader` 和空字串一起濾掉。只補一段範圍是逐例修補。`./.`（來自 `./././:12`）是同一類，要一起濾。

### L3 測試缺口：18 個錯版有 7 個在預設測試下沒有紅
`python3 D/mut.py`、`mut2.py`，在自己的複本 w-rtps 植入，跑本次新增與相關的 6 個檔：

| 錯版 | 結果 | 真的會錯嗎 |
|---|---|---|
| m18 位置變、文字不變時不搬全文列 | 綠 | 會：`node place.mjs` 改完成時間後搜尋從 1 筆變 0 筆 |
| m14 拿掉 `afterDeletions` | 綠 | 會：`node left.mjs` 刪除後區塊仍有 `yrq` |
| m6 拿掉 `./根目錄` 前綴 | 預設 60 段綠，加跑 300 段紅 | 會：304／9,938 次答錯 |
| m11 拿掉非 ASCII 結尾空白的範圍 | 綠 | 會：341／9,827 次答錯 |
| m15 拿掉 `+f.rowid` 的 `+` | 綠 | 只影響成本，沒有測試守住 |
| m16 讀取前不追趕 | 綠 | 答案相同，只影響成本 |
| m17 U 的掃描不設終點 | 綠 | 只影響成本與警告筆數 |
| m1 到 m5、m7 到 m10、m12、m13 共 11 個 | 紅 | 有保護 |

- m14 另外跑了 `deleted-content-in-file`、`search-projection`、`search-verification-gaps`、`list-search`、`session-list-plans`、`scope-work`，也都是綠。那個檔只查 `search_fts_data`，而整段標記字不會出現在三字元索引裡。
- 最小補法：m18 加「只改 completed_at」一例；m14 在刪除後比對索引區塊；m6、m11 各加一個具名案例。照規則只做一輪。

### L4 一筆接近 4 MB 的 Session 讓一次讀取多等約 0.9 秒
`node fix.mjs` 末段：4.17 MB 隨機中文，單段 936 毫秒；改它的標題後第一次搜尋 907 毫秒，因為 `catchUpForRead` 在讀取前重做整筆。框架寫明「最多超過一個 revision」，所以是已知界線。寫入上限內的內容是否到得了這個大小沒有查。建議只寫進文件。

## 逐項回答
1. 上限：除 L2 外成立。停止條件用 `>` 正確，同分會繼續讀；改成 `>=`（m4）有 7 個測試紅。
2. 同一快照：`node upg.mjs` 在追趕之後、`BEGIN` 之前，由另一條連線作廢、改標題、永久刪除、重設投影，四種的總數、頁和事實都相同。唯讀、重建中、別人持鎖由隨機歷史涵蓋，我另跑種子 5000 起 400 段，通過。
3. 字的邊界：`node words.mjs 3 45`、`99 45` 共 8,432 組查詢（索引回答 5,743 組），頁、前 9 筆、帶界線的前 5 筆、位置，兩種讀法差異 0。含 İ、ß、全形、組合字、U+001F、NUL、U+FFFE、FTS5 運算字。接近 200 字的長詞沒有專門測。
4. 順序：同一個腳本含 1936、2063 邊界兩側、0000 與 9999 年、差 1 毫秒，差異 0。無效或不同毫秒位數的時間進不了資料庫：`storedTimeTriggers` 只收 `parseInstant(x) === x` 的文字（讀碼）。
5. 見 L1。
6. 升級：匯入、永久刪除、備份還原後的索引都等於重建，刪專案後殘留 0 列（`upg.mjs`）。77→79 與中斷後重開由 `session-text-search.test.ts` 的崩潰案例涵蓋，通過。
7. 改過的測試：四個指名的檔在受審提交上通過（`bash S/vt.sh S/w-ps …`，6 檔 250 項）。沒有看到為了過關而放寬答案。
   - `scope-work`：讀 `session_text*` 的敘述整句排除在 E1、E2 之外，原本三筆「已知不符合」因此消失。這是把已知缺口移出量測，不是修好；理由和既有的 `search_*` 相同，註解也寫了。
   - `equivalence-endpoint`：`changes` 從大於 0 改成等於 0，因為讀取不再寫入；同檔仍有另一個大於 0 的案例。
   - `upgrade-samples`：排除兩張刪掉的表，並新增「表已不在」。`read-path-equivalence`：只改取得條件的方式。
8. 短詞：見 M1。多個短詞不會重複掃描，查詢計畫是 `LIST SUBQUERY` 加 `REUSE LIST SUBQUERY`，每個詞每句掃一次；成本來自出現次數。

## 四問
1. 根因：是。改成索引加 U 的聯集，拿掉「每次讀全文」與「只看最新 1,000 筆」兩個根因。M1 是選擇規則用錯了量（字元種類，不是出現次數）。
2. 同類：
   - `git grep -n "delete-all\|emptyDerivedTableSql" -- packages/storage/src`：產品路徑兩處，`projector.ts:414`（L1）與 `derived-tables.ts:36`（同一個函式，改在 `emptyDerivedTableSql` 的呼叫處要兩處一起看）；`schema-migrations.ts:300` 是舊遷移，不動。
   - `git grep -n "'optimize'\|afterDeletions" -- packages/storage/src`：`search.ts:138` 與 `session-text.ts:123`，兩者都受 M2 影響。
   - `git grep -n "pathExact(" -- packages/storage/src`：`normalizePath` 與 `pathExact` 並用的還有 `hotspot-repository.ts:480`，沒有查它是否也有 L2 的寫法。
3. 公式：M1 可以寫成 `出現次數 ≤ 2·|S|`。邊界：空索引 0 ≤ 0 走索引，答案空；單一筆成立；全部命中且每筆一次時走索引；極大時走原文，成本回到升級前。
4. 測試：受審提交沒有為了過關放寬答案；我沒有改任何產品或測試檔，植入都在已移除的複本。

## 規則層級
- 符合集合、總數、排序：數學式。
- 相關工作的停止條件：已知演算法（有上界的多步近鄰搜尋）。不能只用式子，因為實值要讀事實才知道。
- `spellingRanges`：一般程式碼（列舉範圍）。要往上一層，得讓 `normalizePath` 與 `pathExact` 共用同一個正規式，屬於較大的改動。
- `lookUp` 的長短詞分流：一般程式碼，應該往上改成 M1 的式子。

## 主張分級
- ［實測］M1、M2 的時間與錯誤、L1 的機制與改法、L2、L3 的紅綠、L4。
- ［讀碼］時間格式由觸發器保證；`secure_delete` 不在保證式內。
- ［推論］L 級的 702 毫秒就是 L1；M2 的等待跨兩段；M2 的改法。

## 反例嘗試
- 專案名含 `/`、`./`、`#L5`、`:12`、İ、NFD；根目錄 `/`、`C:\`、UNC、帶空白、`./rel`：除 L2 外沒有反例。
- 2 萬筆全部共用 CHANGELOG.md：`node hot.mjs` 121 到 187 毫秒，5,000 筆 29 到 44 毫秒，隨共用筆數線性成長。答案需要，不列為發現；沒有和基準比過。
- U = 20,001 且別人持鎖：一頁 211 到 253 毫秒，沒有卡住。
- 太大的舊 Session 對續讀警告的影響：和掃描相同（`node m17.mjs`）。

## 前例搜尋紀錄
- 查詢：SQLite FTS5 trigram 少於三個字元｜領域：資料庫官方文件。讀到 https://www.sqlite.org/fts5.html ：少於 3 個字元的全文查詢不會命中；LIKE、GLOB 沒有足夠長的片段時退回整表掃描。
- 查詢：FTS5 斷詞器怎麼讀 U+FFFE 與代理字元｜領域：資料庫原始碼。讀到 sqlite/sqlite 的 `ext/fts5/fts5_tokenize.c`，巨集 `FTS5_READ_UTF8` 把 `0xD800` 區與 `0xFFFE`、`0xFFFF` 換成 `0xFFFD`，和 `UNINDEXED` 相符。
- 查詢：pg_trgm 抽不出三字元時怎麼辦｜領域：資料庫原始碼。讀到 postgres 的 `contrib/pg_trgm/trgm_gin.c`：`trglen == 0` 時 `GIN_SEARCH_MODE_ALL`，掃整個索引。
- 查詢：有上界的前 k 名何時能停、同分怎麼辦｜領域：資訊檢索引擎。讀到 apache/lucene 的 `TopScoreDocCollector.java` 與 `WANDScorer.java`：只有在照文件編號收集、同分必輸時，才把門檻提高到 `Math.nextUp`。
- 查詢：PRAGMA secure_delete 的成本｜領域：資料庫官方文件。讀到 https://www.sqlite.org/pragma.html ：關掉可減少 CPU 與磁碟寫入；要不留痕跡，可以開它，或刪除後執行 VACUUM。
- 沒讀到：Seidl 與 Kriegel 的論文原文（dl.acm.org、arxiv.org 被網路規則擋下）。

## 與前例的差異
- Lucene 能在同分時提早停，因為走訪順序就是同分的順序。這裡上限相同的候選沒有照（檔案數、日期、id）排，所以必須用 `>`，實作正確。
- PostgreSQL 與 SQLite 對短詞都退回掃描。這裡改查詞彙表，少見的詞快很多，但少了「太常見就退回掃描」這一步，就是 M1。
- `secure_delete` 的文件把 VACUUM 列為替代做法，本專案刪除後本來就做，所以 L1 的改法有依據。

## 參考資料對照
- 任務書第 1 到 8 項：對應「逐項回答」同號。
- 內部前例 research-p2-prior.md「先說明子字串語意、更新延遲」：語意以隨機比對證實，延遲由 U 補足。
- review-p2-close-search.draft.md「等報告看」：短詞最壞成本見 M1；升級時間增加在哪一段沒有量，只知道走訪每段最長 105 毫秒。

## 未查
- L 級資料；真實磁碟上的時間（全部在 /dev/shm，真實磁碟只會更慢）；Windows、macOS；Node 24。
- 網頁端與 MCP 端的顯示；整潔關卡的分支數；升級總時間；`hotspot-repository.ts:480` 是否有 L2 的同類問題。
- 疊合遷移 80 之後 `enumerate` 用的索引被刪的問題，草稿已列，沒有重驗。
