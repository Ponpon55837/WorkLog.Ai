# 任務：匯入比新舊的三個剩餘反例怎麼收（顧問，雲端，只寫報告）

輪次：p32-session-version-advice 第 1 輪｜產品改動：無（產品實作已到第 2 輪；這是第 3 輪動手前的諮詢）

不變式範圍：全部（每一個會讓 Session 版本前進的寫入、升級對這個時間的處理、匯入判斷相同時的處理）

共用狀態：有（sessions.content_updated_at）。入口對照表在 S/redesign/p3-session-version-state.md；模型 S/redesign/p3-session-version.model.out。不屬 Phase 2–4 的其他部分不動。

欄位讀者：`git grep -nE "content_updated_at|touchSession\(|SELECT \*" -- packages apps` 核對每個讀者與寫入者。

基準：85f92dde22b80b9795442e6dacd5298ef31eb8a2
盤點：S/redesign/research-session-version-r3-writes.md。盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1、KEEP1、TOUCH、TOUCHF、SWRITE 變動都已在基準裡，以基準的寫法為準。
前例與研究：S/redesign/research-session-version-r3.md、S/redesign/research-session-version.md。
WI：S/wi-q/p32-session-version-1226.out

## 必讀清單
1. `git show origin/claude/exit-gate-scripts:tools/gate-cloud/rt-p32-session-version-2.md`（紅隊報告全文，含重現程式；S/ 你讀不到）。
2. 基準的 packages/storage/src/session-record-service.ts、packages/storage/src/version-rank.ts、packages/storage/src/project-data-transfer.ts、packages/storage/src/schema-migrations.ts（第 42、78 版）。

## 已知
```
version(row) = max(created_at, content_updated_at ?? updated_at, voided_at)
自己欄位的寫入：content′ = max(now, version + 1 ms)；旁邊的寫入：content′ = content ?? updated_at
```
主會話已在真實建置重現 M1 與 M3；M2 由第 42 版的 MAX(…, completed_at) 看出。主會話目前想法，**請先找反例再決定要不要採用**：
- M1：前進 ⟺ content(寫入後) ≠ content(寫入前)，content = contentDiffers 比較的欄位 ∪ 決策列（含來源）。只改決策來源若不前進，會被另一台蓋掉。
- M2：升級清空條件 `<` 改 `<>`。
- M3（內容相同時沒有取較晚的版本，之後時鐘落後的電腦修改會輸）：使用者裁定時鐘偏差留到第四階段根治，所以這輪只改說明文字。但若「內容相同 ⟹ 版本取 max」只是一行、不另加機制、也不屬時鐘問題的本質，請說明為何該現在收，並列出它對冪等、匯入寫入量、修訂號、知識頁來源判斷的影響。
- L2：匯入較新內容後本機 updated_at 倒退；總覽「有更新過」會不會漏？要不要收？

退一步：這條規則已改兩輪。請把「停止、照現在合併並列為限制」「退回起點的做法」「照上面修」三個選項都比過再建議。前次顧問意見 S/redesign/advice-session-version.md。

## 要回答
1. 三個反例是不是同一個根因？能不能用一條式子表達（例如把版本看成「同一份內容的最早／最晚修改時間」的格）？
2. 每一條採用、修改或否決，給最小改法與檔案位置，能重用的既有函式。隱藏副本、遮蔽次數、冪等重送、網頁編輯一次存多欄位各怎麼算。
3. 小模型：兩台與三台，內容修改、原樣重存、旁邊寫入、匯入（合併、較新者勝）、舊版升級（含完成時間超前）、時鐘偏差；窮舉或大量隨機，至少 5 種錯版要被抓到。印出 `窮舉結果：反例 <n>｜狀態 <n>`、`錯版：紅 <n>`。
4. 對接在後面的第四階段（因果與時鐘）有沒有綁手綁腳。

## 四問
根因、同類、公式、有沒有為了過關動測試，逐題有根據地回答。

## 參考資料對照
列一到三個成熟做法（CRDT 的 LWW 暫存器、混合邏輯時鐘、Git 內容位址），各寫一句相同點與不同點，附網址；讀不到原文就寫明。

## 主張分級
每個主張標「實測」「讀碼」「推論」。

## 反例嘗試
至少寫出五個你試圖推翻自己結論的例子與結果。

## 限制
不改產品、不推送、不在 GitHub 留言、不建立工作階段；只用合成資料；外部查詢不帶專案名稱。時間 60 分鐘內。
資源：可跑測試：這是獨立容器，模型與必要的重現可以跑。

## 原則與證據
S/redesign/brief-principles.md；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。從根因處理、同類一起找、能用式子就用式子。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入新舊 第三輪顧問意見」：第一段寫結論；定案式子；逐條裁定與最小改法；模型輸出與全文；必測反例；錯版清單；「## 參考資料對照」「## 主張分級」「## 反例嘗試」「## 前例搜尋紀錄」「## 未查」。
