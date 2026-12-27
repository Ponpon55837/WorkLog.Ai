# 需要處理清單 設計紅隊報告

H 2 M 7 L 3（任務書的候選設計，含照著寫會踩到的坑）。方向成立：清單可以改成「每種理由一條排好序的索引，合併後續讀」，不需要 `attention_items` 表。L 級第一頁從 6,097,464 步降到 13,619 步，隨機歷史逐頁差異 0。

設計結論：H 0 M 0

- 原型分支：`claude/attention-proto`，SHA `ffd81051559d3aa4254f528a7f227f5a7d8d6f1d`，只推了這個分支。
- H 0 M 0 指儲存層的走訪規格。網頁、REST、每列標題與專案名稱、各專案筆數、`sourceRevision` 都**沒有做進原型**，見「未查」。
- 原型不可合併：有 17 個既有測試因宣告清單沒更新而紅，名單在下面。

## 發現、最小反例與改法

| # | 級 | 最小反例 | 改法 |
|---|---|---|---|
| 1 | H | 同一毫秒 4,000 筆，讀一輪要 **96,232,246 步**。遞迴步驟寫 `(at,seq)<(queue.at,queue.seq)` 時，SQLite 只用時間定位，每一步都重掃同時間的列 | 佇列欄位前加 `+` 去掉型別親和性，計畫才會用到兩個欄位。改後同一案例 264,246 步，隨筆數線性成長。`seq` 必須是普通整數欄，不能是 `INTEGER PRIMARY KEY` |
| 2 | H | 卡 5 的 `knowledge_latest(knowledge_id, completed_at, walk_seq)` 不夠用：①「latest > 基準」跨兩張表，不成立的列沒有上限；②一個 Session 影響兩條規則時鍵相同，續頁會漏；③遷移 78 之後 `knowledge.review_json` 恆為空，從欄位讀「有反駁」會列出 0 筆 | 卡 5 改交 `knowledge_waiting(knowledge_id, project_id, reason, at, walk_seq)`：一條待複查規則一列，`reason` 只有一個（review 優先於 stale），`walk_seq` 用規則自己的 |
| 3 | M | W 少了專案數。只有 12 筆時，1 個專案 1,785 步，200 個專案 61,720 步 | `W = c₀ + w_seek·(串流數×追蹤中專案數) + w_s·S + w_r·k`。200 個專案仍只要 2.5 ms |
| 4 | M | 知識頁三個理由會重疊，同一頁會在不同優先序各出現一次 | 卡 7 比照交出一頁一列、理由互斥，加穩定整數 |
| 5 | M | 排序最後一鍵是文字 id，但游標只能放時間與整數（`keyset-cursor.ts`） | 改用 `(優先序, 時間↓, 種類, walk_seq↓, 決策位置)` |
| 6 | M | 延後在第 1、2 頁之間到期，該列會在讀到一半時冒出來 | 第一頁定下 `asOf`，放進游標，整趟都用它比 |
| 7 | M | 最前面 5,000 筆全收起時，第一頁回 0 筆但還有下一頁 | 一次最多檢查 5,000 列，游標接在**最後檢查的列**之後。前端遇到「0 筆但有游標」要自動續讀，不能顯示「沒有提醒」 |
| 8 | M | 收起清單若用 rowid 當續頁鍵，`VACUUM` 可能改掉 rowid | `attention_preferences` 用既有的 `stampedTableSql` 加 `walk_seq` |
| 9 | M | 把「規則分岔」當第八種會重複列出：分支上它是 `knowledge` 的理由 `forked`（優先序 0），共用 id 與收起紀錄 | 在 `knowledge_waiting.reason` 加一個互斥值，不加新種類 |
| 10 | L | 同範圍累積 1,000 筆被取代的失敗請求，每次第一頁多約 10 萬步（2.6 ms） | 先接受；要根治就在寫入時標記已被取代 |
| 11 | L | 登記的索引文字尾端多一個 `;`，每次開啟資料庫都會重建索引 | 登記文字不帶 `;`，`session-list-plans` 測得到 |
| 12 | L | 加戳記的表（`outstanding_items`、`sessions`）的觸發器少了業務寫入條件 | 加 `NEW.walk_seq IS OLD.walk_seq`，`stamp-events` 測得到 |

1、11、12 是我自己的原型先踩到，修好後列為實作者的必測項。

## 給實作者的最終規格

