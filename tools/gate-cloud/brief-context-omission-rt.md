# 雲端紅隊：開工脈絡說出還有幾筆相關、怎麼讀（#576）

輪次：context-omission 第 1 輪｜產品改動：無

不變式範圍：全部（開工脈絡 work_get_context、work_recall、work_search 每一個「取前幾筆就停」的相關清單）

共用狀態：無（只讀，不改資料）

基準：caffc8d854f155c7d05b699fddedc46c471aba0d（GitHub 分支 claude/context-omission；起點 2c17a44c054b96f07574ef80af63fdad591afe55，四個提交）。

你是獨立紅隊，只找錯，不修產品。S/ 與 redesign/ 的檔案你讀不到，需要的都寫在這裡。設計階段的模型在 `origin/claude/p3-context-omission` 的 docs/experiments/p3-context-omission/，可以讀，但真值要自己另寫。

第三階段（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md）：根因 R3，上限用視窗截斷，讀者分不出「被省略」與「不相關」。
欄位讀者：不增減欄位；`git grep -nE "countMatched|matchedByRelevant|floorPerType|recallOmitted|omitted|SELECT \*" -- packages apps` 自己列。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；都不影響。
不做前例研究：理由：設計階段已查過，本輪只驗證實作。

## 規格
```
left_t = |ranked_t| − |ranked_t ∩ 整份回答已顯示的 t|（每次裁切後重新推導；t＝Session、Knowledge；不逐步加減）
候選_t 至少 min(5, |ranked_t|)，兩類同一條公式
只因保底而出現的紀錄先於待處理讓位，每類至少留 1 筆
high_t = left_t 中覆蓋率 ≥ 0.5（既有門檻，不加新門檻）的筆數
approximate ⟺ 讀取不完整 ∨ 查詢詞被切
knowledgeHint ⟺ 讀取完整 ∧ 查詢詞未被切 ∧ |ranked_K| = 0 ∧ 沒有路徑命中
標題每個清單最多 3 筆，且放得進現有篇幅上限（上限不提高）
讀法：work_recall types ["session"]／["knowledge"]（新參數，必要：沒有別的讀法讀得回來，已實測）
work_recall、work_search 被上限切斷時回同一個 omitted
```

## 要攻的地方
1. 自己寫真值（用自己的搜尋與覆蓋率計算，不呼叫產品函式），隨機至少 1,000 組，兩種語言、不同篇幅上限、有無路徑、有無專案慣例、過時與待確認的知識：逐項比對省略數、high、approximate、兩類至少一筆、標題最多三筆、總長度不超過上限。
2. 照回答給的讀法真的去讀：能不能讀到每一筆被省略的紀錄；讀法本身又被上限切斷時，讀者知不知道、下一步怎麼做。
3. 同一筆出現在兩個清單、來源與知識互相取代、接續的工作、作廢的紀錄：有沒有重複計算或漏算。
4. 篇幅很小（最低上限）與很大時：裁切會不會無法結束、超出上限、把待處理或專案慣例擠掉；`servedLength` 每次都重新推導，最壞情況的時間。
5. 沒有任何比對、索引讀不到、查詢詞被切、只有路徑命中：提示有沒有說錯。
6. 排名結果有沒有被改變：起點與基準對同一組查詢，前 5 筆的順序與內容除了保底補上的以外應該相同。
7. 成本：脈絡、recall、search 在 1,000、5,000、20,000 筆，和起點交錯各 20 次，比 executions、rows、bytes、vmSteps、毫秒；尤其是命中很多筆時保留全部命中的記憶體。`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與 `TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M` 的紅，逐條判斷是規格的直接結果還是退步，列成表（案例、登記值、上限、現在、差多少、原因）；這張表會送去核准，數字要能重跑。
8. 改過期望值的既有測試逐條判斷。自己造至少 10 個錯版，列出沒變紅的。
9. MCP 說明文字：只看說明，Agent 會不會用 types；固定閱讀量不超過 36,900 字。

每個 H／M／L 都要有最小反例、可重跑指令、使用者會看到什麼，並在起點與 1.7.36（main 0c4533f3bdf522a2da1a3b12ace4909ac6e0f304）各跑一次，說明是原本就有還是這次造成。先試著推翻自己。沒有錯就說沒有，不要湊數。

## 四個自查問題（逐題回答）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md 的內容（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，互相獨立的部分平行跑，總計 120 分鐘內。不跑完整套件。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。腳本放未追蹤檔案，關鍵的全文貼進回報。
- 不查敏感資訊遮蔽的程式；碰到就跳過，不要在回報裡描述。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 開工脈絡省略 紅隊報告」：第一行「H <n> M <n> L <n>」與一句結論；每個發現的位置、反例、影響、最小修法；隨機組數；成本與登記值的表；錯版表；「## 四問」「## 同類」（附 git grep 指令）「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
