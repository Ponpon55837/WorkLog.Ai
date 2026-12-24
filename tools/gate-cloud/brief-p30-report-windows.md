# 任務：報告與重複比對先截斷再計算的視窗全部拿掉

輪次：p30-report-windows 第 1 輪｜產品改動：有

不變式範圍：單點（報告服務與候選重複比對的讀取範圍）

共用狀態：無（只改讀取範圍與計算位置，不新增存下的狀態）
欄位讀者：聚合查詢只取計數與排序鍵，明細續讀只取要顯示的欄位；核對指令 `git grep -nE "SELECT \*" -- packages/storage/src`，不新增。

來源：第三階段的一部分，不依賴前面階段的資料表，提前做；第二階段之後才合併。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/p30-report-windows。

不做前例研究：理由是這張 issue 已有前例研究與設計（見「依據」），本任務只照裁定實作。

## 根因
先截斷再計算：報告只讀最新 200 筆就去算總數、風險、決策與證據，第 201 筆時總數說有 1 筆失敗，風險卻說沒有。重複比對只看最新 1,000 筆 Knowledge，第 1,001 筆逐字相同也找不到，人看的候選清單完全沒有註記。報告服務另有四處沒登記的截斷：待審決策 20、跨期清單 20、決策 8、完成工作 10。

## 式子
```
計數、風險、比例 = 對範圍內全部列的 SQL 聚合                               不受明細長度影響
明細 = 依排序鍵續讀（keyset），取到顯示上限為止，並回報 顯示 n / 共 m        m 由聚合得出
重複比對 = 對全部有效 Knowledge 逐列走訪，只保留最相似的前 3                  O(N) 時間、O(1) 記憶體（大小 3 的 heap）
任何回應中出現的清單 L：要嘛完整，要嘛帶總數或「還有更多」
```

## 要做
1. 報告（產生、預覽、重算、MCP 與網頁走的同一段）：拿掉 200 筆視窗。總數、風險、驗證狀態、決策數、證據數改由 SQL 聚合；明細續讀。
2. 四處未登記的截斷：至少回報總數，讓讀者知道還有幾筆；顯示上限可以保留。
3. 重複比對：拿掉 1,000 筆上限，逐列走訪只留前 3。這段在寫入交易之外、但會占住伺服器主執行緒，所以要量：M、L 級單一候選各花多少。單一候選超過 200 ms 就停在這裡回報數字，不要自己加倒排索引。
4. 登記檔（`packages/storage/src/query/window-registry.ts` 等）同步更新；用掃描測試證明報告服務裡沒有未登記的 `slice`、`LIMIT`。
5. 上下文大小預算不能因此變大：給 Agent 的回應仍受原本的字元預算限制，被截的要說出總數。
6. 對外回應若多欄位，用選填欄位相容加入。

## 不做
- 時間統計的索引、Knowledge 欄位改推導、提醒的指紋（另有任務）。

## 要有的測試（每個都要單獨跑，證明拿掉對應改動會變紅，輸出貼進報告）
- 201、1,001 筆的案例：總數、風險、決策、證據一致；最舊一筆的決策與證據算得到；1,001 筆的重複比對找得到。
- 四處截斷各一個「剛好等於上限」與「多一筆」的案例。
- 記憶體：重複比對走訪時不把全部列放進陣列（用逐列迭代，測試或讀碼證明）。
- 既有報告內容在 ≤ 200 筆時逐位元組相同。
- 既有斷言不為過關而改。契約真的改變才改，逐一列出是哪一個、為什麼。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並在 commit 寫出名稱與成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：#659 本文第三階段；工作記錄查詢 S/wi-q/s-p345-7.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/p30-report-windows 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout` 的規範。
- 先寫出會失敗的測試，在基準上確認是紅的，再改產品。
- 兩個提交：一、報告的聚合、續讀與四處總數；二、重複比對。 每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出。每完成一個提交就推送。
- 不改資料庫結構、不加 migration。不改 `packages/storage/bench/work-baseline.json` 與任何凍結的門檻檔（含工具清單與回應大小的上限）。數字變了，或新查詢需要登記，就停下回報數字。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、受影響套件各自的 `test:coverage`（逐套件跑，一個紅不要停）、tests/scripts、掃描原始碼的帳本測試（version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、等價測試 `TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`、`node packages/storage/bench/scale.bench.mjs --tier=S,M --check`。
- 長測試放背景並每隔一段時間看一次；不要同時跑兩個套件的覆蓋率。
- 測試資料全部合成。只推 claude/p30-report-windows；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 4 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 報告與重複比對先截斷再計算的視窗全部拿掉結果」：起始與結束 SHA；每個提交做了什麼；式子落在哪個檔案哪一行；issue 驗收條件逐條對照（成立／不成立／不適用與理由）；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令，路徑寫資料夾本身）；`## 測試`；`## 四問`；`## 未查`。
