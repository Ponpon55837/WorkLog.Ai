# 規則之後的變更 設計紅隊報告

H 1 M 6 L 5。方向成立，但照原文實作會留下錯的旗標。下面的規格已修正，並在原型上驗過。

設計結論：H 0 M 0 L 3

- **原型**：`claude/trust-proto`，完整 SHA `b51da658d70a10e95a08417dc63d23b82f6863d4`（兩個提交）
- **基準**：`545867144e9c61e13d8a271b76ad2b1b29fd106a`
- **範圍**：原型只含寫入端、儲存與單一讀取函式。產品讀取端沒有切換，沒有改任何既有測試或登記值檔。
- **署名**：照任務書的兩行。

## 發現

| 級 | 問題 | 最小反例 | 修正 |
|---|---|---|---|
| H1 | 比對時讀事實表的樣式，會永久漏掉或多出 Session（ABA） | 規則 `src`→`lib`，此時收進動到 `src/a.ts` 的 Session，再改回 `src`，佇列才被讀：規則列前後相同，不會重算，Session 永遠漏掉。專案改名再改回也一樣 | 樣式、專案名與根目錄存在**同一投影**的 `knowledge_match`，只跟它比。變體 7 可重現 |
| M1 | 公式算進改超過 20 檔的 Session，與現行不同 | 一個 21 檔的 Session 讓整個專案的規則過時 | 只取「計入列」：`key_head=1 AND role='changed' AND file_count<=20` |
| M2 | 沒排除規則自己的來源 Session | 規則在 Session 完成前建立，會被自己的 Session 標成過時 | 儲存值排除 `own_session_id` |
| M3 | 「強度 > 0」比現行 `matches` 寬；一般樣式也不是一次 seek | 樣式 `src/a.ts`、路徑 `a.ts`：現行相符（路徑是樣式的尾段），用完整鍵 seek 找不到 | 沿用 `matches`。卡 4 的必要片段取一般樣式的**最後一段**，候選可以多、不可少 |
| M4 | 專案改名或搬移會改變相符，公式沒列 | 樣式存成絕對路徑，搬移後舊根目錄不再相符 | `project_path_inputs` 展開到該專案的所有規則 |
| M5 | 放進路徑投影後，壞規則會拖累別的讀取 | 一筆超過載入上限的規則，讓該專案檔案歷程從 `partial/work_budget` 變成 `pending/skipped`。既有測試 `stored-text-bounds` 抓到 | 讀不了的樣式視為不相符，**不寫 skip**；由回傳該規則的讀取回報 `knowledge.appliesToRowBytes`。已修 |
| M6 | 「最新之後」改變使用者看到的內容，原文沒定義 | 現在顯示**最早**的後續 Session，另有精確筆數、直接／區域筆數、排序與指紋 | 見規格的「讀取端」 |
| L1 | `(完成時間,id) > 基準` 型別不合 | 與基準同一毫秒的 Session 會隨 id 大小變動 | 嚴格比較 `completed_at > 基準`；同時刻的先後用 `walk_seq` |
| L2 | NFC 與 NFD 拼法不一致 | 樣式 `cafe\u0301`、路徑 `café/a.ts`，現行漏掉 | 兩邊都用 `normalizePath(pathKey(x))` |
| L3 | 拿掉最大值後，不相符的規則要走完全部路徑 | S 上不相符的規則 10,146 列、51,114 步；相符的 65 列、1,128 步 | 界為 D（專案的相異計入路徑數）× 失去持有者的規則數 |
| L4 | 匯入可存 100 個 4,096 字元的 glob | 單筆最多 575 ms（M），切片只在擁有者之間看時間 | 有上界，留為殘餘 |
| L5 | `knowledge.history` 的登記理由指錯卡 | 見第 6 題 | 改登記理由或另開卡 |

## 九題

**1. 可以不存嗎？** 可以，但不划算，所以存一列。三種做法的旗標全部相同。格式為執行／列／步數／ms：

| 情境 | 今天 | 不存，現場找 | 存一列 |
|---|---|---|---|
| S 最舊 20 條 | 997/17,740/28.5 ms | 10,105/50,547/16.1 ms | 20/170/0 ms |
| M 最舊 20 條 | 3,939/58,920/109.6 ms | 18,142/90,732/41.5 ms | 20/170/0.1 ms |
| M 整個專案 | 4,754/67,070/546.6 ms | 18,142/90,732/59.5 ms | 1,001/8,018/0.6 ms |
| M 待處理 | 22,522/370,740/1,542 ms | 154,765/774,265/316.5 ms | 4,020/32,170/3.3 ms |

