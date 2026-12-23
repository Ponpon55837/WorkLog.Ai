# 雲端複跑（kp-r13-seeds-c）：獨立產生器，多台電腦與長序列

輪次：雲端驗收與複跑 第 1 輪｜產品改動：無

目的：知識頁審閱進度剛改過，用整段種子確認沒有退步。只跑、只回報，不修。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：只跑既有腳本，沒有設計決定。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai。`git fetch origin claude/exit-kp-r13`，新 worktree（detached）checkout 46426db49341716bbc571c5b36b3b9981e178332，必須是完整歷史。
- 從 nodejs.org 下載 Node 26.15.1 linux-x64，用官方 SHASUMS256.txt 核對。`pnpm install --frozen-lockfile` 後 `pnpm build`，worktree 必須乾淨。

## 要跑的
獨立寫成的產生器在前一版 60 個種子內就抓到兩個漏給；判準直接看回應內容。取出：`git show origin/claude/exit-gate-scripts:tools/gate-cloud/hunt-gen.mjs > $HOME/hunt/gen.mjs`（儲存庫外；先 `git fetch origin claude/exit-gate-scripts`）。
用法：`HUNT_TMP=$HOME/hunt/t<批> node --no-warnings $HOME/hunt/gen.mjs <已建置的儲存庫根目錄> <起始種子> <數量> <步數>`，每批自己的 HUNT_TMP，先建立資料夾。每批 100 個種子、同時 3 批，每批約 20 秒；放背景跑並等它結束。每批最後一行是 `DONE … bad <n>`；沒有這一行就是中途失敗，要查原因重跑。
| 組 | 環境變數 | 起始種子 | 數量 | 步數 |
|---|---|---|---|---|
| 1 | NF=2 | 300000 | 4000 | 40 |
| 2 | NF=4 | 400000 | 3000 | 40 |
| 3 | CHAIN=1 NF=2 | 500000 | 2000 | 80 |
| 4 | MODE=hot NF=2 | 600000 | 1000 | 40 |
對照組：在另一個 worktree checkout 前一版 58d0b0a9cef16ddd5d59e5c0f693d1f9b8deed90（同樣安裝、建置），跑 `MODE=hot CHAIN=1 NF=2` 種子 12100 起 60 個、40 步，必須有 bad > 0，否則表示判準沒在作用。
每個 bad：用 `<種子> 1 <步數> shrink` 縮到最短，判斷是產品漏給、判準太嚴，還是看不出來，附最短序列與理由。

## 固定規則
- 不改任何程式、測試、基準、帳本；不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。
- 如實回報，不重跑到綠。單次等待用背景加通知，不用長 sleep。只結束自己啟動的行程。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文回報，做完就結束。

## 完成條件
標題「# 雲端複跑結果 kp-r13-seeds-c」，內含：
1. `node --version`、`nproc`、HEAD 的完整 SHA。
2. 批次總數，結束碼 0／1／2 各幾批；實際跑完的種子範圍，沒跑到的要列出。
3. 每個紅種子：檢查名稱、最短序列原文、單獨重跑的結果、你的判斷與理由。沒有就寫「無」。
