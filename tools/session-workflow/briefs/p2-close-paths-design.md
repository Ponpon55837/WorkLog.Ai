# 第二階段收尾 路徑這組 設計報告

H 0 M 0 L 7。結論：**只改程式可以移除全期熱點的 growth 登記、路徑搜尋的步數部分和兩個路徑上限；其餘登記過不了現行門檻，要改門檻式子才能移除。**

設計結論：H 0 M 0

這個結論的前提是採用下面的門檻式子。若不採用，首頁、熱檔、日期範圍熱點和路徑搜尋在 L 的列數仍要留登記，EXIT₂ 不成立。

- 原型分支：`claude/p2-close-paths-proto`
- 完整 SHA：`df94b29d3d929f554db7900710a70581aace6985`
- 登記值檔案、預算與門檻都沒動。

## 每一筆登記

這是我這台容器在 Node 26.15.1、L 上量的，格式是步數／列數／毫秒。

| 登記 | 現在 | 原型 | 根因 | 處置 |
|---|---|---|---|---|
| 首頁 growth | 2,574,821／31／421 | 455,668／33／90 | 每次展開全部 Session 的檔案清單來數不重複檔案 | **式子不對，附推導** |
| 路徑搜尋 growth | 1,530,237／27／85 | 9,936／29／0.9 | 找檔案的 Session 要掃整個專案 | **移除登記**（9,936 ≤ 10,940） |
| 路徑搜尋 rows | 27 | 29（上限 24.4） | 列數 = 10 + 改過該檔的 Session 數（2／7／19） | **式子不對，附推導**；M 已過 |
| 熱檔歷史 growth+rows | 647,649／2,022／61 | 不變 | 2,001 列是逐筆比對 appliesTo 的 Knowledge，其餘是計數 | 列數**併入 `claude/applies`**；計數**式子不對** |
| 冷檔歷史 growth+rows | 68,481／2,009／7 | 不變 | 全部成長都來自同一個 Knowledge 掃描 | **併入 `claude/applies`** |
| 熱點日期範圍 growth+rows | 2,307,646／32,902／50 | 不變 | 期間內本來就有 41,600 列 | **式子不對，附推導** |
| 全期熱點 growth | 15,650／1,249／4.1（74 句） | 6,609／269／2.1（25 句） | 每個專案各讀一次前 N 名 | **移除登記** |

- 路徑搜尋的 aggregated 登記，以及全期熱點的 rows 登記（都掛第三階段），現在也會通過。它們會變成過期登記，要一起移除。
- `graph.pathSearch.scan` 與 `graph.pathDerived` 兩個上限已移除，路徑搜尋只剩 `maxEdges` 1,000。
- `window-registry.ts` 還有三筆 `removedIn: 2`，屬於別條線：`relatedWork.postings`、`search.weightedReferences`、`search.weightedPaths`。

## 任務書六個問題

1. **實際讀了什麼**：見上表。
2. **首頁不重複檔案數**：不能數 `path_stats`。它排除超過 20 檔的 Session，又會合併大小寫；M 是 155,638，真值 155,641。改用新表 `graph_files`，S、M、L 都和事實逐列相同（60,448／155,641／301,164 列，差異 0）。
   - 投影不完整時改回舊的精確計數，所以總數永遠是真數字。
   - 暫停的專案不在範圍內；作廢會把次數減掉。
3. **路徑搜尋**：檔案改走 `session_paths` 索引，共同修改併進同一次搜尋。
   - 「沒有路徑」只有在一端全部展開，且用到的專案索引都完整時，才算 complete。
   - 一萬個 Session 改過的檔案，最多讀 1,000 筆候選就停，回 partial。
4. **日期範圍熱點**：期間越長讀越多是本質。每日彙總在 L 只把 41,600 列降到 40,723 列（省 2%），否決。
5. **全期熱點**：句數隨專案數成長，改成一句就能讀完。
6. **正確性**：見「主張分級」。

## 最終規格

### 式子與演算法

