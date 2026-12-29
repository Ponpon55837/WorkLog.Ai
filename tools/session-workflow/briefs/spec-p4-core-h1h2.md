# 主幹修正：獨立審查的 H1、H2（先寫會紅的測試再改，式子先過模型）

## H1（這批造成的退步）決策改指到另一筆知識會無聲遺失
反例：A 有決策 D、知識 K1、K2；D 整理成 K1 → B 匯入 A → A 用 reviewSessionDecision 改成 K2（review_status 仍是 promoted）→ B 匯入 A。B 仍是 K1，衝突 0，之後向量相同，永遠不問。
根因：`knowledge_id` 分類為 ref，不計次、不比較。
同類：兩台把同一個決策指到不同知識；兩台各自接受同一個知識候選而得到不同知識，互匯三輪仍各持己見、零衝突。

建議式子：session_decisions 與 knowledge_candidates 的 knowledge_id 是人的判斷，要計次並比較；只有目標被永久刪除而清空不算修改。
- 計次：changed ⟸ NEW 非空 ∧ NEW ≠ OLD。
- 比較：兩邊都有值而且不同 ⟹ 內容不同，照向量判；一邊空 ⟹ 取有值的（目標還在才取）。
- 人主動撤回（改回待確認）也會清空，那是修改：用測試證明 review_status 有涵蓋到。

同根因：把所有標成 ref、place、local、derived、time 的欄逐一列出「人或 Agent 能不能單獨改它、改了別台該不該知道」。能單獨改而且別台該知道的，就不該不計次。整張表交回，並做成測試：之後新增欄位沒回答這一題就紅。

## H2（原本就有）工作兩台相同、只有收尾圖表不同時，較新的圖不會取代，也不列出
反例：A 以固定 completedAt 收尾一筆進行中的工作，附圖 → B 匯入 A → A 用同一個 key、同樣內容重新收尾，只換圖（工作向量不變，圖 A:1→A:2）→ B 匯入 A。B 仍是舊圖，衝突 0。
根因：project-data-diagram-sets.ts 把 outcome=skip（兩邊工作相同）也當成本機勝出。
建議式子：keepIds 只在 outcome 不是 update 也不是 skip 時成立；skip 時交給 verdictOf。
同類：決策與待辦的清單有沒有同樣把 skip 當成本機勝出，一起查。

有反例就回報，不要硬套。推在 claude/p4-core-model，推完回一句完整 SHA。
