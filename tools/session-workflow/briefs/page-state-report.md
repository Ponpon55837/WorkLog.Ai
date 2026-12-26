# 知識頁狀態 第一輪回報

**結論：做完並已推送，最後提交 `20a902247f2e1da04cf9318936b2e0929c541f61`（`claude/page-state`，15 個提交，遷移 83）。隨機歷史 2,200 段差異 0，24 種錯版全紅。`finalize-call.test.ts` 有 1 項紅，要等你核准註銷登記值。**

要先知道的五件事：
1. **最長一段超過 50 ms 預算。** L 級重建兩次量到 54.1 和 67.5 ms，S、M 約 52 ms。預算在每個工作單位做完後才檢查，所以會超出一個單位。原型是 245 ms；我沒有放寬預算。
2. **L 級（3.5 GB）第一次開檔要 20–40 秒**，兩次量測各一次；M 級 2.2–2.8 秒。M 級拆開量，遷移 83 本身 57 ms，其餘主要是既有的遷移前備份（1.23 s）和完整性檢查（0.74 s）。L 級沒有拆開量。
3. **頁上下文和網頁的舊清單，在投影落後時仍給數字，不回「整理中」。** 數字是在同一份快照裡從事實算出來的實際值。這和任務書「每個讀者都回整理中」不同，請裁定。
4. **審查請求因永久刪除而結案時**，投影在那個交易裡還沒跟上，完成頁不會存下，之後每次讀取都要重算。
5. **署名**用任務書指定的兩行，沒有用系統預設的。

## 和紅隊規格不同的地方

- 清單照存檔時間排，等待表叫 `knowledge_page_waiting`，共用掃描只在投影自己的交易裡進快取，都照裁定 1–3 做。
- 頁數與總數用 `IN (SELECT …)` 查，不用 `CROSS JOIN`。`CROSS JOIN` 必須指名索引，而主鍵的自動索引不能登記。
- 摘要中，非預設頁照建立順序（`walk_seq`）排，只有匯入過的資料會和以前不同。來源編號只給有顯示的頁。
- 裁定 8 的 `json_extract(verification_json…)`：基準已有 `json_valid` 保護，只剩凍結的遷移文字（`schema-migrations.ts:2986`、`:3028`），不必改。
- `listPages` 只剩網頁在用（`knowledge-page-service.ts:1116`、`store.ts:2155`），由網頁清單那張卡刪除。

## 量測（步數／列數／毫秒中位數，改前 → 改後，最後提交）

| 項目 | S | M | L |
|---|---|---|---|
| 收尾 | 54,449／1,851／17.9 → 24,141／845／17.0 | 207,869／7,251／57.9 → 86,541／3,245／33.6 | 714,091／24,050／359 → 107,323／4,044／35.7 |
| 開工脈絡（專案） | 424,076／2,276／11.3 → 395,432／1,320／12.6 | 1,653,793／8,223／38.3 → 1,534,129／4,267／12.5 | 8,213,768／39,934／386 → 7,608,664／19,978／36.2 |
| 開工脈絡（帶 task） | 150,768／7,443／29.6 → 122,020／6,485／28.9 | 523,001／28,309／110 → 407,824／24,480／73.4 | 2,276,454／133,622／546 → 1,698,032／114,428／260 |
| 開工脈絡（跨專案） | 1,595,057／9,926／43.7 → 1,441,781／4,871／11.0 | 6,075,947／34,162／183 → 5,465,577／14,041／54.3 | 29,815,631／160,710／945 → 26,771,645／60,392／227 |
| 頁上下文 | 67,006／1,110／5.1 → 4,125／131／2.1 | 255,586／4,050／28.5 → 4,125／131／1.8 | 1,261,346／19,730／119 → 4,125／131／1.9 |
| 舊清單（全部頁） | 153,934／5,068／25.5 → 8,406／253／3.1 | 611,158／20,134／132 → 30,656／903／6.7 | 3,045,164／100,331／659 → 146,666／4,260／32.3 |
| 續讀清單（新） | 1,024／24／0.57 | 1,154／24／0.43 | 1,544／24／0.41 |
| 摘要 | 30,621／1,007／3.0 → 1,441／39／1.9 | 121,641／4,007／25.8 → 1,441／39／2.3 | 607,081／20,007／273 → 1,441／39／1.5 |
| 存頁 | 33,598／961／5.6 → 18,753／19／4.3 | 130,436／3,901／12.8 → 68,731／19／12.4 | 646,916／19,581／80.5 → 335,291／19／38.9 |
| 審查完成（毫秒） | 15.5 → 10.3 | 37.1 → 12.4 | 283 → 10.1 |
| 作廢一筆舊工作後，頁狀態重算 | 2 段共 10 ms，最長 9 | 2 段共 29 ms，最長 28 | 6 段共 238 ms，最長 56 |
| 新增一筆工作後，頁狀態重算 | 1 段 1 ms | 1 段 1 ms | 1 段 2 ms |
| 第一次重建 | 2 段共 74 ms，最長 51.7 | 4 段共 189 ms，最長 51.7 | 22 段共 1,125 ms，最長 67.5 |
| 開檔（含遷移） | 21 → 845 ms | 21 → 2,842 ms | 24 → 40,285 ms |
| 檔案大小（MB） | 155.1 → 155.7 | 619.2 → 621.3 | 3,471.6 → 3,481.7 |

