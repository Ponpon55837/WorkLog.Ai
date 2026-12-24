# 任務：發行的兩個入口共用同一個放行條件（#704）

輪次：exit-p1-release-gate 第 1 輪｜產品改動：有

不變式範圍：單點（只有發行流程的放行判斷）

共用狀態：無（只改發行流程與它的判斷腳本）
欄位讀者：不碰資料庫；核對指令 `git grep -nE "SELECT \*" -- scripts/release-gate.mjs`，應為 0。

本任務是第一階段結案稽核後的補件，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-p1-release-gate。

不做前例研究：理由是這張 issue 已有前例研究與設計（見「依據」），本任務只照裁定實作。

## 根因
放行腳本已能分出五種狀態，但狀態對應的動作由兩個 job 的 shell 各寫一次：建立標籤只看是否綠燈，發行驗證在已知失敗時會改跑一次完整檢查，等於繞過已知的紅燈。

## 式子
```
動作(狀態, 入口) 只有一張表，放在 scripts/release-gate.mjs：
green                    ⇒ 兩個入口都放行（沿用該次驗證）
pending                  ⇒ 兩個入口都拒絕，訊息說等那一次跑完
not-green                ⇒ 兩個入口都拒絕，訊息說先修好或重跑那一次
query-failed             ⇒ 兩個入口都拒絕，訊息說稍後重試
no-run（缺少驗證）       ⇒ 建立標籤拒絕；發行走現有的完整檢查後備路徑
放行 ⟺ 動作 ∈ { 沿用, 完整檢查且全部通過 }
```

## 要做
1. 先讀 issue #704 本文與全部留言、`.github/workflows/release.yml`、`scripts/release-gate.mjs` 與它的測試、`docs/release.md`。
2. 把上表寫成 `release-gate.mjs` 的一個純函式，輸出加上動作；兩個 job 只讀動作，不再自己判斷狀態。輸出格式仍用一條正規式整行核對，不符就讓 job 失敗。
3. 每種拒絕的訊息都寫出恢復方法。更新 `docs/release.md`。
4. 不改 `ci.yml`、不改必要檢查的名稱。

## 不做
- 發行流程的其他步驟、桌面安裝檔、main 的保護規則。

## 要有的測試（每個都要單獨跑，證明拿掉對應改動會變紅，輸出貼進報告）
- 五種狀態 × 兩個入口的表逐格測試；舊的綠、新的紅仍拒絕；發行入口遇到 `not-green` 走後備路徑的錯版要紅。
- 工作流程檔的結構測試：兩個 job 都呼叫同一支腳本，且沒有自行比較狀態字串。
- 用 actionlint（環境裝得到時）或 YAML 解析確認工作流程檔有效；說明哪些只能在真的發行時驗證。
- 既有斷言不為過關而改。契約真的改變才改，逐一列出是哪一個、為什麼。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並在 commit 寫出名稱與成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：issue #704 本文與留言；工作記錄查詢 S/wi-q/s-lang0.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-p1-release-gate 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout` 的規範。
- 先寫出會失敗的測試，在基準上確認是紅的，再改產品。
- 一個提交； 每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出。每完成一個提交就推送。
- 不改資料庫結構、不加 migration。不改 `packages/storage/bench/work-baseline.json` 與任何凍結的門檻檔（含工具清單與回應大小的上限）。數字變了，或新查詢需要登記，就停下回報數字。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、受影響套件各自的 `test:coverage`（逐套件跑，一個紅不要停）、tests/scripts、掃描原始碼的帳本測試（version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。
- 長測試放背景並每隔一段時間看一次；不要同時跑兩個套件的覆蓋率。
- 測試資料全部合成。只推 claude/exit-p1-release-gate；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 2 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 發行的兩個入口共用同一個放行條件（#704）結果」：起始與結束 SHA；每個提交做了什麼；式子落在哪個檔案哪一行；issue 驗收條件逐條對照（成立／不成立／不適用與理由）；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令，路徑寫資料夾本身）；`## 測試`；`## 四問`；`## 未查`。
