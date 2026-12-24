# 第三階段補件：推導三個欄位、兩個視窗、由檔案找頁、兩個索引（#659）

- 起始 SHA：`30d3c955d59b61ec116296dbfa428c51a5af3133`，Node 26.15.1（SQLite 3.54.1），4 核 Linux。
- 產品沒有改動。全部是合成資料，寫在暫存資料夾，結束時刪除。
- `results/*.txt` 是下列指令的原始輸出。

## 重跑

先 `pnpm install --frozen-lockfile && pnpm build`。每支結尾印 `PASS`，任何一項不符就以 1 結束。

| 指令（在這個資料夾） | 回答 | 時間 |
| --- | --- | --- |
| `node a-write-points.mjs` | A：寫入後，欄位與規則各說什麼 | 約 5 秒 |
| `node a-backfill.mjs` | A：只有欄位的來源、回填 ID、互匯 | 約 18 秒 |
| `node b-windows.mjs` | B：第 201 筆、第 1,001 筆、字面值 `LIMIT` 清單 | 約 12 秒 |
| `node c-pages.mjs S M`、`node c-pages.mjs L` | C：三種查法 | 約 13 秒、61 秒 |
| `node d-indexes.mjs` | D：L 級完整收尾，先花約 1.5 分鐘造 L | 約 4 分鐘 |
| `P30_L_DB=<scale-L.sqlite> node d-indexes.mjs` | 同上，量既有 L 檔的複本 | 約 2.5 分鐘 |

## 真值怎麼來

- A：每個案例的欄位答案與規則答案都是手寫的，不是由 SQL 算出再比。
- B：資料是自己排的：最舊那筆是唯一的失敗，或與候選逐字相同，所以正確答案已知。
- C：JavaScript 對產生的資料逐頁逐檔暴力比對，不經 SQL。
- D：時間與狀態的期望值手寫；毫秒差另用 100,000 對時間和 JavaScript 的毫秒比。步數來自產品的 `withReadProbe`。

## A. 三個欄位改成推導

規則：

```
有效(f)  ⟺ f.reversed_at 是空值 ∧ (f.session_id 是空值 ∨ 該 Session 存在且未作廢)
需要複查 ⟺ 最後反駁 > 最後確認 ∨ 同一 Session 兩種回報並存
```

### 寫入點（`packages/storage/src`）

| 寫入點 | 今天做什麼 | 改成推導後答案變不變 |
| --- | --- | --- |
| `knowledge-service.ts:872` `applyKnowledgeFeedback`（收尾、metadata 更新） | 比現值新才移動確認；依時間設或清 review | 不變；**同一 Session 先 applied 後 contradicted 會變**（欄位沒有 review，規則要複查） |
| `knowledge-service.ts:1543` `updateKnowledge` | 本人確認：設為現在、清 Session 與 review；其他編輯照寫原值 | 不變 |
| `knowledge-service.ts:661` `revertConfirmation`（撤回確認，匯入也走它） | 放回 audit 的 `before_json` 快照 | 單純撤回不變。快照之後又有別的變動時會變（讀碼） |
| `session-deletion-service.ts:120` 永久刪除 | 清最後確認，不清 `review_json`；回報列級聯刪除 | **變**：確認退回前一筆有效的（今天變空白）；由它提出的複查消失（今天留著） |
| `session-record-service.ts:1767` 作廢、還原 | 不碰三欄 | **變**：作廢立刻失效，還原立刻回來 |
| `project-data-transfer.ts:3545`、`:3558` 匯入 | INSERT，或整列以較新者取代；回報列另外合併 | **變**：`merge` 留本機的列、`newer-wins` 拿對方的列，兩者都和合併後的回報不一致 |
| `project-data-transfer.ts:616`、`knowledge-own-session.ts:56` 匯入清引用 | 引用已刪除或別專案的 Session 時清確認，不清 review | **變**（review 失去來源） |
| `schema-migrations.ts:774` v5、`:1066` v17、`:1852`、`:2160` | 加欄；由 audit 回填回報；加 `reversed_at`；清別專案引用 | v17 只看 audit，沒有 audit 的舊欄位沒有回報列，見下節 |
| v57 與 `db:repair-instants` | 改寫時間的拼法 | 不變，但**回填要排在它之後**，因為時間進了 ID |
| `database-redaction.ts:918` 遮罩 | `review_json` 在 `REDACTABLE_FIELDS`，只遮文字 | 不變（讀碼） |