- **匯入 5,000 筆**：最後提交各跑 5 次，中位數 3,602 → 3,593 ms（1.00 倍）。較早的 9 次是 1.06 倍。目標不超過 1.2 倍。
- **背景重算**量的是作廢，不是改完成時間或更正文字。
- **回應大小（L，字元）**：跨專案脈絡 258,960 → 15,757；專案脈絡 53,481 → 15,545；帶 task 70,182 → 20,672。帶 task 的仍超過 16,000，改前也超過，原因是省略清單。

### `read-paths.bench.mjs 5000 --work --check`
兩邊都 exit 1，基準的登記值本來就過期。這項和下一項在 `20a90224` 之前跑，之後產品碼只有一處 `LIMIT` 改成綁定參數。

**下降（步數）**

| 案例 | 改前 | 改後 |
|---|---|---|
| 收尾提醒 | 92,805 | 17,618 |
| 頁上下文 | 114,556 | 4,174 |
| 只看待核對 | 117,347 | 6,965 |
| 頁清單 | 76,359 | 506 |
| 關注清單（混合） | 394,929 | 319,234 |
| 各種開工脈絡 | – | 各少約 7.5 萬 |

**上升**

| 案例 | 改前 | 改後 |
|---|---|---|
| 收尾寫入列數 | 10 | 12 |
| 收尾鎖內步數 | 1,740 | 2,074 |
| 有頁的開工脈絡，執行次數 | 56 | 64 |
| 同上，冷啟動的執行次數 | 56 | 80 |
| 同上，冷啟動的鎖內步數 | 85 | 10,406 |
| 5,000 份待更新後第一次讀，步數 | 2,446,110 | 2,768,470 |
| 同上，鎖交易數 | 40 | 66 |
| 頁上下文的執行次數 | 14 | 15 |
| 找不到頁的執行次數 | 4 | 5 |

- 新增、還沒有登記值的案例：續讀清單、從沒寫過的頁（第一讀與續讀）。

### `scale.bench.mjs --tier=S,M --check`
基準 35 項失敗，現在 38 項。相減後：
- **多出 8 項**
  - 6 項是登記檔列著、但已經不執行的收尾查詢（三句 × S、M）。
  - 2 項是 `knowledgePage.context` 已通過，要註銷。
- **少掉 5 項**
  - 4 項是上述三句查詢的失敗。
  - 1 項是頁上下文超過上限。
- 還欠判定的項目 46/240 → 53/244。
- `finalizeSession (call)` 的成長與列數兩項仍紅，基準也紅（步數 6,772 → 10,132，列數 120、280）。規則確認時間那句屬於別的分支。

