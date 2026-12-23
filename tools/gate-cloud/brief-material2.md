# 雲端複跑：五組素材在新產品上

輪次：雲端驗收與複跑 第 2 輪｜產品改動：無

目的：素材的基準量在較早的產品上；產品之後同步了一版，確認同一份基準在新產品上仍然成立。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：只跑既有腳本，沒有設計決定。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai，Node 24.24.0。`git fetch origin claude/exit-material`，detached checkout `a1092ad389eebd2863ccc277379c98e3a5c8ca30`，`pnpm install --frozen-lockfile && pnpm build`。

## 要跑的（一次一個，只跑會碰到產品的腳本；時間上限用腳本自己的，不改）
- `docs/experiments/exit-request-revival/`：先讀 README，五張表各跑一次 `run-product-cases.mjs --table <表> --baseline`，再各跑一次 `run-product-sequences.mjs --table <表> --baseline`；另跑 `run-join.mjs`。
- `docs/experiments/exit-context-budget/`：`run-context.mjs --baseline`、`run-receipts.mjs --baseline`、`run-wide-ids.mjs --baseline`、`run-blank-previews.mjs --baseline`。
- `docs/experiments/exit-nested-write/`：`run-trees.mjs`、`run-flows.mjs`、`run-savepoints.mjs`（沒有 `--baseline`，和該資料夾 README 寫的「今天」結果逐項比對）。
- `docs/experiments/exit-page-review/`：`run-cases.mjs --baseline`；`run-product-sequences.mjs` 不加 `--baseline`，分 `--seed 1 --count 14`、`--seed 15 --count 13`、`--seed 28 --count 13` 三批，紅項名稱取聯集和 `baseline.json` 比對。
- `docs/experiments/exit-equal-instants/`：先讀 README，跑 `run-product.mjs`，有 `--baseline` 就加，沒有就和 README 的「今天」比對。
參數不符時以該資料夾 README 為準。

## 固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案；需要的都在本檔。
- 不改任何程式、測試、基準、帳本、lockfile 或腳本；不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。
- 紅了就如實回報，不修、不重跑到綠。只有明顯是環境問題（磁碟、下載失敗）才修環境，並寫明。單次等待用背景加通知，不用長 sleep。只結束自己啟動的行程。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文回報，做完就結束。

## 完成條件
標題「# 雲端複跑結果二」：一張表列每個指令、結束碼、最後一行、耗時、是否與基準相同；不同的附完整輸出最後 40 行。逾時就寫逾時，不改上限。