`knowledge-service.ts:1342` 的 INSERT、`archiveKnowledge`、慣例標記都不寫這三欄。實跑 14 個案例，**7 個答案會變**。

讀者的位置：

- 決策用：`knowledge-repository.ts:98`、`knowledge-review-hint.ts:151,158,266`、`agent-review-service.ts:388-390`、
  `knowledge-service.ts:181,532-535,721,1140,1155,1633,1696`、`session-record-codecs.ts:131-134,758-762`。
- 匯入匯出：`project-data-transfer.ts:616,1191,1396,2344,2799,3064,3258-3260`、`project-data-export.ts:80`、
  `version-rank.ts:8`、`stored-json-shapes.ts:131`、`knowledge-own-session.ts`。
- 已經由回報推導的：`knowledge-service.ts:1197`（`evidenceFor`）、`search-repository.ts:1091-1106`。它們排除已撤回的，**沒有排除已作廢的 Session**，所以今天同一筆 Knowledge 已有兩個答案。
- `SELECT *`：`git grep -nE "SELECT ([a-z_]+\.)?\*" -- packages/storage/src` 裡沒有一句讀 `knowledge` 或 `knowledge_feedback`；
  `knowledge-page-service.ts:1164,1753` 的 `k.*` 是 `knowledge_pages`。匯出依欄位清單讀整列，要另外處理。

### 只有欄位、沒有回報列

| 來源 | 怎麼造 | 回填 |
| --- | --- | --- |
| 1. 永久刪除提出反駁的 Session | 產品操作 | 不能：Session 已不在，`CHECK` 也不准沒有 Session 的 `contradicted` |
| 2. `newer-wins` 匯入本機已永久刪除的 Session 的反駁 | 兩台電腦 | 同上 |
| 3. 檔案沒有回報列（舊檔、手改） | 清空該表再匯入 | 可以 |
| 4. v17 之前、沒有 audit 的欄位 | 讀碼，沒有造 | 可以，同 3 |

永久刪除時 `knowledge_feedback` **跟著刪**（`ON DELETE CASCADE`，已實測），建議維持：規則本來就把不存在的 Session 視為無效。

### 回填 ID

```
id = 對應 audit 列的 id（有的話）
   否則 UUIDv8(SHA-256(["knowledge-feedback-backfill/1", knowledge, session, kind, at]))
```

不含專案、機器與時鐘。兩台各自回填後互匯：ID 相同，沒有第二筆，撤回後匯入也不會復活。
隨機 ID、把機器放進 ID 都變紅。最小反例：一筆本人確認，兩台各用隨機 ID，互匯後變 2 筆。

限制：一台回填、另一台有真的回報時，Session 的回報由 `UNIQUE (knowledge_id, session_id, kind)` 合成 1 筆；
**本人確認沒有自然鍵，會變 2 筆**，除非取 audit 的 id。答案（最大值）不變，但計數多 1，而且撤回只撤到一筆。
根治是替它加上自然鍵 `UNIQUE (knowledge_id, occurred_at) WHERE session_id IS NULL`，匯入視為同一事實（推論，未實作）。
沒有 audit 的回填列也不能由 `withdrawConfirmation` 撤回，因為它 `JOIN knowledge_audit`（讀碼）。

## B. 兩個視窗

| | N 筆 | N＋1 筆 | 有標示嗎 |
| --- | --- | --- | --- |
| 報告 200 | 風險有 1 筆失敗，決策 1，最舊那筆的證據 3 | **總數仍說 1 筆失敗，風險說沒有**；決策 0、證據 0 | 有：`completeness` 是 partial，網頁有提示 |
| 重複比對 1,000 | 找到逐字相同的 Knowledge | **找不到** | 提交的 Agent 看得到 partial；**人看的候選清單顯示 complete，沒有任何註記** |

建議：

- **報告 200：刪除。**風險是期間上的計數，`count(r) = Σ_{s ∈ 期間} [pred_r(s)]`，用 SQL 聚合；清單與證據用 `(completed_at, walk_seq)` 續讀。
  L 級最大專案 19,853 筆的狀態聚合是 49 ms；今天整份一年報告是 997 ms。
