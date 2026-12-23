# 雲端複跑：三組驗收素材

輪次：雲端驗收與複跑 第 1 輪｜產品改動：無

目的：由沒寫過這些素材的人在另一台機器重跑，確認結果和交付的基準相同。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：只跑既有腳本，沒有設計決定。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai，Node 24.24.0。`git fetch origin claude/exit-request-revival claude/exit-context-budget claude/exit-page-review`。
- 三個提交都建在同一份產品程式上：依序 detached checkout；第一次 `pnpm install --frozen-lockfile && pnpm build`。換提交時用 `git diff --stat` 確認只差 docs，才不重建。

## 要跑的（一次一個，每個都帶 `--baseline`）
- 761726a14829fed16a4b5aca64f66b1f6eb6ccfb：`docs/experiments/exit-request-revival/` 的 `run-product-cases.mjs --table outstanding_cleanup`、`run-product-sequences.mjs --table report_synthesis`。
- 01d8488e8b87d5f127815bab91a9b4a67a63e17a：`docs/experiments/exit-context-budget/` 的 `run-quota`、`run-model`、`run-mutants`、`run-context`、`run-receipts`、`run-wide-ids`、`run-blank-previews`（.mjs）。
- a5ac7882823ca3dc8b3ce434ae1c2f321a548f83：`docs/experiments/exit-page-review/` 的 `run-model`、`run-mutants`、`run-cases`、`run-product-sequences`（.mjs）。
參數不符時看該資料夾 README 的說明。

## 固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案；需要的都在本檔。
- 不改任何程式、測試、基準、帳本、lockfile 或腳本；不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。
- 紅了就如實回報，不修、不重跑到綠。只有明顯是環境問題（磁碟、下載失敗）才修環境，並寫明。單次等待用背景加通知，不用長 sleep。只結束自己啟動的行程。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文回報，做完就結束。

## 完成條件
標題「# 雲端複跑結果」：一張表列每個指令、結束碼、最後一行、耗時、是否與基準相同；不同的附完整輸出最後 40 行。逾時就寫逾時，不改上限。