（此表每格為列／步數／ms。）

**2. 誰寫、會不會落後。** 唯一寫入者是路徑投影，刪除則在刪除交易內處理。投影可以落後；讀取先 `catchUpForRead`，趕不上就回 `pending`，不給猜測的旗標。

收進一個 Session 的成本（執行／列／步數／ms）：

| 檔數 | 基準 S | 原型 S（251 條規則） | 原型 M（1,001 條） | 原型 L（5,001 條） |
|---|---|---|---|---|
| 1 | 23/31/626/2.8 | 52/296/4,051/7.1 | 126/1,083/13,993/8.5 | 526/5,283/67,193/23.5 |
| 20 | 80/50/3,723/6.2 | 111/335/7,670/9.1 | 247/1,153/19,658/17.6 | 617/5,338/71,868/60.4 |
| 200 | 220/30/16,063/8.9 | 222/30/17,886/10.8 | 222/30/17,886/10.9 | 222/30/17,886/11.6 |

- 隨規則數成長的部分來自 `candidates` 的全掃描替身，要由卡 4 拿掉。
- 匯入 5,000 個 Session（S）：9.1 → 20.1 秒，步數 16.47M → 27.11M。這是在並行負載下量的。

**3. 拿掉最大值後重找。** 作廢持有者的成本：

| 規模 | 失去持有者的規則 | 列 | 步數 | ms |
|---|---|---|---|---|
| S | 38 | 7,653 | 45,504 | 44.5 |
| M | 103 | 19,113 | 111,787 | 56 |
| L | 757 | 182,339 | 992,825 | 410 |

做法是從新到舊走 `path_stats`，上界不如已找到的就停。

**4. 正確性。**
- 隨機歷史 2,530 組、7,926 次比對，與逐 Session 真值**零差異**。其中 2,070 組在 M5 修正前跑，460 組在修正後跑；該修正只影響讀不了的樣式，隨機歷史不含這種樣式。
- 另有 600 組對照今天的旗標，零差異（NFD 拼法先正規化，即 L2）。
- 14 個命名測試通過，涵蓋補登日期、同毫秒、作廢與還原、改檔、超過 20 檔、改時間、基準前後移動、改名來回、搬移、刪除。
- 匯入與合併在隨機歷史內。

**5. 卡 9 的「待複查 ⟹ 在反駁索引裡」。** 由構造成立：判斷式先要求 `idx_knowledge_feedback_against` 有列，否則為 0。改由索引驅動後清單相同，步數 S 5,523→5,123、M 16,773→6,999。

**6. `knowledge.history`。** 1,565→15,245 步來自 `evidenceFor` 彙總**這一筆**規則的回報，與之後的變更無關，**這張卡不會消掉它**。建議歷史頁不附 evidence，或把理由改成 O(該筆的回報數)。

**7. 可刪的東西。** 見規格的提交 4。

**8. 遷移 82 與重建。**

| | 遷移（含開檔） | Session 階段 | 規則階段 | 最長切片 |
|---|---|---|---|---|
| S | 0.5 s | 6.6 s | 4.0 s | 182 ms |
| M | 1.8 s | 37.8 s | 19.5 s | 492 ms |
| L | 8.9 s | 431.9 s | 127.6 s | 2,215 ms |

- Session 階段是既有投影的成本：基準單獨重建也要 S 7.9 s、M 72.5 s（有負載）。
- 新索引 M 23.6 MiB、L 45.8 MiB。兩張新表 L 合計約 5 MiB。

**9. 讀取前後（執行／列／步數／ms）。** 「後」是在量測腳本裡換掉 `stalenessOf` 得到的，旗標相同，不是切換後的產品值。

