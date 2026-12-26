# 相關待辦 第一輪回報

結論：每一筆待辦都參與評分了，`total` 是實際數字；答案與獨立真值比對差異 0，錯版全紅。**有一項時間目標沒達到**：3,000 個工作各 200 檔的中位數是 119 到 141 毫秒，目標 100（舊版在同一台機器上是 156 到 182，而且只排到 218 筆）。10,000 筆待辦達標，中位 71 到 83、最長 128 毫秒（目標 150）。產品最後提交：`771acd8212c2edaa4b29bc7d8bfc0b31c0f63b2d`。

- 沒有新的表、索引、遷移或 `pending` 狀態；登記值與門檻沒動。
- 因登記值沒動而多出的紅燈，見「要核准的數字」。

## 和任務書不同的地方

| 任務書 | 實作 | 理由 |
|---|---|---|
| 路徑的每個前段、尾段各查一次集合 | 兩棵字首樹，從路徑兩端各走到分岔為止 | 四種比對都錨定在路徑的一端，所以走到沒有任何查詢還相符時就能停。答案逐筆相同，也不必切字串再算雜湊（切字串的版本，同情境約 235 到 280 毫秒，當時機器較忙）。成本是字元數，和查詢條數幾乎無關：只剩分岔處找子節點，以及查詢長度那一格的斜線檢查，兩者都不超過 20 次 |
| 沒提到 | 視窗登記改成 `outstanding.changedFiles` | 任務書要求拿掉 `outstanding.relatedPending`，又要求檔案清單過長時照樣標「不完整」，所以標示需要一個說得出原因的名稱。`examined` 是沒比對路徑的工作數，`limit` 是位元組上限 |
| 提交署名用任務書指定的兩行 | 照系統預設 | 署名規則只有使用者本人的指示能取代，這份任務是轉送來的。需要的話合併時可以改。系統預設的那一行含產品的模型名稱，和任務書「提交不寫模型名稱」不符 |

## 量測

Node 26.15.1，4 核雲端容器，量測時沒有其他工作。每個情境連問 25 次，去掉前 3 次。待辦每筆 120 字、每個工作 3 筆、摘要 300 字、8 個檔案，另有註明的除外；問 24 個詞、20 條路徑、編號和下一步。

| 情境 | 舊：中位／最長（毫秒） | 舊 `total` | 新：中位／最長（毫秒） | 新 `total` | 目標 |
|---|---|---|---|---|---|
| 500 筆 | 14.6／18.1 | 500 | 5.2／8.0 | 500 | |
| 2,000 筆 | 49.6／67.4 | 2,000 | 17.1／19.2 | 2,000 | |
| 10,000 筆 | 44.2／67.4 | 2,000（截斷） | 83.0／127.9；71.2／79.6 | 10,000 | 150，達到 |
| 20,000 筆 | 50.8／68.5 | 2,000（截斷） | 172.1／214.5 | 20,000 | |
| 3,000 工作 × 200 檔，路徑少有相符 | 155.7／199.5 | 218（預算用完） | 140.1／161.9；140.6／228.9 | 3,000 | 100，**沒達到** |
| 3,000 工作 × 200 檔，常相符 | 181.7／242.3 | 217（預算用完） | 119.1／128.6 | 3,000 | 100，**沒達到** |
| 10,000 筆，每筆 4,000 字 | 130.1／162.8 | 633（預算用完） | 533.1／639.9 | 10,000 | |
| 20,000 筆，每筆 4,000 字（倒數第二版程式） | 未量 | | 1,365／1,792 | 20,000 | |

3,000 × 200 檔時間花在哪裡（分段實測，每次會浮動）：

- 讀出 24 MB 的來源工作與待辦：約 30 毫秒。
- `JSON.parse` 60 萬條路徑：約 30 毫秒。
- 其餘文字與編號：約 25 毫秒。
- 比對路徑：約 35 到 55 毫秒（用總時間減去前三項估的）。