## 要核准的數字

| 登記項目 | 現值 | 建議 |
|---|---|---|
| 收尾：`Sessions after page positions`、`late Sessions`、`project pages` | 已知違規 | 註銷，查詢已不存在；核准後 `finalize-call.test.ts` 才會綠 |
| `knowledgePage.context`（成長、列數） | 已知違規 | 註銷，已通過 |
| `knowledgePages.list` M | 446 次／10,508,805 步／20,114 列 | 降到 8／30,656／903 |
| `attention` M | 235／6,134,288／12,688 | 降到 61／625,313／2,766 |
| `getContext (task)` M | 213／3,943,709／24,263 | 降到 135／340,183／20,336 |
| `read-paths` 登記值 | – | 依上面的下降與上升重記，並加入新案例 |

`page.lateSessions` 上限 200 仍用來限制列出的筆數，先保留。

## 驗證結果

| 項目 | 結果 |
|---|---|
| 隨機歷史 | 4 × 550 段，8,719 次比對，差異 0（真值＝增量＝重建；真值不呼叫產品函式） |
| 錯版 | 24／24 紅（原 14 種＋新 10 種） |
| 窮舉模型 | 65,480 種狀態反例 0，六個錯版全紅 |
| 只搬移的提交 | 新舊並排 7,670 個回應差異 0，植入 12 個錯誤全紅 |
| storage | 6,787 項：6,783 過、3 略過、**1 紅**（`finalize-call`） |
| mcp／server／web | 1,079 過、2 略過／1,329 過、15 略過／994 過 |
| schema、core、shared、scripts、desktop-core、agent、project-policy | 全過（部分略過） |
| `tests/redesign/open` | 6 紅，和基準相同（尚未修的 #659 重現） |
| 每個提交單獨 build、typecheck、lint、format:check、未使用匯出 | 全部 0 |

- `window-registry.test.ts` 曾因我加的登記而紅，最後一個提交已修正。
- 中間的提交不是每一個都跑過測試全套；全套只在最後提交跑。
- 新增的 10 種錯版：清單用更動時間、等待表重複列、快取不檢查交易、落後時給空清單又說完整、總數只算列出的、落後時給數字、頁上下文用過期數字、摘要讀全部頁、來源旗標漏標、R 把開工紀錄算進去。

**反例對應的測試**

| 反例 | 測試 |
|---|---|
| 兩筆一般加補登／只有來源更正／作廢再恢復 | `knowledge-page-state.test.ts:98`／`:109`／`:116` |
| 同一毫秒、位置沒有 id／連結任一端 | `:133`／`:146` |
| 請求、取消、改標題不動順序 | `:170`、`knowledge-page-list.test.ts:51` |
| 回滾後同版本號 | `:196`、`:214` |
| 所有頁同時跨門檻 | `:268` |
| 請求、來源、新工作的順序；前 10 張加總數 | `knowledge-page-readers.test.ts:28` |
| 兩個行程：存頁與寫入／讀與匯入 | `knowledge-page-two-processes.test.ts:57`／`:74` |
| 同版存頁得到 `version_conflict` | `knowledge-page-read-baseline.test.ts` |
| 部分段落沒送出 | 隨機歷史涵蓋，沒有單獨案例 |

## Agent 看得到的回應：改前改後

資料是虛構專案。下面列出有變的部分；其餘欄位我逐份看過，只差時間與 `reviewToken`。

**1. 開工脈絡，12 張待更新**（`pendingRequests`）

