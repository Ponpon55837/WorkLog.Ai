# 任務：Agent 寫入時不再遺失資料、不再逼它寫不實的狀態，並指到對的工具（雲端）

輪次：agent-friction-writes 第 1 輪｜產品改動：有

不變式範圍：單點（三個彼此獨立的提交，各只改一條規則；開工脈絡的排名與篇幅另案）

共用狀態：無（不改資料格式、不加欄位）

欄位讀者：`git grep -nE "gaps|keepChangesForFiles|changedFileChanges|CONFUSED_KEY_CANDIDATES|SELECT \*" -- packages apps` 列全。

基準：e3585743a097352cb54fd5e9ef713d7d06a3e02a（GitHub 分支 claude/ui-stack-2；新介面的合併分支，後端和第五批相同）。從它開分支 claude/agent-friction，只推這個分支。
S/ 與 redesign/ 的檔案你讀不到，需要的都寫在這裡。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡，和這三條規則無關。

第三階段前置（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md）：不加機制。

## 三個提交，各自能建置、過型別與相關測試
A. 再收尾同一筆時保留檔案狀態（會遺失資料，最先做）
   根因：packages/storage/src/store.ts 收尾就地更新時把「沒送」當成「清空」；metadata 更新早就有正確規則（keepChangesForFiles）。
   式子：重寫且這次沒送 changedFileChanges ⇒ 儲存 = 這次觀察 ∪ {舊狀態 | 檔案仍在清單 ∧ 這次沒涵蓋}；有送就照送的存；明確送 [] 仍清空；移出清單的檔案連狀態一起移除；改名保留舊路徑。
   同一規則套到同樣「沒送就清空」的欄位：agentModel、externalSessionId、檔案來源。先逐欄證明現在會清空，再改；哪一欄其實應該清空就說明理由不改。
B. verification.gaps 不再限制狀態
   刪掉 packages/schema 的 superRefine；說明改成「Unverified scope and why.」（合約變短）。同一提交改網頁編輯器：現在遇到 passed／failed 以外的狀態回傳 undefined，只改標題也會把 gaps 清掉（先寫測試證明）。逐一列出讀者（報告、時間軸、待處理、搜尋、匯入、脈絡「還欠的事」）放開後的回答，舊版匯出入各跑一次。
   gaps 的「部分驗證」仍只在 passed 時成立，不改 SESSION_VERIFICATION_SQL。
D. 錯誤訊息指到對的地方
   對不認得的鍵 x 依序取第一個成立的：① 本 operation 某個物件欄位 p 裡有 x → 提示 p.x；② 同一家族（work_update_session_*）有別的 operation 收 x → 列出名稱；③ 維持現在的訊息。由 schema 反查，不手寫對照表。
   既有的 CONFUSED_KEY_CANDIDATES 補三個實測誤導的：work_get_context 送 sessionId、work_recall 送 task、work_get_file_history 送 path。更新工作摘要漏 mode 時，訊息要提到 patch。

不做：開工第一句指引（#576 的實驗已決定不採用）、select 別名、開工脈絡的篇幅。

## 完成條件
- 每個新測試先在基準看到紅；每條修正還原後要變紅。
- 錯版：A 無條件合併舊狀態；B 只改 schema 不改編輯器；D 手寫對照表漏一個寫入 operation。
- 會變的既有測試只有：tests/schema/index.test.ts 兩案例、tests/mcp/response-size.test.ts 一處、gaps 的網頁元件測試；其他要改就說明理由。
- MCP 固定閱讀量 36,900 字不得提高，改完跑整套 apps/mcp（分片）。
- 不改凍結帳本、上限與基準檔；有變的列表回報。
- `pnpm build`、`typecheck`、`lint`、`format:check`、`node scripts/check-unused-exports.mjs` 都是 0；相關 storage、mcp、server、web 測試全過；Node 24.24.0 跑新測試；網頁編輯器跑一支 chromium e2e。
- 文件：docs/rest-api.md、docs/work-record-and-report-format.md、docs/mcp-tools.md、docs/user-guide.md 有涉及的地方、skill 的 repair-and-backfill、docs/releases/1.8.0-notes.md、CHANGELOG，中英文，不用敬語與行話。

## 四個自查問題（逐題回答，附檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md 的內容（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。主會話依據：S/redesign/research-agent-friction.md、S/wi-q/p3-reminder-upgrade-1225.out。
先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-web-code-style`。

## 資源與固定規則
- 資源：可跑測試：從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，整套放背景。
- 只推 claude/agent-friction；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。被拒的操作不繞過，回報即可。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。
- 提交訊息英文，寫根因、式子、成本，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# Agent 摩擦 實作回報」：起訖 SHA 與每個提交；修前紅；錯版表；讀者表；字數；改過的既有期望值與理由；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
