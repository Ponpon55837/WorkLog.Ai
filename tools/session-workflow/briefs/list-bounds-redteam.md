# 工作清單有界讀取 設計紅隊報告

H 3 M 4 L 2（針對任務書的原候選設計）。原候選不能照做：Agent 索引少了專案鍵，暫停專案與作廢列仍要逐筆略過，零命中時讀取量沒有上限。

設計結論：H 0 M 0（依我修正後的規格，自評，沒有第二人複核）

- 原型分支：`claude/list-bounds-proto`
- SHA：`e86de79cdf2b20dc236d001cac0e2ad0e362c29b`
- **有 3 個測試是紅的**，原因都是登記值還沒更新。任務書禁止改登記值，所以我沒動。
- 沒跑整套測試，也沒開 PR。

## 發現

步數都是 VM steps，每頁 20 筆。

| # | 級別 | 最小反例 | 修法 |
|---|---|---|---|
| 1 | H | 暫停專案在前面有 2,000 列：頁 905→20,905。候選只登記、不修 | 專案當鍵，各專案合併後 ΔW=0 |
| 2 | H | 候選的 `(agent_client, completed_at, walk_seq)` 沒有專案，「Agent＋專案」「Agent＋暫停」會退回逐筆測試 | 加寬既有索引，不另加一個 |
| 3 | H | 逐筆測試的條件零命中時沒有上限：M 級驗證 335,068 步，文字搜尋 7,770,347 步 | cursor 頁最多檢查 2,000 列，之後回 `work_budget` 加續頁鍵 |
| 4 | M | 任務書漏列：作廢列在前面 2,000 列，**預設清單** 905→10,905 | 作廢與否當鍵 |
| 5 | M | E2「每多一專案 ΔW=0」不成立，候選自己也做不到，也和 `docs/architecture.md` 的規則衝突 | 改成每個追蹤專案多一次定位（約 26 步），執行次數與列數為 0；暫停專案為 0 |
| 6 | M | 條件表漏了 `commitSha`、`startedIn`、`updatedIn` | 補進表，並由程式結構保證（見規格） |
| 7 | M | 原型抓到：單一專案已暫停又帶驗證篩選時，每頁都是空的卻回「還有」（第 343 段歷史） | 「已暫停的單一專案」變成沒有任何分割 |
| 8 | L | 一個 Agent 名稱有兩種儲存寫法，會打亂鍵的順序 | 每種寫法各是一個分割 |
| 9 | L | 專案列已不存在的紀錄，舊清單會列出，總數卻不算 | 新清單和總數一致；外鍵本來就擋住這種列 |

## 最終規格

**公式**：`W = c₀ + w_P·P + w_seek·(S + d) + w_t·S`

- P 是分割數：追蹤專案 ×（有 Agent 時）名稱寫法 × 有效/作廢。
- d 是頁碼位移。
- 只有鍵條件時 S = k＋1；有逐筆測試時，cursor 頁 S ≤ 2,000。

**條件表**

| 條件 | 處理 | 使用的索引 |
|---|---|---|
| 專案範圍、追蹤中 | 在鍵裡 | 各索引的專案欄 |
| 有效 | 在鍵裡 | `idx_sessions_project_voided_completed` |
| 只看作廢 | 在鍵裡 | 新增 `idx_sessions_project_voided_only`（部分索引） |
| 含作廢 | 在鍵裡 | `idx_sessions_project_completed_walk` |
| Agent（可加任何作廢狀態） | 在鍵裡 | `idx_sessions_agent_client_project`，改為 `(agent_client, project_id, (voided_at IS NULL), completed_at DESC, walk_seq DESC)` |
| 完成日期、排序 | 在鍵裡 | 同上各索引的尾欄 |
| 驗證、進行中、文字、開始日、更新日 | 逐筆測試 | S 有上限 |
| commit 前綴 | 自己的索引選出少數列再排序 | `idx_sessions_commit_sha` |

