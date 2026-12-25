# 設計研究：報告 Markdown 跟隨介面語言（#626，雲端）

輪次：w2-report-language 第 1 輪｜產品改動：無

不變式範圍：單點（只決定固定文字用哪個語言；報告的內容、範圍與 JSON 匯出不變）

共用狀態：無（這輪只有設計、原型與真值測試，不改產品程式）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/w2-report-language（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

### #626 驗收清單


## issue 全文（行號是舊版的，以基準為準）
~~~text
## 使用情境

英文介面的使用者可以從 Dashboard 直接下載或複製基本報告，貼到團隊文件。現在報告的固定欄位仍用繁體中文，需要手動改標題和欄位才能交付。

## 實際結果

在 WorkLog.Ai 1.7.22 用英文的示範 Session 重現：

1. 把 Dashboard 語言切成 English，開啟 **Work reports**，選擇 **Week**。
2. 開啟 **Copy basic report**，查看 Markdown 預覽。
3. 關閉預覽，從 **Export → Download Markdown** 下載同一份報告。

預覽與下載內容一致。介面是英文、來源 Session 標題也保留英文，但系統產生的文件標題為 `# Work Intelligence 工作報告`，並包含「報告類型：週報」「期間摘要」「上一期比較」等固定欄位。

## 完成條件

- 基本報告的 Markdown 固定文字跟隨 Dashboard 語言。English 顯示英文標題、欄位和狀態文字，繁體中文維持現有用語。
- **Copy basic report** 的預覽、複製及下載，和 **Export → Download Markdown** 使用相同的語言與報告範圍。切換介面語言後，重新開啟或匯出的報告使用新語言。
- Session 標題、摘要、專案名稱、檔案路徑及來源引用保留原有內容。現有 JSON 匯出和未指定語言的呼叫維持相容。
- 用同一份合成報告驗證兩種語言，確認日期、統計和來源在兩版一致。

目前 [基本報告 Markdown 產生器] 的固定文字寫在 formatter；[報告複製入口] 已把語言傳給呈現版，基本報告入口目前沒有帶這個值。

~~~

## 主會話已定的
- 全產品規則：預設英文，除非有使用者用中文的證據；網頁以目前介面語言為準。
- 固定文字集中一份（中英同一張表），不在各處寫條件式；先列出所有產生 Markdown 或純文字的出口（報告、工作詳情複製、知識頁下載、CLI、給 Agent 的文字），同一根因的一起設計。
- 複製給人看的報告可能會拿掉來源編號（使用者還沒決定），設計要讓這個決定之後只改一處。

## 要做的
1. 先在基準上逐條重現現象；現況已經解決的部分講明。確認這個功能現在還需不需要、最小的形狀是什麼。
2. 查三個以上知名軟體怎麼處理同樣的問題（讀到官方文件或原始碼才算查證，其他標未驗證），說思路，不照抄。
3. 一份規格：式子在前；讀取路徑、索引、預算與回未查完的條件；REST、MCP、網頁各改什麼；錯誤與空結果；文字中英。能不加欄位、表、索引、設定就不加；要加先說明為什麼既有的不夠。
4. 不依賴產品新程式的真值函式與隨機歷史測試，在原型上零不符；列 8 個以上的錯版，每個都要變紅。
5. 成本：1,000 與 20,000 筆的 executions、rows、bytes、vmSteps；和現有同類讀取比。
6. 給實作者的邊界清單與提交切法（每個提交單獨能過）。

原型與測試放 `docs/experiments/w2-report-language/`。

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
- 不改產品檔與任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w2-report-language`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 報告語言 設計回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
