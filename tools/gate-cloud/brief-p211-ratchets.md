# 任務：第二階段的防倒退檢查與升級小檔進 CI（#659，P2-11，雲端，只加測試與 CI）

輪次：p211-ratchets 第 1 輪｜產品改動：無

不變式範圍：單點（只加檢查；不改產品程式）

共用狀態：無（不改產品程式；衍生狀態是事實的純函式，框架的共用狀態已用模型窮舉並審過）

基準：fa06c42e581a0d450e2b005762accfffce2521d6
分支：claude/p211-ratchets（從 origin/claude/exit-search-r9 的上述提交開）。
欄位讀者：不改回應欄位；引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

## 目的
後面幾步每一步都會動到讀者。先把「不准倒退」寫成程式，之後就不靠人記得。

## 要做的
1. **JSON 欄讀取的棘輪**：產品程式（`packages/storage/src`）裡 `json_each`、對事實欄位的 `JSON.parse`／`json_extract` 的清單與允許表，等於今天的現況，只能變少；`projector/` 底下除了解析共用件不得出現。先看既有的允許表寫法（視窗登記、索引讀取登記），沿用同一種，不另創格式。清單的鍵用檔案加函式名，不用行號。允許表要有「變少時必須更新」的檢查，也要有「掃到的集合不是空的」的檢查。
2. **讀者不得呼叫投影表以外的舊路**：`search_paths` 的讀者清單同樣登記（另一位實作者正在移走其中一個），變少時更新。
3. **舊檔升級進 CI**：現在真實舊檔的升級量測只在最大規模跑，昨天的升級錯誤因此差點漏掉。用既有的 `packages/storage/bench/upgrade-scale.bench.mjs --tier=S --variants=W --runs=1` 在既有的 CI 工作裡加一步（一般分支推送就會跑，兩分鐘內），失敗要擋。不新增工作流程檔；說明加在哪個 job、為什麼、多花多久。
4. **每個投影抽樣比對**：S 規模資料跑完後，既有的 doctor 抽樣檢查回 0 筆不符；若已經有就指出在哪裡。

## 完成條件
- 每項檢查都實際改壞一次確認變紅；`pnpm test` 相關檔、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 通過。
- CI 的改動用 `node` 或現有工具檢查語法；本機照該步驟的指令實跑一次並附時間。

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
S/redesign/ruling-p210-stress.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；工作記錄查詢 S/wi-q/s-p210.out。
前例：S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；測試與量測腳本用 `timeout` 包起來，結束後確認沒有留下行程。
- **開工第一步**：本檔提到的欄位、函式、檔案逐一在基準上核對（`git grep` 或實際 prepare）；不符的先列成表，依現況修正後再做。只有會改變結論的才停下回報。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔。只推 `claude/p211-ratchets`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 防倒退檢查 回報」：起訖 SHA；一句結論；總表；實際輸出；要主會話裁定的（每項附建議）；## 四問；## 同類；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`）；## 未查。