- **`graph_files`**：`(project_id, path) → entries`，內容是未作廢 Session 清單中每個原始檔名出現的次數。用增量視圖維護的計數法，每次寫入的成本與該 Session 的檔數成正比。
- **路徑搜尋**：逐層同步的雙向廣度優先搜尋。兩端各展開完 a、b 層且沒有共同節點時，距離必大於 a+b。下一層的第一個共同節點長度至多 a+b+1，所以必為最短。舊的「找到但沒證明最短」分支因此到不了，已刪除。
- **全期熱點**：以堆積做 k 路合併（遞迴查詢加 `ORDER BY`）。讀 P 個專案的第一名，再加至多 `limit` 次下一名。

### 門檻式子（只提案，沒有改）

> 步數上限 = 1.25 × Σᵢ〔S 的步數ᵢ × max(1, Dᵢ,T ÷ Dᵢ,S)〕+ 500
>
> 計數列上限 = 1.2 × S × (D_T ÷ D_S) + 10
>
> 有上限的清單列 = 1.2 × S + 10 + (A_T − A_S)

- i 是每一句查詢，Dᵢ 是它自己的來源列數，A 是答案本來該有的列數（受頁大小或 `maxEdges` 限制）。D 與 A 都由量測程式直接查事實，不可取自被測的讀取。
- 係數 1.25、500、1.2、10 沿用現行門檻，沒有新常數。
- 依據：每列步數在三個大小下幾乎不變。首頁的 Session 計數是 3.0，檔案計數是 5.0，關聯計數是 7.5。
- 整頁只用一個 D 不行，我試過：L 的首頁計數 454,262 會超過 371,747。

| 案例 | M 上限／實測 | L 上限／實測 |
|---|---|---|
| 首頁 | 204,747／163,092 | 572,402／455,668 |
| 日期範圍步數 | 621,656／486,113 | 3,112,371／2,307,646 |
| 熱檔（不含 Knowledge） | 143,628／113,864 | 730,021／579,587 |

舊的首頁（2,574,827）在這個式子下仍然會紅，所以式子還擋得住退步。

### 成本

| 項目 | S | M | L |
|---|---|---|---|
| `graph_files` 大小 | 4.9 MB | 12.6 MB | 24.5 MB |
| 遷移 | 0.57 秒 | 2.2 秒 | 10.7 秒 |
| 背景重建 | 8.3 秒 | 51.6 秒 | 482 秒（同時在跑測試，偏高） |

- 改寫一個 20 檔的 Session：2.04 → 2.19 ms，重複跑的一輪步數 712 → 739；全換成新檔名的一輪是 6,072 → 7,956 步。
- 重建最長單片：M 原型 523 ms，基線 544 ms，是既有現象。L 是 2.3 秒，基線的 L 沒量。

### 提交切法

1. 遷移 90、`session_paths` 版本 2、`graph_files`、首頁總數。
2. 路徑搜尋改走索引，併入共同修改，移除兩個上限，並更新文件與量測程式。
3. 全期熱點一句讀完。
4. 門檻式子與登記值（需裁定後才做）。

### 會紅的測試

原型已修的：遷移底表、表格清單、投影版本、文字欄位清單、`graph-path`、`graph-provenance`、`path-search-bench`。

原型沒修、留給實作者的：
- `tests/redesign/fixed/issue-616.test.ts` 和 `tests/mcp/server.test.ts` 的「explains how two graph nodes are related…」。原因是全新資料庫的索引還沒建第一輪，測試要先等索引建好；616 還得能在舊版上執行。
- `path-search.bench.mjs` 仍讀已移除的上限，現在跑會丟錯。固定題與保留題檔案的 `budget` 欄、`path-judge.mjs` 的原因表、`path-search-mutants.mjs` 要一起改。
- 文件待改：`rest-api.md:179`、`mcp-tools.md:823`、`testing.md`、`1.8.0-notes.md`。

### 必測反例與驗收條目

| 條目 | 狀態 |
|---|---|
| 有效性與去重都在取前 N 之前 | 已覆蓋（`counts a Session of 20 files and not one of 21`、`counts a Session once for two spellings of one key, with one head`） |
| 大量無效歷史下仍成立 | 已覆蓋（`pays for the index rows of Sessions that only renamed the file away…`、`finds the 2-step path behind 600 links to voided Sessions…`） |
| 增量等於重建 | 已覆蓋（`equals the facts with a 48-bit hash in UTC`、`… 3-bit hash …`，含新欄與新表） |
| 同一快照比新舊 | **缺**：這次用一次性腳本比，要做成固定測試 |
| JS 與 SQLite 文字排序一致 | **缺**：要補增補平面、大小寫、NFC／NFD 同分時的全期熱點順序 |
| 新欄位走既有批次、斷點、中途變更框架 | 已覆蓋（`session-paths-history`、`projection-lifecycle`） |
| 索引落後時不給假答案 | 已覆蓋（`never calls a path shortest or missing while the index lacks a Session…`、`counts no voided Session in a co-change…`） |

