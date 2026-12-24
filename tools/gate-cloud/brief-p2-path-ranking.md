# 研究：路徑相關度排名換索引，答案能不能不變（P2-8.3 開工前）

輪次：p2-path-ranking 研究 第 1 輪｜產品改動：無

不變式範圍：單點（只研究召回與搜尋裡「路徑」這一項計分的候選與排名）

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-feedback。

欄位讀者：本輪不改欄位；引用程式時用 git grep 附位置，含 SELECT * 的查詢要另外標出。

目的：計畫原本要讓召回與搜尋的路徑計分改讀新的 `session_paths` 表。那張表只有整條路徑的雜湊索引（key_hash、exact_hash）與按 Session 的順序，查不到「檔名相同」「後綴相同」「中間幾段相同」。定案方向是**答案不變優先於搬表**。請把可行做法比完，讓實作者開工時沒有未決問題。**不寫產品程式。**

## 要回答
1. 現況：召回（recall／get_context）與搜尋的路徑計分，每一種命中形式（相等、檔名、後綴、前綴、中間段）的精確定義、分數、SQL 與現在用的索引或掃描、上限（`search.weightedReferences`、`search.weightedPaths`）、對應的 scale 已知違規。附行號。
2. 可判定的定義：寫出「路徑 p 對查詢 q 的命中與分數」一條函式，並列出每一種形式的最小例子。
3. 候選做法至少比四種，在同一份合成資料（S、M、L 三種大小，最熱檔名占很大比例）量步數、讀到的頁、列、索引大小、每次寫入多出的成本：
   a. 留在現有 `search_paths`（由搜尋投影擁有），只補索引；
   b. 反向路徑字串（或反向段）的一般索引，把後綴變成前綴範圍；
   c. 檔名鍵（base key）加後段過濾；
   d. 每一段一列的倒排；
   e. FTS5 trigram（基準若已有可重用的就用它）。
   每一種都要說明熱門檔名（例如 index.ts 出現在上萬筆 Session）時怎麼有界，以及被切掉時能不能正確標成不完整。
4. 用逐列真值比對：隨機資料至少 5 個種子，答案與排名和現況完全相同；每種做法至少一個會變紅的錯版。
5. 建議一種，附翻轉條件；列出它會消掉哪些已知違規、消不掉的歸哪一階段；對 P2-8.1、8.2、8.4 有沒有影響。
6. 和計畫下文不合的地方逐項列出。

合成腳本與輸出全文放在最後回覆裡，讓別人能重跑；不要推送。單支腳本約一分鐘內跑完。

## 前例
起點 S/redesign/research-prior-art-gaps.md（你讀不到，不影響）；本輪另做外部研究，至少兩個領域（程式碼搜尋引擎的檔名與路徑索引；資料庫的後綴、子字串索引），附原始來源網址，說明哪些做法不能照抄。

## 計畫原文（和基準或上面的定案不合時，以基準與定案為準）
### P2-8 Search on the framework; Session text search

1. `search` projection replaces `syncIndex`; `search_dirty` triggers removed; `SEARCH_FIELDS` and its coverage test (#527, #638, #582). Equivalence: `recall`, `relatedWork`, `knowledge.search.compact`, `sessions.list (query)` equal, with ledger entries only for fields that were not indexed before (each with its issue).
2. A token-rule or field change is now a `version` bump of the projection (G5a). The test: bump the version in a scratch build, open the database, the projection rebuilds and the old build beside it stops writing it (G5c, two builds through the base-ref mechanism).
3. Recall's path ranking moves from `search_paths` Session rows to `session_paths`, last, behind its own equivalence case and `pnpm test:retrieval-quality` (hit@5 and MRR not lower than base).
4. **Conditional (A2.7)**: only if the Phase 1 bench case "Sessions list with a query that matches nothing" grows more than 3× from S to L. Then: an FTS5 trigram projection over Session title and summary (`session_text_fts`, `tokenize = 'trigram'`), used to find candidates for queries of three or more characters, with the existing `instr` check kept as the final filter on the candidate rows only; shorter queries keep the scan under its caps and report `partial` when capped (A1.3). The ledger must show zero `new_dropped` against the substring truth — substring semantics are the reason FTS was rejected before. If the case does not grow, this step is skipped and the notes say so with the numbers.


## 原則與證據
S/redesign/brief-principles.md 的重點：從根因出發、能用公式就用公式、其次已知演算法並寫成本、不疊機制、能刪就刪、不為過關動測試、結果如實。S 開頭的檔案你讀不到，需要的內容都在本檔。
依據：S/redesign/advice-p2-reader-scope-disposition.md（M2）、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；工作記錄查詢 S/wi-q/s-p2map.out。
第二階段對照：
- 路徑計分的答案：已覆蓋（等價工具的召回與搜尋案例）；熱門檔名下的上限與不完整標示：缺，本研究給案例

## 固定規則
資源：可跑測試：只用合成資料，跑自己寫的小腳本與必要的 `pnpm build`；Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。
不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。外部查詢不含專案名稱或使用者資訊。總計 2 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端研究 p2-path-ranking」：先一句結論與總表，接著逐題；另含 `## 根因`、`## 主張分級`（實跑／讀碼／文獻／推論）、`## 反例嘗試`、`## 與前例的差異`、`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）、`## 同類`、`## 測試`、`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）、`## 未查`、腳本全文。
