# 工具：搬移儲存層檔案並改寫匯入，自己證明沒有改到意思（雲端，先演練、第四階段後才用）

輪次：p50-move-script 第 1 輪｜產品改動：無

不變式範圍：單點（一支搬移腳本與它的測試；演練結果不推送）

共用狀態：無（只改工作樹裡的檔案）
欄位讀者：不改欄位；不碰任何 SQL，含 SELECT *。

本任務是第五階段的準備，不屬 Phase 2–4。
F2 處置：研究清單的這一列需要環境變數 P5，刷新時沒帶所以印 0，實際仍是 165，不影響本任務。

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
分支：claude/p50-move-script。只新增 `scripts/move-modules.mjs`（可加 .d.mts）與 `tests/scripts/move-modules*.test.ts`。**演練搬出來的產品檔不要提交、不要推送。**

## 背景
第五階段要把 `packages/storage/src` 的平面檔案搬進領域資料夾。`store.ts`、`index.ts` 與入口檔留在原位。測試檔不搬。直接匯入儲存層原始檔的測試約 480 個，其中約 263 個會受影響，手改必錯，所以要一支會自我驗證的腳本。

## 式子
```
輸入      = 搬移表（檔名 → 新資料夾，一行一檔）；檔名唯一，否則直接失敗
新路徑字串 = relative(dirname(匯入者的新位置), 目標的新位置)
正確 ⟺ 1. 改寫前後，整個儲存庫每個相對路徑解析到的目標以檔名比對完全相同（多重集合相等），解析不到的數量也不變
       2. 差異只有改名，加上「去掉字串字面值後內容相同」的行
       3. 再跑一次腳本沒有任何差異
       4. 型別檢查、lint、未使用匯出檢查通過
```
第 1 點的解析要用 TypeScript 的模組解析或等價的檔案系統判斷，不可以用和改寫同一個函式，否則是自己證明自己。

## 要做
1. 腳本：`git mv`、改寫靜態匯入、重新匯出、動態 `import()`、`vi.mock`、`new URL(…, import.meta.url)`、`typeof import(…)`；認不得而沒改的路徑字串全部列出來。
2. 以路徑為鍵的設定一起處理或明確列出：覆蓋率逐檔門檻、`knip-baseline.json`、`eslint.config.js`、測試裡以檔名讀原始碼的名單。用 `git grep` 找全，不靠這裡的清單。這些名單對不到檔案時多半會無聲通過，逐一說明搬移後哪一條測試或檢查會抓到；抓不到的列成要先修的項目。
3. 演練一：只搬「不碰業務表、只匯入彼此」的基礎層檔案。演練二：五個領域全搬。搬移表可用承載分支的研究腳本產生（`git show origin/claude/exit-gate-scripts:tools/gate-cloud/p50/boundaries.mjs`，`files` 子命令，加 `--proposed`）。兩次演練都要四條全過，再跑 `pnpm build` 與 storage 套件的測試（可分批放背景），列出失敗與原因。
4. 錯版要紅：改寫少處理一種寫法；深度算錯一層；兩個檔同名；把某個測試匯入改指到另一個同名匯出的檔案。
5. 量：受影響檔數、改寫處數、每次演練時間、`git log --follow` 與 `git blame -C` 在搬移後是否還找得到歷史。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p5-inputs.md、S/redesign/advice-p5-inputs.md；前例 S/redesign/research-p5-boundaries.md 的結論（packwerk 的 package_todo、dependency-cruiser 的 shrink-only）；工作記錄查詢 S/wi-q/s-p345-6.out、S/wi-q/s-p345-7.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-feedback claude/exit-gate-scripts`，`git switch -c claude/p50-move-script 30d3c955d59b61ec116296dbfa428c51a5af3133`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p50-move-script；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 搬移腳本結果」：起始與結束 SHA；檔案與行數；第 1 到 5 點逐項結果；錯版變紅的實際輸出；要先修的無聲檢查；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
