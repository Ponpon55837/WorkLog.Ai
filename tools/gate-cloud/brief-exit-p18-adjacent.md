# 任務：Session 詳情跨頁上一筆與下一筆（#632）

輪次：exit-p18-adjacent 第 1 輪｜產品改動：有

不變式範圍：單點（只有 Session 詳情的上一筆／下一筆）

共用狀態：無（只新增讀取，不新增存下的狀態）
欄位讀者：相鄰查詢只取 id 與排序鍵；核對指令 `git grep -nE "SELECT \*" -- packages/storage/src`，不新增。

本任務是第一階段結案稽核後的補件，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-p18-adjacent。

不做前例研究：理由是這張 issue 已有前例研究與設計（見「依據」），本任務只照裁定實作。

## 根因
上一筆／下一筆取自目前載入那一頁的 ID 陣列，所以到了頁尾就停住，位置也只是頁內位置。清單的順序其實由篩選條件加排序鍵決定，和載入哪一頁無關。

## 式子
```
K(s) = (completed_at, walk_seq)，兩者遞減；walk_seq 唯一，所以是全序
F    = 清單目前的篩選集合（和清單共用同一個條件產生器，不另寫 WHERE）
下一筆 = max{ r ∈ F : K(r) < K(s) }        上一筆 = min{ r ∈ F : K(r) > K(s) }        各一次 LIMIT 1 的索引搜尋，O(log N)
位置  = |{ r ∈ F : K(r) > K(s) }| + 1      總數 = |F|      所在頁 = ⌊(位置 − 1) / 每頁筆數⌋ + 1
四個值在同一個讀取交易
```

## 要做
1. 儲存層 `getAdjacentSessions`：輸入是清單的篩選條件加 `sessionId`。Session 不存在或不在 F 裡回 `not_found`；專案未記錄回 `skipped`。沿用 `query/keyset.ts` 的規格與 `session-repository.ts` 的 `buildFilter`。
2. 有文字搜尋（`q`）時清單是有界掃描：相鄰與位置用同一次掃描的結果；掃描被上限截斷時照現有的完整度欄位回報，畫面不可把下界當成確切總數。
3. REST `GET /api/sessions/:sessionId/adjacent`，篩選參數與 Session 清單相同，沿用同一個 schema。
4. 網頁：從工作歷程開啟詳情時，記住「開啟它的篩選條件」，不再記 ID 陣列；按鈕與 J／K 都用上面的路由。到整組首末才停用。位置顯示整組的位置，例如 `10 / 12`。關閉詳情時回到所看那一筆所在的頁與同一組篩選。
5. 從固定清單開啟的（儀表板最近幾筆、報告來源、摘要來源）本來就沒有可重現的篩選條件，維持依那份清單的位置；`#647` 的行為不可退步。兩種來源在型別上分開，例如 `{ kind: "filter", … } | { kind: "list", ids }`。
6. 途中目前這筆被作廢或移出篩選：停用按鈕並說明，不跳到別組。快速連按 J 時不可跳錯或送出過時的結果。
7. 文件：`docs/rest-api.md`、使用者手冊中英兩份提到「目前這一頁」的句子、`docs/releases/1.8.0-notes.md` 中英兩段。

## 不做
- #579 的部分驗證篩選。清單的排序與分頁方式。

## 要有的測試（每個都要單獨跑，證明拿掉對應改動會變紅，輸出貼進報告）
- 儲存層：12 筆、每頁 10 筆，10→11→10，位置 `10 / 12`；完成時間相同的一組逐筆走完不漏不重（只比完成時間的錯版要紅）；帶專案、日期、作廢篩選；不在篩選內回 `not_found`。用隨機資料逐一比對完整排序。
- 讀取量：回到 Node 的列數 ≤4，與歷史長度無關；查詢計畫用到清單的索引。
- 伺服器路由測試。網頁單元測試：兩種來源、連按、目前這筆失效。
- 瀏覽器 e2e：第 1 頁末筆按 J 到第 11 筆、按 K 回來、關閉後停在正確的頁；用「仍取頁內陣列」的錯版跑要紅。單專案報告開啟的行為不變。
- 既有斷言不為過關而改。契約真的改變才改，逐一列出是哪一個、為什麼。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並在 commit 寫出名稱與成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：issue #632 本文與留言；#659 分階段計畫第一階段；工作記錄查詢 S/wi-q/s-lang0.out；前置研究 S/redesign/phase-0-1-plan.md 的 P1-8。web 規範見下。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-p18-adjacent 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-web-code-style`、`worklog-ui` 的規範。
- 先寫出會失敗的測試，在基準上確認是紅的，再改產品。
- 分成兩個提交：一、儲存層與路由；二、網頁與文件。 每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出。每完成一個提交就推送。
- 不改資料庫結構、不加 migration。不改 `packages/storage/bench/work-baseline.json` 與任何凍結的門檻檔（含工具清單與回應大小的上限）。數字變了，或新查詢需要登記，就停下回報數字。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、受影響套件各自的 `test:coverage`（逐套件跑，一個紅不要停）、tests/scripts、掃描原始碼的帳本測試（version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、本次新增與相關的 Playwright e2e（`--trace off`，chromium）。
- 長測試放背景並每隔一段時間看一次；不要同時跑兩個套件的覆蓋率。
- 測試資料全部合成。只推 claude/exit-p18-adjacent；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# Session 詳情跨頁上一筆與下一筆（#632）結果」：起始與結束 SHA；每個提交做了什麼；式子落在哪個檔案哪一行；issue 驗收條件逐條對照（成立／不成立／不適用與理由）；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令，路徑寫資料夾本身）；`## 測試`；`## 四問`；`## 未查`。