- **比對 1,000：刪除。**`top3(c) = max₃ { score(c, k) : k ∈ 全部 }`，逐列讀、只留三筆，記憶體 O(1)，時間 O(N)。
  每個候選（約 600 字元的內容）：1,000 筆 61 ms、5,000 筆 292 ms、20,000 筆 1,173 ms。它已經在寫鎖之前算
  （`knowledge-candidates.ts:679`），所以不擋別的寫入。真的嫌慢時改用詞的倒排索引：分數 ≥ 0.3 必有共同的詞，所以不漏（推論）。
- 若暫時保留，至少要把 partial 帶到人看的清單。

字面值 `LIMIT <數字>`：`git grep -nEi "LIMIT [0-9]+" -- packages/storage/src` 共 41 行。39 行只取一筆，1 行會截斷
（`knowledge-page-service.ts:1164` 的 200 頁，已登記為 `attention.pages`），1 行是登記表自己的文字；沒有續讀的。
分類寫在 `b-windows.mjs`，多一行或少一行都會變紅。

## C. 由檔案找相關的頁

每筆 Session 20 個檔案、每頁引用 20 筆 Session、2% 已作廢，寫入的 Session 改 20 個檔案，其中一個是熱檔。記憶體資料庫。

| 級（Session／頁）與熱檔 | 兩段連接，檔案先 | 兩段連接，頁先 | 反查表 |
| --- | --- | --- | --- |
| S（5,000／100），2,549 | 2,602 列，37,019 步 | 178,102 步 | 110 列，2,644 步 |
| M（20,000／400），2,549 | 2,620 列，39,671 步 | 1,098,608 步 | 397 列，9,400 步 |
| M，10,000 | 10,087 列，144,114 步 | 721,974 步 | 428 列，10,060 步 |
| L（100,000／2,000），2,549 | 2,613 列，45,254 步，約 1.5 ms | 5,964,789 步，約 300 ms | 806 列，19,312 步，約 0.4 ms |
| L，50,000 | 50,066 列，712,594 步，約 20 ms | 3,633,554 步 | 2,023 列，48,400 步，約 1 ms |
| L，沒有熱檔 | 70 列，1,629 步，約 0.1 ms | 6,078,232 步 | 34 列，905 步 |

「列」是中間讀到的列數。成本公式：

```
檔案先 = Σ_{f ∈ F} |S(f)|     頁先 = 引用數 × |F|     反查 = |F| + 命中的 (檔案, 頁)
```

反查表的代價（兩種做法都要的 `路徑 → Session`、`Session → 頁` 不計）：

- L 級多存 782,139 列，每頁約 400 列。
- 一頁多引用一筆 Session：多寫 19–20 列。整頁重算一次約 23,000 步；這裡用的是直接重算，不是最省的寫法。
- 新 Session：0 列，因為還沒有頁引用它。
- 已引用的 Session 改檔案、作廢、還原或刪除：引用它的每一頁都要更新；漏掉一條寫入路徑就是錯的答案。

**建議：兩段連接，檔案先，不另存反查表。**它由已存的事實算出，沒有要同步的第二份。
**翻轉條件**：單次寫入的 `Σ|S(f)|` 使查詢超過預算。實測每筆約 14–18 步、0.4–1 µs，所以 10 ms 約是 10,000 到 25,000 筆。

## D. 兩個索引的寫入成本

L 級 100,050 筆 Session，寫入有 20,001 筆的專案。四種索引以 ABBA 順序交替，每種 16 次完整 `finalizeSession`，取中位數。
產生的 Session 沒有開始時間，量之前先補上不同的值，否則新欄位全是空值。

| 索引 | 交易步數 | 寫入列數 | WAL 頁框（整個呼叫） | 交易中位數（中間一半） | 大小 | 建立 |
| --- | --- | --- | --- | --- | --- | --- |
| 今天 | 11,135 | 84 | 140 | 18.2 ms（16.3–21.8） | 7.6 MB | 228 ms |
| 完成時間加寬 | 11,160（+25） | 84 | 136 | 15.9 ms（15.2–16.8） | 10.9 MB（+3.3） | 382 ms |
| 加長度索引 | 11,166（+31） | 84 | 144 | 16.5 ms（15.5–20.3） | 12.8 MB（+5.2） | 570 ms |
| 兩個都加 | 11,191（+56，0.5%） | 84 | 142 | 16.3 ms（15.4–17.8） | 16.0 MB（+8.4） | 612 ms |

