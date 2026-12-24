# 任務：寫入鎖內做了多少事，改用工作量把關（#680 a）

輪次：exit-p1-lockwork 第 1 輪｜產品改動：有

不變式範圍：單點（只有工作量探針與它的門檻）

共用狀態：無（只改量測，不改產品行為）
欄位讀者：探針不讀欄位內容；核對指令 `git grep -nE "SELECT \*" -- packages/storage/src`，不新增。

本任務是第一階段結案稽核後的補件，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-p1-lockwork。

不做前例研究：理由是這張 issue 已有前例研究與設計（見「依據」），本任務只照裁定實作。

## 根因
讀取探針把一次操作的工作加成一個總數，沒有記哪些是握著寫入鎖做的，所以鎖的持有只能用時間（50 ms）量：機器慢會誤報，把交易外的讀取搬進交易反而抓不到。

## 式子
```
鎖內工作 = Σ 工作(語句)，語句執行時存在一段未關閉的寫入交易
段開啟 ⟺ BEGIN IMMEDIATE／EXCLUSIVE 成功之後      段關閉 ⟺ COMMIT／END／ROLLBACK（不含 ROLLBACK TO）之後
基準多三個量：lockTransactions（容差 0）、lockExecutions（容差 0）、lockVmSteps（容差同 vmSteps）
沒有寫入交易的案例不出現這三個量
```

## 要做
1. 照 issue #680 本文「a. finalize 的寫入交易 50 ms」的設計逐條做。行號以現在的程式為準；若程式已變、設計不再成立，停下說明。b、c 兩處先確認現況：已做就附證據，沒做就照本文做。
2. 50 ms 改成只印出、不判定。
3. **帳本例外**：這張卡必須在 `packages/storage/bench/work-baseline.json` 新增三個量，那要使用者批准。做法：分成兩個提交。第一個是探針、門檻程式與測試；第二個只有用正式指令 `--work --update-baseline --reason="…" --issue=#659` 產生的帳本差異。報告列出每個案例新增的三個數，並用程式證明既有的數字一個都沒變。主會話取得批准後才會合入。

## 不做
- 產品的交易範圍。鎖內的純 JavaScript 工作（列為限制，issue 已寫明）。

## 要有的測試（每個都要單獨跑，證明拿掉對應改動會變紅，輸出貼進報告）
- 探針：巢狀 SAVEPOINT、`ROLLBACK TO`、BEGIN 因 `SQLITE_BUSY` 失敗、交易中丟錯、另一條連線在鎖內執行，各一例。
- 錯版：把 `store.ts` 提交後才跑的讀回搬進交易，工作量檢查要紅（結案稽核實測現在 199 個測試全綠，這正是要補的洞）；拆成兩個交易要紅。
- 既有斷言不為過關而改。契約真的改變才改，逐一列出是哪一個、為什麼。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並在 commit 寫出名稱與成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：issue #680 本文與留言；工作記錄查詢 S/wi-q/s-lang0.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-p1-lockwork 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout` 的規範。
- 先寫出會失敗的測試，在基準上確認是紅的，再改產品。
- 分成兩個提交，見第 3 點；第一個提交的 `--work --check` 會因帳本缺新量而紅，這是預期的，報告註明即可，其餘檢查要綠。 每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出。每完成一個提交就推送。
- 不改資料庫結構、不加 migration。除上面第 3 點以外不改任何凍結的門檻檔；既有數字變了就停下回報。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、受影響套件各自的 `test:coverage`（逐套件跑，一個紅不要停）、tests/scripts、掃描原始碼的帳本測試（version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。
- 長測試放背景並每隔一段時間看一次；不要同時跑兩個套件的覆蓋率。
- 測試資料全部合成。只推 claude/exit-p1-lockwork；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 寫入鎖內做了多少事，改用工作量把關（#680 a）結果」：起始與結束 SHA；每個提交做了什麼；式子落在哪個檔案哪一行；issue 驗收條件逐條對照（成立／不成立／不適用與理由）；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令，路徑寫資料夾本身）；`## 測試`；`## 四問`；`## 未查`。