### 式子
```
串流 = (種類, 理由)，每個理由只有一個優先序，所以不同優先序不會交錯
鍵(i) = (優先序, 時間↓, 種類序, walk_seq↓, 決策位置)
清單(asOf) = 依鍵排序 { i | 來源成立 ∧ 專案追蹤中 ∧ ¬收起(i, asOf) }
下一頁 = 鍵 > 游標.key，asOf 沿用第一頁
W = c₀ + w_seek·(串流數 × 專案數) + w_s·S + w_r·k，每次 S ≤ 5,000
```

### 逐種類處置
計畫由 `EXPLAIN QUERY PLAN` 取得，每一步都是索引搜尋，沒有掃整張來源表。

| 種類（優先序） | 成立條件 | 排序來源與索引 | 逐列才測的部分 | S 最壞 |
|---|---|---|---|---|
| 報告、回補請求（失敗 0／待處理 1／處理中 6） | 狀態符合 | 請求表既有的 `idx_report_synthesis_requests_list`、`idx_metadata_backfill_requests_scope` | 沒有較新的請求、來源工作都有效 | 收起數＋被取代數 |
| 待裁決決策（1） | 工作有效且有待決列 | 新表 `open_sessions`，`idx_open_sessions_order` | 該工作的哪幾筆待決 | 收起數＋同工作的已決列 |
| 規則待複查（0／2） | 卡 5 的列 | `(project_id, reason, at↓, walk_seq↓)` | 無 | 收起數 |
| 知識頁（0／3／4） | 卡 7 的列 | 同上 | 無 | 收起數 |
| 缺資料（4） | 有缺資料的有效工作 | `sessions` 部分索引，每專案取最新一列 | 無 | 專案數 |
| 待結項（5） | 有待結項的有效工作 | `open_sessions`，每專案取最新一列 | 無 | 專案數 |

- **為什麼只存一張表**：決策與待結項的時間在 Session 上，自己的索引排不出來。`open_sessions` 只表示「有效且有待決列」，由觸發器在同一交易維護，不存數字，也不存人的選擇。
- **種類合併**：同優先序用既有的 `mergedInKeyOrder`（heap）；專案之間用遞迴 CTE 的 `ORDER BY` 當優先佇列，仍是一條語句。
- **理由中途改變**：鍵由讀取當下的列算出。鍵沒變的項目剛好出現一次；鍵有變的可能出現 0 次或多次，前端以 id 去重，並靠既有的 SSE 重讀補上。
- **逾時請求的復原會寫入**（處理中→失敗），只能在第一頁之前做。
- **收起**：可以反過來驅動，但只適合「只看收起的」那一面。由收起紀錄讀，最新選擇在前，5,000 筆時 4,360 步。一般清單仍要逐列比對，事實變了才會重新出現。
- **來源失敗**：該種類標 `failed`，其餘照列。前端要累計各頁的失敗種類。

### 總數
| 做法 | 成本 | 結論 |
|---|---|---|
| 第一頁多讀到 101 筆：100 以內精確，超過回「至少 100」 | 已含在第一頁 13,619 步內 | 採用 |
| 每次數完全部 | 隨資料成長 | 否決 |
| 精確計數器 | 每次寫入都要維護，延後到期也沒有寫入可觸發 | 屬於卡 3 |

收起數同樣有界：回「至少 N」，或只在收起頁顯示。現在畫面的「至少 28,446」會變成「至少 100」，資訊會變少。

### 頁碼與續頁鍵
頁碼不能保留：第 n 頁要重讀前面全部，中途寫入還會漏或重。

- **REST**：`page`／`pageSize` 改 `cursor`／`limit`，回 `nextCursor`、`total{value, exact}`。
- **網頁**：`UiPagination` 改「載入更多」，拿掉網址的 `attentionPage`。
- **MCP**：搜尋 `apps/mcp/src` 沒有找到這份清單的工具，不用改。

### 提交切法
1. 遷移：`open_sessions`、索引、觸發器、`attention_preferences.walk_seq`、宣告清單。
2. `attention-walk.ts` 與隨機歷史測試，尚未接上。
3. 等卡 5、卡 7 交出兩張表，把替身換掉。
4. 換掉 `getAttention`，REST、schema、core、網頁一起改。
5. 刪 `SOURCE_LIMIT`、兩個登記視窗、`attentionPages`、部分讀取通知，更新登記值。

### 會紅的測試
實際跑過，基準上同一批失敗檔案為 161 通過、0 失敗。