改前（12 張全列，沒有總數）：
```json
{"reportSynthesis":[],"metadataBackfill":[],"knowledgeCandidates":[],"agentDecisions":0,"knowledgePages":[{"slug":"in-progress","title":"進行中的工作與未結項","status":"has_new_data","newSessionCount":1,"updateRequested":false,"needsReview":true},{"slug":"asked-0","title":"Page 0","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-1","title":"Page 1","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-2","title":"Page 2","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-3","title":"Page 3","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-4","title":"Page 4","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-5","title":"Page 5","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-6","title":"Page 6","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-7","title":"Page 7","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-8","title":"Page 8","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"pitfalls","title":"常見陷阱","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"architecture","title":"架構與慣例","status":"has_new_data","newSessionCount":4,"updateRequested":false}]}
```
改後：
```json
{"reportSynthesis":[],"metadataBackfill":[],"knowledgeCandidates":[],"agentDecisions":0,"knowledgePages":[{"slug":"pitfalls","title":"常見陷阱","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-0","title":"Page 0","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-1","title":"Page 1","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-2","title":"Page 2","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-3","title":"Page 3","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-4","title":"Page 4","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-5","title":"Page 5","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-6","title":"Page 6","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-7","title":"Page 7","status":"empty","newSessionCount":0,"updateRequested":true},{"slug":"asked-8","title":"Page 8","status":"empty","newSessionCount":0,"updateRequested":true}],"knowledgePagesTotal":12}
```

**2. 開工脈絡，投影還不能用時**（只列 `pendingRequests` 裡的知識頁欄位）

- 重建中：
```json
{"knowledgePages":[{"slug":"pitfalls","title":"常見陷阱","status":"empty","updateRequested":true}],"knowledgePagesCompleteness":{"state":"pending","projection":"knowledge_page_state","reason":"rebuilding"}}
```
- 略過（`reason` 是 `skipped`）：
```json
{"knowledgePages":[{"slug":"pitfalls","title":"常見陷阱","status":"empty","updateRequested":true},{"slug":"in-progress","title":"進行中的工作與未結項","updateRequested":false},{"slug":"architecture","title":"架構與慣例","updateRequested":false}],"knowledgePagesCompleteness":{"state":"pending","projection":"knowledge_page_state","reason":"skipped"}}
```
- 唯讀開啟：同「略過」，`reason` 是 `behind`。
- 落後：`reason` 是 `behind`，`architecture` 排在 `in-progress` 前面。
- 四種情況都不給總數，也不給新工作數。

**3. 從沒寫過的頁**（`notListed`）
```json
改前 {"unreadHistory":15,"notes":["This page has never been written. This read shows the newest 60 Sessions; 15 older ones are not shown. They stay unread history after you save: not read, and not counted as new data."]}
改後 {"unreadHistory":15,"notes":["This page has never been written. This read shows the newest 60 Sessions; 15 older ones are not shown. To read on, call again with this reviewToken as cursor, and save with the last reviewToken. What you do not read stays unread history after you save: not read, and not counted as new data."]}
```
- 帶 `cursor` 續讀：改前回參數錯誤，改後回剩下 15 筆，`truncated: false`，沒有 `notListed`。
- 錯的 `cursor`：
```json
{"outcome":"invalid_cursor","reason":"cursor is not the reviewToken of a read of this page as it is now, without query, headings and reviewOnly. Read it again without cursor."}
```

**4. 審查完成**
```json
改前 {"outcome":"agent_review_verdicts_submitted","duplicate":false,"request":{"status":"completed","itemCount":4,"appliedCount":4,"skippedCount":0,"openCount":0,"omittedCount":0},"results":{"applied":[0,1,2,3]},"completion":{"knowledgePages":{"cites_reviewed_session":["architecture"],"queued_for_update":["architecture","in-progress","pitfalls"]}},"server":{"restartRequired":false}}
改後 {"outcome":"agent_review_verdicts_submitted","duplicate":false,"request":{"status":"completed","itemCount":4,"appliedCount":4,"skippedCount":0,"openCount":0,"omittedCount":0},"results":{"applied":[0,1,2,3]},"completion":{"knowledgePages":{"cites_reviewed_session":["architecture"],"queued_for_update":["architecture","pitfalls","in-progress"]}},"server":{"restartRequired":false}}
重建中 {"outcome":"agent_review_verdicts_submitted","duplicate":false,"request":{"status":"completed","itemCount":4,"appliedCount":4,"skippedCount":0,"openCount":0,"omittedCount":0},"results":{"applied":[0,1,2,3]},"completion":{"knowledgePages":{"queued_for_update":["pitfalls"]},"completeness":{"state":"pending","reason":"rebuilding"}},"server":{"restartRequired":false}}
```

