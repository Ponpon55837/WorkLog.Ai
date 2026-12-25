# 任務：作廢的證據可以用同一個參照更正（#615，雲端）

輪次：evidence-correction 第 1 輪｜產品改動：有

不變式範圍：全部（每一個附加、作廢、恢復、更正證據與圖表的入口，以及匯入）

共用狀態：有（evidence 與 session_diagrams 一列的作廢狀態與時間）

欄位讀者：不增減欄位；`git grep -nE "voided_at|state_changed_at|advancedAtSql|SELECT \*" -- packages apps` 核對每個讀者與寫入者。

基準：78e9411f5cd86fe752312747dc6e4c706585c9a2（GitHub 分支 claude/exit-p2-b5-r6）。從它開分支 claude/evidence-correction，只推這個分支。
S/ 與 redesign/ 的檔案你讀不到，需要的都寫在這裡。素材在分支 claude/p4-fork-evidence 的 docs/experiments/p4-fork-evidence/：patch 0003、0004、evidence-model.mjs、run-model.mjs。0001、0002 屬於另一張（規則分岔），不要套。

盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；本任務只改作廢時間與附加的回答，不影響。

第四階段提前的部分（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md）：不加欄位、表或 migration；不做「前版接續」。

## 式子
```
每個（工作紀錄、種類、參照）至多一筆有效證據
回答「已附加」⟺ 呼叫之後那段內容確實有效（證據與圖表同一條）
更正成立 ⟺ 該筆已作廢 ∧ 請求帶的作廢時間 = 現在的作廢時間 ∧ 遮蔽後的摘要不同
作廢、恢復、更正的時間 = max(現在, 前一版 + 1 毫秒)（沿用 advancedAtSql，不另寫）
```

## 分四個提交，每個都能單獨建置、過型別與相關測試
1. 證據與圖表的作廢、恢復改用 advancedAtSql。必測：時鐘慢的電腦作廢之後，再匯入舊檔不會復活（證據、圖表各一）；同一毫秒兩次作廢的時間不同。
2. 一般附加遇到同一參照的作廢證據時，明確回答「已作廢，沒有寫入」（patch 0003）。
3. 更正操作（patch 0004）：同一筆換摘要、解除作廢，原摘要與作廢原因留在 Session 事件。比較用遮蔽後的同一個值；同文字的「更正」不得讓作廢內容復活。
4. 圖表：已作廢的圖表再送相同內容時回「已作廢」，不回重複。匯入預覽的衝突說明點出「歷程說已更正，這台的證據仍是作廢」（只改說明，不加機制）。

### #615 驗收清單
- 支援明確的更正操作，指向原證據並保留實際參照；歷程能核對錯誤摘要、作廢原因和更正後摘要。
- 原樣重送仍去重；延遲重送原請求不會復活已作廢的摘要；一般附加遇到作廢證據時回答清楚；更正重送指向同一筆有效結果。
- 報告、圖譜與 Session 詳情對有效證據的判斷一致；不同來源的證據仍可附加；涵蓋匯出、匯入與重送。

## 完成條件
- 每個新測試先在基準看到紅。兩台電腦的隨機長歷史（含時鐘快慢各一小時、作廢／恢復／更正／重送／四種匯入）至少 300 段，用自己寫的真值，0 反例；逐一還原每條修正，要變紅。
- 補上設計模型漏掉的錯版：更正沒檢查摘要不同、作廢時間相同。
- 不改任何凍結的帳本、上限與基準檔；數字有變的案例列表回報。MCP 工具說明的閱讀預算 36,900 字不得提高，改說明後跑整套 apps/mcp 測試。
- `pnpm build`、`typecheck`、`lint`、`format:check`、`node scripts/check-unused-exports.mjs` 都是 0；相關的 storage、mcp、server 測試全過；Node 24.24.0 跑新測試。
- 文件：docs/mcp-tools.md、docs/rest-api.md（有涉及才改）、docs/releases/1.8.0-notes.md、CHANGELOG，中英文，不用敬語與行話。

## 四個自查問題（逐題回答，附檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md 的內容（你讀不到，重點是：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。主會話依據：S/redesign/rt-evidence-correction-design-disposition.md、S/redesign/research-p4-fork-evidence.md、S/redesign/p4-fork-state.md、S/redesign/evidence-correction.model.out、S/wi-q/p4-fork-redteam-1225.out、S/redesign/research-p2-prestart-inventory.md。
先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。

## 資源與固定規則
- 資源：可跑測試：從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，整套放背景。
- 只推 claude/evidence-correction；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。被拒的操作不繞過，回報即可。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。
- 提交訊息英文，寫根因、式子、成本，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 證據更正 實作回報」：起訖 SHA 與每個提交；驗收清單逐條對應；修前紅；錯版表；改過的既有期望值與理由；有變的數字；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