| 讀取 | S | M | L |
|---|---|---|---|
| 規則清單 20 條 | 11/249/11,971/12.5 → 9/62/4,056/1.4 | 11/254/13,622/16.9 → 9/70/5,925/1.4 | 11/286/25,952/13.0 → 9/102/18,635/3.3 |
| 只看可能過時 | 16/1,449/46,439/94.5 → 15/532/31,299/3.6 | 20/6,027/158,084/623.5 → 15/2,054/95,258/8.6 | 20/29,729/730,114/8,845 → 15/10,113/443,164/36.3 |
| 開工脈絡 | 52/1,292/56,697/15.3 → 50/1,099/47,557/10.0 | 52/4,299/185,482/44.4 → 50/4,108/176,555/43.7 | 52/20,330/873,983/267 → 50/20,140/865,446/263 |
| 規則搜尋 | 10/217/22,330/5.3 → 8/16/11,911/1.1 | 10/227/56,950/5.2 → 8/26/46,531/1.4 | 10/257/241,311/8.6 → 8/56/230,891/5.0 |
| 待處理 | 70/2,558/342,248/93 → 67/1,612/325,053/14 | 70/10,212/1,332,335/793 → 67/6,429/1,274,175/190 | 70/51,485/6,593,248/9,230 → 67/32,059/6,311,782/708 |

開工脈絡與待處理剩下的成本大多不屬於這張卡。

## 最終規格

```
計入列(p)   = session_paths 列，key_head=1 ∧ role='changed' ∧ file_count≤20
相符(k,p)   = ∃ 樣式 a ∈ match(k)：compile(norm(a)).matches(norm(p.路徑))
latest(k)   = max (completed_at, walk_seq)，取 k 專案的計入列、相符、且不是 k 的來源 Session
可能過時(k) ⟺ latest(k).completed_at > 基準(k)
基準(k)     = 最後確認時間，沒有則為建立時間（讀取時算，不存）
```

**寫入處理**

| 事件 | 處理 |
|---|---|
| Session 的列變了 | 先更新 `path_stats`，再對 `candidates(paths)` 取最大值；原持有者失去或降低才重找 |
| 樣式、專案名、根目錄變了 | `knowledge_match` 列變動 → 重找 |
| 確認、撤回確認、反駁 | 不寫 |
| 刪除 Session 或專案 | 同一刪除交易內處理 |
| 讀不了的樣式 | 視為不相符，不寫 skip |

**卡 4 的介面**
- `candidates(paths) → k[]`，結果是相符規則的超集。
- 索引必須由**同一投影、同一檢查點**維護，不可讀事實表。
- 沒有必要片段的 glob 一律列為候選。

**讀取端（我建議的預設，可改）**
- 顯示**最新**一個後續 Session。待處理的排序與 Agent review 指紋也用它。
- 不再提供全域筆數。直接／區域分類、`broadChangesSince`、適用廣度只對當頁算。
- 提醒的 `related` 只對有存過選擇的項目算。
- `stalenessUnchecked` 改為整份回應的 `completeness`；單筆超過上限仍用 `knowledge.appliesToRowBytes`。
- 待處理的規則＝反駁索引 ∪（`latest` > 基準）。

**提交切分**
1. 遷移 82、`latest-change.ts`、投影版本 1→2、測試（原型即是）。
2. 卡 4 換掉 `candidates` 的內容。
3. 切換讀取端：`knowledge-service.ts`、`attention-service.ts`、`attention-facts.ts`、`agent-review-service.ts`、`stale-flags.ts`、`context-recall-service.ts`、`knowledge-search-service.ts`、`session-agent-read-service.ts`、`session-record-service.ts`、`store.ts`、`packages/core`、MCP 契約、Web 元件、文件。
4. 刪除 `later-change-index.ts`、`STALENESS_*_UNIT_LIMIT`、`setStalenessUnitLimits`、`agent-review-unchecked.ts` 中的對應部分，以及只剩它們使用的快取。

**會撞的檔案**：`session-paths.ts`、`projector.ts`、`search.ts`、`derived-tables.ts`、`schema-migrations.ts`（82 號）、`database-schema.ts`、`knowledge-service.ts`，以及釘住表數與版本的測試。

**提交 1 會變紅的測試**

| 測試 | 原因 |
|---|---|
| `derived-reset` | 遷移清單多了 82 |
| `project-data-coverage`（2 個） | 多兩張表 |
| `projection-versions` | 版本 1→2 |
| `schema-33-upgrade` | 表清單 |
| `session-paths`（1 個） | 寫死版本 2 是「較新版本」 |
| `text-column-coverage` | TEXT 欄 106→113 |
| `session-list-plans` | 索引清單，也有一個型別錯誤 |
| `checkout-migration`（10）、`schema-migrations`（11） | 測試替身沒有 `path_stats`，要像保留 78 一樣保留 82 |
| `schema-migration-67`、`git-checkout-root` | 推測同因，沒跑 |