### 錯版

我做了 14 個，全部被測試殺掉：

1. 改名列也計數
2. 不處理不成對代理字元
3. 忽略原始拼法
4. 索引不完整仍信任總數
5. 作廢的 Session 仍算
6. 超過 20 檔的也算共同修改
7. 兩個 Session 就算共同修改
8. 隱藏 pending
9. 熱點跳過同分
10. 堆積排序漏掉失敗數
11. 額度用完當成沒有路徑
12. 無效列不計費
13. 次數歸零不刪列
14. 每層只展開前 50 個節點

第 5、12 個第一輪存活，補了兩題後才殺掉。

### 會變的登記值

- 移除：路徑搜尋的 growth 與 aggregated；全期熱點的 growth 與 rows。
- 重錄：首頁步數 184,951／601,029／2,574,821 → 69,924／163,092／455,668，句數 29 → 31。
- 重錄：路徑搜尋步數 76,796／306,255／1,530,237 → 8,352／8,934／9,936，句數 12 → 14。
- 重錄：全期熱點句數 34／44／74 → 25／25／25。

### 會撞到的檔案

- **`claude/applies`**：18 個相同檔案，最重的是 `session-paths.ts`、`hotspot-repository.ts`、`schema-migrations.ts`。它也把投影設為版本 2，合併後要改成版本 3，或在發布前共用一次重建。`graph_files` 只在 `session_paths` 這張表變動時維護，`projectionReadState` 要傳 `"session"`。
- **`claude/time-range`**：10 個相同檔案，最重的是 `schema-migrations.ts`、`database-schema.ts`、`store.ts`。
- `claude/list-bounds` 與 `claude/context-open-items` 不在遠端，無法比對。

### 使用者看得到的改變

- 含共同修改的路徑會搜尋全部 Session，找得到更多，多數答案變成完整，共同修改次數也可能變大。
- **會少找到的情況**：L 的固定題 40 題中有 1 題，舊版在最近 200 個 Session 內找得到，新版先用完 1,000 額度，回 partial。
- L 上檔案對檔案的題目，從 2/40 完整變成 40/40。
- 索引未建好、落後或跳過某個 Session 時，路徑答案會是 pending，和檔案歷史、熱點的現有行為相同。唯讀開啟時也不會自動補上。
- 提示文字改變，兩個舊上限名稱不再出現。

## 四問

1. **是根因嗎？** 是。三項成長分別來自掃清單、掃專案、逐專案查詢，都改成索引或計數表，沒有加快取或放寬上限。
2. **同類一起查了嗎？** 有，見「同類」。
3. **能由資料不變量寫成式子嗎？** 能：`graph_files` 是一個加總等式，最短路徑有上面的證明，門檻按來源列數縮放。
4. **有改測試來通過嗎？** 有改預期：
   - 三類清單多了新表、新欄或新版本。
   - 掃描上限與舊共同修改視窗的題目，因功能移除而刪除或重寫。
   - 超過一萬個 Session 那題，從「可以是 partial」收緊為「必須找到且完整」。
   - 刪除了已移除函式 `shortestPath` 的單元測試。

## 規則層級

- **數學式**：`graph_files` 的加總等式、最短路徑證明、門檻式子。
- **已知演算法**：計數法、雙向廣度優先搜尋、k 路合併。這些是求值步驟，不能只用一個式子取代。
- **一般程式**：索引不完整時的退路與 pending 判斷。它取決於執行當下的狀態，無法往上升。

## 同類

- `git grep -nE "json_each\(.*changed_files_json" HEAD -- packages/storage/src`：3 處。`session-repository.ts:958`、`knowledge-page-progress.ts:424`、`knowledge-review-hint.ts:87` 不在這組登記，未改。
- `git grep -nE "\.slice\(0, limit\)" HEAD -- packages/storage/src`：熱點那處逐專案查詢已改，其餘未處理。
- `git grep -n "CROSS JOIN" HEAD -- packages/storage/src`：新增的連接都指定了讀法，`cross-join-naming` 通過。

