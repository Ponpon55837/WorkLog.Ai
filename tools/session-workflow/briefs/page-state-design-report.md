# 知識頁新鮮度 設計報告

H 2 M 7 L 7：任務書的設計要改九處才能實作。改完後，頁清單、頁上下文、收尾提醒的成本都不再隨資料量成長。

設計結論：H 0 M 0

**出口條件還差一項**：`finalizeSession (call): project pages` 已消失，但 `finalizeSession (call)` 的 growth、rows 兩項檢查仍不通過。原因是「各 Knowledge 最後一次確認時間」那條查詢，屬 TRUST-CALC，不在本項（見 H-2）。

- 原型分支：`claude/page-freshness-proto`
- SHA：`aa7156b3022de4000253007afcaf323882a5b974`
- 原型已做：狀態投影、收尾提醒、`work_get_context` 清單、頁上下文、新的頁清單方法。
- 只寫規格、沒做原型：舊 `listPages`、摘要、關注清單、審閱完成頁、網頁、MCP 文案、從沒寫過的頁的續讀。

## 發現

| 級 | 最小反例 | 修正 |
|---|---|---|
| H-1 | 更正一筆頁位置之前的 Session，專案每頁都要重算 B。逐頁各讀一次全部 Session 時，M（81 頁）要 5.9 秒，每頁 35–70 ms。 | 同一資料版本共用一次掃描（`readable-sessions.ts`），加涵蓋索引。M 最壞約 270 ms；L 見 L-1。 |
| H-2 | 移走三條頁查詢後，`finalizeSession (call)` 其餘部分在 S→L 是 2,837→8,850 步、64→413 列，仍不通過。 | 只有 Knowledge 確認那條在長（2,341→8,114 步、51→400 列）。扣掉後是 496→736 步、13→13 列，會通過。由 TRUST-CALC 卡處理，或另列登記值。 |
| M-1 | 「總數＝索引計數」在 400 頁時聚合 400 列，違反 aggregated 規則。 | 改存計數 `knowledge_page_counts`。 |
| M-2 | 遲到超過 200 筆時，今天顯示的 B 停在 200，與「總數精確」矛盾。 | 存精確的 `late`，拿掉 200 的上限。 |
| M-3 | 投影還沒建好時，待更新清單是空的，看起來像沒事。 | 附 `knowledgePagesCompleteness`，並先列出有請求的頁。收尾提醒不依賴投影。 |
| M-4 | T 與頁位置同一毫秒，或位置沒有 Session id，用單一比較會錯。舊索引也含開工紀錄。 | 新增只含可讀 Session 的索引，T 那一瞬間另用一次定位。 |
| M-5 | 只看連結的一端，或只看新值，移走的 Session 和連結不會觸發重算。 | 連結兩端、新舊值都判斷。 |
| M-6 | `verification_json` 是壞 JSON 時，`NOT_IN_PROGRESS` 會丟錯。 | 統一用有 `json_valid` 保護的版本。 |
| M-7 | 頁上下文只存遲到數仍會成長，因為「無關的到達」另掃一次。 | 再存 `apart` 欄。 |

L 級：
- **L-1**：L 有 401 頁、20,001 筆 Session。讀過後又加過來源的頁（h 舊）在更正一筆舊 Session 後，背景重算共 3.3–3.4 秒；整頁重存過的（h＝r）0.23 秒。一段通常不超過 66 ms，最長量到 245 ms。
- **L-2**：頁有遲到時，頁上下文仍會讀上次審閱後的收據。
- **L-3**：跨專案清單會逐列跳過未追蹤專案的頁。
- **L-4**：送請求會改 `updated_at`，該頁會跳到清單最前面。
- **L-5**：預設頁不再排在最前面。
- **L-6**：升級時每頁編一個號，`data_revision` 可能前進（測試中一頁加 1）。
- **L-7**：任務書說量測的頁「從沒寫過」，其實是已寫過、位置在最舊處的頁。

## 最終規格

### 公式

- 可讀：未作廢，且不是進行中。R＝專案的可讀 Session 數。
- 位置之前共 rank 筆。e＝Session 收據版本，r＝已審閱版本，h＝基準起點，N／W＝現在／存下的相關判斷。
- `late` ＝ |{e>r 且 N}| ＋ |{h<e≤r 且 N 且非 W}|；從沒寫過的頁為 0。
- `apart` ＝ |{e>r、沒被引用、非 N}|。
- `seen` ＝ rank − late；新工作 n ＝ R − seen ＝ A＋B。
- 待更新 ⟺ 有請求 ∨ 來源要核對 ∨ seen ≤ R−3。
- 收尾提醒 ⟺ 專案有請求 ∨ 有頁位置 < T（第三新的可讀 Session）。

