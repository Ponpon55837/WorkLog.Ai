# 第二階段收尾 搜尋這組 設計報告

H 2 M 4 L 3：**單靠改程式無法滿足 EXIT₂。** 五個案例裡，清單搜尋可撤 rows 登記；recall、relatedWork 和清單的 growth 需要裁定閘門式子；相關待辦要併到第三階段。三個上限都能拿掉，原型已拿掉。

設計結論：H 1 M 1（H1 是閘門式子待裁定；M1 是相關待辦會漏掉最相關的一筆，移交別的卡。已做原型的三處，答案正確性為 H0 M0。）

- 原型分支：`claude/p2-close-search-proto`
- 完整 SHA：`a86cd322f14f6930268f96ee1995f9bb27c9f3e4`（前一個提交 `1b361481`），已推送，與遠端一致。
- 沒有改登記值檔案、門檻或任何測試斷言。
- 提交署名照任務書的兩行，沒有用系統預設署名。

**發現**

| 級 | 內容 | 狀態 |
|---|---|---|
| H1 | 總數必須真實，讀取量就至少隨符合筆數成長。recall、relatedWork 與清單的 growth 不可能通過 `1.25·S+500`。 | 需裁定 |
| H2 | 舊的上限會答錯：relatedWork 在 L 抽 12 筆有 4 筆被截；推測路徑在 1 萬筆 Knowledge 同檔名時，完全符合的那筆回 `[]`。 | 原型已修 |
| M1 | 相關待辦只看最新 2,000 筆，較舊的最佳答案會漏掉。 | 併入別的卡 |
| M2 | 單一 ASCII 字元仍逐列掃描，L 為 213 ms；長詞加一個數字、命中 5 萬筆時為 302 ms，略超 300 ms。 | 列為已知邊界 |
| M3 | 登記檔不改時，實跑閘門會紅：語句數上限要重錄，清單會多一個 aggregated 登記。 | 已寫進規格 |
| M4 | 升級後第一次開啟，L 要 46.5 秒（遷移本身 8.0 秒），索引另在背景建 39.5 秒。 | 已揭露 |
| L1–L3 | 推測路徑 100 個同檔名檔案 317 ms（舊 73 ms）；Knowledge 清單有同類子字串掃描；短詞在 rows 會記到排序列。 | 已記錄 |

## 登記處置

原型數字來自實跑 `scale.bench.mjs --check --runs=3`；現況的步數與列數來自登記。毫秒是本機數字，現況欄括號內為任務書的 CI 值。

| 登記（L） | 現況 步／列／ms | 原型 步／列／ms | 根因 | 處置 |
|---|---|---|---|---|
| sessions.list (query) rows | 16,397 列 | 53 列 | 逐列讀原文比對 | **移除登記** |
| sessions.list (query) growth | 32,368,453／16,397／1,298（1,086） | 218,319／53／9.8 | 只剩精確總數，每筆命中約 13.2 步 | **門檻的式子不對，附推導**；或與 `sessions.list` 同列第三階段 |
| recall growth、rows | 1,915,906／118,915／264–280（222） | 未改（實跑 315.9 ms） | 總數與分級要看完每份符合的文件 | **門檻的式子不對，附推導** |
| relatedWork growth、rows | 195,777／4,288／50.8（34） | 187,218／3,400／2.9 | 相似度要知道每份共用檔案的文件 | 上限移除；**門檻的式子不對，附推導** |
| 相關待辦 growth、rows | 100,120／2,001（8） | 未改（8.9 ms） | 讀 `min(N, 2000)` 筆後在 JS 評分 | **併入別的卡** |
| 相關待辦的 Session 檔案 growth、rows | 24,012／2,000（5） | 未改（3.0 ms） | 同上 | **併入別的卡** |

併入的理由：`outstanding.relatedPending` 這個視窗本來就是 `removedIn: 3`。S 只有 400 筆待辦，未滿 2,000，所以 S→L 必然成長。

### 閘門式子的推導

令 `A` 為「答案必須逐一看過的筆數」，κ 為每筆成本。提議的式子：

`steps_T − κ·A_T ≤ 1.25·(steps_S − κ·A_S) + 500`，rows 同理。

