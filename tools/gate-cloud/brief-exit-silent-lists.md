# 測試：名單指到不存在的檔案時要變紅（雲端，只改測試）

輪次：exit-silent-lists 第 1 輪｜產品改動：無

不變式範圍：單點（儲存層測試裡以檔名為鍵的名單與目錄掃描）

共用狀態：無（只改測試檔，不碰產品與資料庫）
欄位讀者：不改欄位；不碰任何 SQL，含 SELECT *；用 git grep 找同類名單。

本任務是第五階段搬檔前的準備，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-silent-lists。

不做前例研究：理由是前一個任務（p50-move-script）已實跑證明這四處會無聲通過，本任務只把名單與實際檔案對上。

## 根因
有些測試把檔名寫成名單，只檢查「名單裡的檔案符合規則」，沒有檢查「名單裡的檔案存在」，也有掃描只看最上層目錄。檔案搬走或改名後，檢查的對象變成空集合，測試照樣通過。

## 式子
```
名單 L、實際檔案 F（遞迴掃描、路徑統一用 /）
有效 ⟺ L ⊆ F ∧ 掃描集合 = F（不是只有最上層）
```

## 要做
1. 覆蓋率逐檔門檻：各套件 vitest 設定裡以檔名為鍵的門檻，每個鍵都要對到至少一個檔案。一條測試涵蓋所有套件的設定。
2. `tests/storage/adv675-p6-inventory.test.ts`：兩處 `readdirSync` 改成遞迴，路徑分隔統一成 `/`。
3. `tests/storage/keyset-callers.test.ts` 的 `EXHAUSTIVE_READERS`：每個名字都要在原始碼裡找得到。
4. `tests/storage/backup-export-store.test.ts` 的 `not.toContain`：先確認被排除的名字真的是存在的檔案，比對前路徑統一成 `/`。
5. 同類：`git grep -nE "readdirSync|recursive: true" -- tests` 與 `git grep -nE "packages/[a-z-]+/(src|dist)" -- tests scripts`，逐一判斷「名單過期會不會無聲通過」與「掃描會不會漏掉子資料夾」，會的一起修，不會的寫理由。`version-rank-scan.test.ts` 在 Windows 的反斜線、`git-source-boundary` 期望陣列未排序，也一起修。
能共用一個小的測試輔助函式就共用，先看 tests/helpers 有沒有現成的；不要做框架。

## 不做
不改產品檔、不改門檻數字、不改任何既有斷言的意思、不搬檔案、不改凍結的效能帳本。

## 驗收
- 每一處都要有證據：在暫存樹把一個檔案改名或搬進子資料夾（不提交），修改前測試是綠的、修改後是紅的，貼輸出。
- `pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、改到的測試檔、`pnpm test:scripts`、storage 套件的 `test:coverage`（放背景）都要過。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。
依據：S/redesign/ruling-p5-inputs.md；工作記錄查詢 S/wi-q/s-p345-6.out、S/wi-q/s-p345-7.out。

## 雲端環境與固定規則
- Node 26.15.1。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-silent-lists 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準；`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。commit 英文訊息，寫 `#659` 與式子；trailer 只用 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 Claude-Session，不寫模型名稱。
- 只推 claude/exit-silent-lists；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。被拒的操作不繞過，回報即可。總計 2 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 無聲名單修正結果」：起始與結束 SHA；逐處改前綠、改後紅的輸出；`## 根因`；`## 公式`；`## 同類`（附 git grep 指令與逐項判斷）；`## 測試`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 四問`；`## 未查`。