**機制**：用一條遞迴查詢做多路合併，`ORDER BY` 就是優先佇列。

| 做法 | P=5 步數 | P=205 步數 | P=205 執行次數 | P=205 時間 | 結論 |
|---|---|---|---|---|---|
| 遞迴查詢（SQL） | 1,710 | 6,666 | 1 | 0.20 ms | 採用 |
| JS 合併 | 486 | 5,442 | 206 | 6.12 ms | 否決：執行次數隨專案數成長 |
| 在列上存「專案可列出」欄 | – | – | – | – | 否決：暫停一次要改寫每列 67 步，20,000 列約 134 萬步，還要多兩個索引 |

**逐處處理**
- `query/session-order.ts`：所有依顯示順序的讀取都走 `sessionsInOrder`。
- `session-repository.ts`：`buildFilter` 只解析一次，每個條件只能進「鍵」或「逐筆測試」其中一份。
- `keyset.ts`：`runKeyset` 多一個可選的 `lastExamined`。
- `context-recall-service.ts`：近期決策改走同一條順序。

**遷移 80**
- 加寬 Agent 索引、新增作廢索引、刪除 `idx_sessions_completed`，索引總數不變。
- 已出貨的遷移 55 要改成 `DROP INDEX IF EXISTS`，因為基底結構不再建立那個索引。

**提交切分**
1. 遷移 80、索引清單、測試夾具。
2. `sessionsInOrder` 與隨機歷史測試。
3. 清單、頁碼、前後筆改走新順序。
4. 逐筆測試的上限與 `work_budget`。
5. 近期決策。
6. 登記值退役。

**必測反例**：上表 1、3、4、7，加上同毫秒多筆、兩頁之間寫入、每一種成對組合。

**和計數器那張卡的交界**：頁碼清單的「頁」屬於這張卡，精確總數仍是 O(F)。總數改用計數器後，頁碼清單只剩位移成本 d。

## 量測

**基準表**（頁／頁＋總數）

| 情境 | 之前 | 之後 |
|---|---|---|
| 基準（5 專案 400 列） | 905／2,210 | 2,302／3,607 |
| 範圍外 +2,000 | 905／2,211 | 2,302／3,608 |
| 專案 5→45 | 1,145／3,138 | 3,326／5,335 |
| 頁後 +2,000 | 905／8,210 | 2,302／9,607 |
| 暫停專案 +2,000 | 20,905／22,210 | 2,302／3,607 |
| 其他 Agent +2,000 | 10,946／14,235 | 2,461／4,178 |
| 作廢 +2,000 | 10,905／12,211 | 2,302／3,608 |
| Agent 零命中 | 12,021／12,110 | 198／295 |
| 只看作廢，另有 2,000 筆有效 | 12,020／12,102 | 139／221 |

**S／M／L**（cursor 一頁，步數與毫秒）

| 讀取 | S 前→後 | M 前→後 | L 前→後 |
|---|---|---|---|
| 預設 | 967→2,568 | 1,027→2,948 | 1,207→4,088（0.61→0.94 ms） |
| Agent 零命中 | 20,052→346 | 80,092→656 | 400,212→1,586（158→0.29 ms） |
| 驗證零命中 | 83,850→291,420 | 335,068→292,244 | 1,674,687→294,396（195→10 ms） |
| 文字零命中 | 1,943,795→1,037,417 | 7,770,347→1,038,243 | 38,846,553→1,040,395（1,695→36 ms） |

**成對組合**：9 種組合（Agent＋專案、Agent＋日期、作廢＋專案、作廢＋Agent 等），各放 2,000 列被其中一個鍵擋掉的列。之前最多 +22,000 步，之後全部 +0。

**深頁**：6,000 列走 300 頁，第 2 頁到倒數第 2 頁都是 2,406 步，6,000 筆都不重複。

**索引成本**