| 案例 | A（S／M／L） | κ | 扣除後步數（S／M／L） | 上限 |
|---|---|---|---|---|
| 清單 | 命中 817／3,274／16,367 | 13.2 | 2,547／2,513／2,275 | 3,683 |
| relatedWork | 文件 145／1,429／3,293 | 56.3 | 1,831／2,332／1,822 | 2,789 |
| recall | 文件 987／3,950／19,725 | 98.5 | 4,761／4,835／−27,267 | 6,451 |

- relatedWork 的 rows 扣掉文件數後，三層都是 107 列。
- κ 是由同一批量測擬合的，還沒用另一組資料驗證。recall 在 L 出現負值，代表這個 κ 對 L 偏鬆。
- 閘門目前沒有 relatedWork 的 `A`，要新增量測，例如回報 `examined`。
- 另一條路是把這些登記改掛第三階段。這能讓 EXIT₂ 成立，但第三階段仍會遇到同一條式子。

## 最終規格

**公式**

1. **清單搜尋**：`符合 = {s ∈ 索引 : s ∉ U, 篩選, 索引命中} ∪ {s ∈ U : 篩選, 子字串命中}`。U 是索引還沒跟上或刻意跳過的 Session。
   - 3 字以上用 trigram 片語，等同子字串，不需再確認。
   - 1–2 字用詞彙表的範圍查詢。
   - 單一 ASCII 字元，或含控制字元、代理碼位、U+FFFD–U+FFFF 的詞，用原本的子字串比對。
   - rowid = `完成分鐘·2^28 + walk_seq`，不超過 2^53。總數與列表分開讀。
2. **相關工作**：`TopK₅(共用數↓, 檔案數↑, 日期↓, id↑)`。共用數相同時，`共用/(|F|+n−共用)` 隨 n 遞減，所以用整數排序就等於 Jaccard 排序。先排除自己與已連結的 Session，再取前 5。
3. **推測路徑**：讀完所有參照，依 `doc_id, path` 逐份評分。

**提交切分**

1. 投影 `session_text`、遷移 90、升級測試輔助檔的還原步驟。
2. 清單搜尋改走索引，撤 rows 登記，重錄 growth，新增 aggregated。
3. `related_work_paths.path_count`、新索引、relatedWork 單一語句，移除 `POSTING_LIMIT` 與 `postingLimit`。
4. 移除推測路徑兩個上限、視窗登記、MCP 說明與文件。
5. 閘門式子或階段歸屬（裁定後）。

**會變的登記值**

| 檔案／項目 | 舊 | 新 | 理由 |
|---|---|---|---|
| 清單 rows（M、L） | 3,304、16,397 | 墓碑事件 | 已通過，不撤會紅 |
| 清單 growth executions（M、L） | 3、3 | 7、7 | 多了投影狀態與 U 的讀取，各層固定 |
| 清單 growth vmSteps（M、L） | 6,477,052、32,368,453 | 45,730、218,319 | 改走索引 |
| 清單 aggregated（M、L） | 無 | 3,274、16,367，第三階段 | 精確總數 |
| relatedWork executions（M、L） | 7、9 | 15、15 | 各層固定 |
| relatedWork vmSteps（M、L） | 117,741、195,777 | 82,785、187,218 | 單一語句 |
| relatedWork rows（M、L） | 2,558、4,288 | 1,536、3,400 | 同上 |
| `window-registry.ts` | 三個 `removedIn: 2` | 刪除 | 上限已移除 |

視窗登記還有兩個 `removedIn: 2`（`graph.pathSearch.scan`、`graph.pathDerived`）屬於別的卡，EXIT₂ 也要等它們。

**會變紅的測試（都是規格內的修改）**

- `window-registry`（2 項）：三個視窗與常數已不存在。
- `weighted-path-knowledge`（2 項）：原本測「說明被上限截斷」。
- `related-work`（1 項）：partial／1000 變成完整的 1002。
- `derived-reset`、`projection-versions`、`text-column-coverage`（各 1 項）：新增投影與欄位。
- `search-projection`（1 項）：釘住 `sqlite-fts.ts` 的字面 SQL。
- `schema-migration-67`（1 項）：手寫的舊 schema 要補一行。
- 撤視窗登記後要改：`completeness-agreement`。
- 要改 `postingLimit`：`tests/web/stores/related-work.test.ts:20`、`tests/e2e/related-work.spec.ts:91`。

**階段 2 驗收項**

