# 任務：開工脈絡說出還有幾筆相關、怎麼讀，且兩類都不會被擠到 0 筆（雲端）

輪次：context-omission-impl 第 1 輪｜產品改動：有

不變式範圍：全部（開工脈絡 work_get_context、work_recall、work_search 每一個「取前幾筆就停」的相關清單）

共用狀態：無（只讀，不改資料）

欄位讀者：`git grep -nE "RELEVANT_LIMIT|reserveKnowledgeSlots|addOmission|knowledgeHint|forgetBeyondLimitPointer|SELECT \*" -- packages apps tests` 列全。

基準：2c17a44c054b96f07574ef80af63fdad591afe55（GitHub 分支 claude/ui-stack-2；新介面的合併分支，後端和第五批相同）。從它開分支 claude/context-omission，只推這個分支。
S/ 與 redesign/ 的檔案你讀不到，需要的都寫在這裡。原型與腳本在 `origin/claude/p3-context-omission` 的 docs/experiments/p3-context-omission/（基準是 78e9411f，讀了再照專案寫法重做，不要整包套）。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；本任務只碰排名之後的取捨與回答。

第三階段（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md）：根因 R3，上限用視窗截斷，讀者分不出「被省略」與「不相關」。

## 規格
```
left_t = |ranked_t| − |ranked_t ∩ 整份回答已顯示的 t|（每次裁切後重新推導；t＝Session、Knowledge；不逐步加減）
候選_t 至少 min(5, |ranked_t|)，兩類同一條公式
只因保底而出現的紀錄先於待處理讓位，每類至少留 1 筆
high_t = left_t 中覆蓋率 ≥ 0.5（既有門檻，不加新門檻）的筆數
approximate ⟺ 讀取不完整 ∨ 查詢詞被切
knowledgeHint ⟺ 讀取完整 ∧ 查詢詞未被切 ∧ |ranked_K| = 0 ∧ 沒有路徑命中
標題每個清單最多 3 筆，且放得進現有篇幅上限（上限不提高）
讀法：work_recall types ["session"]／["knowledge"]（新參數，必要：沒有別的讀法讀得回來，已實測）
work_recall、work_search 被上限切斷時回同一個 omitted
```

## 提交
1. 搜尋層回傳全部命中與兩類保底。
2. 脈絡的推導式省略數、裁切順序與 hint；forgetBeyondLimitPointer 這種逐步加減的程式能刪就刪。
3. work_recall 的 types，以及 recall／search 的 omitted（含 MCP 投影，用 MCP 層測試守住）。
4. 文件與 skill（reading-records.md、docs/mcp-tools.md、docs/releases/1.8.0-notes.md、CHANGELOG），中英文，不用敬語與行話。
每個提交都能單獨建置、過型別與相關測試；測試跟著各提交走。

## 完成條件
- 紅隊的隨機 1,000 組與 10 種錯版搬成正式測試（量縮到幾秒內，另附完整跑一次的輸出）；先在基準看到紅。
- 三種情境：15＋12、30＋12、12 筆 Session 配 30 筆較強的 Knowledge，兩類都不是 0，n 正確，讀法真的讀得到被省略的紀錄。
- 有紀錄被索引略過的狀態，造資料實測 approximate。
- 成本：context（帶／不帶 task 與 paths）、recall、search 在 1,000 與 20,000 筆改前改後的 executions、rows、bytes、vmSteps、毫秒（交錯 20 次）。
- 會變的既有測試只有紅隊列的 4 條（context-path-knowledge 兩條、context-inferred-paths 兩條），逐條寫理由；其他要改就說明。
- MCP 固定閱讀量上限 36,900 字不得提高。基準繁中 36,898；另一個分支會省 23 字，所以 types 的說明最多增加 20 字，超過就縮別處並說明。
- 不改凍結帳本、上限與基準檔；有變的列表回報。
- `pnpm build`、`typecheck`、`lint`、`format:check`、`node scripts/check-unused-exports.mjs` 都是 0；相關 storage、mcp、server、web 測試全過；Node 24.24.0 跑新測試。

## 四個自查問題（逐題回答，附檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md 的內容（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。主會話依據：S/redesign/rt-context-omission-design-disposition.md、S/redesign/research-p2-prestart-inventory.md、S/redesign/research-agent-friction.md、S/wi-q/p3-reminder-upgrade-1225.out。
先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。

## 資源與固定規則
- 資源：可跑測試：從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，整套放背景。
- 只推 claude/context-omission；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。被拒的操作不繞過，回報即可。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。
- 提交訊息英文，寫根因、式子、成本，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 開工脈絡省略 實作回報」：起訖 SHA 與每個提交；修前紅；錯版表；成本表；字數；改過的既有期望值與理由；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
