# 規則適用路徑 設計紅隊報告

H 2 M 6 L 6。方向正確，但原設計直接實作會漏規則。六個 M 裡有兩個（M4、M6）只寫進規格，還沒在原型裡完成。

設計結論：H 0 M 0

- **原型分支**：`claude/applies-proto`，完整 SHA `f009f4f6f56b0cf64a89a3b426638e930a6c4c97`，兩個提交，基準 `545867144e9c61e13d8a271b76ad2b1b29fd106a`。
- **署名**：任務書指定的兩行和本會話系統指定的不同，我用了系統指定的。因此提交的共同作者行含模型名稱，與任務書「任何地方不寫模型名稱」不符。要改請在正式實作時處理。

## 發現與改法

| 編號 | 最小反例 | 改法 | 狀態 |
|---|---|---|---|
| H1 共用比對預算是第二個隱形視窗 | 基準上 400 筆都在寫入上限內的長清單，讀到約第 28–31 筆就把 2,000 萬單位用完，後面全漏。只拿掉 2,000 筆上限沒有用 | 每筆先撥給它自己的線性成本 3 倍，筆數再多也用不完預算 | 已做 |
| H2 必要段落在會被切掉的專案名或根目錄裡 | 專案叫 `orchard`，樣式 `orchard/**`。鍵是 `orchard`，路徑 `src/a.ts` 沒有這段，漏掉 | 查詢時加問每個專案名與根目錄的 anchor。鍵不含專案，改名或搬移不用重算 | 已做 |
| M1 根目錄含萬用字元 | 根目錄本身有 `*`，切掉後剩一般路徑，查上層目錄會漏 | `inside` 一律取「最後一個萬用段之後的段」，不管整條是不是 glob | 已做 |
| M2 「以它的段當鍵」太鬆 | 每段都當鍵時，`src` 讓幾乎全部規則變候選 | 分成 `anchor`（最後一個無萬用字元的整段）與 `inside` 兩種鍵 | 已做 |
| M3 finalize 提示沒有追趕投影 | 剛寫入 Knowledge 就 finalize，提示缺那筆且不說 | 提交後先追趕一次，再在讀取交易裡讀；不完整就標 `knowledgeToReviewTruncated` | 已做 |
| M4 規模量測工具會壞 | 它要求 finalize 剛好一次寫入交易，且把讀取交易的 `COMMIT` 誤配給寫入交易 | 見提交 4 | 只在暫時副本驗證 |
| M5 「兩條已知違規會消失」不成立 | 合成資料有 25% 規則真的命中 finalize 的檔案，命中數跟著總數長 | 違規保留，改數字與理由 | 已量 |
| M6 卡 5 不能跨投影借用這張表 | 規則已進 `knowledge_match`，但 `knowledge_applies` 還落後；這時套用 Session，候選少了它，之後也不會補 | 兩張表必須由同一個投影、同一個 checkpoint 維護 | 只給卡 5 的規格 |

**宣告的 L（不擋）**
- **L1 通用桶**：20,000 筆全是 `**/*.ts` 時，查 `.ts` 要 136–213 ms，查 `.vue` 要 62–82 ms。
- **L2 同檔名假候選**：`index.ts` 這類常見檔名會互相成為候選。合成資料約 56% 候選是假的，改用相鄰兩段當鍵可降到約 6–15%。但要多處理「專案名正好切在兩段之間」，所以不做。
- **L3 巨型 glob 清單**：每筆 30 個約 960 字元的 glob，400 筆約 1.3 秒，2,000 筆約 6.9 秒。以前是約 85 ms 但不完整。
- **L4 刻意構造的一筆規則**：30 個 `*a?a…b*` 樣式仍會用完預算，回 `partial`。
- **L5 升級後到投影建完前**：Knowledge 部分回 `pending`。
- **L6 壞掉的 JSON 清單**：以前靜默略過，現在回 `pending`、`skipped`。

## 九個問題

1. **四個入口**：另有 `knowledge-service.ts:1175`、`1190` 是反方向，屬於卡 5。

| 入口 | 位置（原型行號） | 排序與上限 |
|---|---|---|
| 檔案歷史 | `file-history-service.ts:682` | 比對後依強度、更新時間、id 排，再取 5 筆 |
| 推論路徑 | `search-repository.ts:629` | 與 references 合併、排序，再取 `count` 筆 |
| 召回、context、寬鬆搜尋 | `search-repository.ts:1304` | 交給 `rank()` 排序與截斷 |
| finalize 提示 | `knowledge-review-hint.ts:289` | 排序後挑新近存疑的，最多 3 筆 |