**5. 收尾**
- MCP 回條沒變，只有 `next` 裡的代碼 `knowledge_page_maintenance`：
```json
{"outcome":"finalized","duplicate":false,"session":{"id":"8ec9d440-c7fb-4c21-a9b3-a9c45da1ef87","executionStatus":"completed","completedAt":"2026-01-06T00:00:00.000Z","updatedAt":"2026-06-01T00:00:00.159Z","verificationStatus":"passed","changedFilesCount":1,"checkout":"unknown"},"position":"none","gitOmitted":"backfill","next":["change_status_missing","knowledge_page_maintenance"],"counts":{"timestampWarnings":1,"changeStatusMissing":1},"server":{"restartRequired":false}}
```
- 儲存層與 REST 的 `knowledgePageMaintenanceHint`：
  - 改前逐頁列名稱與數量（L 級整個回應 13,925 字元）。
  - 改後是「知識頁維護提示：這個專案有知識頁需要更新，請用 work_get_context 的 pendingRequests.knowledgePages 查看。」（1,567 字元）。

**6. 已寫過的頁上下文**：格式沒變。略過、重建中、唯讀、落後時，數字都是當下事實的實際值。

## 改過的既有測試

| 測試 | 原因 |
|---|---|
| agent-review、agent-review-pages、context-omission、knowledge-pages、secret-redaction-pipeline、request-settlement | 新檔案的投影還沒建好，先建再斷言；request-settlement 另改為檢查清單回 `knowledgePages: []` |
| knowledge-pages、finalize-reminders-replay | 提醒文字與順序照新契約 |
| knowledge-page-read-baseline | 讀頁是單一快照，中途被存過會得到 `version_conflict` |
| read-path-equivalence、hotspot-hints | 頁的文字每次脈絡只讀一次；忽略頁狀態的讀取閘 |
| projector、projector-read-gate、session-list-plans | 多一個投影、多一次檢查 |
| derived-reset、checkout-migration、git-checkout-root、schema-33-upgrade、schema-migration-67、schema-migrations、knowledge-page-position、knowledge-page-source-marks、session-content-time、session-maintenance、session-order-three-computers、session-resave-and-alike、upgrade-samples、request-fingerprint-column | 多了遷移 83，版本號加 1 |
| change-map、record-changes、stamp-events、text-column-coverage、project-data-coverage、projection-versions、keyset-callers、兩份查詢清單、CLI 輸出樣本 | 盤點清單加入新的表、欄位與投影 |
| batch-receipt-bound | 上限 7,002 → 7,062，多了 `completeness` |
| schema、server、mcp 的測試 | 新的 `cursor`、`limit` 參數 |
| knowledge-page-read-start | 加續讀的測試 |
| **刪除** knowledge-page-arrival-check（543 行） | 它測的 `noArrivalsCheck` 已移除 |

## 四問

1. **是不是從根因處理？** 是。原本每次讀取都重算「頁 × 工作」，現在只在事實改變時重算。多一筆較新的工作只改專案的 R，再翻動剛跨過門檻的頁。頁上下文在 S、M、L 都是 131 列。
2. **同類有沒有一起找？** 有，見下節。
3. **能不能用公式？** 可以：待更新 ⟺ 有請求 ∨ 來源要核對 ∨ seen ≤ R − 3。空、單一、全部都由隨機歷史和窮舉模型涵蓋；極大由 L 級的量測涵蓋。
4. **有沒有為了過關動測試？** 沒有放寬判斷。改動是契約改變、遷移多一號、盤點清單和先建投影，逐條列在上表。登記值沒動，所以留著 1 項紅。

## 同類

任務書的四個指令已在最後提交重跑。

