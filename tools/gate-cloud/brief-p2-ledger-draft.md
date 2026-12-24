# 任務：第二階段前半的帳本草稿（#659，雲端，只量測不提交）

輪次：p2-ledger-draft 第 1 輪｜產品改動：無

不變式範圍：單點（只用既有工具產生帳本更新的草稿，交主會話請使用者核准）

共用狀態：無（只跑既有量測）
欄位讀者：不改任何欄位；帳本檔的讀者是 `git grep -nE "work-baseline|scale-known-violations|SELECT \*" -- scripts packages/storage/bench` 列出的檢查。

基準：161091a7d3729f906f8b75d0b140c06b661eed47
分支 claude/exit-p2-r1（上述提交）。起點（第二階段之前）是 17a8fc6d9a986da57ba3c3c703f6c55e4b3ddb8c，中間 17 個提交。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口與變更佇列造成的寫入點增減；本任務不改程式，不影響。

## 目的
第二階段加了變更佇列（每筆寫入多記一列）與第一份投影，工作量帳本會紅。使用者要核准新數字，所以需要：每個動到的數字、是哪個提交造成、為什麼。

## 做法
1. 從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。`pnpm install --frozen-lockfile`、`pnpm build`。
2. 在基準跑，並存完整輸出：
   - `pnpm run test:work`、`pnpm run test:work:cold`
   - `TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M,L --check`（背景）
   - `pnpm run test:performance`、`node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`
3. 每個紅的數字，用二分在 17 個提交裡找出造成它的提交（只重跑該檢查；每個候選提交要重新 `pnpm build`）。
4. 從最早的造成提交開始，依序在**各自的提交上**用既有工具產生更新：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --update-baseline --reason="<英文一句，說清楚為什麼變>" --issue=#659`；規模上限用 `node packages/storage/bench/scale-compare.mjs --record-ceilings <報告> --reason=... --issue=#659`。不手改帳本。把每個提交各自的更新存成一份可以 `git apply` 的 patch；後面的提交疊在前面的更新之上再量，直到最後的提交全綠。
5. 不提交、不推送。

## 完成條件
- 表：案例｜欄位｜舊｜新｜變化百分比｜造成的提交｜一句白話原因（給不懂資料庫的人看，說明使用者會不會感覺到）。只有指紋改變的另列。
- 每個造成提交的 patch 全文（放在 diff 區塊，不省略；很長就只放帳本檔的部分）。
- 套用全部更新後，第 2 步的檢查各跑一次的結果。
- 每個「變多」的數字：是不是必要的？有沒有不改行為就能少做的寫法？列出來，不要自己改產品。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md、S/redesign/advice-p2-design-v2.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p210.out。
第二階段對照：
- 前景寫入成本：部分已覆蓋（佇列提交的測試）；帳本數字：缺（本任務）

## 資源與固定規則
- 資源：可跑測試。單一指令兩分鐘內，更久放背景。
- 不改任何程式與測試；不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 第二階段帳本草稿」，內含完成條件的四項；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（沿用就寫沿用）；## 未查。
