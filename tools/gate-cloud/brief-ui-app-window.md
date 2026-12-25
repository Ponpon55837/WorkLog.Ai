# 設計研究：桌面 App 自己的管理視窗換成新介面（先做預覽，雲端）

輪次：ui-app-window 第 1 輪｜產品改動：無

不變式範圍：單點（只重排 App 視窗的畫面；主程序、IPC 與每個操作的結果不變）

共用狀態：無（這輪只有對照表、模型、補丁與測試，不合併產品程式）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/ui-app-window（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者與寫入者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

## 背景
工作介面是從 App 開到瀏覽器，已經有定案的新樣子。App 自己的視窗（`apps/desktop/src/renderer/repair/`）目前只排了改成深色。使用者要它一起調整，而且規矩是**先看預覽，同意後才改產品**。

## 使用者已定的（逐條遵守）
- 只有深色，墨藍配色；和定案畫面是同一套產品，不另創風格。定案畫面：`git fetch origin claude/exit-gate-scripts`，tools/ui-preview/workbench.html，用瀏覽器實際打開看過、量過。
- **所有現有功能都保留，一個都不能少。** 先做盤點表再畫。
- 整頁的操作固定在上方，不放在長度會變的內容後面：清單塞到 200 筆，按鈕位置不變。
- 看得懂的操作用圖示，一定有 title 與 aria-label；確認、對話框主按鈕、危險操作保留文字。
- 其餘操作放直的三個點，沒有文字也沒有箭頭，每個項目都有圖示。
- 下拉選單用原生 select 加現代樣式。切換項目時內容區不跳動。最小字級 13。
- 第一性原理、不疊床架屋、不重造輪子：先用瀏覽器內建能力，再用現有的東西，新增要寫為什麼。這個視窗現在沒有用 Vue；要不要改由你比較後建議，預設維持現狀。

## 主會話補充
- 可參考施工圖 `git fetch origin claude/ui-plan`，66c34558d416311436aad87524bc82921e55374a 的 docs/experiments/ui-plan/（tokens、components、risks 第 4 節）。
- 還原備份前的預覽（#568）正在另外實作，它會在「比較中」加文字與取消，並在確認時列三個數字；版面要留位置。規格：`git fetch origin claude/w2-restore-preview`，docs/experiments/w2-restore-preview/README.md。
- 這個視窗也是服務起不來時的救援畫面：任何改動都不能讓它依賴服務、網路或外部字型。


## 要做的
1. 功能盤點表：每個分頁、狀態、按鈕、對話框、錯誤與空白畫面一列，寫明檔案與行號、在新版的位置。包含：服務啟動中、失敗、埠被占用、資料庫風險、版本更新、語言、開機啟動、診斷、舊版停用。
2. 看三個以上知名桌面軟體的設定或狀態視窗怎麼安排（讀官方設計指南或原始碼），說思路與取捨，不照抄。
3. 一個可操作的預覽：單一 HTML 檔 `docs/experiments/ui-app-window/preview.html`，合成資料，不連外部資源；分頁、選單、對話框、設定 Agent 的預覽變更、還原流程都能點。中英文都能切。上方放一個只給預覽用的狀態切換（正常、啟動中、失敗、要更新、清單 200 筆）。
4. 截圖：現況與新版各狀態並排，視窗預設大小、最小大小與放大各一組，deviceScaleFactor 2。
5. 自動檢查腳本：沒有水平捲動、200 筆時按鈕位置不變、每個圖示按鈕有名稱、對比達 4.5、鍵盤能走完設定 Agent 與還原兩條流程、同一個 class 名稱沒有兩種用途。
6. 施工圖：檔案逐個寫留、改、刪與行數；提交切法；要改的測試與理由；Windows 與 macOS 要在 CI 或實機看的項目。
「成本」以畫面為準：清單 200 筆時切換分頁的時間，現況對新版。


原型、模型與測試放 `docs/experiments/ui-app-window/`；產品改動只以 `.patch` 附上，不提交到產品檔。檢查腳本的輸出另存 `check.out`。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：第二階段對照（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md，你讀不到，結論在此）：
- 桌面 App 視窗的行為：已覆蓋（tests/desktop-core 的 renderer 測試）
- 本任務的主題：缺（沒有新版面的設計）
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-ui`、`worklog-code-layout`。
- 不改產品檔與任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/ui-app-window`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# App 視窗 設計回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
