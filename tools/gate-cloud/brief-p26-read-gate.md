# 任務：投影讀者的共用件：試追、狀態、pending 完整度（#659，P2-6 c0，雲端）

輪次：p26-read-gate 第 1 輪｜產品改動：有

不變式範圍：全部（任何讀者讀投影前後，回報完整 ⟺ 投影在同一快照已套用該範圍的全部變更且沒有略過列）

共用狀態：無（讀者只在既有框架的片上多一種呼叫方式；佇列與檢查點的共用狀態已用模型窮舉並審過，本批不加欄位）
欄位讀者：`Completeness` 的 `pending` 多兩欄，用 `git grep -nE "Completeness|\"pending\"|completeness|SELECT \*" -- packages apps tests` 列出型別、schema、REST、MCP、網頁的讀者，逐一說明要不要改。

基準：8d706656869b0518478f35faa0e769795968a72f
分支：claude/p26-read-gate（從 origin/claude/exit-projector-r5 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口與變更佇列造成的寫入點增減，全部經過同一批 trigger；本任務不改寫入點，不影響。

## 背景
變更佇列 `record_changes`（每筆寫入由 trigger 記一列，帶 revision）與投影框架在 `packages/storage/src/projector/`。每份投影有一列 `projection_state(name, version, last_revision)`；計時器分片（`sweep.ts`）把變更套用到投影，間隔 2 秒。產品目前還沒有讀者。下一批會讓檔案歷史與熱點改讀投影；本批先做它們共用的東西，只在測試的玩具投影上驗證。

## 根因
投影一定比事實晚一點。每個讀者若各自判斷「現在能不能信」，會各漏一種情況（落後、重建中、版本較新、有略過的紀錄），並把不完整的答案報成完整。判斷集中成一句查詢與一支合併函式，才能由公式保證。

## 規格
```
可讀(p)   ⟺ 有狀態列 ∧ 存的版本 = 程式版本 ∧ 沒有 entity_type = '' 的 walk
目前(p)   ⟺ 可讀(p) ∧ 沒有其他 walk ∧ 沒有 revision > last_revision 且型別 ∈ entityTypes(p) 的佇列列
完整(p, Π) ⟺ 目前(p) ∧ ¬∃ projection_skips(name = p ∧ (project_id ∈ Π ∨ project_id IS NULL))

試追(ps)   交易外才做；db.isTransaction 或唯讀連線 ⟹ 不做。對每個 p：可讀 ∧ ¬目前 ⟹ 跑變更片直到
           目前 ∨ 用掉 τ ∨ busy ∨ 片回 0 單位。不可讀 ⟹ 不做。絕不開始重建。
           DatabaseSchemaChangedError 吞掉（和今天的 syncIndexForRead 一樣）；其他錯誤照丟。
           τ = 掃動變更片的 budgetMs（同一個常數，不另寫一個數字）
狀態(ps, Π) 交易內，每個 p 一句：
  ∃ p 不可讀                ⟹ { readable: false, completeness: pending(p, 存的版本 > 程式 ? newer_version : rebuilding) }
  否則 ∃ p 落後             ⟹ { readable: true,  completeness: pending(p, behind) }
  否則 ∃ p 有範圍內的略過列  ⟹ { readable: true,  completeness: pending(p, skipped) }
  否則                      ⟹ { readable: true,  completeness: COMPLETE }
合併       任何一邊是 pending ⟹ 結果是 pending，並保留每一邊的 unresumable 與游標；完整 ⟺ 每一邊都完整
```

交付（每個提交自己能建置、過型別、相關測試全綠）：
1. **完整度型別與合併**（`packages/core/src/query-contract.ts`）：`pending` 改成 `{ state: "pending"; projection: string; reason: "rebuilding" | "behind" | "skipped" | "newer_version"; nextCursor?: string; unresumable?; alsoUnresumable? }`；`ScanCompleteness` 納入 `pending`；`combineCompleteness` 照上式。兩邊都是 pending 時，取較嚴重的：newer_version > rebuilding > behind > skipped；用一個順序陣列，不寫巢狀 if。今天沒有任何產品程式產生 `pending`，所以現有答案一個位元組都不能變。packages/core 要 100% 涵蓋率。
   - 起點上 `combineCompleteness` 的呼叫：agent-review-service.ts:1095、context-recall-service.ts:1445 與 :1647、file-history-service.ts:261、knowledge-candidates.ts:729 與 :937、report-agent-view.ts:363 與 :499、search-repository.ts:429、session-repository.ts:424。逐一核對接到 pending 時的結果，尤其 context 與報告：附帶的一邊是 pending 時，回應不得變成 complete。
   - 同檔其他讀 completeness 的函式（預算裁切、省略完整值）也要核對 pending 的游標與 unresumable 不掉。