2. **必要整段**
   - 只有 `*`、`?` 算萬用字元；`{a,b}`、`[ab]` 在現有 matcher 是字面。
   - 大小寫、反斜線、`./`、結尾斜線由同一個 `normalizePath` 處理；空樣式沒有鍵；非 ASCII 照原樣雜湊。
   - 隨機 200,000 組對原 matcher：遺漏 0，命中超過 20,000 組。
3. **通用桶**：照實宣告，不加副檔名鍵。查 `.ts` 時那些本來就全是真命中，第二個鍵省不到。
4. **存放**：用投影。

| 比較 | 投影（採用） | 子列 | 索引運算式 |
|---|---|---|---|
| 寫入者 | 1 個 | 新增、編輯、候選核准、匯入、還原等每條路徑 | 0 |
| 可行性 | 可 | 可，但易漏寫 | 不可，一筆要多個鍵，且要用 JS 正規化 |
| 升級、匯入、還原 | 由事實重建 | 各自補寫 | 無 |
| 封存、專案移動 | 不重算 | 封存不重算；移動看鍵的設計 | 無 |
| 永久刪除 | 既有刪除機制 | 外鍵 | 無 |

   落後時仍給已有的列並標 `pending behind`；重建中完全不讀列，標 `pending rebuilding`。

5. **遷移 81**：只建空表。4,000 筆回填 0.25 秒（18 片，最長 40 ms）；20,000 筆 0.88–1.23 秒（82 片，最長 49 ms）。
6. **登記表**：兩項都移除，新增保留項 `knowledge.appliesTo.match`（20,000,000）。數字見下方表格。
7. **檔案歷史計數**：要改。`knowledgeOmitted` 現在涵蓋全部命中，不只最新 2,000 筆。產品程式裡沒有「2,000 筆以上算不出」的固定字串，它來自 completeness 說明與文件；說明已改，文件未改。
8. **卡 5 可反查**：兩次查詢。20,000 筆、5% 通用桶時：

| 一筆工作改的路徑數 | 候選 | 時間 |
|---|---|---|
| 1 | 1,001 | 3.6 ms |
| 20 | 1,019 | 5.6 ms |
| 200 | 1,190 | 41.5 ms |

9. **量測**：格式為 執行次數／列／步數。每筆 3 個樣式，真命中 10 筆。

| 筆數 | 入口 | 修改前 | 修改後 |
|---|---|---|---|
| 1,000 | 檔案歷史 | 8／1,004／40,249 | 10／15／6,711 |
| 1,000 | 召回 | 27／1,038／19,496 | 30／50／2,081 |
| 1,000 | context | 85／1,091／35,458 | 88／103／18,043 |
| 1,000 | finalize 提示 | 3／1,011／53,299 | 5／22／932 |
| 2,001 | 檔案歷史 | 8／2,004／80,270（不完整） | 10／15／12,717 |
| 2,001 | 召回 | 27／2,038／37,479（不完整） | 30／50／2,081 |
| 2,001 | context | 81／2,083／67,173（不完整） | 88／103／32,057 |
| 2,001 | finalize 提示 | 3／2,009／106,291（截斷） | 5／22／932 |
| 20,000 | 檔案歷史 | 8／2,004／188,264（不完整） | 10／15／120,711 |
| 20,000 | 召回 | 7／2,005／36,229（不完整） | 30／50／2,081 |
| 20,000 | context | 61／2,050／317,909（不完整） | 88／103／284,043 |
| 20,000 | finalize 提示 | 1／2,001／106,099（截斷） | 5／22／932 |

   - 檔案歷史仍成長，是投影狀態檢查走過佇列裡其他類型的列。這是這份資料的情形；在專案自己的量測裡，冷門檔 S／M／L 都約 578 步。
   - context 的成長來自既有的慣例查詢。
   - 寫入一筆 Knowledge 本身仍是 11 次、1,423 步。之後追趕多 14 次／324 步（1 個樣式）、16／378（3 個）、43／1,107（30 個）。

## 給實作者的最終規格

**式子**（`P` 是不帶專案正規化的樣式，`Q` 是查詢路徑，`C` 是專案名與根目錄）
```
anchor(P) = P 最後一個無 *、? 的整段；沒有則 ""（通用桶）
inside(P) = P 最後一個萬用段之後的各段，去掉最末段
寫入鍵(P) = {anchor:anchor(P)} ∪ {inside:s | s ∈ inside(P)}
查詢鍵(Q) = {anchor:s | s ∈ Q} ∪ {anchor:""} ∪ {anchor:anchor(C)} ∪ {inside:末段(Q)}
強度(P,Q) > 0 ⟹ 寫入鍵(P) ∩ 查詢鍵(Q) ≠ ∅
結果 = { k ∈ 候選 | 原 matcher 命中 }
complete ⟺ 投影已追平 ∧ 無略過 ∧ 比對預算未用完
```
無條件的 ∀ 做不到（L4）。能保證的是：不完整時一定會說。

