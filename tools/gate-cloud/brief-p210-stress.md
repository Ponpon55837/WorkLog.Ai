# 任務：SQLite 壓力測試加上背景推進與不變式（#659，P2-10 c1，雲端）

輪次：p210-stress 第 1 輪｜產品改動：無

不變式範圍：單點（只改壓力測試與它的文件；產品的推進另有紅隊在審）

共用狀態：無（測試自己的暫存資料庫；產品的共用狀態已用模型窮舉並審過）
欄位讀者：報告 json 加兩欄；用 `git grep -nE "sqlite-stress|busyGate|logFramesMax|SELECT \*" -- tests scripts .github docs` 核對讀者。

基準：86806628ec62542ea76917a2e82a4ca51f38db05
分支：claude/p210-stress（從 origin/claude/exit-projector-r3 的上述提交開）。只動 `tests/stress/`、`tests/storage/projector-sweep.test.ts`（只加一個案例）與必要的 `tests/helpers/`、`docs/testing.md`、`docs/desktop/README.md` 的 DT-07 那一列。

盤點處置：W 各列與 N1 的變動是第一階段出口與變更佇列造成的，本任務不改寫入點，不影響。

## 背景
產品有一個變更佇列（`record_changes`，每筆寫入由 trigger 記一列）與投影框架（`packages/storage/src/projector/`）。每個 API 或 MCP 行程的 store 呼叫 `startProjectionSweep(清單)`，由計時器分片把變更套用到投影。命令列寫入的行程不呼叫。產品的清單現在可能是空的，或只有第一份投影。現有壓力測試有 4 個寫入行程、2 個讀取行程、1 個 checkpoint 行程、快照與 SIGKILL，但沒有任何行程在推進投影。

## 根因
多行程同時寫入與推進的錯，只會在真的多行程、被強制終止、checkpoint 混在一起時出現；單元測試蓋不到交錯。加在既有的壓力測試裡，不另建一套。

## 規格
```
rev(e) = e 的佇列列 revision；c = 測試投影的 last_revision
壓力測試的不變式，在同一個讀交易裡（c = 測試投影的 last_revision，rev(e) = e 的佇列列 revision）：
I1 前綴     ¬∃ Session e：rev(e) ≤ c ∧ rows(e) ≠ derive(e)
I2 不超前   ¬∃ 列 r：r.seen > c                         r.seen = derive 當時讀到的 rev(擁有者)
I3 聚合     每個專案的計數 = 該專案的列數
A3 排空     寫入者全部結束後，只剩掃動行程，不讀不寫：待處理列數在 30 秒內變成 0
A4 重建     ∀p ∈ 清單：dump(p 的表與聚合) = 重設再重建後的 dump
清單        = [...PROJECTIONS, 測試投影]                 （現在 PROJECTIONS 是空的）
時間上限    負載 D（預設 45 秒）+ 既有看門狗 150 秒 + 排空 30 秒 < 既有逾時 D + 240 秒；不放寬任何上限
```

**3 CI 壓力測試。**
- 角色：寫入者 0、1 開 store 後呼叫 `store.startProjectionSweep(清單)`；寫入者 2、3 不呼叫；新角色 `sweeper` 開 store、啟動掃動，其餘什麼都不做，列入 kill 計畫（被殺就重開）。讀者、checkpointer、snapshotter 不變。
- 測試投影放 `tests/stress/`：Session → `(id, project_id, title, seen)`，`seen` 由 derive 讀該 Session 的佇列 revision（產品投影的 derive 不讀佇列；這是測試投影專用，為了讓 I2 可判定）；聚合是每專案計數。測試行程建好專案後先把清單追平（此時 0 筆 Session），再啟動角色，所以負載期間沒有 walk，I2 才是精確的。
- 斷言：
  - A1 既有閘門原樣；`sweeper` 的丟出 BUSY 與 fatal 都是 0。
  - A2 每個完成的快照檔、每次 kill 後、最終檔：I1、I2、I3。全部檢查裡 `rev ≤ c` 的 Session 總數 > 0，否則紅（防空測）。
  - A3 停止順序改成：先停寫入者、讀者、checkpointer、snapshotter，再等排空，最後停 `sweeper`。
  - A4 全部行程結束後做。
  - A5 還原比對排除 `DERIVED_TABLES` 與清單各投影的表、聚合；還原後 `projection_state` 0 列。