2. **框架加「不開始重建」**：`runProjectionSlice` 加一個選項，在取得寫鎖後、同一個交易裡發現狀態列不在、版本不同或有 '' walk 時，不做事就返回。這是為了：讀者查完狀態到開始分片之間，別的行程清掉狀態列，今天的片會自己開始重建。
3. **`packages/storage/src/projector/read-gate.ts`**：`catchUpForRead` 與 `projectionReadState`，參數與回傳照式子；參數收投影定義的清單。唯讀的判斷沿用 store 既有的 readOnly 旗標，由呼叫端傳入或不呼叫；不要靠錯誤訊息字串判斷。和 `isProjectionCurrent`、`status.ts`、`sweep.ts` 既有的判斷共用同一句 SQL 或同一支函式，不要第三份「目前」的定義。還沒有產品呼叫者的匯出用 `@internal test-only` 標註。

不變的東西：不接任何產品讀者、不改 schema、不加 migration、不改回應內容、不加通知或進度計數。

### 必測（每項後面是抓它的錯版）
- 狀態五態各一例，加「略過列屬於別的專案」「專案是 NULL」← 不看 project_id；NULL 沒算。
- 「有其他 walk」是落後、「有 '' walk」是不可讀 ← 兩者對調。
- 狀態與資料在同一快照：另一個連線在兩句之間提交，答案仍自洽 ← 狀態在交易外查。
- 試追：別的連線握寫鎖時 100 毫秒內返回，並回 behind ← 沿用連線的 busy_timeout。
- 試追：落後很多時在 τ 加一個擁有者的時間內返回 ← 沒有上限。
- 試追：查完狀態後別的連線清掉狀態列 ⟹ 沒有開始重建 ← 拿掉第 2 項的選項。
- 試追後 `PRAGMA busy_timeout` 還原 ← 沒還原。
- 已在交易內、唯讀連線 ⟹ 不做也不丟錯。
- 合併：pending 在主體、在附帶、兩邊都有、加 partial 的 unresumable 與游標，全部組合窮舉（狀態種類的乘積），檢查「完整 ⟺ 每邊都完整」與「每邊的窗口都留著」← 今天的寫法（主體 pending 直接回傳；附帶 pending 被濾掉）。
- 隨機歷史：玩具投影、至少 5,000 步（寫入、作廢、刪除、部分追平、重設、版本升降、略過），每步比：回報完整 ⟹ 投影列 = 重算；十秒內。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 通過。
- packages/core 的 test:coverage 100%；tests/storage 的 projector 四個檔、新測試、query-contract 相關、project-data-coverage、cross-join-naming；apps/mcp 與 apps/server 的測試各跑一次；`WI_SQLITE_STRESS_SECONDS=6 pnpm test:sqlite-stress` 一次。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 三個以內的提交；訊息說明式子與成本，寫 `#659`，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。設計原型可讀：`git show origin/claude/p26-readers:docs/experiments/p26-readers/README.md` 與同資料夾（只搬用到的，改成專案風格）。
設計紅隊：S/redesign/rt-p26-design-disposition.md。
依據：S/redesign/ruling-p26-readers.md、S/redesign/advice-p26-readers.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p26q.out。
第二階段對照：
- 增量 = 重建、片中被殺、版本並存：已覆蓋（projector.test.ts、projector-concurrency.test.ts、projector-sweep.test.ts）
- 讀者在落後、重建、版本較新、略過時的答案：缺（本批）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改 `work-baseline.json` 等凍結檔、不改既有 migration。只推 `claude/p26-read-gate`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 投影讀者共用件 回報」：起訖 SHA；做了什麼；公開介面全文；每個 combineCompleteness 呼叫處的結論；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