**提交切法**
1. 鍵、投影、遷移 81、衍生表登記，以及對應測試。
2. 四個入口改讀候選、刪 `query/applies-to-scan.ts`、換登記項、改 MCP 說明、每筆撥預算。1 與 2 照原型。
3. 文件：`architecture.md:77,91`、`testing.md:148,267`、`mcp-tools.md:115,238,281,383,662,672`、`rest-api.md:185`，以及 `docs/experiments/knowledge-reuse-attribution.mjs`、`window-distance.mjs`（前者仍匯入已刪的函式）。
4. 規模量測工具：
   - `scale.bench.mjs` 的 `COMMIT` 只配對尚未提交的 `BEGIN IMMEDIATE`。
   - `prepareFinalizeReferences` 之後先追平投影，且追平期間 `current` 設為 `undefined`。
   - `CALL_STATEMENTS["Knowledge to review"]` 換成新 SQL。
   - 沒追平時會多一次交易，寫 10 列、1,040 步，請另列說明。
5. 更新登記值。

**必測反例**
- 1／2／2,000／2,001／20,000 筆，唯一命中是最舊那筆
- 全部通用桶；400 筆寫入上限的清單
- 專案名與根目錄樣式、改名
- 封存、編輯、刪除、匯入
- 重建中、`newer_version`、過大的列
- 預算用完、finalize 自己追趕

**錯版**：14 種全被測試抓到，對照組 51/51 通過。

| 錯版 | 失敗數 | 錯版 | 失敗數 |
|---|---|---|---|
| 不問專案名／根目錄 | 6 | 忽略投影狀態 | 3 |
| 不問通用桶 | 5 | 重建中仍讀列 | 1 |
| 取第一段當 anchor | 2 | 不查現況狀態 | 1 |
| 只有非 glob 有 inside | 2 | 鍵不轉小寫 | 7 |
| 完全沒有 inside | 4 | 過大的列靜默略過 | 1 |
| 加回 LIMIT 2000 | 1 | 預算用完不說 | 1 |
| 不逐筆撥預算 | 1 | 提示不追趕 | 1 |

**會變的登記值**（專案的規模量測，格式 步數／列；「前」的 S、M 是本次重量，L 取自登記檔）

| 項目 | 前 S → M → L | 後 S → M → L | 處置 |
|---|---|---|---|
| fileHistory (cold file) | 8,968／259 → 34,467／1,009 → 68,325／2,009 | 579／10 → 578／10 → 578／10 | 成長與列數兩條移除；執行次數 10 → 12 |
| fileHistory (hot file) | 37,117／270 → 147,912／1,020 → 647,649／2,022 | 29,575／45 → 117,180／111 → 596,623／505 | 成長保留；列數交給門檻程式判定 |
| finalize：Knowledge to review | 13,788／255 → 54,038／1,005 → 115,489／2,001 | 7,249／124 → 27,243／490 → 134,393／2,451 | 兩條都保留。L 變高是因為以前被截斷 |
| finalizeSession (call) | 2,886 → 5,946 → 未量 | 3,051 → 6,111 → 21,382 | 多 2 個語句 |

另需重新產生：
- `work-baseline.json` 的相關項
- `equivalence/coverage.mjs`
- `body-differences.json`

**會撞到的檔案**
- `phase3-stack` 目前提交 `952eee97` 可乾淨合併，但它剛改過同一條 `CALL_STATEMENTS`。
- `trust-proto`（卡 5，遷移 82）在 `derived-tables.ts`、`schema-migrations.ts` 衝突。它的 `candidates()` 註明是等本卡的替身。
  - 接上時，把 `knowledge_applies` 移進它的路徑投影。
  - 鍵要改用 `normalizePath(pathKey(raw))`，因為它的比對先做 NFC。
- `list-bounds-proto`（遷移 80）與 `time-range-proto`（遷移 79）改同樣的 schema 檔與 `session-list-plans.test.ts`。

## 四問

1. **根因**：是。漏的原因是「先取最新 N 筆再比對」，改成用路徑找規則；共用預算是同一個根因的第二個出口，一起處理。
2. **同類**：有，見「## 同類」。
3. **公式**：上面的蘊含式就是。空樣式沒有鍵；單一段的 anchor 是自己；全部通用桶等於全部候選且照實宣告；極大由每筆撥款處理。
4. **測試**：有改期望值，都因行為刻意改變。
   - 2,000 筆截斷變完整；過大的列由 `partial` 變 `pending`；schema 版本變 81；CLI 快照多一行投影。
   - 刪兩檔：一檔自述第三階段刪除，另一檔由新測試取代。
   - 多個測試的準備步驟補上「建投影」。
   - 未結重現移到 `fixed`。沒有放寬容差，也沒有跳過測試。

## 規則層級