只靠事實加索引不夠，因為 B 要看檔案與連結，每次讀都得逐筆判斷。所以要存列，由投影框架維護，不用觸發器算 B：觸發器會把這項成本放進寫入交易。

### 資料表

- `knowledge_page_state`：`seen`、`late`、`apart`、`stale`、請求與存檔時間、`walk_seq`。
- `knowledge_page_sources`：來源反查頁。
- `knowledge_page_projects`：R。
- `knowledge_waiting(page_id, project_id, reason 0/3/4, at, walk_seq)`：每頁一列，供卡 6 用。
- `knowledge_page_counts`：頁數與待更新數。

### 各讀者（第 1、4、6 題）

| 讀者 | 現在 | 改成 | 狀態 |
|---|---|---|---|
| 收尾 | 讀整專案的頁與之後的 Session | `somePageWaits`，讀到第三新的 Session 加三次定位 | 已做 |
| `work_get_context`（單專案、跨專案） | 每頁全文 | 前 10 頁加總數 | 已做 |
| 頁上下文 | 兩次掃描加計數 | 一個快照，直接取 `late`、`apart` | 已做 |
| 頁清單 | 每頁全文 | 依（存檔時間、`walk_seq`）分頁，附總數 | 儲存層已做 |
| 摘要 `digestsForProject` | 全部頁 | 一頁一頁讀，滿 4,500 字就停 | 規格 |
| 審閱完成頁 | 全部頁 | 待更新前 12 頁，加反查引用頁 | 規格 |
| 關注清單 | 最新 200 頁 | 讀 `knowledge_waiting` | 卡 6 |
| 匯入後 | 各讀者自己重算 | 觸發器排隊，下次讀取時補上 | 已做 |
| 網頁、MCP 文案 | 整份清單 | 載入更多、標題顯示總數；排序改為請求最先 | 規格 |

- **來源核對**：今天逐段比對引用 Session 的內容版本。現在存 `stale`，來源變更時由反查表只重算引用它的頁。
- **從沒寫過的頁**：基準已經只給最新 61 列，沒有上限的是背後的計數。實作時要加續讀游標，並在回應寫明還有更多；其餘回應形狀不變。

### 狀態變更（第 3 題）

| 事件 | 會重算什麼 |
|---|---|
| 寫入 Session | 只改 R；若落在某頁位置之前，專案的頁重算 |
| 作廢、恢復、改完成時間、改檔案或狀態、匯入 | R，以及位置已越過它的專案的頁 |
| 更正來源、改連結 | 引用它的頁 |
| 存頁、標記已看過、請求與完成請求 | 該頁 |
| 暫停專案 | 不重算，讀取時依狀態過濾 |
| 永久刪除 | 同一交易內移除 |

R 改變時，只翻動 `seen` 落在新舊門檻之間的頁。

不變條件：`derive` 只能在投影自己的交易裡執行，否則回滾後同一版本號可能對到舊的共用掃描。這點由讀程式確認，沒有專門測試。

### 提交切片（第 10 題）

1. 純搬移：頁狀態與清單讀取移出 `knowledge-page-service.ts`，行為不變。
2. 遷移、投影、真值測試。
3. 收尾提醒。
4. `work_get_context` 與頁上下文。
5. 頁清單、單頁路由、網頁與舊測試；完成後刪 `pagesForProjects`、`noArrivalsCheck`。
6. 審閱完成頁與摘要。
7. 登記值、`docs/architecture.md:98`、視窗登記。

原型只切成三個提交，我只驗證了最後的樹，沒有逐一驗證。`knowledge-page-service.ts` 仍有 4,065 行（原 4,061），切片 1 還沒做。

### 會撞的檔案

- `store.ts`、`schema-migrations.ts`、`database-schema.ts`、`change-map.ts`
- `projections.ts`、`read-gate.ts`、`agent-review-service.ts`、`context-recall-service.ts`
- `finalize-call.mjs`、`scale-known-violations.json`
- `KnowledgePagesBox.vue`、`contracts.ts`