- `schema-migrations`（11 個）：`tests/helpers/schema-migration-fixture.ts` 缺新遷移的復原步驟。真實舊版檔的 `upgrade-samples` 通過。
- `project-data-coverage`（2 個）：新表要進 `NOT_PROJECT_DATA`，`walk_seq` 要列為本機欄位。
- `stamp-events`（1 個）：戳記清單。
- `reminder-release-upgrade`（1 個）：收起紀錄多了 `walk_seq`。
- `window-registry`（1 個）：`SCAN_LIMIT`、`TOTAL_LIMIT` 要登記。
- `session-list-plans`（1 個）：索引要改用 `throughIndex` 指名。
- **接上後預期會紅（未跑）**：`tests/storage/attention.test.ts` 的「bounded decision window」、伺服器、網頁與 e2e 的 attention 測試、等價比對。

### 會撞到的檔案
- `claude/knowledge-forks` 也改了：`apps/web/src/utils/attention.ts`、`core/src/attention.ts`、`attention-service.ts`、`database-schema.ts`、`knowledge-service.ts`、`schema-migrations.ts`。
- 卡 5、卡 7 會撞 `knowledge-service.ts`、`knowledge-page-service.ts`。

### 錯版
17 種全部被測試抓到：

1. 游標少了序號
2. 沒去掉親和性
3. 頁尾切斷同工作的決策
4. 列出暫停專案
5. 收起不比事實
6. 延後用每頁時鐘
7. 延後晚一刻到期
8. 游標接最後顯示列
9. 筆數比對少讀一筆
10. 吞掉來源失敗
11. 列出被取代的請求
12. 決策重開沒觸發
13. 還有待決就刪列
14. 作廢與改時間沒跟上
15. 總數忽略截斷
16. 同時間不比種類
17. 收起紀錄少了序號

第一次跑時，第 2 與第 6 種存活，是我的測試太弱；補強後才抓到。

### 登記值（我沒有改任何登記檔）
| 項目 | 舊 | 新 | 原因 |
|---|---|---|---|
| `attention.sources`、`attention.pages`、`SOURCE_LIMIT` | 200 | 移除 | 沒有固定視窗了 |
| 第一頁步數 S／M／L | 596,968／1,633,363／6,097,464 | 10,806／10,800／13,619 | 上限 1.25×S+500 = 14,007，通過 |
| L 列數 | 156,871（登記 20,936） | 102 | 上限 131 |
| L 彙總列數 | 22,263 | 0 | |
| L 執行次數 | 333（登記 257） | 4 | S 為 7 |

- 舊值是我量的首次讀取，與登記值的量法不同，不能直接相減。新值不含每列標題等細節，實作後要重量。
- 三條已知違規預期都能刪。
- **第二頁**是 2,936／4,062／6,948 步，隨專案數（10／20／50）成長。若要登記，請用固定預算，不要用成長公式。

### 使用者看得到的改變
- 翻得到第 201 筆以後。
- 頁碼變「載入更多」。
- 總數超過 100 顯示「至少 100」。
- 收起頁改為最新收起的在前。
- 同時間項目的先後可能不同。
- 側欄數字可能不再含收起項目（待你決定）。

## 用法分布（第一頁步數，L 級；S、M 相差不到 2%）
| 形狀 | 1 專案 | 5 專案 | 200 專案 |
|---|---|---|---|
| 12 筆 | 1,785 | 2,965 | 60,812 |
| 一種 5,000 筆 | 8,724 | 9,484 | 46,630 |
| 5,000 筆同一時間 | 9,124 | 9,884 | 47,030 |
| 5,000 筆全收起 | 395,442 | 396,133 | 429,964（34.8 ms） |

寫入成本：一個工作帶 3 決策、3 待結項再作廢，3,703 步變 4,519 步（+22%）。L 級開檔加遷移約 11–13 秒，`open_sessions` 佔 13.9 MB。

## 四問
1. **根因**：是。根因是先取固定視窗、再篩選排序；現在每條串流本身就是排好的。
2. **同類**：找過，見下節。
3. **公式**：是，見式子。邊界：空（L 級 1 專案 801 步等級）、單一專案、全部收起、5,000 筆同時間都量過。
4. **改測試**：沒有動任何既有測試或期望值，只新增 `tests/storage/attention-walk.test.ts`。中途補強的是我自己的兩個測試。

同一處沒有連續兩次修不好。

## 規則層級
| 規則 | 層級 | 為什麼不能更高 |
|---|---|---|
| 清單、鍵、下一頁 | 數學式 | |
| 筆數比對最多讀「已看過數＋1」 | 數學式（鴿籠原理） | |
| `open_sessions` 的列存在 ⟺ 有效且有待決 | 數學式，由觸發器維護 | |
| 串流合併、專案合併 | 演算法（k 路合併、優先佇列） | 要說明怎麼用有界成本讀出式子 |
| 檢查上限 5,000、總數上限 100 | 一般常數 | 是延遲與顯示的取捨，推導不出來 |
| 請求復原只在第一頁前 | 一般程式碼 | 讀取路徑帶寫入，根治要改成排程 |

