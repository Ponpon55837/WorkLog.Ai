# 先問要不要做：召回的檔案路徑比對還會不會隨歷史變慢（#659，P2-8 8.3）

輪次：p28-tails-need 第 1 輪｜產品改動：無

不變式範圍：單點（只判斷要不要做；不改產品）

共用狀態：無（不改產品程式；衍生狀態是事實的純函式，框架的共用狀態已用模型窮舉並審過）

基準：fa06c42e581a0d450e2b005762accfffce2521d6
分支：claude/p28-tails-need（從 origin/claude/exit-search-r9 的上述提交開）。
欄位讀者：不改回應欄位；引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

## 目的
計畫裡有一張「路徑段尾表」，讓召回用檔案路徑找紀錄時不必掃同檔名的全部歷史。那是搜尋索引改成投影**之前**定的。現在 `session_paths`、`path_stats` 都在了，請重新判斷要不要做；能不做就不做，能用現有的表就不加表。

## 要做的
1. 列出 `search_paths` 現在的每一個讀者（`git grep -n search_paths`、`idx_search_paths_basename`），各自讀什麼、成本隨什麼成長。`hotspotHints` 正由別人改讀 `session_paths`，當成已移走。
2. 用產品程式量：1,000／20,000／100,000 筆 Session，召回帶 1、10、100 條路徑；兩種資料：一般專案、同檔名很多的專案（例如 `index.ts` 占一成）。記步數、毫秒、佔整個召回的比例。
3. 三種做法各自做成實驗並比對答案（隨機查詢 2,000 次，和現行答案逐筆比，差異分類）：
   a. 不做；b. Session 那一半改讀 `session_paths`（規則是前後綴或段尾比對，說清楚能不能用現有的鍵與索引表達）；c. 段尾表：每條路徑的每個段尾一列，上限 64 段、4,096 位元組。
4. 給出判斷式：`做 ⟺ …`，代入量到的數字。若結論是不做，寫出什麼時候要重開；若是 b 或 c，給最小的改法、會刪掉多少舊程式、索引大小增加多少。

## 完成條件
實驗放 `docs/experiments/p28-tails-need/`，可重放；每個錯版（漏比對、多比對）至少一個實際變紅。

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
S/redesign/ruling-p28-search.md、S/redesign/ruling-p2-path-tails.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；工作記錄查詢 S/wi-q/s-p28.out。
前例：S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；測試與量測腳本用 `timeout` 包起來，結束後確認沒有留下行程。
- **開工第一步**：本檔提到的欄位、函式、檔案逐一在基準上核對（`git grep` 或實際 prepare）；不符的先列成表，依現況修正後再做。只有會改變結論的才停下回報。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔。只推 `claude/p28-tails-need`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 段尾表要不要做 回報」：起訖 SHA；一句結論；總表；實際輸出；要主會話裁定的（每項附建議）；## 四問；## 同類；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`）；## 未查。