光是前兩項加上其餘文字與編號就約 85 毫秒，所以在這台機器上再改比對方法也很難進 100。要明顯更快，得少讀或少解析檔案清單，也就是存衍生資料。任務書說不要自己改做索引，所以停在這裡。

4,000 字那兩列沒有訂目標，但比舊版慢 4 倍：舊版預算用完就停，只排 633 筆。

### 步數與列數（待核准）

在三個級別各量三組（待辦數、工作數），解出係數。級別指每組的待辦數量級：1,000、10,000、40,000。

| 級別 | 每筆待辦：步 | 每筆待辦：列 | 每個有待辦的工作：步 | 每個有待辦的工作：列 | 固定：步 |
|---|---|---|---|---|---|
| S | 15 | 1 | 27 | 1 | 359 |
| M | 15 | 1 | 27 | 1 | 359 |
| L | 15 | 1 | 27 | 1 | 359 |

### 要核准的數字

`read-paths.bench.mjs 5000 --work --check`，115 個案例中有 9 個不同，都只差在讀取量；每個案例的答案雜湊新舊相同。基準本身已是紅的（exit 1）。

| 案例 | 基準實測 → 這次實測 |
|---|---|
| getContext (related pending items) | executions 160→161；rows 27,944→27,949；bytes 1,989,541→1,927,247；vmSteps 1,117,318→1,113,728 |
| getContext (paths, appliesTo-matched Knowledge) | executions 130→131；bytes 2,206,716→2,143,157；vmSteps 1,120,589→1,116,824 |
| getContext (task only, no inference) | executions 133→135；rows 24,829→25,216；bytes 1,971,668→1,923,881；vmSteps 1,101,399→1,100,876 |
| getContext (task only, inferred-path Knowledge) | executions 145→147；rows 24,892→25,279；bytes 1,982,472→1,934,685；vmSteps 1,103,786→1,103,263 |
| finalizeSession (related pending reminder) | executions 27→29；rows 2,902→3,285；bytes 310,384→261,587；vmSteps 92,685→92,022 |
| finalizeSession (changed files, Knowledge review) | executions 117→118；rows 5,891→5,896；bytes 613,768→551,468；vmSteps 180,998→177,408 |
| finalizeSession (knowledge page reminder) | executions 27→29；rows 2,906→3,293；bytes 309,935→262,154；vmSteps 92,805→92,282 |
| MCP guarded finalize (schema check) | executions 27→29；rows 2,908→3,295；bytes 310,055→262,274；vmSteps 92,865→92,342 |
| recall evaluator (snapshot + MCP recall/context) | executions 318→320；rows 32,853→33,240；bytes 2,374,470→2,326,692；vmSteps 3,757,181→3,756,658 |

列數變多，是因為來源工作與待辦分兩句讀；位元組和步數變少，是因為摘要不再每筆待辦各帶一份。

`scale.bench.mjs --tier=S,M --check`：基準 exit 1，46 項未過；這次 exit 1，52 項未過。扣掉基準後新增的：

| 案例（M 級） | 登記 | 這次 | 說明 |
|---|---|---|---|
| related pending items：vmSteps | 80,276 | 12,885 | 變少，低於登記的下限 |
| related pending items：rows | 1,604 | 1,607 | 讀完才在程式裡排除自己與作廢來源 |
| related pending items' Session files：vmSteps | 19,260 | 54,647 | 這一句現在也負責找出來源工作並讀標題、摘要；兩句合計 99,536→67,532 |
| related pending items' Session files：rows | 1,604 | 1,606 | 同上 |
| getContext (task)：rows | 24,263 | 25,776 | 只有詞也要讀來源工作（基準實測 24,170） |

基準就有的紅燈裡，數字跟著變的還有：getContext (task) executions 138→140、vmSteps 455,565→452,604；finalizeSession (call) 的成長關卡 6,802→10,162 變 6,999→10,359，列數關卡 282→287（M 級）。