| 項目 | 結果 |
|---|---|
| 新增一列 | 884→901 步 |
| 作廢 | 1,029→1,050 步 |
| 恢復 | 1,001→1,021 步 |
| 檔案大小 | S +0、M +0.5 MB、L +2.3 MB |
| 遷移 80 的 SQL | S 72、M 105、L 308 ms |
| 第一次開檔（基準檔在 77 版） | S 0.5、M 2.6、L 9.5 秒，我推測主要是升級前備份，沒有拆開量 |

**變差的地方，需要你知道**
- 預設頁多約 1,400 步，每個追蹤專案再多約 26 步。
- 逐筆測試的 cursor 在小資料比以前貴。例如前面有 2,000 筆不符：33,221→298,489 步，而且第一頁會是空的、帶續頁鍵。
- 驗證篩選的「頁＋總數」多約 47%（L 級 1,668,677→2,452,873），因為要多一次排序。
- 跨專案的頁碼深頁變貴：第 50 頁 11,659→60,035 步。
- 近期決策零命中仍沒有上限，單一專案 2,400 列時 7,709→12,521 步。

## 四問

1. **根因**：清單沿全域時間順序走，等值條件不在鍵裡，所以每一列被擋掉的資料都要付費。
2. **同類**：見「同類」。
3. **能否用公式**：可以。`tests` 直接由「逐筆測試是否為空」導出，不靠手抄清單。空清單、單一專案、全部專案、10 萬筆都量過。
4. **改了哪些測試**：
   - `session-list-plans`、`session-adjacent`、`session-list-names`：索引名稱改變。
   - `session-list-names`：專案不存在的紀錄從列出改為不列；文字搜尋最後一頁多一次執行。
   - `schema-migrations`、`schema-migration-67` 與夾具：標記遷移 80，補回退役索引的定義。

## 規則層級

| 規則 | 層級 | 為什麼不能更高 |
|---|---|---|
| W 公式與 E1–E4 | 數學公式 | 已是最高 |
| 多路合併，O(P＋(S＋d)·log P) | 已知演算法 | 取前 k 筆需要順序，沒有封閉公式 |
| cursor 續頁 | 已知演算法（keyset） | 同上 |
| S = 2,000 | 普通程式 | 常數是成本取捨，沿用討論串清單的既有值 |

## 同類

只列與量測，沒有修改。

```
git grep -nE "TRACKED_PROJECT_SQL" -- packages/storage/src
git grep -nE "runKeysetMerged|mergedInKeyOrder" -- packages/storage/src
```

在 S 級資料庫暫停 10 個專案中的 9 個，比較步數：

| 清單 | 前→後 | 判定 |
|---|---|---|
| 讀取紀錄 | 6,514→9,575；另測前面 2,000 列暫停：頁 888→20,888 | **同一種病，要另開卡** |
| 待結項 | 69,330→2,812 | 沒有此病，但成本隨待結項數量成長 |
| 候選 | 571,287→18,534 | 沒有此病，基礎成本高 |
| 討論串 | 135,062→12,894 | 沒有此病 |
| 知識頁 | 899,212→20,393 | 沒有此病，基礎成本高 |
| 審查、清理、回補、整理請求 | 都下降 | 沒有此病 |

Knowledge 清單只在沒有 Knowledge 的夾具量過（187 步），不能當結論。報告類清單沒有量。

## 登記值要改

| 檔案 | 舊→新 | 理由 |
|---|---|---|
| `query-contract-allowlist.json`：`session-repository.ts` offset | 1→0 | 移到新檔 |
| 同檔：`query/session-order.ts` offset | 0→3 | 位移只數鍵，不讀列 |
| `read-budget-known-growth.json`：voided only | 1,813→退役（實測 127） | 不再隨歷史成長 |
| 同檔：one Agent | 1,814→退役（實測 191） | 同上 |
| `scope-work.test.ts` 的 `PHASE_3` | 12 筆→0 | 都已符合 E1 |

