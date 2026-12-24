# 任務：讓「對不到東西就默默通過」的檢查改成會紅（#659 第五階段第 0 步，雲端）

輪次：無聲失效的檢查 第 1 輪｜產品改動：無

不變式範圍：單點（只有兩個檢查：逐檔覆蓋率門檻的檔名、遮罩呼叫清點測試的檔案範圍）

共用狀態：無（只改測試）
欄位讀者：不碰資料庫欄位，沒有 SELECT *；核對指令 `git grep -nE "SELECT \*" -- tests/scripts`。

本任務是第五階段的準備，不屬 Phase 2–4。

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
分支：claude/exit-silent-checks。

不做前例研究：理由是兩處都已在讀碼與實跑中確認，修法是一條集合關係。

## 根因
檢查的對象用名字列出，但沒有人確認名字真的對到東西：`清單 ⊆ 實際檔案` 沒有被驗證。之後搬檔案時，門檻與清點會默默失去作用而仍然是綠的。

## 要做
1. 新測試 `tests/scripts/coverage-threshold-files.test.ts`：對每一個 `*/vitest.coverage.config.ts`（用 `git ls-files` 或列目錄找出，不寫死數量，且至少找到 10 個），取 `test.coverage.thresholds` 裡的逐檔鍵，斷言每個鍵至少對到一個存在的檔案（含萬用字元時照 glob 展開）。式子：`∀ 鍵 k：|files(k)| ≥ 1`。
2. `tests/storage/adv675-p6-inventory.test.ts`：
   - 掃描 `packages/storage/src` 改成包含子資料夾；鍵用相對於 src 的路徑，現有第一層的鍵因此不變。
   - `.filter((name) => readdirSync(SRC).includes(name))` 這種「不在就略過」改成斷言每個具名檔案都存在。現在就不存在的名字，查提交紀錄後從清單拿掉並在 commit 說明原因；不確定就停下回報。
   - 不改任何期望數字；數字若因為掃到子資料夾而變，停下回報，不要自己補數字。
3. 同類：用 git grep 找其他「清單對不到就略過」的檢查（tests、scripts、packages/*/bench），**只列清單，不改**。

每個改動要證明有效：把一個門檻鍵改成不存在的檔名、把一個具名檔案改名、在子資料夾放一個含呼叫的檔，三種各自變紅，輸出貼進報告，然後還原。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/phase-5-inputs.md、S/redesign/research-p5-boundaries.md（盤點；F2 變動的處置：它需要一支只存在於報告裡的腳本，不能直接重跑，內容是檔案分領域的清單，與本任務無關）；工作記錄查詢 S/wi-q/s-silent.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-feedback`，`git switch -c claude/exit-silent-checks 30d3c955d59b61ec116296dbfa428c51a5af3133`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- **只准動** `tests/scripts/coverage-threshold-files.test.ts`（新增）與 `tests/storage/adv675-p6-inventory.test.ts`。需要動別的檔就停下回報。
- 不放寬、不跳過任何檢查。commit 一或兩個，英文訊息，只寫「檢查的檔名必須對到檔案」這種中性說明；推送的內容不寫模型名稱、不描述任何遮罩規則的細節。
- 要過：新測試、`tests/storage/adv675-p6-inventory.test.ts`、tests/scripts 全部、typecheck、lint、format:check、未使用匯出檢查。
- 只推 claude/exit-silent-checks；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 60 分鐘內。

## 輸出
最後一則回覆，繁體中文，標題「# 無聲失效檢查結果」：起始與結束 SHA；改了什麼；三種變紅的輸出；同類清單；指令與實際輸出；契約不清楚、要主會話裁定的清單；`## 根因`（只描述，不提修法）；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 四問`；`## 未查`。