提交 3、4 另會影響 20 個提到舊機制的測試檔（查詢見 inv 區塊）。

**必測反例**：H1、M1～M5、L1、L2，加上「時間往回改且同時改檔」與「存成絕對路徑後搬移」。

**錯誤變體**：以下 14 種在 M5 修正前的程式上跑，全被抓到。
1. 算進自己的 Session
2. 算進大範圍 Session
3. 忽略移除
4. 時間往回仍留舊值
5. 同時刻先到者勝
6. 遇到第一個相符就停
7. 樣式讀事實表
8. 改名不展開
9. `latest` 早於 `path_stats`
10. 停止條件用 `<=`
11. 不做 NFC
12. 只比單向
13. 規則列刪了但留下 `latest`
14. 把基準併入儲存值

第 15 種「讀不了的規則寫 skip」就是 M5 修正前的原型，由 `stored-text-bounds` 抓到。

**登記值會變的項目**：我沒跑基準量測，新值要由實作時的 CI 給。

| 登記項目 | 現值（M／L 步數） | 方向與原因 |
|---|---|---|
| `attention` | 6,134,288／6,438,551 | 降；不再逐條找後續 Session |
| `getContext (task)` | 3,943,709／89,027,570 | 小降；主要成本不在這裡 |
| `recall` | 394,160／1,915,906 | 命中規則時才降 |
| `agentReview.pending` | 216,658／1,290,402 | 降；改由反駁索引加 `latest` |
| `knowledge.list` | 4,041／16,510 | 剩下的成長是精確總數，仍在 |
| `finalizeSession … Sessions since confirmation` | 260,615／1,300,555 | 改讀 `latest` 才會降，屬提交 3 |
| work-baseline `recall (20 Knowledge hits with staleness)` | 205,240；`appliesToUnits` 6,719,203 | 兩者皆降；結果雜湊也會變 |
| work-baseline `getContext` 各案 | 例如 942,994；`appliesToUnits` 6,467,648 | 同上 |
| `knowledge.history` | 15,779（400 筆） | 不變，見第 6 題 |

**殘餘 L 3**
1. 重找成本為 D × 失去持有者的規則數。
2. 匯入的惡意 glob 可讓單筆超過切片時間。
3. 規則寫入與路徑共用佇列，唯讀開啟且還沒趕上時，熱點與檔案歷程會回 `pending`。

## 四問

1. **根因？** 今天每次讀取都重新推導「之後有沒有變更」，成本隨歷史成長，才需要工作上限與 `stalenessUnchecked`。改成寫入時維護一個最大值，兩者都不再需要。
2. **同類？** 見下節。
3. **能寫成資料不變式嗎？** 能，就是上面的公式。沒有樣式或沒有計入列時沒有 `latest` 列；單一與全部相符走同一條路；極大時的界是 D。
4. **改了哪些測試讓它通過？** 沒有改既有測試。我自己的測試有一個改了預期：讀不了的規則原本期待有 skip，那個期待本身就是 M5。

同一處沒有連續失敗兩次，所以沒有觸發「方向可能錯了」。

## 規則層級

| 規則 | 層級 | 不能更高的原因 |
|---|---|---|
| 可能過時 ⟺ latest > 基準 | 公式 | — |
| 新增取最大值，刪除才重找 | 已知演算法：MAX 的增量視圖維護 | 最大值沒有反運算，刪除無法只用公式 |
| 由新到舊、達上界即停 | 已知演算法：Threshold Algorithm 的停止條件，最壞 O(D) | glob 相符沒有可排序的鍵 |
| 候選全掃描 | 普通程式（替身） | 等卡 4 |

演算法名稱與成本沒有寫進我的提交訊息，實作提交要補上。

## 同類

以下 `B` 是基準 SHA。

- `git grep -nE "scanAppliesToBreadth\(|findKnowledgeToReview\(|selectNewlyInDoubt\(|laterSessionsOf\(|loadLaterSessions\(" $B -- packages/*/src apps/*/src`：12 處。完成 Session 後的複查提示（`knowledge-review-hint.ts`）是同一問題，提交 3 改讀 `latest`；適用廣度是另一問題，留在當頁算。
- `git grep -nE "MAX\(.*(completed_at|created_at)" $B -- packages/storage/src`：17 處。`path_stats` 已是同樣的維護法；其餘是單筆範圍或遷移，不改。
- `git grep -nE "projectionReadState\(|catchUpForRead\(" $B -- packages/storage/src`：`session_paths` 的讀取者是檔案歷程與熱點，就是 M5 影響的兩處。
- `git grep -n "file_count <= 20" $B -- packages/storage/src`：3 處同一條件；原型多了第 4 處，實作時應共用一個常數。