我在副本套上 allowlist 與 `PHASE_3` 的變更，這兩個檔案只剩「我填的理由太短」一項失敗。`scale-known-violations.json` 與 `work-baseline.json` 也有相關項目，沒有重算。

**會撞到的檔案**：`schema-migrations.ts`（79 號由時間統計使用）、`database-schema.ts`、`session-repository.ts`、`keyset.ts`、`eslint.config.js`、`schema-migration-fixture.ts`。

## 主張分級

- **實測**：以上所有步數、毫秒與測試結果。
- **推論**：開檔時間主要來自備份；小資料的成本交叉點約在 17,000 列。
- **自評**：H0 M0。

## 反例嘗試

`npx vitest run --root . --config packages/storage/vitest.config.ts tests/storage/session-order.test.ts` → `Tests 2 passed (2)`。2,000 段隨機歷史差異 0，內容含同毫秒完成，以及頁間的新增、作廢、恢復、刪除、改完成時間、暫停與恢復追蹤。

錯版 13 個，各跑 300 段，全部被抓到：
1. 續走用近端界線
2. 續走忘了遠端界線
3. 只比完成時間
4. 佇列只排完成時間
5. 讀了全部專案
6. 遺失有效/作廢鍵
7. 「含作廢」只讀有效
8. 續走忽略方向
9. 最後檢查列差一
10. 截斷卻回「完整」
11. 作廢走錯索引
12. Agent 走錯索引
13. 暫停的單一專案仍留在鍵裡

第 8 個原本存活，補了由舊到新的比對後才抓到。

其他相關測試：最終版除上述 3 個登記檔外都通過。`list-filters` 需 131 秒，基準也要 126 秒，不是我弄慢的。

## 與前例的差異

- SQLite 文件說明遞迴查詢的 `ORDER BY` 決定處理順序，`OFFSET` 略過的列仍會被處理。這和我量到的深頁成本一致。
- 門檻演算法處理多個排序串列的一般聚合。這裡只有單一排序鍵，一般多路合併就夠。
- DynamoDB 也是先限制檢查列數再過濾，空頁仍可能帶續頁鍵。本設計相同，另外標明原因 `work_budget`。

## 前例搜尋紀錄

- 查詢：SQLite recursive CTE ORDER BY LIMIT priority queue k-way merge skip scan top N per group｜領域：資料庫引擎
- 查詢：Fagin threshold algorithm top-k k sorted lists merge optimal aggregation middleware｜領域：演算法理論
- 查詢：DynamoDB Query Limit applied before filter expression empty page LastEvaluatedKey pagination｜領域：雲端 API 設計

Sources:
- [SQLite WITH clause](https://sqlite.org/lang_with.html)
- [Optimal aggregation algorithms for middleware](https://arxiv.org/abs/cs/0204046)
- [DynamoDB query pagination](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Query.Pagination.md)

## 未查

- 頁間**匯入**沒有進隨機歷史。
- 隨機歷史沒有涵蓋進行中、開始日、更新日、commit，也沒有同一 Agent 的兩種寫法。
- 整套測試、伺服器與 MCP 測試都沒跑。
- 從 78、79 版升級沒測，這個分支沒有那兩個遷移。
- 量測腳本只在這個容器的暫存區，沒有推送。

```inv
基準：66e3396328eddde4d3d4ddb35193c7aa8eafdca7
git grep -n "idx_sessions_completed" -- packages/storage/src
git grep -nE "TRACKED_PROJECT_SQL" -- packages/storage/src
git grep -nE "runKeysetMerged|mergedInKeyOrder" -- packages/storage/src
git grep -n "listSessionsByCursor\|listSessionsForAgent" -- apps packages/*/src
git diff --stat 66e3396328eddde4d3d4ddb35193c7aa8eafdca7 e86de79cdf2b20dc236d001cac0e2ad0e362c29b
```