## 同類
- `git grep -nE "SOURCE_LIMIT|attention\.(sources|pages)"`：只有 `attention-service.ts:84,567` 與 `window-registry.ts:23,237` 是這一項，隨卡退場；其他 `*_SOURCE_LIMIT` 是另有用途的上限。
- `git grep -nE "FROM queue|\) < \((queue|later|walk)\."`：只有新檔用這種遞迴佇列，其他地方沒有發現 1 的問題。
- `git grep -nE "createPageInfo\("`：`agent-read-audit-service`、`agent-review-service`、`outstanding-cleanup-service`（2 處）、`outstanding-item-service`、`report-service` 仍用頁碼，不在本卡範圍，未處理。

## 主張分級
- **已證實（有執行輸出）**：逐頁差異 0（兩輪共 4,800 段，最終檔另跑 200 段）；17 種錯版；S、M、L 與各形狀步數；查詢計畫；上列紅測試。
- **由程式碼推得**：`review_json` 恆空、分岔是理由、MCP 不用改、`VACUUM` 風險。
- **推測**：接上後會紅的測試、三條違規可刪、卡 5 與卡 7 能交出所需的列。

## 反例嘗試
- **打穿後修好**：同時間 4,000 筆、欄位式的反駁、rowid 游標、每次開啟重建索引。
- **打不穿**：讀到一半持續寫入（每段歷史都測）、頁尾切在同一工作的決策之間、來源表被刪、來源少於一頁、檢查上限設為 1 或 3。
- **沒有專門測**：讀到一半匯入（隨機歷史只含新增、裁決、作廢、暫停、刪除）。

## 與前例的差異
- SQLite 文件建議用列值比較做續頁，沒提到親和性會讓它退化成只用第一欄，這是本次實測的補充：[Row Values](https://www2.sqlite.org/rowvalue.html)、[Fetch next page](https://use-the-index-luke.com/sql/partial-results/fetch-next-page)。
- 遞迴 CTE 的 `ORDER BY` 決定取出順序，文件用在走訪樹，這裡用來合併專案：[WITH](https://sqlite.org/lang_with.html)。
- 門檻演算法處理一筆多個分數；這裡一筆只有一個鍵，單純合併就夠：[Fagin 等](https://www.cs.ubc.ca/~laks/cpsc504/fagin-jcss03.pdf)。
- 通知 API 以空游標表示結束，和發現 7 一致：[Novu](https://docs.novu.co/api-reference/pagination)。

## 前例搜尋紀錄
- 查詢：SQLite row value comparison index range affinity keyset｜領域：資料庫查詢
- 查詢：SQLite recursive CTE ORDER BY priority queue latest row per group｜領域：資料庫查詢
- 查詢：threshold algorithm Fagin merging sorted lists top-k｜領域：演算法與資訊檢索
- 查詢：notification inbox snooze pagination cursor empty page｜領域：通知產品 API（沒找到延後到期的做法）

## 未查
- 每列標題、專案名稱、各專案筆數、`sourceRevision` 的成本。
- 收起的規則與知識頁要讀真實事實；原型用替身，5,000 筆收起的真實成本會更高。
- 卡 5、卡 7 的替身表是假設，它們的寫入成本沒量。
- 完整的 finalize 寫入門檻、整套測試、網頁與 e2e 都沒跑。
- 署名照任務書用 `session_01VUVzVCKnpZPjUBwD1qVnBE`，與本會話 `session_01VUVzVDUC8bwpE5cux2hmek` 不同。

```inv
基準：952eee9640766666e64f823497546cbed65083ec
git diff --stat 952eee9640766666e64f823497546cbed65083ec ffd81051559d3aa4254f528a7f227f5a7d8d6f1d
git grep -nE "SOURCE_LIMIT|attention\.(sources|pages)" 952eee9640766666e64f823497546cbed65083ec -- packages apps tests
git grep -nE "createPageInfo\(|localeCompare" 952eee9640766666e64f823497546cbed65083ec -- packages/storage/src
git grep -n "AS review_json" 952eee9640766666e64f823497546cbed65083ec -- packages/storage/src/knowledge-feedback.ts
ATTENTION_HISTORIES=300 ATTENTION_SEED=5001 npx vitest run --root . --config packages/storage/vitest.config.ts --disableConsoleIntercept tests/storage/attention-walk.test.ts
```

需要你決定：總數與側欄數字要不要改成不含已收起的項目？我建議改，這樣數字會和清單列出的筆數一致。
