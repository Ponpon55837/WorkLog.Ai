# 雲端複跑（replay-proof）：同鍵重送的獨立複核（#706）

輪次：雲端驗收與複跑 第 1 輪｜產品改動：無

目的：獨立找提交 0074109371b5b4a92297e9d0740ad58d29c1dc6a 的反例。只跑、只回報，不修。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：設計已定案，這裡只驗證實作。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai。`git fetch origin claude/exit-replay-proof`，新 worktree（detached）checkout 0074109371b5b4a92297e9d0740ad58d29c1dc6a，必須是完整歷史。基準是 d2ce3ec3fc16532226d05a0cde47805d1a52944a。
- 從 nodejs.org 下載 Node 26.15.1 linux-x64，用官方 SHASUMS256.txt 核對。`pnpm install --frozen-lockfile` 後 `pnpm build`，worktree 必須乾淨。

## 要跑的
讀 `git diff d2ce3ec3fc16532226d05a0cde47805d1a52944a 0074109371b5b4a92297e9d0740ad58d29c1dc6a`。要被推翻的式子：
```
replay(q, r)  ⟺ r.fp = fp(q)          沒有指紋的列恆不成立
rewrite(q, r) ⟺ ¬replay ∧ r 是進行中
differs(q, r) ⟺ 其餘；零寫入
cause = key_held_elsewhere（沒有 sessionId）｜unconfirmed（r.fp = NULL）｜content_differs（其餘）
```
1. **回了重複，內容卻沒存下**：找任何一條路徑，同鍵送不同的正文、驗證、完成時間、變更檔案、後續事項、圖表、事件，仍回 `duplicate: true`。含：匯入覆蓋本機列之後、遮罩、網頁編輯、更新工具改過之後重送原請求、作廢再恢復、另一個 worktree。
2. **原樣重送被誤拒**：同一個資料庫、中間沒有人改請求，重送原請求必須是 `duplicate: true`；進行中紀錄改寫一次後再送同一份也是。
3. **零寫入**：三種衝突各比對全部資料表的列與 data revision，並確認沒有備份檔、背景工作或開工記憶被改。
4. **三個入口說法一致**：MCP 工具回條（文字與 structuredContent）、交接匯入（預覽與執行）、CLI 或 REST 若有用到。預覽說可匯入，執行就不能說衝突，反過來也是。沒有指紋的已匯入交接，檔案改過時各入口怎麼說。
5. **競態**：預先核對與寫入之間，紀錄被另一個連線完成、匯入、作廢或刪除。
6. **工具說明**：`apps/mcp/src/server.ts` 那段精簡過，逐句比對有沒有丟掉原本的約束；字數上限與回條上限是否仍成立；`suggestedTool` 有沒有把 Agent 導向會丟內容的作法。
每個懷疑都要用真正的 store 或 MCP 介面跑過才算數；測試檔跑完刪掉。只有推論的標「未實測」。毫秒級時間窗只記錄，不算問題。每支腳本 60 秒內。

已知限制，不必回報：升級前完成或匯入而來的紀錄，原樣重送也回衝突（這就是這次的設計）；本機有指紋的列之後被匯入更新，重送原請求仍算重複；本機開工、別台完成、再匯回的紀錄回 content_differs；Knowledge、Evidence、報告提煉三個工具的同鍵判斷是另案。

## 固定規則
- 不改任何程式、測試、基準、帳本；不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。
- 如實回報，不重跑到綠。單次等待用背景加通知，不用長 sleep。只結束自己啟動的行程。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文回報，做完就結束。

## 完成條件
標題「# 雲端複跑結果 replay-proof」，內含：
1. `node --version`、`nproc`、HEAD 的完整 SHA。
2. 六項各試過的情境、步驟與結果（表格）。
3. 成立的反例：最小步驟、可直接貼上的測試、嚴重度（H 資料錯或漏報且常見、M 條件少見、L 其他）與根因判斷；是這次造成還是基準就有。沒有就寫「H 0 M 0 L 0」。
4. 每項標明實測、讀碼或推論。
