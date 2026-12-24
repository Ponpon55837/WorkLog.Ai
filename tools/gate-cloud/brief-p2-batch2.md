# 紅隊：熱點、兩個有界讀取、報告來源異動（#659，P2-6 b/c 與 P2-7）

輪次：p2-batch2 實作紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審下列七個提交；三件的設計都已由各自的紅隊用原型打過，H0 M0）

共用狀態：無（讀者只讀；試追、狀態與戳記用已審過的共用件，本檔第 4 項另驗戳記）

基準：41668b4edcc8eb2b8eb199bdf9245becb695167a
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-p2-r6。要審最後七個提交，起點是 b3fe0105691060bc88cc55040170e19a1df7e3e5：
- 熱點：e06e9a63（讀者、排名索引）、af065ba4（網頁提示）
- 有界讀取：dab7f234（連結頁與時間線）、e7d677b3（相關未結項）
- 報告來源：f8b20c87（戳記）、5d8c2c2d（報告三態）、41668b4e（知識頁）

## 要打破的主張
```
熱點
  全期檔案   = path_stats 每個專案依 (次數, 失敗, 最新, 路徑) 取前 N 再合併；步數 ≤ 12·N·專案數 + c，與歷史量無關
  期間檔案   = 該期間的 Session 自己的列分組；≤ 60·R + c        目錄 = 同一批列，一個 Session 在一個目錄只算一次；≤ 120·R + c
  回報 complete ⟹ 答案 = 直接從 sessions 算；不可讀 ⟹ 不讀投影表；預覽的每一筆在同一快照的事實裡存在、未作廢、同專案
有界讀取
  連結頁一頁最多檢查 max(limit, 2,000) 個候選；頁數 = ⌈N / K⌉；讀到底不漏不重
  相關未結項 = 範圍內最後到達的 2,000 筆合格 pending；合格數 ≤ 2,000 時答案和起點相同；成本 ≤ c₂·(W+1) + c₃·略過數
報告來源
  content_seq 只在 11 個內容欄或 voided_at 真的改變時 = 目前計數器；changed(s) ⟺ content_seq(s) > R，R = 報告開始讀的那一刻
  沒有 R ⟹ 「無法確認」，不說沒變；匯入的摘要不帶別台的 R
  知識頁：來源改了 ⟺ MAX(receipt_revision, content_seq) > known
```

## 必做
1. **獨立真值**：不用提交裡的真值程式。自己的寫法直接從事實算熱點三種、相關未結項、報告三態，走產品的寫入入口跑隨機歷史（含作廢、還原、永久刪除、改名、停止追蹤、匯入、兩台電腦往返、時鐘偏差）至少三萬步；讀取時投影隨機停在五種狀態。
2. **和起點比**：同一份資料，兩個建置對同一查詢的答案；每種差異列一個例子並分類（修正／規則不同／錯誤）。特別查熱點在期間與目錄的次數差異。
3. **成本**：磁碟上的檔，1,000／20,000／100,000 筆 Session：各讀法的步數與時間、排名索引讓寫入（背景套用一筆 Session）多多少、檔案大多少。有與沒有 ANALYZE 都走該走的索引。
4. **戳記**：自己列出所有會寫 sessions 的敘述，逐一看 content_seq 該不該動；升級、還原備份、匯入、遮蔽、永久刪除後的值；同一交易多次寫；手寫 content_seq 被擋。匯入把正在讀的請求寫成完成時的先後。
5. **排在一起**：七個提交疊合時由主會話解過衝突，找接縫錯誤：遷移 77 從 46、67、76 升上來都一樣；報告的 completeness 與熱點風險；年報在投影重建中時的內容；MCP 說明改成「有 nextCursor 就繼續翻，不論狀態」後，照字面實作的 Agent 會不會無限迴圈或提早停。
6. **網頁**：熱點提示四種原因、報告來源提示五種原因，在 360、768、1440 寬、亮暗、中英各看一次截圖；離開畫面後不再重問。
7. **既有測試的改動**：逐一看這七個提交改了哪些既有斷言，指出任何一個變寬鬆的。特別看 upgrade-samples 的 migration 68、review-mf1-link-candidates、session-links-page、answer-snapshot。
8. **測試有沒有牙齒**：自選 8 種提交說明裡沒有的錯法實際改壞（`timeout 120` 包起來），看哪個測試變紅。

## 已定案，不當成發現
超過 20 個檔的 Session 不進熱點統計；落後時計數可能有出入但標 pending；全期目錄熱點沒有變快；超過 2,000 筆未結項時改依到達順序；改回原樣、還原、遮蔽過的來源也會列出；升級前的報告標「無法確認」；工作量帳本、規模上限與答案差異登記在這個尖端是紅的（等專案擁有者核准）；整套測試由主會話驗收；開發中資料庫已在 77 版的不補欄。

## 必讀清單
packages/storage/src/hotspot-repository.ts、projector/session-paths.ts、projector/read-gate.ts、query/link-candidates.ts、outstanding-item-service.ts、report-source-states.ts、report-presentation-service.ts、schema-migrations.ts 的 77、knowledge-page-progress.ts；apps/mcp/src/agent-resources.ts 的 COMPLETENESS_RULE；tests/storage 的 hotspot-projection、related-pending-window、link-candidate-limit、session-content-seq、report-source-*、knowledge-page-source-order。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（各實作者的測試與錯版）：五種狀態、500 步隨機歷史、9＋11＋10 個錯版；缺：本檔第 1（獨立真值）、2、3、5、6 項。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 120 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 p2 第二批」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