## 主張分級

- **實測**：
  - 2,040 段隨機歷史在定稿碼上差異 0。
  - 固定題與保留題在 S、M、L 共 1,440 題，錯誤的完整答案 0、無效路徑 0。保留題只用過一次。
  - 首頁、熱點、檔案歷史的新舊比對，在 S、M、L 完全相同（L 共 411 題）。
  - 定稿碼上 54 個受影響的儲存層測試檔全綠。
- **證明**：最短路徑的停止條件。
- **推論**：`claude/applies` 合併後，冷檔的登記會消失，熱檔的列數降到約 21。

## 反例嘗試

- 索引落後時作廢或改寫 Session：不會出現假關係。
- 索引落後時，一步的共同修改原本標成完整，但次數可能不齊：**找到並修好**。
- 雜湊碰撞、改名列、不成對代理字元、同一清單重複檔名：都通過。
- L 級問題：
  1. 清單含非 UTF-8 位元組時，新舊計數差 1。
  2. 低連結數的 Session 題在 S 步數變兩倍（L 反而降到約七分之一）。
  3. L 有 1 題共同修改路徑不再找到。
  4. L 重建單片 2.3 秒。
  5. 兩題測試待補。
  6. 量測程式待改。
  7. 新舊比對與排序兩項驗收還缺固定測試。

## 與前例的差異

- 一般雙向搜尋常說「第一次相遇就是最短」。[Hub-Accelerator](https://arxiv.org/pdf/1305.0507) 指出節點沒完全展開時不成立，所以本設計在額度用完時一律回 partial。
- [PostgreSQL 的說明](https://wiki.postgresql.org/wiki/Incremental_View_Maintenance)把計數法用在去重；本設計另外保留原始拼法，因為圖以原始檔名為節點。
- [SQLite 文件](https://sqlite.org/lang_with.html)說明遞迴查詢的 `ORDER BY` 決定取出順序，本設計直接拿它當堆積。

## 前例搜尋紀錄

- 查詢：bidirectional breadth-first search termination condition level-synchronous first meeting shortest path proof｜領域：圖論演算法
- 查詢：incremental view maintenance counting algorithm duplicates deletions COUNT DISTINCT multiplicity Gupta Mumick｜領域：資料庫理論
- 查詢：SQLite recursive CTE ORDER BY priority queue loose index scan skip scan top-k groups k-way merge｜領域：資料庫實作

第三個查詢沒有找到「逐組跳讀」或 k 路合併的直接前例。

## 未查

- 沒跑全套測試、`test:equivalence`、`test:work`、`scale.bench --check`；沒有實際把 `CURRENT_PHASE` 設成 3 驗證。
- `tests/mcp/server.test.ts` 另有一題因為沒建置 MCP 伺服器而失敗，與本設計無關。
- 沒量 GitHub 機器的毫秒數，也沒試合併 `claude/applies` 後的實際數字。

```inv
基準：bcc984cc531a984489a4285c71802f27f8e44fd8
git diff --stat bcc984cc531a984489a4285c71802f27f8e44fd8 df94b29d3d929f554db7900710a70581aace6985
git grep -c "graph.pathSearch.scan\|graph.pathDerived" df94b29d3d929f554db7900710a70581aace6985 -- packages/storage/src apps/mcp/src   # 0 筆
git grep -n "removedIn: [12]," df94b29d3d929f554db7900710a70581aace6985 -- packages/storage/src/query/window-registry.ts   # 3 筆，屬別條線
git grep -n "maxEdges: 1_000" df94b29d3d929f554db7900710a70581aace6985 -- packages/storage/src/graph-path-search.ts   # 1 筆
git diff --name-only bcc984cc531a984489a4285c71802f27f8e44fd8 df94b29d3d929f554db7900710a70581aace6985 -- packages/storage/bench   # 只有 path-identity.mjs
HISTORIES=170 FIRST_SEED=10000 npx vitest run --root . --config packages/storage/vitest.config.ts tests/storage/graph-path-history.test.ts   # FIRST_SEED 每份加 170，共 12 份
```

要採用「每一句按自己的來源列數縮放」的門檻式子嗎？