這兩個量測跑在倒數第二個提交上；最後一個提交只改 JS 端的字首樹，SQL 與讀取量不受影響。`bench/lib/finalize-call.mjs` 裡這兩句 SQL 的文字已同步，案例名稱沒改。

## 先紅再綠

新測試拿到基準程式上跑：`Tests  7 failed | 9 passed (16)`。

- 紅的 7 項：2,002 筆的存檔提示、開工脈絡（有專案、沒專案）、2,100 筆分在 3 個專案時的 total（`expected 2000 to be 2100`）、過長清單的標示、兩項讀取方式。
- **「5 筆都只寫 `#12`、下一步是 `Close #12` 時 total 為 3」在基準上就是綠的**，這不是既有錯誤，測試留作防護（錯版「重號全部計入」會讓它變紅）。
- 亂數歷史（60 段）在基準上也綠：在這些小規模歷史上，新舊答案都等於真值。

## 亂數歷史與錯版

2,100 段亂數歷史，共 25,200 次提問，差異 0（分 4 份跑，種子 1 到 2,100）：

```
{"histories": 525, "asked": 6300, "seen": {"full": 2777, "done": 1418, "step": 1754, "empty": 1170}}
{"histories": 525, "asked": 6300, "seen": {"full": 2873, "done": 1453, "step": 1686, "empty": 1176}}
{"histories": 525, "asked": 6300, "seen": {"full": 2805, "done": 1384, "step": 1699, "empty": 1195}}
{"histories": 525, "asked": 6300, "seen": {"full": 3004, "done": 1522, "step": 1750, "empty": 1130}}
```

每段歷史 12 步，比對前 5 名、順序、兩個標記與 total。

第一輪錯版裡「同詞重複計數」沒被抓到，因為亂數題目從不重複同一個詞。我讓題目把詞和路徑各說兩次，之後 19 種全紅：

| 錯版 | 結果 | 測試數 | 抓到的檔案 |
|---|---|---|---|
| 先截斷再評分 | 紅 | 6 failed／35 passed (41) | related-pending.test.ts |
| 排除項仍計數 | 紅 | 3 failed／38 passed (41) | related-pending-truth.test.ts, related-pending.test.ts |
| 同詞重複計數 | 紅 | 1 failed／40 passed (41) | related-pending-truth.test.ts |
| 編號不進聯集 | 紅 | 6 failed／35 passed (41) | related-pending-truth.test.ts, related-pending.test.ts |
| 重號全部計入 | 紅 | 2 failed／39 passed (41) | related-pending-truth.test.ts, related-pending.test.ts |
| 目錄少斜線 | 紅 | 1 failed／40 passed (41) | related-pending-counters.test.ts |
| 只比整條路徑 | 紅 | 8 failed／33 passed (41) | related-pending-counters.test.ts, related-pending-truth.test.ts |
| 摘要不限 2,000 字 | 紅 | 1 failed／40 passed (41) | related-pending-truth.test.ts |
| 忘了排除作廢來源 | 紅 | 3 failed／38 passed (41) | related-pending-truth.test.ts, related-pending.test.ts |
| 每工作的結果記錯工作 | 紅 | 4 failed／37 passed (41) | related-pending-truth.test.ts, related-pending.test.ts |
| 一次掃描漏掉子字串詞 | 紅 | 5 failed／36 passed (41) | related-pending-counters.test.ts, related-pending-truth.test.ts |
| 路徑新比法少一種（路徑是查詢的尾段） | 紅 | 3 failed／38 passed (41) | related-pending-counters.test.ts, related-pending-truth.test.ts |
| 同分順序顛倒 | 紅 | 1 failed／40 passed (41) | related-pending-truth.test.ts |
| 可能完成不優先 | 紅 | 1 failed／40 passed (41) | related-pending-truth.test.ts |
| 自己的工作沒排除 | 紅 | 3 failed／38 passed (41) | related-pending-truth.test.ts, related-pending.test.ts |
| 只留前 4 名 | 紅 | 1 failed／40 passed (41) | related-pending-truth.test.ts |
| 重號三筆改照分數挑 | 紅 | 1 failed／40 passed (41) | related-pending-truth.test.ts |
| 過長清單不標示 | 紅 | 1 failed／40 passed (41) | related-pending.test.ts |
| 過長清單每筆待辦各計一次 | 紅 | 1 failed／40 passed (41) | related-pending.test.ts |