| 指令 | 命中與處置 |
|---|---|
| PAGE-CALC | 只剩 `pagesForProjects`：`knowledge-page-service.ts:1125`、`:1127`、`:1604`，都是網頁的舊清單。另外兩處是登記檔的文字，依規定不動。`noArrivalsCheck`、`maintenanceHintForProject`、`digestsForProject`、`pendingForProject` 都沒有了 |
| PAGE-WRITE | 頁的建立、改標題、請求、存頁、標記已看過、刪頁、匯入：由觸發器排入。`knowledge-page-progress.ts:296` 與兩個 `source-marks` 寫入：存的是判斷依據，也會排入。`projector/knowledge-page-state.ts`：投影自己寫的。遷移內的寫入：舊版升級，之後整個重建 |
| SESSION-WRITE | 完成時間、檔案、作廢、還原、收尾、匯入、永久刪除：排入。標題、摘要、遮蔽計數：不影響公式，引用來源的更正走來源反查 |
| LINK-WRITE | 新增、移除、復原、隨專案刪除：兩端都排入 |

**欄位讀者**
- MCP 回條與說明、REST、核心型別、關注清單、脈絡、審查：已改或核對過，型別放寬為可省略。
- 網頁：只有型別與舊清單，版面沒動。
- `docs/mcp-tools.md`、`rest-api.md`、`architecture.md`：已更新。
- `docs/experiments`、`docs/releases`、`docs/decisions`：歷史紀錄，不改。

**找到但沒改**
- `report-synthesis-request-repository.ts:16`、`metadata-backfill-repository.ts:17` 的 `recoverStale`：讀取時會等寫入鎖，最多 5 秒。
- 作廢影響的 `pagesCitingSessions`：仍讀每張頁的段落。
- 收尾的規則確認時間那句：別的分支。

**驗收清單**：三項都符合。`pagesForProjects` 只剩網頁舊清單在用。

## 規則層級

- **數學式**：待更新條件、`seen`、R 變動時翻動 (r−3, r′−3]、收尾提醒「位置 < 第三新」、存檔時間的定義。
- **已知演算法**：計數式增量檢視維護、keyset 分頁、共用掃描、二分搜尋。
- **一般程式**
  - 等待理由的優先順序：產品決定，沒有可推導的式子。
  - 只列 10 張：任務書的固定值。
  - 每段 50 ms：沿用既有預算。
  - 摘要一次讀 4 頁：三張最長的頁就會填滿清單，只影響讀取次數，不影響答案。

## 主張分級

- **實測**：本報告所有數字、2,200 段歷史、24 種錯版、測試結果。
- **推論**：L 級開檔時間主要花在備份與檢查，由 M 級的拆解推得。
- **未驗證**：Agent 是否看得懂新回應，由主會話測。

## 反例嘗試

- **沒打破**：同毫秒、位置沒有 id、重建到一半讀取、兩段之間有人寫入、所有頁同時跨門檻、匯入中讀取、投影重設到一半。
- **打破後修好**
  - 三種錯版一開始抓不到（快取交易、過期數字、來源旗標），補了三個測試。
  - Agent 技能指南一度超過 9,000 字元上限，已還原；讀取本身的說明已足夠。
- **否決的做法**：用更動時間排序；落後時改用另一種順序頂替；在呼叫者的交易裡快取；為批次大小登記假的「視窗」。

## 與前例的差異

- 計數式檢視維護通常直接存最後的數；這裡存 `seen`，新工作不必更新每張頁。
- 串流系統常設遲到期限；這裡沒有期限。
- PostgreSQL 的同步掃描讓多個查詢共用同一趟掃描；這裡只在同一個投影交易內共用，因為回滾後版本號會重複。

## 前例搜尋紀錄

都只看搜尋摘要。

