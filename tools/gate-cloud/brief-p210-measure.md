# 量測：投影在多行程、開機搶鎖、亂序大量改動下的實際表現（#659，P2-10）

輪次：p210-measure 第 1 輪｜產品改動：無

不變式範圍：單點（只量測與找錯；不改產品）

共用狀態：無（不改產品程式；衍生狀態是事實的純函式，框架的共用狀態已用模型窮舉並審過）

基準：fa06c42e581a0d450e2b005762accfffce2521d6
分支：claude/p210-measure（從 origin/claude/exit-search-r9 的上述提交開）。
欄位讀者：不改回應欄位；引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

## 目的
第二階段結束前要有決定紀錄。先把數字與壞情況量出來，之後收尾不用等。

## 要做的
1. **亂序的全文索引分段**：SQLite FTS5 在同一筆交易裡 rowid 沒有遞增時會多寫一段，累到 16 段會當場合併。已知模型：一個 500 筆的切片遞增 2 段、亂序 19 段，合併那片 411–476 毫秒（平常 31–44）。請用**產品程式**重現：20,000 筆 Session，亂序改 5,000 筆標題後追平，記錄每個切片的持鎖時間、段數、最長一片；也量「使用者讀取前試追」遇到合併時會等多久（預算 50 毫秒）。再試三種做法並量：切片內依區塊 id 排序後再寫、`automerge` 調小、不處理。**給建議，不改產品**；哪一種最少程式且最長一片 ≤ 100 毫秒。
2. **開機時別人握著寫鎖 6 秒**：行程開得起來、讀得到、說得出落後，鎖放開後不必再有寫入就會追平。沒有測試就在 `tests/` 補一個。
3. **整份重建**：1,000／20,000／100,000 筆，時間、最長持鎖、WAL 最高大小、重建中讀取的延遲、重建中另一個行程連續寫入時會不會永遠追不上。
4. **行程組合**：只有 MCP、兩個 MCP、API 加 MCP、API 中途被殺：停止寫入後落後量歸零要多久（以片數計），取鎖失敗的次數有沒有隨行程數暴增。用既有的 `tests/stress/` 工具，不另寫框架。
5. **匯入時**：觸發器開著匯入 S、M 規模資料的時間與記憶體，對照上一個整合點 4fe4da6a0633ca92b1add6edec40b4788691e6bc。

## 完成條件
每個數字至少跑 3 次取中位數，附最大值與機器核數；說明哪些是量到的、哪些是推論。可以重放的腳本放 `docs/experiments/p210-measure/`，每個腳本一分鐘內跑完或分段。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：第二階段對照：
- 投影 = 從事實重建：已覆蓋（session-paths、search-projection、projector 測試）
- 讀者狀態與試追：已覆蓋（projector-read-gate 測試）
- 本任務的主題：缺（本批）
S/redesign/ruling-p210-stress.md、S/redesign/advice-p210-stress.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；工作記錄查詢 S/wi-q/s-p210.out。
前例：S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；測試與量測腳本用 `timeout` 包起來，結束後確認沒有留下行程。
- **開工第一步**：本檔提到的欄位、函式、檔案逐一在基準上核對（`git grep` 或實際 prepare）；不符的先列成表，依現況修正後再做。只有會改變結論的才停下回報。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔。只推 `claude/p210-measure`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 多行程量測 回報」：起訖 SHA；一句結論；總表；實際輸出；要主會話裁定的（每項附建議）；## 四問；## 同類；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`）；## 未查。
