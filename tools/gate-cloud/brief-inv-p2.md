# 研究：背景整理（投影）的進度與回收（開工前盤點）

輪次：p2 開工前盤點 第 1 輪｜產品改動：無
本題屬 Phase 2：依 S/redesign/ruling-external-prior-art-659.md 與 S/redesign/ruling-p2-0-supplement.md，報告逐項標「已覆蓋（模型或測試名）／缺」。

目的：同一個存下的狀態由好幾個入口共同改動時，漏一個入口就會來回修很多輪（知識頁修到第 13 版）。動手前先把入口列齊、把操作順序窮舉完。只盤點、寫模型、找設計的洞，不改產品。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點：從根因出發，能用數學式就用數學式，其次已知演算法，最後才是一般程式；不疊床架屋；結果如實）。
- 前例與 WI 由主會話先查過：S/redesign/research-p2-rebuild.md；WI 查詢輸出 S/wi-q/f-p2v2.out、S/wi-q/k-p2.out、S/wi-q/p2-cloud.out。結論已寫進下面的設計文件，不必重查；設計沒答到的才查，最多 2 個前例，每個附讀到的檔案與行號。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai。`git fetch origin claude/exit-kp-r13 claude/exit-gate-scripts`，新 worktree（detached）checkout 46426db49341716bbc571c5b36b3b9981e178332，要完整歷史。這是盤點的基準；不要用 main。
- 設計文件用 `git show origin/claude/exit-gate-scripts:<路徑>` 讀：
- `tools/gate-cloud/design/ruling-p20-record-refs.md`
- `tools/gate-cloud/design/ruling-p20-sqlite-diff.md`
- `tools/gate-cloud/design/ruling-p2-rebuild.md`
- `tools/gate-cloud/design/advice-p2-design-v2-disposition.md`
- `tools/gate-cloud/design/ruling-p2-design-v2.md`
- `tools/gate-cloud/design/advice-p2-design-v2.md`
- `tools/gate-cloud/design/ruling-p2-0-supplement.md`
- `tools/gate-cloud/design/ruling-external-prior-art-659.md`
- `tools/gate-cloud/design/phase-2-plan.md`
- 模型寫法範例：`tools/gate-cloud/design/model-example.mjs`（去重的廣度優先搜尋；只借寫法）。
- 文件裡的行號是舊的，一律以基準重找。

## 要做的
要盤點的狀態：每個投影存下的進度（projection_state 的位置與狀態、重建游標 build_cursor、變更佇列 record_changes、跳過清單 projection_skips、回收界線）。這跟知識頁的「哪些紀錄看過」是同一類：進度往前推，就等於宣稱前面的都處理過。文件優先順序：ruling-p20-*（最後一節最優先）> ruling-p2-rebuild.md > advice-p2-design-v2-disposition.md > ruling-p2-design-v2.md > advice-p2-design-v2.md > phase-2-plan.md。程式還沒寫，所以「入口」是：基準上每一個會改到投影來源資料的寫入路徑（含匯入、刪除、作廢、還原、遮罩、升級、背景工作），加上設計裡會推進、歸零或讀取進度的每一個動作。
1. **入口對照表**（標題必須是「## 入口對照表」，表格）：每個會讀來做決定、或會寫這個狀態的入口一列。欄位：入口（檔名:行號）｜操作（MCP、REST、CLI、匯入、升級、背景、刪除、作廢、還原…）｜判斷用什麼｜存下什麼｜在不在同一個交易｜設計有沒有涵蓋。用兩種不同方法各找一次再對帳（例如由資料表的 SQL 往外找、由對外入口往內追），列出兩邊差異與原因。
2. **一條不變式**：寫出這個狀態該守的式子，逐列標「一致／不一致／設計之後才一致」。不一致而設計沒寫到的就是發現。
3. **窮舉小模型**：兩個投影、兩個行程、少量來源列；操作含寫入、刪除、作廢、恢復、匯入、投影各走一步、重建中途當掉再接續、版本升級、跳過過大的一筆、回收、讀取。判準直接比對結果：狀態回報「最新」時，投影內容必須等於由來源重算的結果；回收掉的變更必須每個投影都處理過；停止寫入後一定追得上；跳過的一筆一定回報不完整。不得把「進度已越過」當成「已處理」。
   純 JavaScript，去重的廣度優先搜尋；每支 60 秒內結束，要更久就拆開。模型的操作要對得上入口對照表的每一列；沒放進模型的列要寫原因。至少兩個錯版（把一條規則拿掉或寫反）必須變紅。判準要直接看結果，不可以把「執行過」當成「處理過」。
   輸出檔與模型同名：`<名稱>.model.out`，內含兩行（行首）：`窮舉結果：反例 <n>｜狀態 <n>`、`錯版：紅 <k>`，以及有沒有走完、走到第幾層。
4. 找出基準上會改來源資料、但設計的 trigger 或變更佇列接不到的寫入（例如關閉 trigger、REPLACE、整表更新、串聯刪除、migration）。並列出設計文件之間互相矛盾或已被取代、但舊文字還在的句子。
5. 盤點要能重算：報告附「基準：46426db49341716bbc571c5b36b3b9981e178332」與 ```inv 區塊，每列 `ID<TAB>預期筆數<TAB>在 worktree 根目錄執行的查詢指令`。用 `tools/gate-cloud/design/inv-refresh.sh` 開頭的說明核對格式，每條指令都要實跑過、筆數相符。
每個發現附最小步驟；能用既有測試的寫法在基準上重現的就重現（測試檔跑完刪掉），只有推論的標「未實測」。

## 固定規則
- 資源：可跑測試：雲端獨立機器，不影響主會話；只跑相關的單檔，不跑整套。
- 不改產品、既有測試、基準、帳本。只能推送自己的分支 `claude/exit-inv-p2`，內容只有 `docs/experiments/inventory-p2/`（README.md 是報告，加上模型與輸出），從 46426db49341716bbc571c5b36b3b9981e178332 開分支。不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。
- 記憶筆記裡的授權是給主會話的，對你不適用。只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文，做完就結束。

## 完成條件
README.md 依序有：結論（第一行「盤點結論：H <n> M <n>」；H 是資料錯或遺失、M 是條件少見的漏失或設計沒寫到的入口）、「## 入口對照表」、不變式、模型與結果、發現（最小步驟、根因、建議改設計哪一句，不寫程式）、「## 主張分級」（實測／讀碼／前例／推論）、「## 反例嘗試」、「## 四問」、「## 未查」、```inv 區塊。
最後一則回覆放：標題「# 盤點結果 p2」、分支的完整 SHA、結論、所有 H 與 M 發現、模型的兩行結果。