### 必測反例（都已有測試）

- 兩筆一般加一筆補登。
- 沒有新工作，但來源被更正。
- 第三筆作廢後再恢復。
- 同一毫秒的先後，含位置沒有 id。
- 連結的任一端。
- 請求、來源、新工作的順序。
- 40 頁同時跨過門檻。
- 讀到一半有人補進舊 Session。
- 兩個連線從同一版存頁，後者得到 `version_conflict`。
- 部分段落沒送出：由隨機歷史裡「回來的段落」涵蓋，沒有單獨案例。

### 錯版（14 個，在最終產品碼上全部轉紅）

門檻差一；`seen` 沒扣遲到；R 變動不翻頁；翻頁時不排除已有理由的頁；回來的段落不算；忽略已刪來源；觸發器用 `>` 而非 `>=`；用第四新；漏掉 T 那一瞬間；請求用存檔時間排序；來源排在請求前；沒寫過的頁也算遲到；連結不觸發；刪頁不減計數。

### 規模數字與登記值（第 5、8 題）

| 項目 | 基準 L 步／列 | 原型 S 步／列 | 原型 L 步／列 | 原型 L 時間 | 登記值處置 |
|---|---|---|---|---|---|
| `knowledgePages.list` | 3,241,111／100,331 | 1,039／24 | 1,399／24 | 0.41 ms | 移除 |
| `knowledgePage.context` | 947,971／19,730 | 4,903／134 | 4,903／134 | 1.67 ms | 移除 |
| 收尾：`project pages` | 17,662／401 | 不再執行 | 不再執行 | – | 移除 |
| 收尾：`late Sessions` | 120,091／– | 不再執行 | 不再執行 | – | 移除 |
| 收尾：`Sessions after page positions` | 508,598／19,607 | 不再執行 | 不再執行 | – | 移除 |
| `page.lateSessions` 上限 | 200 | – | – | – | 舊清單換掉後移除 |

- 基準欄是我重跑的數字；清單和 `late Sessions` 與任務書登記的步數不同。
- 原型 M 檔：清單 1,129 步／24 列／0.71 ms；頁上下文 4,903 步／134 列／2.6 ms。
- 原型清單量的是新方法的一頁 20 筆，舊 `listPages` 的成本沒變。
- 收尾交易在 S 與 L 都是 107 列、13,477 步。
- 200 個專案、其中一個 400 頁、180 個只有 1 頁：全部或沒有頁待更新時，清單都在 0.4 ms 內，提醒 0.05 ms。
- 要把 Knowledge 確認那條單獨登記，得先改它的文字：`finalize-call.test.ts` 不允許引號內有空白，而它含 `' '`。

### 使用者與 Agent 會看到的改變

- 收尾提醒只說「有知識頁需要更新」，不列頁名與數量。
- `work_get_context` 只列 10 頁，另給總數與完整度；請求排第一。
- 讀頁是單一快照；讀到一半頁被別人存過，存檔會被拒絕，要重讀。

## 四問

1. **根因？** 是。原本每次讀取都重算「頁 × Session」，現在只在事實改變時重算。
2. **同類都查了？** 見「同類」。舊清單等讀者還在用舊路徑，已列入切片。
3. **公式涵蓋邊界？** 隨機歷史含沒有 Session、單頁、重建與刪專案；大量資料以 L 檔驗證。
4. **有改測試來過關嗎？** 有，分兩類：
   - 契約改變：提醒文字、清單順序、單一快照、審閱符記、刪掉的方法。
   - 遷移 90：手動擋住後續遷移的測試要加 90；比對版本號的測試改成加 1，或先套到 78 再比。

## 規則層級

- **數學公式**：待更新條件、`seen`、R 門檻翻動、T 提醒。
- **已知演算法**：計數式增量檢視維護、共用掃描、二分搜尋、keyset 分頁。
- **一般程式**：兩類。讀取前最多補 50 ms 沿用現有讀取閘門；列 10 頁是任務書的固定決定。

## 同類

- `git grep -n pagesForProjects 51845414 -- packages/storage/src`：5 處，原型仍 5 處，切片 5、6 移除。
- `git grep -n noArrivalsCheck HEAD -- packages/storage/src`：2 處，只剩舊清單使用。
- `git grep -n maintenanceHintForProject HEAD -- packages/storage/src`：基準 2 處，現在 0。
- `git grep -n "json_extract(.*verification_json" 51845414 -- packages/storage/src`：未加保護的還有 `knowledge-candidate-backlog.ts:111`、`timeline-repository.ts:111`、`store.ts:2548`、`:2643`。不屬本項，沒改，建議另卡核對。

