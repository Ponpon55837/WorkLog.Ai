# 雲端紅隊：開工脈絡說出「還有幾筆相關」，且相關知識不被擠到 0 筆（設計與原型）

輪次：context-omission 紅隊 第 1 輪｜產品改動：無

不變式範圍：全部（開工脈絡 work_get_context、work_recall、work_search 每一個「取前幾筆就停」的相關清單）

基準：78e9411f5cd86fe752312747dc6e4c706585c9a2（GitHub 分支 claude/exit-p2-b5-r6）

你是獨立紅隊：先照規格做一個拋棄式原型，再用自己的真值找錯。不推送產品改動。S/ 與 redesign/ 的檔案你讀不到，需要的都寫在這裡。

第三階段前置（根因 R3：上限用視窗截斷）。欄位讀者：`git grep -nE "RELEVANT_LIMIT|reserveKnowledgeSlots|addOmission|knowledgeHint|moreIds|SELECT \*" -- packages apps tests` 列全。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；本題只碰排名之後的取捨與回答。
不做前例研究：理由：設計已讀過 MCP 規格的錯誤與分頁、GitHub REST 搜尋與 GraphQL 分頁、Agent 工具寫法指南的原文，本輪只驗證。
共用狀態：無（只讀，不改資料）。

第三階段對照（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md）：
- 被省略的相關紀錄要看得出來：本輪驗證

## 已重現的問題
只帶 task 開工：15 個相關 Session 加 12 筆相關 Knowledge → 各顯示 5 筆，其餘 17 筆連數量都沒有。30 個相關 Session 加 12 筆相關 Knowledge → Knowledge 顯示 0 筆，還回「No Knowledge text matched this task」，與事實相反。
根因：context-recall-service.ts 先取 Session 與 Knowledge 共用的 20 筆視窗，再各切前 5 筆，切掉的沒有呼叫 addOmission；reserveKnowledgeSlots 只保留路徑命中的。

## 規格（逐一試著打破）
```
n_t = |ranked_t| − shown_t（t＝Session、Knowledge；在篇幅裁切之後計算；ranked 是已排序的全部命中）
候選_K = min(5, |ranked_K|)，不受 Session 數量影響
knowledgeHint 出現 ⟺ |ranked_K| = 0 ∧ 沒有路徑命中
標題筆數 k = min(n, floor((B − F) / w))，B＝現有篇幅上限，不提高
讀法：Session 用 work_recall，Knowledge 用 work_search_knowledge（有游標）
work_recall、work_search 被上限切斷時，回同一個 n 與讀法
```
MCP 固定閱讀量 36,900 字不得提高（欄位自帶讀法，不寫進工具說明）。

## 逐項
1. ranked 真的是全部命中嗎？找出所有在排名之前就截斷的地方（候選預算、chunk 上限、篇幅）；截斷時 n 只能是「至少」，回答不能說成確數。
2. 命中只共用一個常見詞的無關紀錄時，n 會不會大到沒有意義？要不要用既有的相關度門檻；不加新門檻的話，說明 Agent 會被誤導多少。用 200、2,000、20,000 筆量。
3. 保底 5 筆會不會把更相關的 Session、路徑命中的指標、目前的待處理擠掉？隨機 1,000 組，用自己寫的真值核對「每一筆不是顯示、就是算進 n」。
4. 索引還在建、落後或被略過時，n 與 hint 的說法。
5. 遮蔽、作廢、別專案、已封存的紀錄有沒有被算進 n；n 會不會洩漏未追蹤專案的存在。
6. 成本：work_get_context（帶／不帶 task 與 paths）、work_recall、work_search 改前改後的 executions、rows、bytes、vmSteps、毫秒，1,000 與 20,000 筆。
7. 回應字數：三種情境改前改後；最大的情境不能超過現有上限。
8. 自選 8 種錯版（例如用 20 筆視窗內的數量當總數、在裁切前計算、hint 只看顯示的筆數），說明哪個測試會變紅。
9. 列出要改的既有測試與會動到的凍結帳本（只列）。

- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在基準跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 原則與證據
照 S/redesign/brief-principles.md 的內容（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。盤點：S/redesign/research-agent-friction.md。

## 資源與固定規則
- 資源：可跑測試：需要原型與量測。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 120 分鐘內。
- 原型與測試檔推到你自己的分支 claude/p3-context-omission 的 docs/experiments/p3-context-omission/（patch 形式，不直接改產品檔）；其他分支不推。不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。
- 提交訊息英文；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 開工脈絡的省略」：第一行「H <n> M <n> L <n>」與結論（照規格實作／修規格後實作／停止）；每個發現的主張、位置、重現、最小修法（優先刪除或簡化）；逐項結果；修正後的規格與提交切法；「## 四問」（根因、同類、公式、有沒有動測試）；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。