| 項目 | 狀態 |
|---|---|
| TopK(Distinct(Eligible)) | 缺（新程式沒有專屬測試） |
| 大量失效歷史下的結果、接續與工作量 | 缺 |
| 增量＝重建 | search 投影已覆蓋（`search-projection.test.ts`）；`session_text`、`path_count` 缺 |
| 同一快照的新舊比對 | 框架已覆蓋（`equivalence-*.test.ts`、`answer-snapshot.test.ts`）；文字查詢的隨機詞缺 |
| JS 與 SQLite 文字順序 | Knowledge 頁面已覆蓋（`knowledge-page-sql-text-order.test.ts`）；清單搜尋缺 |
| 新投影沿用既有框架 | 框架已覆蓋（`projection-lifecycle`、`projection-versions`、`derived-reset`）；新投影中途變更缺 |

**必測反例**

1. `timezone` 要被 `zone` 找到；單一與兩個中文字；路徑片段；`%`、`_`、`"`、`*`。
2. 作廢再復原、更正標題、改完成時間後立刻搜尋，以及索引只建一半時搜尋。
3. 同一分鐘內超過一頁的 Session，順向與反向翻頁。
4. 超過 4 MB 的 Session、1901 年的完成時間、U+10FFFF 前後的短詞、NFC／NFD、K（U+212A）。
5. 一段文字的結尾與下一段的開頭不能合成命中。
6. 1 萬個 Session 改同樣 20 個檔案；1 萬筆 Knowledge 同檔名時，要找到完全符合的那筆。
7. 前 5 名都是已連結的 Session 時，仍要補滿 5 筆。
8. 大量作廢後，結果、接續與工作量不變。
9. 舊版資料庫直接升到 90，中途中斷後重開。

**錯誤版本**：共做 18 種，16 種被隨機歷史抓到，另 2 種（標 *）被指定反例抓到。3 次未改動的對照都通過。種類：

- 漏掉 U；漏掉被跳過的 Session*；U 的索引列沒排除
- 頁在同一分鐘中間切開；結尾少分隔；值之間沒分隔；改用 JS 轉小寫
- 換日期後留下舊索引列；短詞沒有範圍上界；短詞範圍終點錯*；查詢已被取代的字元
- Jaccard 方向相反；連結只看單向；先取前 5 再排除連結；數到檔名而非路徑；作廢 Session 仍留參照
- 推測路徑順序相反；只取前 3 筆或只取最重的 2 個路徑

**會衝突的檔案**

- 清單篩選（`e86de79c`）：`session-repository.ts`（最大）、`database-schema.ts`、`schema-migrations.ts`、升級測試輔助檔、`schema-migration-67.test.ts`。
- appliesTo（`40e69b5b`）：`search-repository.ts` 的 `weightedKnowledgeRows`（那邊仍保留兩個上限）、`schema-migrations.ts`、`database-schema.ts`、`derived-tables.ts`、`window-registry.ts`。
- 時間統計（`a42835b8`）：`database-schema.ts`、`schema-migrations.ts`、`session-repository.ts`、`store.ts`。
- 建議先合清單篩選，再做本案第 2 個提交；遷移編號最後排定。

**使用者看得到的改變**

- 清單搜尋答案不變，變快。
- 相關工作不再截在 1,000 筆，原本被截的結果可能不同；`postingLimit` 欄位消失，`partial` 只表示索引還沒跟上。
- 相關工作同分時，改用位元順序排 id 與時間。
- 推測路徑會出現以前漏掉的 Knowledge，兩個「不完整」提示消失。
- 升級後第一次開啟較慢；索引建好前，搜尋仍是舊速度。

## 六個問題

**1. 清單文字搜尋的候選**

| 候選 | L 的結果 | 結論 |
|---|---|---|
| 甲 trigram | 索引 302.3 MB 加資料表 21.8 MB，約占資料庫 9%；背景建 39.5 秒；改一個 Session 多 1.5 ms（最大 5.1） | **採用** |
| 乙 小寫副本掃描 | 103 MB，建 1.35 秒，每次查詢 30–95 ms；文字變 5 倍時 311 ms | 最簡單的備案；成本隨文字總量走，會再超過 300 ms |
| 丙 另建 1–2 字索引 | 再多 140 MB | 不採用，詞彙表已能做到 |

先前延後 trigram 的理由已解除：索引改由變更佇列維護，而且 L 已超過 300 ms。

**2. 精確總數（L）**