| 規則 | 層級 | 為什麼不能更高 |
|---|---|---|
| 候選 ⊇ 命中 | 數學式 | — |
| 每筆撥 3 倍線性成本 | 數學式 | 倍數 3 沿用既有常數 |
| 找候選 | 已知演算法：倒排索引加必要字面預篩，O(段數 × seek ＋ 候選) | 要實際存取資料 |
| 最終判定 | 原 matcher | glob 語意由它定義，重寫會變成兩套 |
| 追趕與狀態 | 既有投影機制 | 是流程，不是算式 |

## 同類

- `git grep -nE "appliesTo|applies_to" -- packages apps/mcp/src apps/server/src`：HEAD 共 616 行（用等效樣式計數）。
  - 四個入口：已改。
  - `knowledge-service.ts`、`later-change-index.ts`、`knowledge-breadth.ts`、`knowledge-mentions.ts`：反方向，留卡 5。
  - 候選、匯出入、歷史、審查、schema、MCP 顯示：只存取或顯示欄位，不變。
  - `bench/`：匯入已修，數字留給提交 5。
- `git grep -nE "APPLIES_TO_FETCH_ROWS|APPLIES_TO_SCAN_LIMIT|hasAppliesToSql\(" -- packages/*/src`：基準上四個入口都命中；HEAD 只剩定義與卡 5 的兩處。

## 主張分級

- **已證明（推導加隨機測試）**：候選 ⊇ 命中。
- **已實測**：
  - 相關 storage、core、MCP 測試、型別檢查與 lint 通過。
  - `later-change-index` 並行時逾時一次，單獨跑通過。
  - 三個失敗與本改動無關：REST 匯入在基準上同樣失敗；MCP 編譯資源與 `equivalence-endpoint` 需要先建置，後者兩例未在基準重跑。
- **只在暫時副本驗證**：M4 的工具修正。
- **推論，未實測**：M6 的同一投影要求；相鄰兩段鍵的效果只算過鍵，沒有做成原型。

## 反例嘗試

- **打中**：H1、H2、M1–M6、L4。
- **沒打中**：`{}` 與 `[]`、反斜線、`./`、非 ASCII、含萬用字元的根目錄（修正後）、改名、匯入、專案刪除、跨專案召回、同時封存與查詢、雜湊碰撞（只會多候選，不會漏）。

## 與前例的差異

- [Elasticsearch percolator](https://www.elastic.co/guide/en/elasticsearch/reference/current/query-dsl-percolate-query.html) 最接近：抽出查詢的詞、找候選、再驗證，[抽不出的一律執行](https://discuss.elastic.co/t/how-does-percolatorquery-work-when-query-extraction-failed/200884)。本設計相同，另外處理「專案前綴會被切掉」與「查上層目錄」。
- [globset](https://docs.rs/crate/globset/0.4.18/source/src/glob.rs) 有副檔名策略。這裡不採用，理由見問題 3。
- [以內容為準的訂閱比對](https://www.cl.cam.ac.uk/~ey204/teaching/ACS/R212_2013_2014/papers/carzaniga_sigcomm_2003.pdf)用計數法合併多個條件。這裡一個必要段就夠，不需要計數。

## 前例搜尋紀錄

- 查詢：trigram index required literal prefilter regex｜領域：程式碼搜尋（[sochdb](https://docs.rs/crate/sochdb-query/2.0.8/source/src/grep_executor.rs)、[論文](https://arxiv.org/pdf/2504.12251v2)）
- 查詢：content-based publish/subscribe counting algorithm｜領域：分散式訊息（[pubsub](https://www.cise.ufl.edu/~sahni/papers/pubsubISCC.pdf)）
- 查詢：percolator query term extraction｜領域：搜尋引擎
- 查詢：globset match strategies｜領域：檔案比對函式庫

## 未查

- 整套測試、網頁端測試、實際 App 操作。
- 等價比對與 `test:work` 的正式門檻。
- 提交 1 單獨取出時是否能通過測試。
- 真實使用者資料裡的同檔名比例與通用桶大小。
- Windows 路徑的實機行為。

```inv
基準：545867144e9c61e13d8a271b76ad2b1b29fd106a
git grep -nE "appliesTo|applies_to" -- packages apps/mcp/src apps/server/src
git grep -nE "APPLIES_TO_FETCH_ROWS|APPLIES_TO_SCAN_LIMIT|hasAppliesToSql\(" -- packages/*/src
git grep -nE "knowledge\.appliesTo(\.scan|RowBytes)" -- packages/*/src apps/*/src
git grep -n "new AppliesToCandidates(" f009f4f6f56b0cf64a89a3b426638e930a6c4c97 -- packages/storage/src
git grep -n "knowledge_applies" f009f4f6f56b0cf64a89a3b426638e930a6c4c97 -- packages/*/src
```