## 回應的前後對照

從 MCP 出口取得；時間換成 `T`，編號換成代號，開工脈絡省略不變的 `hint`。

一般（4 筆，新舊相同），開工脈絡 `relevant.outstandingItems`，改前：

```json
{"items": [{"id": "id-1", "sourceSessionId": "id-2", "text": "Check the lease renewal clock"}, {"id": "id-3", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-1", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-2", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}], "total": 4, "omitted": 0}
```

一般（4 筆，新舊相同），開工脈絡 `relevant.outstandingItems`，改後：

```json
{"items": [{"id": "id-1", "sourceSessionId": "id-2", "text": "Check the lease renewal clock"}, {"id": "id-3", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-1", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-2", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}], "total": 4, "omitted": 0}
```

一般（4 筆，新舊相同），存檔回條，改前：

```json
{"outcome": "finalized", "duplicate": false, "session": {"id": "id-5", "executionStatus": "completed", "completedAt": "T", "updatedAt": "T", "startedAt": "T", "startedAtSource": "server_observed", "verificationStatus": "passed", "changedFilesCount": 1, "checkout": "unknown"}, "position": "none", "next": ["change_status_missing"], "counts": {"changeStatusMissing": 1}, "server": {"restartRequired": false, "monitoringAvailable": false}, "related": {"items": [{"id": "id-1", "sourceSessionId": "id-2"}, {"id": "id-3", "sourceSessionId": "id-4"}, {"id": "n-1", "sourceSessionId": "id-4"}, {"id": "n-2", "sourceSessionId": "id-4"}]}}
```

一般（4 筆，新舊相同），存檔回條，改後：

```json
{"outcome": "finalized", "duplicate": false, "session": {"id": "id-5", "executionStatus": "completed", "completedAt": "T", "updatedAt": "T", "startedAt": "T", "startedAtSource": "server_observed", "verificationStatus": "passed", "changedFilesCount": 1, "checkout": "unknown"}, "position": "none", "next": ["change_status_missing"], "counts": {"changeStatusMissing": 1}, "server": {"restartRequired": false, "monitoringAvailable": false}, "related": {"items": [{"id": "id-1", "sourceSessionId": "id-2"}, {"id": "id-3", "sourceSessionId": "id-4"}, {"id": "n-1", "sourceSessionId": "id-4"}, {"id": "n-2", "sourceSessionId": "id-4"}]}}
```

2,002 筆，開工脈絡 `relevant.outstandingItems`，改前：

```json
{"items": [{"id": "n-1", "sourceSessionId": "id-1", "text": "Tidy the lease drawer"}, {"id": "n-2", "sourceSessionId": "id-1", "text": "Tidy the lease drawer"}, {"id": "n-3", "sourceSessionId": "id-1", "text": "Tidy the lease drawer"}, {"id": "n-4", "sourceSessionId": "id-1", "text": "Tidy the lease drawer"}, {"id": "n-5", "sourceSessionId": "id-1", "text": "Tidy the lease drawer"}], "total": 2000, "omitted": 1995, "completeness": {"state": "partial", "reason": "scan_window", "unresumable": {"window": "outstanding.relatedPending", "examined": 2000, "limit": 2000}}}
```

2,002 筆，開工脈絡 `relevant.outstandingItems`，改後：