- 種子：沿用既有的（每次隨機並印出）；不加固定種子清單，行程交錯本來就不由種子決定。
- 三個平台跑同一份。打包 smoke 的 6 秒版本同一份，預期多 3 秒左右（T 加幾片），原本量到 12 秒、警告線 30 秒。
- 報告新增兩欄，見第 4 題。


- 報告新增：`projection.advancedDuringLoad`（停止時的 c − 開始時的 c）、`projection.pendingAtStop`（停止時待處理列數）。沒有前進時不判失敗，只報告。
- `RESTORE_EXCLUDED_TABLES` 在基準已經排除 `DERIVED_TABLES`；本任務加上測試投影自己的表與聚合，並斷言還原後 `projection_state` 是 0 列。

### 邊界清單

**做法**
- 角色用 `WorkIntelligenceStore` 與 `startProjectionSweep`，不直接呼叫 `startSweep`，不在產品加計數器或開關。
- 測試投影的表由測試行程建；還原比對的排除清單由 `DERIVED_TABLES` 與清單算出，不手寫表名。
- 不變式每一條是一句 SQL，在一個讀交易裡跑；失敗訊息印種子與違反的筆數。
- 排空輪詢用唯讀連線；不呼叫任何會寫入的 API。
- 不放寬 `WATCHDOG_MS`、`TEST_TIMEOUT_MS`、BUSY 閘門。

**必測（每項後面是抓它的錯版）**
- A1 ← 片結束沒有把 `busy_timeout` 還原（寫入者 0、1 的前景寫入立刻 BUSY）。
- A2-I1 ← 檢查點設成讀到的最後一列而不是整組套用完的最後一組（實測紅）。
- A2-I2 ← 列在交易外逐筆寫（實測紅）；檢查點在取鎖前讀（實測 3／4 紅）。
- A2-I3 ← 聚合在另一個交易更新。
- A2 防空測 ← 掃動根本沒啟動時，`rev ≤ c` 的總數是 0。
- A3 ← 忙碌後清掉 pending（實測紅）；`sweeper` 重開時初值不是 pending。
- A4 ← 同 I1 的錯版（實測紅）；重建漏掉聚合。
- A5 ← 還原不清衍生資料；排除清單漏掉佇列。
- 步驟 5 的案例 ← 開啟時等鎖；第一次忙碌後不再試。

**不做**
- worker 與它的對照組；抖動；前景讓步；匯入子行程補做；自己提交後喚醒；進度事件。
- 觀察者角色、`first_revision`、每角色的嘗試與連續 BUSY 計數、毫秒閘門、固定種子清單。
- 新的基準框架、開關各跑一次的機制、行程組合矩陣。
- 為「檢查點在取鎖前讀」這類毫秒級時間窗在壓力測試裡加等待點。


## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check` 通過；`WI_SQLITE_STRESS_SECONDS=6 pnpm test:sqlite-stress` 連續 10 次全綠，預設 45 秒跑 2 次全綠，附每次的種子與時間。
- 邊界清單的每個錯版實際改壞產品一次（只在本機，不提交），用 `timeout 120` 包起來，附變紅的斷言；抓不到的如實說。
- 一到兩個提交；訊息說明式子與成本，寫 `#659`，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？


## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md、S/redesign/ruling-p210-stress.md；前例 S/redesign/research-prior-art-gaps.md；工作記錄查詢 S/wi-q/s-p210.out。
第二階段對照：
- 兩個行程搶同一段佇列、片中被殺：已覆蓋（projector-concurrency.test.ts、projector-sweep.test.ts）
- 多個寫入者加背景推進的長時間壓力：缺（本任務）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改產品檔、不改閘門數字與逾時、不改 `work-baseline.json` 等凍結檔。只推 `claude/p210-stress`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突時停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 壓力測試加背景推進 回報」：起訖 SHA；做了什麼；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
