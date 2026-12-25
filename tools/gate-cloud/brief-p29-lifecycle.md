# 任務：投影在刪除、遮蔽、還原、匯入、匯出、唯讀、升級時都站得住（#659，P2-9，雲端，只加測試）

輪次：p29-lifecycle 第 1 輪｜產品改動：無

不變式範圍：單點（只補測試；發現產品錯誤就停在重現，不修）

共用狀態：無（不改產品程式；衍生狀態是事實的純函式，框架的共用狀態已用模型窮舉並審過）

基準：fa06c42e581a0d450e2b005762accfffce2521d6
分支：claude/p29-lifecycle（從 origin/claude/exit-search-r9 的上述提交開）。
欄位讀者：不改回應欄位；引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

## 目的
路徑與搜尋兩個投影都接上產品了。現在把整個資料生命週期走一遍，找出「換一個情境投影就不等於事實」的地方，避免後面幾步才撞到。昨天就抓到一個：從 schema 46–56 升級時，舊 migration 呼叫的現行讀者讀了後面才加的欄位，整個升級中止。

## 要逐項給結論（已覆蓋：測試名與行號｜缺：補測試｜產品錯誤：最小重現）
1. **永久刪除**（專案、Session、知識頁、Knowledge）：同一交易後，每張投影表、FTS 表、略過與走訪表裡該 ID 的列數是 0；再匯入同一份資料後等於重建；其中一個投影版本較高時的行為。
2. **`db:redact`**：遮蔽後，執行時組成的合成標記在任何一張投影表、FTS、檔案的空閒頁都找不到。
3. **還原與還原預覽**：還原後讀取回「整理中」再收斂；預覽的唯讀連線不追、不寫。
4. **匯入**（兩條路徑）：匯入完、子行程結束後投影最終等於重建；匯入中途殺掉也一樣。
5. **匯出**：不含投影、佇列、狀態表；重建前後的匯出逐位元組相同。
6. **唯讀檔、磁碟寫滿、schema 較新**：讀得到、落後時說得出來、一個位元組都不寫。
7. **升級**：`tests/fixtures/upgrade/` 每個舊版檔（31–46）加上「每一種資料都有、每一種狀態都有」的內容（隱藏與稍後提醒的偏好、作廢、進行中、取代紀錄、審閱過的知識頁、壞 JSON、缺欄位）升到現在，都成功且投影等於重建。這一項最重要：請把「migration 裡會呼叫現行程式的地方」全部列出（`git grep` import），逐一判斷它在該版 schema 上讀不讀得到所有欄位，並寫一個測試讓以後再犯會變紅。

## 完成條件
- 新測試在 Node 26 與 Node 24 都通過（步數用 `it.skipIf(!vmStepsAvailable())`）；Windows 注意大小寫、檔案占用；不用固定埠；開正在使用的資料庫要設 `timeout`。
- 每個新測試至少一個錯版實際改壞變紅（不提交，單獨跑）。
- 既有測試能涵蓋就不要重寫；新增的測試檔全部加起來 60 秒內。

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
S/redesign/ruling-p28-search.md、S/redesign/ruling-p210-stress.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；工作記錄查詢 S/wi-q/s-p210.out。
前例：S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；測試與量測腳本用 `timeout` 包起來，結束後確認沒有留下行程。
- **開工第一步**：本檔提到的欄位、函式、檔案逐一在基準上核對（`git grep` 或實際 prepare）；不符的先列成表，依現況修正後再做。只有會改變結論的才停下回報。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔。只推 `claude/p29-lifecycle`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 生命週期 回報」：起訖 SHA；一句結論；總表；實際輸出；要主會話裁定的（每項附建議）；## 四問；## 同類；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`）；## 未查。