```json
{"items": [{"id": "id-1", "sourceSessionId": "id-2", "text": "Check the lease renewal clock"}, {"id": "id-3", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-1", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-2", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-3", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}], "total": 2002, "omitted": 1997}
```

2,002 筆，存檔回條，改前：

```json
{"outcome": "finalized", "duplicate": false, "session": {"id": "id-2", "executionStatus": "completed", "completedAt": "T", "updatedAt": "T", "startedAt": "T", "startedAtSource": "server_observed", "verificationStatus": "passed", "changedFilesCount": 1, "checkout": "unknown"}, "position": "none", "next": ["change_status_missing"], "counts": {"changeStatusMissing": 1}, "server": {"restartRequired": false, "monitoringAvailable": false}, "related": {"items": [{"id": "n-1", "sourceSessionId": "id-1"}, {"id": "n-2", "sourceSessionId": "id-1"}, {"id": "n-3", "sourceSessionId": "id-1"}, {"id": "n-4", "sourceSessionId": "id-1"}, {"id": "n-5", "sourceSessionId": "id-1"}], "omitted": 1995, "partial": true}}
```

2,002 筆，存檔回條，改後：

```json
{"outcome": "finalized", "duplicate": false, "session": {"id": "id-5", "executionStatus": "completed", "completedAt": "T", "updatedAt": "T", "startedAt": "T", "startedAtSource": "server_observed", "verificationStatus": "passed", "changedFilesCount": 1, "checkout": "unknown"}, "position": "none", "next": ["change_status_missing"], "counts": {"changeStatusMissing": 1}, "server": {"restartRequired": false, "monitoringAvailable": false}, "related": {"items": [{"id": "id-1", "sourceSessionId": "id-2"}, {"id": "id-3", "sourceSessionId": "id-4"}, {"id": "n-1", "sourceSessionId": "id-4"}, {"id": "n-2", "sourceSessionId": "id-4"}, {"id": "n-3", "sourceSessionId": "id-4"}], "omitted": 1997}}
```

來源的檔案清單過長（4 筆），開工脈絡 `relevant.outstandingItems`，改前：

```json
{"items": [{"id": "id-1", "sourceSessionId": "id-2", "text": "Check the lease renewal clock"}, {"id": "id-3", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-1", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-2", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}], "total": 4, "omitted": 0, "completeness": {"state": "partial", "reason": "work_budget", "unresumable": {"window": "outstanding.relatedPending", "examined": 4, "limit": 2000}}}
```

來源的檔案清單過長（4 筆），開工脈絡 `relevant.outstandingItems`，改後：

```json
{"items": [{"id": "id-1", "sourceSessionId": "id-2", "text": "Check the lease renewal clock"}, {"id": "id-3", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-1", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}, {"id": "n-2", "sourceSessionId": "id-4", "text": "Tidy the lease drawer"}], "total": 4, "omitted": 0, "completeness": {"state": "partial", "reason": "work_budget", "unresumable": {"window": "outstanding.changedFiles", "examined": 1, "limit": 1200602}}}
```

來源的檔案清單過長（4 筆），存檔回條，改前：

```json
{"outcome": "finalized", "duplicate": false, "session": {"id": "id-5", "executionStatus": "completed", "completedAt": "T", "updatedAt": "T", "startedAt": "T", "startedAtSource": "server_observed", "verificationStatus": "passed", "changedFilesCount": 1, "checkout": "unknown"}, "position": "none", "next": ["change_status_missing"], "counts": {"changeStatusMissing": 1}, "server": {"restartRequired": false, "monitoringAvailable": false}, "related": {"items": [{"id": "id-1", "sourceSessionId": "id-2"}, {"id": "id-3", "sourceSessionId": "id-4"}, {"id": "n-1", "sourceSessionId": "id-4"}, {"id": "n-2", "sourceSessionId": "id-4"}], "partial": true}}
```

來源的檔案清單過長（4 筆），存檔回條，改後：