## 主張分級

- **實測**
  - 規模數字、14 個錯版、兩連線測試。
  - 最終產品碼上 2,000 段隨機歷史（9,283 次比對）0 差異；較早版本另有 3,000 段。
  - 真值在測試裡從事實重算，不呼叫產品函式；與舊服務的計數比對 2,230 頁，0 差異。
- **推論**
  - 不違反「不改信任與回饋」邊界：這些檔案不在差異內，相關測試通過，沒有逐一比對輸出。
- **未實作**：前面標「規格」的各項。

## 反例嘗試

- **沒打破**：同毫秒、空位置、壞 JSON、暫停與刪除專案、重建途中讀取、所有頁同時跨門檻、讀取中寫入。
- **打破後修好**：逐頁重算、頁上下文第二次掃描、投影未建時的空清單、觸發器寫死索引名。
- **否決的做法**：觸發器算 B、每頁存 A、（頁、遲到 Session）配對表、讀取時才算範圍、逐筆增量加事實鏡像。

## 與前例的差異

- 計數式檢視維護通常存最後的數。這裡存 `seen`，一筆新 Session 只改 R，不必更新每頁。
- 串流系統常用期限截止遲到資料。這裡沒有期限，遲到多久都算。
- 聊天未讀數的資料沒有說明補進舊訊息怎麼算，這部分沒有前例可引用。

## 前例搜尋紀錄

- 查詢：incremental view maintenance counting algorithm｜領域：資料庫
- 查詢：late arriving events watermark allowed lateness｜領域：串流處理
- 查詢：chat unread count read marker late inserted messages｜領域：通訊軟體
- 查詢：keyset pagination tie-breaker total count maintained counter｜領域：資料庫分頁

Sources（只看了搜尋摘要）：
- [PostgreSQL Incremental View Maintenance](https://wiki.postgresql.org/wiki/Incremental_View_Maintenance)
- [Aion: Better Late than Never](https://arxiv.org/pdf/2003.03604)
- [Flink Streaming Analytics](https://ci.apache.org/projects/flink/flink-docs-master/docs/learn-flink/streaming_analytics/)
- [Stream Chat: Read state and unread counts](https://getstream.io/chat/docs/sdk/react/state/channels-and-threads/read-state-and-unread-counts/)
- [Keyset Pagination with Cursors](https://notes.chipx86.com/Knowledge+Base/Development/Databases/Design+Patterns/Keyset+Pagination+with+Cursors)

## 未查

- 完整測試套件、網頁測試與 e2e、全專案型別檢查沒跑；`packages/storage` 型別檢查通過。
- 仍紅或跑不起來的測試：
  - `finalize-call.test.ts` 1 項：登記檔還列著三個已消失的查詢，照規定沒動。
  - `mcp/server.test.ts` 1 項：需要先建置 MCP。
  - `database-maintenance.test.ts`：載入失敗，套件未建置。
- 併發只測同一程序的兩個連線，沒有開兩個作業系統程序。
- 真實資料、Windows，以及 MCP 背景整理沒執行時的長時間表現。
- 總指令時間沒有精確計時，我估計在 120 分鐘內。

```inv
基準：51845414e2a21b399709834fad3d8aeaac6636ea
git grep -n pagesForProjects 51845414e2a21b399709834fad3d8aeaac6636ea -- packages/storage/src
git grep -n noArrivalsCheck aa7156b3022de4000253007afcaf323882a5b974 -- packages/storage/src
git grep -n maintenanceHintForProject aa7156b3022de4000253007afcaf323882a5b974 -- packages/storage/src
git grep -n "json_extract(.*verification_json" 51845414e2a21b399709834fad3d8aeaac6636ea -- packages/storage/src
git diff --stat 51845414e2a21b399709834fad3d8aeaac6636ea aa7156b3022de4000253007afcaf323882a5b974
PAGE_SEED=40000 PAGE_HISTORIES=500 pnpm exec vitest run --root . --config packages/storage/vitest.config.ts tests/storage/knowledge-page-state-history.test.ts
```
