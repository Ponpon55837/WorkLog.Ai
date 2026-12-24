# 大資料庫升級時間逐段說明

用來回答：一份 2.35 GB 的合成舊資料庫（schema 46，L 級）升級到這個版本，時間花在哪些段落、每段隨資料怎麼長、哪些可以省，以及 App 更新後第一次啟動到可用畫面依序做了什麼（#659，升級預算與 B32）。資料全是合成的，暫存檔放在系統暫存區，結束時刪除。沒有改任何產品檔案；省時間的做法只在建置結果的複本上試。

起點 `08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，最新 schema 75。

## 先看這五件事

1. **「59 秒變成 100–107 秒」比的是兩個不同的檔案。** L 級基準有兩種寫法：T（每 67 個時間有 1 個要改寫）和 W（全部要改寫）。CI 留下的報告裡（28 次），一般執行落在 58–60 秒的只有 T，落在 100–108 秒的只有 W；W 每一次都比 T 慢，中位數 1.47 倍。同一種寫法比，最新一次 T 是 74 秒、W 是 105–107 秒。
2. **程式讓工作量多了 20%，不是一倍。** 同一台機器、同一個 T 檔案：schema 57 的建置 43.3／44.6 秒，現在 46.4 秒；VM steps 4.80 億 → 5.76 億。schema 58–75 在一般執行裡合計 7.0 秒。其餘是 CI 機器的差別：同是 schema 66，T 從 53 秒到 75 秒。
3. **最大的一段是 migration 57**（改寫時間、重建索引）：T 13.8 秒（30%），W 40.7 秒（54%）。
4. **沒有一段比線性差。** 每段的 VM steps 都隨它自己讀的表線性成長。
5. **最有用的省法是升級期間用大一點的頁面快取**，不是改 SQL。見〈可以省的〉。

另外，更新後的第一次啟動不會直接升級：App 先啟動一個子行程讀版本，以 `SCHEMA_UPDATE_NOT_APPROVED` 停下，等使用者在視窗按下更新，再啟動第二個子行程讀一次、第三個子行程升級。見〈啟動〉。

## 怎麼跑

需要 Node 26.15.1、`pnpm install --frozen-lockfile`、`pnpm build`。VM steps 需要 C 編譯器（`cc`）與 `sqlite3ext.h`；沒有時只有時間。

```bash
node docs/experiments/exit-upgrade-time/run-all.mjs     # 全部，S 級，約 4 分鐘；第一次另外建合成檔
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

時間的指數比 1 大而步數是線性：檔案遠大於 16 MB 的頁面快取後，同樣的步數要從系統多讀頁。這是推論，依據是 L 級 migration 55 讀了 136 萬頁，是整個檔案的 2.3 倍，而放大快取後時間會少（見下）。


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
- 升級以外，每次啟動固定付的是子行程啟動約 0.3–0.4 秒與第一頁約 1–1.5 秒。更新後的第一次多付兩個子行程，共約 0.7 秒。
- 下一次啟動打開同一個檔案只要 28 毫秒（第 11 步）。

`startup.mjs` 用真正的桌面子行程跑第 5–7、9–13、15 步，只印數字，沒有接進任何 workflow。在 Windows CI 上：

```bash
pnpm build
node docs/experiments/exit-upgrade-time/startup.mjs                                        # 建 S 級檔案再量
node docs/experiments/exit-upgrade-time/startup.mjs --fixture=D:\old\variant-T.sqlite --browser   # 指定檔案，量到畫面
```