```json
{"outcome": "finalized", "duplicate": false, "session": {"id": "id-5", "executionStatus": "completed", "completedAt": "T", "updatedAt": "T", "startedAt": "T", "startedAtSource": "server_observed", "verificationStatus": "passed", "changedFilesCount": 1, "checkout": "unknown"}, "position": "none", "next": ["change_status_missing"], "counts": {"changeStatusMissing": 1}, "server": {"restartRequired": false, "monitoringAvailable": false}, "related": {"items": [{"id": "id-1", "sourceSessionId": "id-2"}, {"id": "id-3", "sourceSessionId": "id-4"}, {"id": "n-1", "sourceSessionId": "id-4"}, {"id": "n-2", "sourceSessionId": "id-4"}], "partial": true}}
```

`work-intelligence` 的完整性說明資源裡，對應的那一句也換了，原文：

> outstanding.changedFiles: Every pending item was ranked, but some source Sessions store too long a list of changed files to compare: their items were ranked without paths, and total may miss them. List every pending item with work_list_outstanding_items.

## 檢查結果

| 檢查 | 結果（最後提交） |
|---|---|
| build、typecheck、lint、format:check | 全部通過 |
| 未使用匯出 | `No new unused exports` |
| storage 全套（分 8 片） | 6,757 passed、3 skipped、1 expected fail，沒有失敗 |
| mcp | 1,078 passed、2 skipped |
| server | 1,329 passed、15 skipped |
| `read-paths --work --check` | exit 1，見「要核准的數字」；基準也是 exit 1 |
| `scale --tier=S,M --check` | exit 1，見「要核准的數字」；基準也是 exit 1 |

mcp 與 server 在基準上的數字相同。基準的 storage 全套沒有跑完（碰到執行時間上限），所以沒有對照。登記值沒動，但沒有任何測試因此變紅，紅的只有那兩個量測。

## 改過的既有測試

| 測試 | 改了什麼 | 為什麼 |
|---|---|---|
| `related-pending-window.test.ts` | 刪除 | 斷言的就是 2,000 筆視窗：剛好 W 筆完整、W+1 筆不完整、依走訪索引截斷。範圍、作廢、排除、編號寫法等仍有效的斷言搬到 `related-pending.test.ts`；亂數比對由獨立真值取代 |
| `outstanding-item-candidate-limit.test.ts` | 刪除 | 只測「超過 2,000 筆時截斷並標示」，這個行為已移除 |
| `stored-text-bounds.test.ts` | 刪掉一項 | 測的是已移除的計費預算 |
| `completeness-agreement.test.ts` | 案例換成 `outstanding.changedFiles` | 原視窗已不存在；同樣驗「剛好上限為完整、多 1 為不完整」 |
| `completeness-contract.test.ts` | 名單拿掉 `outstanding.relatedPending` | 該視窗已不存在 |
| `fixtures/not-read-window-constants.json` | 移除預算常數，`RELATED_PENDING_LIMIT` 換檔案 | 常數搬家 |

沒有為了通過而放寬任何期望值。

## 程式碼品質

整理檢查輸出：`改到 9 檔；超標量 57 → 44；判斷總數 391 → 404；變差 0 項，要說明 0 項`

1. 一個函式一件事：新函式最多 12 個分支。原本的 `relatedPending` 從 28 降到 4。
2. 一種寫法：詞和路徑共用同一棵字首樹；讀專案沿用 `perTrackedProject`，讀來源沿用 `throughIndex`。
3. 位置：新功能放自己的檔案，`outstanding-item-service.ts` 從 1,343 行降到 1,193 行。
4. 正規做法：沒有 `any`，SQL 都綁定參數，唯一內嵌的是常數上限。`as unknown as` 有 1 處，是從原處搬來的 `pathContexts`；直接轉型過不了型別檢查，這個寫法在 storage 有 70 處，屬既有慣例。
5. 刪除沒用的：視窗、預算、舊評分函式與其型別、測試都刪了。
6. 註解只寫原因與數學式；沒有連續 8 行以上的註解。
7. 沒有無意義的拆分：檔案依「讀題目與評分、數詞、數路徑、字首樹」分。
8. 拆分與改行為分開提交：第一個提交只搬移題目解析，當時既有測試 117 項全綠、測試沒有改。