- `threshold incremental view maintenance count`：沒有直接對應的前例，只找到 [Materialize 的聚合文件](https://www.mintlify.com/MaterializeInc/materialize/transform/aggregations)。
- `shared scan synchronize_seqscans`：[PostgreSQL syncscan](https://doxygen.postgresql.org/syncscan_8c_source.html)、[參數說明](https://postgresqlco.nf/doc/en/param/synchronize_seqscans/)。
- `SQLite rollback version counter reused cache`：沒找到談回滾後版本號重用的資料。相關的是 [`data_version` 的討論](https://sqlite.org/forum/info/d25d817b47b66150?t=c)。
- 設計報告已列的：PostgreSQL IVM、Aion、Flink、Stream Chat、keyset 分頁，沒有重查。

## 未查

- e2e 瀏覽器測試沒跑。
- L 級沒跑 `scale --check`；L 級開檔時間沒有拆解。
- Windows、macOS 沒跑。
- 和 `claude/knowledge-latest` 合併後的結果沒試。

## 程式碼品質

1. **一個函式一件事**：新增或改到的函式都不超過 15 個分支，例外是原本就超過的 `getRelevantKnowledgePages`（24 → 21）。
2. **一種寫法**：摘要、來源核對、計數、提醒各收成一份，讀者共用。
3. **放對地方**：新規則在 `projector/knowledge-page-state.ts` 與 `knowledge-page-*.ts`；`knowledge-page-service.ts` 從 4,061 行減到 3,428 行。
4. **正規做法**：沒有 `any`，SQL 都綁定參數。`as unknown as` 用在 `node:sqlite` 回傳的列，因為它的型別只有泛用記錄；其中一處收成 `rows<Row>`。
5. **沒用到就刪**：`noArrivalsCheck` 等四個方法和它的測試檔已刪。
6. **名稱與註解**：8 行以上的註解有 `knowledge-page-state.ts:1`、`:108`（公式）和 `schema-migrations.ts:494`、`:707`、`:2153`（遷移規則）。
7. **沒有硬切**：下一條待更新規則放 `judge`，下一種讀者放 `KnowledgePageList`。
8. **拆分先證明**：第一個提交只搬移，新舊比對差異 0，植入 12 個錯誤全紅。

整潔關卡輸出：
```
改到 33 檔；超標量 427 → 416；判斷總數 2925 → 3053；變差 0 項，要說明 1 項
說明：continuedContext packages/storage/src/knowledge-page-service.ts：新函式有 5 個參數
```
`continuedContext` 的五個參數是續讀要的頁、位置與讀取範圍，只有一個呼叫者，包成物件只是多一層名稱。

**改到的函式（分支／行數）**

| 函式 | 改前 | 改後 |
|---|---|---|
| `toRecords` | 15／178 | 1／36 |
| `contextSessions` | 15／46 | 12／24 |
| `getRelevantKnowledgePages` | 24／95 | 21／94 |
| `getContext`（脈絡） | 11／60 | 1／4 |
| `pagesForProjects` | 3／26 | 1／3 |
| `unreadHistory` | 5／9 | 3／9 |
| `lateSessions` | 2／16 | 1／13 |
| `lateOfRead` | 1／3 | 2／6 |
| `unrelatedArrivals` | 4／18 | 5／18 |
| `finalizeSession` | 14／699 | 14／698 |
| `applyChanges` | 6／30 | 7／34 |
| `applyDeletions` | 7／24 | 9／28 |
| `applyRule` | 5／25 | 6／27 |
| `applyWalk` | 9／32 | 9／34 |
| `cover` | 3／13 | 5／16 |
| `sliceTransaction` | 3／8 | 5／13 |
| `submit`（審查） | 8／34 | 9／35 |
| `completionPages` | 3／23 | 2／24 |
| `storedCompletionPages` | 1／4 | 2／5 |
| `toAgentReviewVerdictsReceipt` | 9／81 | 10／86 |
| `noArrivalsCheck`、`digestsForProject`、`pendingForProject`、`maintenanceHintForProject` | 12／43、9／46、2／32、2／16 | 刪除 |

新函式最大的是 `contextOf` 12／62、`followPages` 11／24、`lateOf` 11／14。

淨增減：全部 95 檔 +4,699 −1,691；產品碼 33 檔 +2,403 −1,022；測試 53 檔 +2,256 −649。

要不要核准「要核准的數字」表，註銷已消失的登記值？