## 主張分級

- **已執行驗證**：零差異、變體、前三題與第 5、8、9 題的數字、M5 與其修正、上表的紅燈（兩個推測項除外）。
- **由構造推得**：卡 9 的蘊含、確認不需寫入、最壞 D 的界。
- **推測**：登記值的方向、兩個沒跑的紅燈測試、「改成一起走一趟可把重找壓到 D」。

**測試狀態**
- lint 與 storage 型別檢查通過。
- 過時旗標、待處理、脈絡、熱點、檔案歷程與投影相關的測試通過。多數在 M5 修正前跑；熱點、檔案歷程與 `projector` 共 165 個在修正後重跑，全過。

## 反例嘗試

- **找到的**：H1、M1～M5、L1、L2。
- **沒打破的**：作廢後還原、同一匯入送兩次且第二次不同、重設投影途中有寫入、刪除持有者後刪專案、基準往回移、100 個 4,096 字元 glob。
- **我自己的錯**：第一版真值只比單向，造成約 2% 假差異；查明是現行規則本來就雙向，改的是真值，不是產品規則。

## 與前例的差異

- PostgreSQL 的[增量視圖維護修補](https://postgresql.org/message-id/attachment/131868/v26-0008-Add-aggregates-support-in-IVM.patch)同樣是「新增取較小值，刪到極值才重算」。這裡多了「樣式也會變」，所以連接的兩側都要存在同一投影。
- [Fagin 等人的 Threshold Algorithm](https://www.cs.ubc.ca/~laks/cpsc504/fagin-jcss03.pdf) 用多個排序清單取前 k 名；這裡只有一個清單、k=1，只借停止條件。
- [Build Systems à la Carte](https://www.microsoft.com/en-us/research/uploads/prod/2018/03/build-systems-a-la-carte.pdf) 把檔案時間與其他持久紀錄分開討論。這裡刻意採時間比較，因為問題就是「之後有沒有變更」，不是內容是否相同。

以上依搜尋摘要，沒有讀全文。

## 前例搜尋紀錄

- 查詢：incremental view maintenance MIN MAX aggregate deletion recompute group materialized view｜領域：資料庫
- 查詢：Fagin threshold algorithm sorted access early termination top-k aggregation middleware｜領域：資訊檢索
- 查詢：build system stale target detection timestamp versus trace early cutoff "Build systems à la carte"｜領域：建置系統

## 未查

- `list-filters` 在原型與基準都跑不完兩分鐘，結果未知。
- 14 種變體沒有在 M5 修正後重跑。
- 沒跑整套測試、端對端、Web 與正式基準量測。
- 讀取端切換後的畫面與 Agent 回應沒有實測。
- 部分毫秒值在並行負載下量得，請以步數為準。

```inv
基準：545867144e9c61e13d8a271b76ad2b1b29fd106a
git grep -lE "LaterChangeIndex|stalenessUnchecked|setStalenessUnitLimits" 545867144e9c61e13d8a271b76ad2b1b29fd106a -- packages/*/src apps/*/src | wc -l   # 12
git grep -lE "stalenessUnchecked|LaterChangeIndex|STALENESS_|setStalenessUnitLimits" 545867144e9c61e13d8a271b76ad2b1b29fd106a -- tests | wc -l   # 20
git grep -c "stalenessOf(" 545867144e9c61e13d8a271b76ad2b1b29fd106a -- packages/storage/src/knowledge-service.ts   # 5
git grep -n "file_count <= 20" 545867144e9c61e13d8a271b76ad2b1b29fd106a -- packages/storage/src | wc -l   # 3
git grep -n "version: 1," 545867144e9c61e13d8a271b76ad2b1b29fd106a -- packages/storage/src/projector/session-paths.ts   # 298 行
git grep -c "idx_path_stats_newest" 545867144e9c61e13d8a271b76ad2b1b29fd106a -- packages | wc -l   # 0
```
