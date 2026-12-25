# 設計研究：匯入不套用過期的延後（雲端）

輪次：w2-pref-merge 第 1 輪｜產品改動：無

不變式範圍：單點（只決定匯入時本機「需要處理」偏好列怎麼合併）

共用狀態：無（這輪只有模型、原型與真值測試，不改產品程式）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/w2-pref-merge（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

## 現象
把某個專案的提醒延後，之後匯入較新的資料，使用者還沒看過的新內容也被藏到延後期滿。重現腳本：`git fetch origin claude/w2-item-revisit && git show a1c30ddf:docs/experiments/w2-item-revisit/run-product.mjs`，說明在同目錄 README 第 5 節。
根因的初步判斷：`packages/storage/src/project-data-transfer.ts` 對 attention_preferences 只把 state、snoozed_until 留在本機，卻換成檔案的 source_revision，等於把舊的延後套到新內容上。候選修法：本機有這一列就整列取本機，沒有就是可見。

## 要做的
1. 在基準重現，確認根因。
2. **入口對照表**（標題「## 入口對照表」）：列出所有讀寫這張表的入口（使用者操作、匯入三種合併、舊資料升級、還原、永久刪除、讀取判斷），每列寫判斷用什麼、存下什麼。用 git grep 證明沒有漏。
3. **窮舉模型**：兩台電腦、一個來源、少量版本，操作為新內容、延後、隱藏、恢復、匯出匯入（重複、舊檔、來回）、升級、時間前進。不變式：
   ```text
   被藏起來 ⟹ 使用者在這台電腦看過這個版本，並對它按過延後或隱藏
   ```
   加上：預覽的計數等於實際；同一檔第二次匯入沒有變更；兩台各自的選擇不被對方改掉。狀態數至少 1,000，輸出最後一行寫「窮舉結果：反例 0｜狀態 <n>」與「錯版：紅 <k>」。現在的做法要當成其中一個錯版並找到反例。
4. 候選修法有反例就換；給出最小的產品改法與測試。
5. 同類：同一份清單裡其他「本機保留一部分欄位」的表（知識慣例、請求衍生欄位、決定的重疊紀錄）有沒有同樣只留一半的情形，逐個給反例或證明沒有。
6. 順帶：永久刪除工作後會留下一列沒有來源的偏好，查清楚有沒有影響、在哪裡刪。

原型與模型放 `docs/experiments/w2-pref-merge/`。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：第二階段對照（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md，你讀不到，結論在此）：
- 投影 = 從事實重建、讀取時回報完整度：已覆蓋（search-projection、session-paths、projector-read-gate 測試）
- 本任務的主題：缺（本題）
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改產品檔與任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w2-pref-merge`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入偏好 設計回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