| 函式 | 改前 分支／行 | 改後 分支／行 |
|---|---|---|
| `relatedPending` | 28／99 | 4／24 |
| `rankRelatedPendingWithin`、`rankRelatedPending`、`newestPending`、`compareForDisplay`、`pathMatches`、`countTerms`、`foldAsciiCase` | 12／60、1／6、6／34、4／11、4／5、3／5、1／3 | 刪除 |
| `storedPaths` | 3／12 | 3／8 |
| `relatedPendingAnswer`（新） | — | 9／29 |
| `relatedPendingQuestion`（新，從 `relatedPending` 搬出） | — | 12／18 |
| `readSources`、`readItems`（新） | — | 9／41、2／9 |
| `itemScorer`、`keepFirst`、`inDisplayOrder`、`bestFirst`（新） | — | 1／22、5／7、4／5、3／2 |
| `createTermCounter`、`automatonOf`、`columnsOf`（新） | — | 1／13、3／18、3／6 |
| `createPathQueryCounter`，內含 `canHaveHead`、`aboveIt`、`atItsEnd`（新） | — | 1／52，內含 4／7、5／12、4／12 |
| `createTrie`、`childOf`、`foldUnit`、`bitCount`、`unitsOf`（新） | — | 2／28、3／5、3／3、2／5、1／3 |

淨增減：產品程式 +491／−307，測試 +718／−486，文件 +9／−18，合計 +1,223／−816。

## 四問

1. **是不是從根因處理？** 是。根因是先截斷再評分；現在先對全部評分，才取前 5。錯版「先截斷再評分」會讓 6 項測試變紅。
2. **同類的地方有沒有一起找過？** 有，見「同類」。
3. **能不能寫成公式？** 可以：答案是 N₃、D、R 依序取前 5，`total = |R ∪ D ∪ N₃|`。邊界：
   - 空：題目沒有任何可比的內容，回空清單、0。
   - 單一與全部：亂數歷史涵蓋。
   - 極大：20,000 筆實測，每筆步數和 2,000 筆時相同。
   - 只留 5＋3 筆就夠：前 5 名最多有 |N₃| 筆已在 N₃ 裡，剩下的正好填滿後面的位置。
4. **有沒有為了過關動測試？** 沒有，逐條見「改過的既有測試」。

## 同類

`git grep -nE "relatedPending|rankRelatedPending|RELATED_PENDING|relatedOutstandingItems" -- packages apps tests docs`，41 個檔案：

| 命中 | 處置 |
|---|---|
| `context-recall-service.ts`、`store.ts`（兩個呼叫端） | 介面沒變，不必改；兩端各有 2,002 筆的測試 |
| `finalize-receipt.ts`、`core/src/index.ts`、`query-contract.ts` | 讀欄位；形狀沒變，不必改 |
| `outstanding-item-service.ts`、`related-pending.ts` | 本次改動 |
| `read-paths.bench.mjs`、`scale.bench.mjs` | 案例名稱，不必改 |
| `scale-known-violations.json` | 登記值，依規定不動 |
| `architecture.md`、`mcp-tools.md`、`rest-api.md`、`testing.md`、`1.8.0-notes.md` | 已改 |
| `experiments/outstanding-items-probe.mjs` | 它載入已刪除的評分函式。拿掉失效的分支；在新版上「相關待辦重播」一項會是 `null`。它的 `--self-check` 在基準上就失敗（`UNIQUE constraint failed`），和本次無關 |
| `releases/1.6.*`、`decisions/`、其他 `experiments/`、`outstanding-items-probe.md`、`work-record-and-report-format.md` | 歷史記錄或欄位名稱，不改 |
| `tests/mcp/finalize-*`、`outstanding-item*`、`finalize-reminders-replay` | 不受影響，未改 |

