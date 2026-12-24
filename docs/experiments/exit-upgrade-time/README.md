# 大資料庫升級時間逐段說明

用來回答：一份 2.35 GB 的合成舊資料庫（schema 46，L 級）升級到這個版本，時間花在哪些段落、每段隨資料怎麼長、哪些可以省，以及 App 更新後第一次啟動到可用畫面依序做了什麼（#659，升級預算與 B32）。資料全是合成的，暫存檔放在系統暫存區，結束時刪除。沒有改任何產品檔案；省時間的做法只在建置結果的複本上試。

起點 `08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，最新 schema 75。

## 先看這五件事

1. **「59 秒變成 100–107 秒」比的是兩個不同的檔案。** L 級基準有兩種寫法：T（每 67 個時間有 1 個要改寫）和 W（全部要改寫）。CI 留下的報告裡（28 次），一般執行落在 58–60 秒的只有 T，落在 100–108 秒的只有 W；W 每一次都比 T 慢，中位數 1.47 倍。同一種寫法比，最新一次 T 是 74 秒、W 是 105–107 秒。
2. **程式讓工作量多了 20%，不是一倍。** 同一台機器、同一個 T 檔案：schema 57 的建置 43.3／44.6 秒，現在 46.4 秒；VM steps 4.80 億 → 5.76 億。時間差比單次計時的雜訊小（同一個建置在 L 級量過 41.6 到 55.9 秒），步數才是可靠的差別。schema 58–75 在一般執行裡合計 7.0 秒。其餘是 CI 機器的差別：同是 schema 66，T 從 53 秒到 75 秒。
3. **最大的一段是 migration 57**（改寫時間、重建索引）：T 13.8 秒（30%），W 40.7 秒（54%）。
4. **沒有一段比線性差。** 每段的 VM steps 都隨它自己讀的表線性成長。
5. **沒有找到能省時間的做法。** 六個原型的結果都逐列相同，合起來省 4% 的 VM steps，但 L 級的時間沒有變快（五對的中位數 44.9 → 46.9 秒）。見〈可以省的〉。

另外，更新後的第一次啟動不會直接升級：App 先啟動一個子行程讀版本，以 `SCHEMA_UPDATE_NOT_APPROVED` 停下，等使用者在視窗按下更新，再啟動第二個子行程讀一次、第三個子行程升級。見〈啟動〉。

## 怎麼跑

需要 Node 26.15.1、`pnpm install --frozen-lockfile`、`pnpm build`。VM steps 需要 C 編譯器（`cc`）與 `sqlite3ext.h`；沒有時只有時間。

```bash
node docs/experiments/exit-upgrade-time/run-all.mjs     # 全部，S 級，約 2 分鐘；第一次另外建合成檔
```

| 腳本 | 回答 | 約 |
| --- | --- | --- |
| `run-stages.mjs --tier=S\|M\|L --variant=T\|W` | 逐段的時間、VM steps、寫入頁數；`--mistakes` 種三個錯的探針；`--storage=<dist>` 量別的建置 | S 30 秒、M 1 分鐘、L 3 分鐘 |
| `growth.mjs` | 每段隨資料列數怎麼長（讀 `results/`） | 5 秒 |
| `ci-history.mjs` | CI 已量過的 L 級升級，依 schema 與寫法 | 1 秒 |
| `compare-builds.mjs --tier=S\|M\|L` | 同一檔案在 schema 57 的建置與這個版本 | 1 秒 |
| `run-prototypes.mjs --fixture=<檔>` | 省時間的原型：升級後逐列相同、省多少、錯的版本會不會變紅 | S 80 秒 |
| `startup.mjs [--fixture=<檔>] [--browser]` | 啟動到可用畫面；Windows、macOS、Linux 都能跑，只印數字 | S 10 秒 |

`stage-probe.mjs`、`vm-probe.c`、`upgrade-child.mjs`、`judge.mjs`、`same-database.mjs`、`prototype-patches.mjs` 是上面用到的零件。`results/` 是這次的原始量測。

## 做法與真相的來源

`upgrade-child.mjs` 在新行程裡用產品的 `WorkIntelligenceStore` 打開一份冷複本（先清系統頁面快取）。plain 不裝任何探針；staged 包住 `node:sqlite` 的呼叫，切成首尾相接的段落。VM steps 來自 SQLite 自己的 `sqlite3_stmt_status`，由一個小擴充功能在每個語句結束時累加。

| 要查的 | 規則怎麼算 | 真相從哪裡來（不同的方法） |
| --- | --- | --- |
| 段落加總 | 探針各段相加 | 子行程在建構子外量的整體時間，差 5% 以內（實際 0.03% 以內） |
| 段落的界線 | 探針看到寫入 `schema_migrations` 的語句 | 產品用自己的時鐘寫的 `applied_at`，每個 migration 差 5 ms 以內（實際最多 1.4 ms） |
| VM steps | 每個語句的計數器相加 | SQLite 的 progress handler 另外數一次，整體與每個大段落差 8% 以內（`VACUUM` 除外，計數器看不到它的複製） |
| 成長 | 由 S、M 兩點推 L 該是多少 | 四個由 SQL 文字就知道成長的查詢（掃描、每列折半、自我連接、一列），用同一組計數器 |
| 原型沒有改變結果 | 改過的建置升級 | 另一支程式逐表、逐列、逐值比兩個檔案（54 個表，含 FTS 的內部表），加上 schema 文字；產品自己升級兩次先比一次，確定比的東西本來就不會變 |
| 啟動的時鐘 | 收到子行程訊息的時間 | 子行程自己的 `performance.timeOrigin`，以及 `applied_at` 都要落在該在的區間 |

## A. 逐段表

L 級、T、冷快取、Linux x64、4 核 Xeon 2.30 GHz、16 GiB。檔案 2,266 → 2,413 MiB，migration 57 重建 13,442 個 Session 的索引。staged 一次（56.0 秒）；探針在語句很多的段落有成本，所以最右欄是同一台機器 plain 那次（46.4 秒）由 `applied_at` 算出的時間。持有寫鎖 48.2 秒（staged）。

| 段落 | staged 秒 | % | 其中 JS 秒 | VM steps（百萬） | 寫入頁 | plain 秒 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 鎖前：`dbstat` 找最大的 b-tree（讀每一頁，冷） | 7.77 | 13.9 | 0.00 | 0.0 | 0 | |
| 鎖內：預檢保存的時間 | 2.85 | 5.1 | 0.02 | 87.9 | 0 | |
| 備份：`VACUUM INTO` | 4.21 | 7.5 | 0.00 | 80.3 | 580,163 | |
| 備份：複本的 `quick_check` | 2.65 | 4.7 | 0.00 | 113.8 | 0 | |
| migration 47（列表索引） | 0.72 | 1.3 | 0.00 | 4.9 | 4,208 | |
| migration 48–54 | 0.28 | 0.5 | 0.01 | 3.4 | 2,820 | |
| migration 55（`walk_seq` 編號、索引重建） | 5.80 | 10.4 | 0.01 | 47.7 | 247,455 | 4.90 |
| migration 56 | 0.06 | 0.1 | 0.01 | 0.4 | 114 | |
| **migration 57**（改寫時間、保存的雜湊、重建索引） | **19.51** | **34.8** | 7.52 | 199.8 | 195,618 | **13.80** |
| migration 58（版本列表的覆蓋索引） | 0.91 | 1.6 | 0.00 | 6.0 | 8,931 | 0.67 |
| migration 59–61 | 0.53 | 0.9 | 0.00 | 2.6 | 1,530 | |
| migration 62（`search_paths` 索引重建） | 2.35 | 4.2 | 0.00 | 19.7 | 12,901 | 1.89 |
| migration 63–67 | 0.11 | 0.2 | 0.00 | 1.0 | 554 | |
| migration 68（`sessions.checkout`，`CHECK` 掃全表） | 0.97 | 1.7 | 0.00 | 6.6 | 30 | 0.91 |
| migration 69（`work_events.origin`，`CHECK` 掃全表） | 1.25 | 2.2 | 0.00 | 47.1 | 1 | 1.14 |
| migration 70–72 | 0.06 | 0.1 | 0.01 | 0.1 | 5 | |
| migration 73（待辦清單的位置） | 2.22 | 4.0 | 0.11 | 33.9 | 3,897 | 1.82 |
| migration 74–75 | 0.03 | 0.1 | 0.00 | 1.1 | 0 | |
| 其餘收尾（時間 trigger、讀取用索引、清統計、專案路徑） | 0.00 | 0.0 | 0.00 | 0.0 | 0 | |
| `COMMIT` 與 checkpoint | 3.69 | 6.6 | 0.00 | 0.0 | 3,479 | |
| **加總** | **56.00** | **100.0** | | 576.0 + 80.3 | | **46.40** |

逐個 migration 與每個語句在 `results/stages-*.json`。`VACUUM INTO` 的步數由 progress handler 得到，寫入頁是檔案大小。`COMMIT` 的寫入頁只算從快取寫進 WAL 的；checkpoint 把整個 WAL 搬回檔案，不在計數器裡。

L 級、W：plain 74.8 秒、staged 86.0 秒、持鎖 77.4 秒。和 T 的差別幾乎都在 migration 57（plain 40.7 秒對 13.8 秒）與預檢（5.7 秒對 2.9 秒）。W 沒有 Session 需要重建索引：全部一起改寫時，順序不變。

S 級 plain 2.9／3.0／3.0 秒、M 級 9.8／10.1／10.6 秒，各三次；六次 staged 都通過同樣的檢查。

### 59 秒到 100 多秒

`ci-history.mjs` 的輸出（28 次，2026-12-04 到 12-24）：

| schema | 次數 | T plain 秒 | W plain 秒 | T 在 57 之後的 migration，秒 | T 鎖前，秒 |
| ---: | ---: | --- | --- | ---: | --- |
| 57 | 9 | 46.7–66.0 | 62.7–98.2 | 0.0 | 0.0–9.0 |
| 58 | 4 | 58.7–62.3 | 84.3–90.1 | 0.6 | 0.0–8.0 |
| 60、61 | 5 | 57.3–73.6 | 85.8–102.6 | 0.6–1.0 | 6.7–12.9 |
| 63、65 | 5 | 52.9–73.7 | 77.7–105.8 | 2.2 | 4.0–17.5 |
| 66、67 | 4 | 52.6–74.9 | 78.5–106.9 | 2.1–2.2 | 4.1–13.3 |
| 75 | 1 | 74.2 | 107.4 | 6.0 | 19.5 |

- 拿 57 的 T 比現在的 W 會得到 2.07 倍；同一種寫法是 T 1.43 倍、W 1.29 倍，而且最新的只有一次，那次的鎖前一段（只讀檔案，工作量固定）花了 19.5 秒，是這 28 次裡最慢的磁碟。
- 57 之後新增的 migration 在 CI 上是 6.0 秒，和本機的 7.0 秒相近。
- 28 份是能下載的部分：其餘報告的儲存主機不在這個環境的允許清單，沒有繞過。哪些能下載和提交內容無關。

## B. 成長

`growth.mjs`：由 S、M 推 L 的線性值與 n log n 值，看實際落在哪邊。比的對象是這一段語句讀的表的列數，不是總列數：三個級別的表不是等比例成長（M 到 L，Session 5 倍、頁面版本 20 倍），拿總列數比會把 migration 55、58 誤判成比 n log n 差。

結果：步數超過 10 萬的段落全部是線性或低於線性。VM steps 看不到排序的比較次數與磁碟，所以另看時間的指數（M 到 L，1 是線性）。

57 之後新增、L 級最貴的五段：

| 段落 | staged 毫秒 S／M／L | 隨什麼長 | 步數 | 時間的指數 |
| --- | --- | --- | --- | ---: |
| migration 62 | 53／341／2,345 | `search_paths` 列數 | 線性 | 1.20 |
| migration 73 | 84／261／2,220 | `sessions`、`outstanding_items` | 線性 | 1.33 |
| migration 69 | 44／164／1,253 | `work_events` | 線性 | 1.26 |
| migration 68 | 29／100／972 | `sessions` | 線性 | 1.41 |
| migration 58 | 14／61／905 | `knowledge_page_versions` | 線性 | 0.90 |

時間的指數比 1 大而步數是線性：檔案遠大於 16 MB 的頁面快取後，同樣的步數要從系統多讀頁。這是推論，依據是 L 級 migration 55 讀了 136 萬頁，是整個檔案的 2.3 倍。

## C. 可以省的

每一項都先在建置結果的複本上做出原型（`prototype-patches.mjs`），用同一份舊檔案升級，再和產品升級的檔案逐表、逐列、逐值比；S 級 355,041 列、M 級 1,428,691 列、L 級 7,417,533 列全部相同。只是提議，沒有改產品。

| 原型與位置 | 省的 VM steps（L） | 讀頁，萬（L） | 寫入頁，萬（L） | M plain 秒 | L plain 秒 |
| --- | ---: | --- | --- | --- | --- |
| `larger-cache`：升級期間快取 16 MB → 256 MiB（`database-initialization.ts:916`） | -0.0% | 626 → 587 | 48 → 47 | 9.4／10.2 → 8.3／8.4 | 48.4／48.0／45.3／48.0／43.3 → 54.6／49.0／46.7／50.0／47.0 |
| `hash-reads-once`：Knowledge 是否過時，每輪只算一次（`stored-time-hashes.ts`） | 0.0% | 626 → 626 | 48 → 48 | 9.9／12.0 → 10.2／10.5 | 52.8 → 49.1 |
| `preflight-one-scan`：預檢每個表只掃一次（`stored-times.ts:460`） | 0.1% | 626 → 586 | 48 → 48 | 10.1／9.9 → 10.3／9.7 | 45.5 → 43.2 |
| `reorder-respelled-only`：只查有改寫的 Session 的順序（`stored-times.ts:171`） | 3.1% | 626 → 627 | 48 → 48 | 10.3／10.2 → 9.0／9.5 | 42.7 → 44.0 |
| `no-index-built-twice`：不先建之後會重建的 17 個索引（`schema-migrations.ts:1793`、`:1877`、`:1913`） | 0.9% | 626 → 583 | 48 → 47 | 8.8／10.2 → 9.2／9.3 | 43.4 → 41.9 |
| `file-size-before-dbstat`：先用檔案大小當上限，不夠才讀 `dbstat`（`upgrade-space.ts:138`） | 0.0% | 626 → 568 | 48 → 48 | 10.1／9.9 → 11.7／9.9 | 48.0 → 56.6 |
| `all`：六項全用 | 4.2% | 626 → 447 | 48 → 46 | 9.7／10.7 → 9.8／10.1 | 55.9／44.9／41.6／44.7／46.4 → 50.1／45.5／46.9／48.4／46.8 |

**沒有一項在 L 級省到看得出來的時間。** 產品自己在 L 級的 plain 時間，這一輪落在 41.6 到 55.9 秒；單項的差都在這個範圍裡。只有兩項各量了五對（先一對，再四對交錯）：放大快取五對都比較慢；全用第一對比較快、後四對都比較慢，中位數 44.9 → 46.9 秒。M 級的兩對曾經讓放大快取看起來省一成多，L 級沒有重現，所以不算數。

放大快取在 W 寫法上把寫入頁減半（171 萬 → 82 萬），時間 82.4 → 80.3 秒（一對）。寫入很慢的磁碟可能受益，但沒有量到；代價是升級行程的記憶體峰值從約 289 MiB 變成約 540 MiB（M 級，各兩次）。

重複與可以合併的掃描，逐一看過的：

- **同一個索引建兩次**：migration 47、49、52 建的索引裡有 17 個在 54 或 55 又刪掉重建。省得到的就是第一次建的成本（上表 `no-index-built-twice`）。只有從很舊的版本一路升上來才會付。
- **預檢每個時間欄位各掃一次表**：合成一次掃描後步數幾乎一樣，因為花費在每個值的檢查，不在走過列。不值得改。
- **migration 57 每個 Session 都查一次順序**，其實只需要查有改寫的 Session（`reorder-respelled-only`）。
- **保存的雜湊讀兩輪**（改寫前、改寫後），每輪裡待辦與審核兩個讀取者各算一次 Knowledge 是否過時（交易中快取不生效）。兩輪都需要；輪內的重複可以省，但只占很少步數。
- **`dbstat` 讀整個檔案**只為了找最大的 b-tree。先用檔案大小當上限可以不讀，但冷的檔案遲早要讀一次，時間只是移到下一段。
- **`ADD COLUMN ... CHECK` 掃全表**（migration 68、69，`schema-migrations.ts:2330`、`:2369`）：SQLite 用它確認既有的列符合條件，而既有的列都是同一個預設值。要省就得把 `CHECK` 換成別的做法，會改變欄位的宣告，所以沒有做原型。兩段合計 L 級 2.1 秒。
- **在改寫之後才建的索引**：migration 57 已經先刪再建它自己會動到的索引；migration 62 之後又重建 `search_paths` 的一個（2.3 秒）。合併兩者要改已發布的 migration，沒有做原型。

## D. 啟動

更新後第一次打開 App（互動啟動、已設定過、舊資料庫）依序：

| # | 做什麼 | 位置 | Linux S 級毫秒 |
| ---: | --- | --- | ---: |
| 1 | 單一實例鎖，讀設定與語言 | `apps/desktop/src/main/index.ts:158`、`:654` | 未量（Electron） |
| 2 | 收拾上次中斷的操作（`recoverAtStartup`） | `index.ts:657` | 未量 |
| 3 | 同時：判斷資料庫所在的儲存種類（不擋啟動） | `index.ts:697`、`:710` | 未量 |
| 4 | 舊登入服務、網路磁碟、內附執行環境的檢查 | `apps/desktop/src/main/backend.ts:284`、`:290`、`:301` | 未量 |
| 5 | 探連接埠、啟動子行程、等 `hello` | `packages/desktop-core/src/backend/backend-supervisor.ts:774`、`:782`、`:784` | 389 |
| 6 | 預檢：版本與身分 | `backend-supervisor.ts:788`；`apps/server/src/database-preflight.ts:385` | 10 |
| 7 | 需要升級但沒有同意：`SCHEMA_UPDATE_NOT_APPROVED`，停掉子行程，開視窗 | `backend-supervisor.ts:983`；`index.ts:824` | 11 |
| 8 | **等使用者按下更新** | `apps/desktop/src/main/approve-migration.ts:37` | 人 |
| 9 | 再啟動一個子行程預覽同一個檔案，停掉 | `approve-migration.ts:46`；`backend-supervisor.ts:650` | 325 |
| 10 | 第三個子行程：`hello`、預檢 | 同 5、6 | 375 |
| 11 | 子行程再探一次連接埠，確認檔案沒換，打開資料庫：**升級在這裡** | `apps/server/src/desktop-child.ts:437`；`apps/server/src/start-api.ts:115` | 2,557 |
| 12 | 網頁檔位置、備份 worker、建 handler、listen、`ready` | `start-api.ts:171` 起 | 12 |
| 13 | 用挑戰值確認 `/api/health` | `backend-supervisor.ts:1034` | 47 |
| 14 | 打開系統瀏覽器 | `apps/desktop/src/main/dashboard.ts:30` | 未量 |
| 15 | 頁面出現、15 個 API 回應到齊 | `apps/web/src/App.vue:130` | 1,203 |

- App 等升級（第 11 步）沒有期限（`backend-supervisor.ts:811`）；升級以外的步驟各有期限：`hello` 10 秒、預檢 15 秒、`ready` 60 秒。
- 資料變大只影響第 11 步：M 級 7.5 秒、L 級 43.3 秒；其餘各步在三個大小都差不多，L 級升級後再開一次仍是 30 毫秒。
- 升級以外，每次啟動固定付的是子行程啟動約 0.3–0.4 秒與第一頁約 1–1.5 秒。更新後的第一次多付兩個子行程，共約 0.7 秒。
- 下一次啟動打開同一個檔案只要 28 毫秒（第 11 步）。

`startup.mjs` 用真正的桌面子行程跑第 5–7、9–13、15 步，只印數字，沒有接進任何 workflow。在 Windows CI 上：

```bash
pnpm build
node docs/experiments/exit-upgrade-time/startup.mjs                                        # 建 S 級檔案再量
node docs/experiments/exit-upgrade-time/startup.mjs --fixture=D:\old\variant-T.sqlite --browser   # 指定檔案，量到畫面
```

## 最小反例

「只看被改寫的列，就知道哪些 Session 的順序變了」是錯的。一個 Session 兩列就夠：

| rowid | 舊的文字 | 改寫後 |
| ---: | --- | --- |
| 1 | `2026-01-01T09:00:00+08:00` | `2026-01-01T01:00:00.000Z` |
| 2 | `2026-01-01T05:00:00.000Z` | 不變 |

舊文字的順序是 2、1，改寫後是 1、2。只讀被改寫的列只看得到第 1 列，沒有東西可比，於是回報「沒有變」，搜尋文件就留在舊的順序。產品與正確的原型都回報這個 Session，錯的版本回報空清單。原型必須讀「有任何一列被改寫的 Session」的全部列。

## 種下的錯誤

每一個都要變紅，檢查才算數。全部變紅：

| 項目 | 種下的錯 | 哪個檢查變紅 |
| --- | --- | --- |
| A | `late-boundary`：每段晚一個語句開始 | 和 `applied_at` 對不上（7 到 8 處） |
| A | `lost-counter`：漏掉 `exec` 執行的語句 | 和 progress handler 差太多（5 處） |
| A | `dropped-segment`：少一段 | 加總、段落名單（30 處） |
| B | `slack-of-ten`：線性的容許放大十倍 | 自我連接被說成線性 |
| B | 和 schema 57 的 T 比、拿 W 當現在 | 得到 2.07 倍，同寫法是 1.43 與 1.29 倍 |
| C | 快取放大後不還原 | 連線留下 -262144，不是 -16000 |
| C | 過時結果在兩輪之間不清掉 | `attention_preferences` 第 381 列不同 |
| C | 合併的預檢只看每個表的第一欄 | 預檢找到的東西不同 |
| C | 只讀被改寫的列 | `search_paths`、`search_fts` 不同 |
| C | 多拿掉一個沒有人重建的索引 | schema 不同 |
| C | 永遠相信檔案大小的上限 | 空間檢查的決定不同 |
| D | `late-clock`：時鐘晚開始 | 子行程說它更早就啟動了 |

## 限制

- **Windows 與 macOS 都沒有量。** `startup.mjs` 只在 Linux 跑過；沒有在 Windows 執行過，防毒、NTFS 與較慢的磁碟都沒有數字。
- 沒有啟動 Electron。第 1–4、8、14 步只有程式位置，沒有時間。
- 資料是合成的，只有 T、W 兩種寫法與 S、M、L 三個大小；真實資料庫的表的比例不同時，各段的占比也不同。
- L 級 staged 每種寫法一次；原型在 L 級的時間，放大快取與全用各五對，其餘各一對，所以「沒有省到時間」對其餘五項的意思是「小於雜訊」，不是「零」。步數與頁數可以重現，單次時間不行：M 級產品的 14 次落在 8.8 到 12.0 秒。
- CI 的歷史只有 28 份報告；其餘存放的主機不在這個環境的網路允許清單，沒有繞過。
- 頁數是 SQLite 向系統要的次數，不是實際的磁碟讀寫；系統快取有沒有命中不知道。`COMMIT` 後 checkpoint 的寫入沒有計數。
- 256 MiB 是試過的唯一一個較大的快取，沒有找最合適的大小，也沒有在記憶體少的機器上量。升級失敗時的還原也沒有測。
- `growth.mjs` 只有三個點，說的是這個範圍內沒有比線性差，不是證明。

## 給實作者的清單

**這一輪不建議為了時間改任何一項。** 量過的六項合起來省 4% 的步數，時間沒有變快。值得做的是第 1、2 項；第 3–5 項只有在別的理由要動到那段程式時才順手做。

| # | 改什麼 | 檔案與函式 |
| ---: | --- | --- |
| 1 | 在 Windows CI 跑一次 `startup.mjs`，拿到真正的數字再決定要不要省 | `docs/experiments/exit-upgrade-time/startup.mjs`；接進 workflow 是另一個決定 |
| 2 | 升級預算分 T、W 兩種寫法各自比，不跨寫法比 | `packages/storage/bench` 的 upgrade-scale 報告 |
| 3 | 只對有改寫的 Session 查順序（步數 −3.1%） | `packages/storage/src/stored-times.ts:171` `reorderedSessions` |
| 4 | 拿掉 17 個索引的第一次建立（步數 −0.9%）；會動已發布的 migration | `packages/storage/src/schema-migrations.ts:1793`、`:1877`、`:1913`，刪除處改成 `IF EXISTS` |
| 5 | 放大快取：只有慢磁碟上量到好處才做，而且成功與失敗都要還原 | `packages/storage/src/database-initialization.ts:916`，還原放在和 `restoreBusyTimeout` 同一個 `finally` |

會碰到的既有測試與帳本：

- `tests/storage/database-connection.test.ts`（`:213` 釘住 `cache_size` 是 -16000）、`tests/storage/database-initialization.test.ts`、`tests/storage/sqlite-transaction.test.ts`、`tests/storage/batch-atomicity.test.ts`
- `tests/storage/stored-times.test.ts`、`tests/redesign/fixed/review-r6-instants.test.ts`、`tests/storage/import-carry-walk.test.ts`、`tests/storage/import-respelled-times.test.ts`
- `tests/storage/upgrade-fingerprints.test.ts` 與 `tests/fixtures/upgrade`、`tests/helpers/schema-migration-fixture.ts`、`tests/storage/bounded-query-indexes.test.ts`（第 4 項）
- `tests/storage/upgrade-space.test.ts`（動到空間檢查時）
- `packages/storage/bench/work-baseline.json`，由 `scripts/check-work-baseline.mjs` 檢查；`packages/storage/bench` 的 upgrade-scale

必測：

- 第 5 項：升級成功、migration 中途失敗、磁碟滿、等不到鎖：四種結束後 `PRAGMA cache_size` 都是原來的值。
- 第 3 項：上面的最小反例；同一個 Session 改寫後順序不變的情形；`NULL` 時間；兩列文字相同只有 rowid 不同。
- 第 4 項：從 46、48、50、53 各升一次，最後的 schema 文字相同（中間版本的資料庫已經有那些索引）。
- 每一項都用 `same-database.mjs` 對產品升級的檔案逐列比。
- 第 5 項：升級子行程的記憶體峰值。