讀取那一邊（19,853 筆的專案）：期間欄位 238,255 → 138,989 步、58 → 17 ms；最長一筆 593,088 → 17 步、49 → 0.05 ms。

- 交易內增加的步數是確定的；時間差比雜訊小，不能說哪一種比較快。
- 「整個呼叫」今天在 L 是 13 秒，幾乎全在提交後對每一頁各查一次新 Session（`docs/testing.md` 已登記的 late Sessions）。
  重複樣本把頁移到別的專案避開它，另外每種各量一次含頁的完整呼叫。整個呼叫的步數差來自樣本之間多出的 Session，不是索引。
- 計畫都是 `COVERING INDEX`、沒有暫存排序。**查詢的式子必須逐字相同**：產品今天的寫法 `COALESCE(json_extract(…))` 只得到 `INDEX`。
- 作廢最長的 9 小時後，最大值立刻是 2 小時 123 毫秒；還原後回到 9 小時。
- 沒有開始、開始不早於完成、文字、空字串、`now`、13 月，共 11 對，都不報錯。守衛不能省：
  `julianday('now')` 在索引裡會報錯，而開始與完成是文字比較，所以要先用 `GLOB` 確認形狀。
- `{}` 是合法 JSON，但沒有 `$.status`，任務書的式子得到 `NULL`，不是 `not_supplied`。要一致就再包一層 `COALESCE`。

## E. 前例：無法判定的新資料要不要讓隱藏的提醒回來

| 系統 | 領域 | 規則 |
| --- | --- | --- |
| [Nagios Core `checks.c`](https://raw.githubusercontent.com/NagiosEnterprises/nagioscore/master/base/checks.c) | 監控 | 一般確認：任何狀態改變就移除，狀態變成 UNKNOWN 也算；sticky 確認：只有回到 OK 才移除 |
| [Grafana Alerting](https://grafana.com/docs/grafana/latest/alerting/fundamentals/alert-rule-evaluation/nodata-and-error-states/) | 監控 | 無資料或錯誤時，預設**另開**一則 `DatasourceNoData`／`DatasourceError`，與原警示獨立，原靜音可能不適用；也可選維持上次狀態 |
| [Sentry](https://raw.githubusercontent.com/getsentry/sentry-docs/master/docs/product/issues/states-triage/index.mdx) | 錯誤追蹤 | 封存後預設在事件量顯著增加時才回來，或到指定時間、次數、人數；選 Forever 就不回來 |
| [Gerrit attention set](https://raw.githubusercontent.com/GerritCodeReview/gerrit/master/Documentation/user-attention-set.txt) | 程式碼審查 | 「只是上傳新 patchset 不是相關事件」；使用者的投票因此過期才加回 |
| [GitLab 待辦](https://gitlab.com/gitlab-org/gitlab/-/raw/master/doc/user/todos.md) | 議題追蹤 | 稍後提醒到期就回來 |

這五個原文的共同點：「有新資料」本身不是回來的理由；回來需要已判定的改變（狀態、數量、投票過期）或時間到。
反例：Linear 的搜尋摘要說新活動會取消稍後提醒，原文沒有讀。
「無法判定」在 Grafana 是另一則、可另外處理的訊號。只有 Nagios 的一般確認會因 UNKNOWN 而回來，因為 UNKNOWN 在那裡是一種狀態。
對產品的建議（推論）：原提醒維持隱藏，另外顯示「有 n 筆無法判定」的計數。

## 未證明的範圍

- 沒有在產品裡實作推導、回填、兩段連接或索引；A 的回填直接寫資料庫，不是 migration。
- 來源 4、遮罩、v57 的順序是讀碼。匯入只試了 `merge` 與 `newer-wins` 各一個形狀。
- 慣例標記（`convention_confirmed_at`）也會被反駁撤掉，它不在推導範圍；作廢反駁後 review 消失，慣例不會自己回來。
- C 沒有處理「依據不足」的頁（`lack`，今天視為與每筆 Session 相關）與連結的 Session；檔案分布是合成的，資料庫在記憶體，沒有量冷快取。
- D 的 L 資料每筆驗證狀態都相同，真實檔的索引大小會不同；只量一台機器、熱快取。沒有量 metadata 更新、作廢與匯入的寫入成本。
- E 的 Sentry、Grafana、Gerrit、GitLab、Nagios 讀的是官方原始檔；PagerDuty 的網站被網路政策擋下，沒有讀。