`git grep -nE "RELATED_PENDING_CANDIDATE_LIMIT|RELATED_PENDING_UNIT_LIMIT|outstanding\.relatedPending"`：沒有命中。

視窗登記表（`query/window-registry.ts`）裡，同樣可能「先截斷再挑選」、而且排定要移除的還有：`attention.sources`、`attention.pages`、`report.sessions`、`page.lateSessions`、`page.contextSessions`、`candidates.overlap`、`candidates.existingTitleLists`、`relatedWork.postings`、`knowledge.breadth`、`search.weightedReferences`、`search.weightedPaths`、`graph.pathSearch.scan`、`graph.pathDerived`。任務書限定單點，這些沒有動，也沒有逐一驗證是否真的漏答案。

同一種路徑比對在 `search-text.ts:323` 另有一份，但規則不同（查詢可以出現在路徑中間），不能合併。

## 規則層級

| 規則 | 層級 | 沒有更上一層的理由 |
|---|---|---|
| 答案與 `total` | 數學式 | |
| 5＋3 筆就夠 | 數學式（不變式） | |
| 數詞 | 已知演算法：Aho–Corasick，每字一步 | 要讀過文字才知道有沒有，沒有封閉式 |
| 數路徑 | 已知演算法：字首樹，兩端各走一次 | 同上 |
| 前 5 名 | 已知演算法：一次走訪、有界插入，每筆最多 5 次比較 | 同上 |
| 過長清單不比對 | 一般規則（既有的讀入上限） | 是記憶體上的取捨，不是可推導的量 |

## 主張分級

- **實測**：時間、步數、列數、錯版、亂數歷史、前後 JSON、2,000 筆以內新舊相同（亂數）。
- **推導**：5＋3 筆就夠；路徑四種比對都錨定在一端。兩者另有亂數測試支持。
- **推測**：3,000 × 200 檔在這台機器上難以進 100 毫秒，根據是分段時間，沒有證明是下限。

## 反例嘗試

- **極端路徑（找到真問題，已修）**：字首樹原本用「狀態 × 相異字元」的整張表。最長的合法輸入是 20 條各 1,000 個相異字元，估算每棵樹約 1.6 GB。改成子節點串列後記憶體只和字元總數成正比，並加了測試。詞的自動機仍是整張表，但題目最多取 2,000 字，估算最壞約 16 MB。
- 詞裡有大寫字母、NUL、代理對、一個詞是另一個詞的子字串：都有測試。改寫期間，大寫那一項抓到我引入的一個錯，已修。
- 路徑有反斜線、連續斜線、空字串、`É` 與 `é`：與逐條比對的 20,000 輪亂數相同。
- 來源作廢、專案暫停、排除自己、排除指定項目：都不計入 total。
- 檔案清單是壞掉的 JSON 或含 `null`：亂數歷史涵蓋。

## 與前例的差異

- 與 `claude/related-pending-proto`：沿用它的獨立真值與亂數歷史，拿掉索引那一半，加上重複詞；產品程式沒有採用。
- 與舊做法：舊的逐詞、逐路徑比較，成本乘上 24 詞與 20 路徑；新的每個字只走一次。

## 前例搜尋紀錄

只用任務書附的結論（PostgreSQL、SQLite FTS5、Zoekt），沒有另外上網查。Aho–Corasick 照標準定義實作，另以逐詞 `includes` 核對。

## 未查

- Agent 理解測試：依任務書由主會話做。
- 真實資料、Windows、磁碟較慢的機器上的時間。
- `scale.bench` 的 L 級：任務書只要求 S、M；L 級的係數是另外量的。
- 上面列出的其他視窗是否也漏答案。