| 命中 | 計數步數 | 其餘步數 | ms |
|---|---|---|---|
| 0 | 15 | 154 | 0.3 |
| 7 筆 | 106 | 991 | 4.2 |
| 0.6%（556 筆） | 7,323 | 2,326 | 3.0 |
| 16% | 215,776 | 2,543 | 7.1 |
| 53% | 690,989 | 2,562 | 47–49 |
| 98–100% | 1,294,622 | 2,380 | 88 |

- 長詞的列表讀取有界，約 51–53 列。
- 0.6% 是最接近 1% 的實測點。
- 甲只量了上表。乙在各種命中率都是全掃描，30–95 ms；乙、丙沒有逐一量各命中率的步數。

**3. recall**：不能省下讀取。總數與 high 分級要看完每份符合的文件。理想上界實驗中，前 8 名仍需評分的文件，「graph renderer」在 L 是 426／19,725，但「session 4999」在 S 與 M 是全部。FTS5 也沒有每區塊最大值，所以 WAND 只能縮短評分，不能省掉總數。

**4. 相關工作與相關待辦**：相關工作只需共用檔案的反查列與每份的檔案數，檔案路徑可以反查。相關待辦的固定上限**會漏**：1 萬個 Session、2,002 筆待辦時，最舊那筆是最佳答案卻沒出現。

**5. 最壞分布**（1 萬個 Session 都改同樣 20 個檔案）：

- 相關工作：新版 47 ms、看完 9,999 份；舊版 72 ms，只看 1,000 份且標為不完整。首次含建索引 600 ms（舊 703）。
- 推測路徑（1 萬筆 Knowledge 同檔名）：單檔 25 ms（舊 18）且找到正解；100 個同名檔 317 ms（舊 73）。

**6. 正確性（全部 0 差異）**

| 對象 | 隨機歷史 | S／M／L 新舊比對 |
|---|---|---|
| 清單搜尋 | 2,100 組、62,378 次比對；最後修改後再跑 1,200 組、35,485 次 | 各 160 次 |
| 相關工作 | 2,400 組、47,051 次 | 對真值 100／40／12 筆；舊答案未被截時也相同 |
| 推測路徑 | 2,100 組、18,255 次 | 30／30／25 次 |

收尾重跑時，S 曾出現 25 筆、M 出現 2 筆新舊差異。原因是我自己的寫入成本腳本在測試副本改了 60 個標題；還原後重跑為 0。

## 四問

1. **根因？** 是。清單由逐列掃描改為索引，相關工作與推測路徑移除截斷。recall 與相關待辦沒有修，只給出推導與移交。
2. **同類找過？** 是，見「同類」。
3. **能寫成公式？** 能，見規格。空集合、單筆、全部命中與 1 萬筆都測過。
4. **有沒有改測試來通過？** 沒有改斷言，只在升級測試輔助檔加了版本 90 的還原步驟。

## 規則層級

| 規則 | 層級 | 為什麼不能更高 |
|---|---|---|
| 索引與 U 的聯集；整數 Jaccard 排序；閘門扣除式 | 公式 | 已是最高 |
| trigram 倒排索引、前 k 名排序、集合交集計數 | 已知演算法 | 子字串搜尋需要資料結構 |
| 單一 ASCII 字元逐列比對 | 普通程式 | 詞太短，索引沒有選擇性 |
| 4 MB 與日期範圍外改走 U | 普通程式 | 是資源與編碼的邊界 |

## 同類

- `git grep -nE "instr\(LOWER" bcc984cc -- packages/storage/src`：`session-repository.ts:949–963` 已處理；`knowledge-repository.ts:437` 是同類，未處理，可用同一投影。
- `git grep -n "removedIn: 2" bcc984cc -- packages/storage/src/query/window-registry.ts`：5 筆，3 筆由本案處理，2 筆 graph 屬別的卡。
- `git grep -nE "WEIGHTED_PATH_LIMIT|WEIGHTED_REFERENCE_ROW_LIMIT|POSTING_LIMIT" a86cd322 -- packages docs`：程式已無，剩視窗登記、`docs/architecture.md:104,108,109` 與發行說明要改。
- `session_paths` 不能取代 `related_work_paths`：它不去除專案名稱與根目錄，答案會變。

## 主張分級

- **實跑確認**：閘門結果、答案 0 差異、索引大小與時間、舊上限漏答案、待辦漏答案、三項 κ 在現有資料下成立。
- **推導**：真實總數使工作量至少隨命中數成長；Jaccard 等同整數排序。
- **推測**：第一次開啟 46.5 秒的其餘時間來自備份與檢查。

閘門結果：S,M 與 S,L 都是 exit 1，失敗只落在清單搜尋與 relatedWork，內容都是上表「會變的登記值」所列項目。

## 反例嘗試

- 短詞加長詞時，FTS5 會對每個 rowid 重跑比對，2,020 ms；改寫後 30 ms。
- 第一版 rowid 超過 2^53，讀取時拋 RangeError；已換編碼。
- 遷移用改名資料表會讓舊版升級失敗；改用暫存表複製，逐列更新的 11.7 秒也一併消除。
- 錯誤版本工具起初因缺模組而全部誤報「抓到」；修正後只有答案差異才算。

## 與前例的差異

- Code Search 類做法先用 trigram 找候選再確認；這裡區分大小寫的索引存的是已轉小寫的文字，片語本身就等於子字串，所以省掉確認。
- 搜尋引擎用 WAND 時通常放棄精確總數；本案規定總數必須真實，所以不能照搬。
- 集合交集的下界研究支持「反查列不能普遍省略」，但我沒找到專談前 k 名相似度的結果。

## 前例搜尋紀錄

- 查詢：trigram index substring search candidates confirm short queries｜領域：程式碼搜尋。來源：[Google Code Search](https://en.wikipedia.org/wiki/Google_Code_Search)、[trilite](https://github.com/jonasfj/trilite)、[regrams](https://github.com/aaw/regrams)
- 查詢：set intersection conditional lower bound 3SUM top-k set similarity｜領域：演算法理論。來源：[1407.6756](https://arxiv.org/pdf/1407.6756)、[1706.05847](https://arxiv.org/pdf/1706.05847)、[1910.00831](https://arxiv.org/pdf/1910.00831)
- 查詢：WAND MaxScore block-max exact total hit count｜領域：搜尋引擎。來源：[Elastic block-max WAND](https://www.elastic.co/blog/faster-retrieval-of-top-hits-in-elasticsearch-with-block-max-wand)、[MAXSCORE](https://www.elastic.co/search-labs/blog/more-skipping-with-bm-maxscore)
- 查詢：SQLite FTS5 trigram contentless_delete fts5vocab｜領域：資料庫。來源：[SQLite FTS5](https://sqlite.org/fts5.html)

## 未查

- `CURRENT_PHASE` 改成 3 的完整 EXIT₂，以及登記更新後的閘門。
- κ 沒有用另一組資料驗證；提議的閘門式子沒有實作。
- `read-paths` 工作量基準、完整測試套件、Node 24、介面。
- `tests/mcp/completeness-contract.test.ts` 與 `tests/web/stores/related-work.test.ts` 因缺套件沒跑。
- 本機基準版也會紅的測試：`projection-lifecycle` 4 項與 `session-list-names` 1 項逾時，沒有追原因。
- 真實使用者的文字長度；合成資料每個 Session 約 1 KB。
- 與其他分支的實際合併；遠端找不到 `claude/context-open-items`。

```inv
基準：bcc984cc531a984489a4285c71802f27f8e44fd8
git grep -nE "instr\(LOWER" bcc984cc531a984489a4285c71802f27f8e44fd8 -- packages/storage/src
git grep -n "removedIn: 2" bcc984cc531a984489a4285c71802f27f8e44fd8 -- packages/storage/src/query/window-registry.ts
git grep -nE "WEIGHTED_PATH_LIMIT|WEIGHTED_REFERENCE_ROW_LIMIT|POSTING_LIMIT" bcc984cc531a984489a4285c71802f27f8e44fd8 -- packages/storage/src
git grep -nE "WEIGHTED_PATH_LIMIT|WEIGHTED_REFERENCE_ROW_LIMIT|POSTING_LIMIT" a86cd322f14f6930268f96ee1995f9bb27c9f3e4 -- packages/storage/src
git grep -n "postingLimit" bcc984cc531a984489a4285c71802f27f8e44fd8 -- packages apps tests
git diff --stat bcc984cc531a984489a4285c71802f27f8e44fd8 a86cd322f14f6930268f96ee1995f9bb27c9f3e4
```

成長閘門要不要改成先扣掉精確計數與精確排序必讀的工作，還是把這些登記改掛第三階段？
