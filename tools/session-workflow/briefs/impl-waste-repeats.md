# 任務書：同一次請求不重複問同一題（第三階段，#659，雲端）

輪次：waste-repeats 第 1 輪｜產品改動：有
不變式範圍：單點（同一個請求、同一份快照、同一句、同樣的值只問一次）
共用狀態：無（不新增跨請求的快取；答案只在一次請求內往下傳）
欄位讀者：無（資料表不加欄位、不加遷移）
先前 WI：S/wi-q/q-wrep-ctx.out、S/wi-q/q-wrep-rec.out、S/wi-q/q-wrep-kn.out
前例研究：S/redesign/research-dispatch-3.md；重複來源的顧問意見摘要在本檔
Agent 看得到的回應：不變

基準：claude/phase3-stack-8 的 a02246f93（用 `git rev-parse` 記下完整編號；它還會往前加，交回前 fetch 一次，用一般 merge 接上）。
分支：claude/waste-repeats（從基準開，只推這個）。S/ 開頭的檔案你讀不到，需要的都在本檔。

## 白話
新上線的白工守門量到：同一次請求裡，同一句查詢用同樣的值、在同一份資料上重複問了 133 次。最大的一筆是 Agent 找資料一次，同一列專案讀了 47 次。答案一定一樣，重複問只是浪費。

## 式子
```
重複(請求) = Σ over (句子, 值, 快照, 前面的寫入次數) of (次數 − 1)   目標 0
一個值在一次請求裡：讀一次 → 當參數往下傳；不用全域快取、不用跨請求的快取
刻意重讀（例如寫入前在鎖內重判專案）不算白工：快照或寫入次數不同，守門本來就不計
```

## 範圍（清單：`packages/storage/bench/call-sites/repeats.json`）
做：
| 入口 | 重複 | 線索 |
|---|---|---|
| searchForAgent | 47 | `search-documents.ts` 的 `projects` 暫存只活在每次 `prepareSearchFactReads`；每一筆命中都重建一次 |
| getAgentReviewContext、submitAgentReviewVerdicts、listAgentReviewRequests、requestAgentReview | 9、4、2、1 | `projectionStanding` 每個判斷各問一次 |
| agentReview.pending（規模檢查） | 執行 3→8、步數 L 1,290,402→3,867,420 | 三倍，很可能同一批待確認的 Knowledge 被數三次；目標不高於登記值，答案不變 |
| getSessionDetailForAgent | 8 | 連結、圖表、專案與本文各讀兩次 |
| getKnowledgePageContext、存頁與標記核對 | 6、3、3 | 引用檔案欄位、連結列、資料版本 |
| getReport、getReportSynthesisContext | 4、5 | 專案篩選條件重建三次 |
| getAttention | 清單上剩下的 | 收起的選擇讀兩次；`knowledge-page-reminders.ts` 同一個計數兩次 |
| runProjectionSlice、linkSessions、getSessionVoidImpact、applyMetadataBackfill、其餘單次 | 其餘 | 逐一 |
| 選了沒用到的欄位 6 句 | — | agent-review-service.ts（19 欄只用 1 欄）、report-service.ts 兩句、knowledge-context-pages.ts、knowledge-doubt.ts、search-scored-chunks.ts |
不做（另一條線 claude/context-cost 正在改）：getContext、finalizeSession、recall、searchKnowledge、searchKnowledgeForAgent 的重複；`project-repository.ts` 與 `projector.ts` 裡的函式本體不改，只在呼叫端把讀到的值往下傳。要改到才修得掉的，列出來留給疊合。

## 規格
1. 先盤點：每一筆重複的兩個呼叫點、為什麼會問兩次、值能從哪裡傳進去。把同一個原因的歸成一類，一類一個提交。
2. 修法是把讀到的值往下傳，或把兩個讀取合成一個；不加旗標參數、不加新的快取類別、不在物件上掛「目前請求」。做不到的停下說明。
3. 傳下去的值必須屬於同一份快照。跨交易、或中間有寫入的，照舊重讀，並寫明。
4. `repeats.json` 用工具更新，只減不增；查詢數、列數、步數不可以有任何一個案例變多。

## 驗收（貼實際輸出）
### #659 驗收清單
- [ ] 重複清單改前改後逐筆對照；剩下的每一筆寫原因
- [ ] 回應新舊逐字相同：上表每個入口各至少 300 次隨機資料（含暫停、作廢、分岔的 Knowledge、整理中的投影、同時有人寫入）
- [ ] `test:work` 與 scale S,M：登記、基準、現在三欄；L 級的 agentReview.pending 單獨量
- [ ] 錯版至少 8 個全部變紅：把值拿掉重讀（守門抓）、傳了別的專案的值、跨寫入沿用舊值、三倍計數放回去
- [ ] storage、server、mcp 全套 Node 26.15.1，storage 另跑 24.24.0；`pnpm run test:equivalence`（基準沒有 claude/p3-equivalence 時先 merge 它）；build、typecheck、lint、format:check、未使用匯出、整潔關卡

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。Node 26.15.1 與 24.24.0 從 nodejs.org 下載（核對 SHASUMS256.txt）；平常用 26，交回前 storage 全套兩版各跑一次（結果和基準比紅）（24 沒有 VM 步數，只略過步數斷言）。淺層複製先 `git fetch --unshallow`。先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。長指令放背景。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只推自己的分支，一般推送，不改寫已推的提交。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。S/ 開頭的檔案你讀不到，需要的都在本檔。
- 提交說明英文一句話開頭，結尾兩行固定為 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交裡不寫模型名稱（執行環境若自動加了，提交前換掉）。
- 登記檔（各種 baseline、known-violations）的數值不改；會變的列成表交回，由使用者核准。

## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# 同一次請求重複讀 回報」：結論與最後提交完整 SHA；驗收輸出；「## 四問」「## 同類」「## 規則層級」「## 主張分級」（實測／讀碼／前例／推論）「## 反例嘗試」「## 前例搜尋紀錄」「## 與前例的差異」「## 未查」「## 程式碼品質」。完成或卡住時用 send_message 通知派工會話一句話。

## 原則與證據
## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。

整潔關卡（收件時由程式檢查）：分支數 = 1 + 判斷的個數。改到或新增的函式，分支超過 15 而且比基準多就退回；要加功能，先把那個函式依職責拆開再加，拆開和加功能分成兩個提交。報告附上改到的函式改前改後的分支數與行數。不可以為了過關把一段程式切成沒有意義的小函式：每個拆出來的函式都要能用一句話說明它負責什麼。

## 程式碼品質（和功能一樣是驗收條件）

使用者原話：「派出的平行也要讓他們做好程式碼品質，不是只有寫好數學式、演算法、功能能用就叫做好」。

1. **一個函式只負責一件事**，能用一句話說明。新增或改到的函式以 15 個分支為上限（分支數 = 1 + 判斷的個數）；原本就超過的，這次改完不能更多，改到的檔案「超過 15 的部分加總」也不能增加。新規則要有自己的家（資料表的一列、一個階段），不是在最近的大函式再加一個 `if`。要在很長的函式裡加東西，先把它依職責拆開（一個只搬移、不改行為的提交），再加功能（另一個提交）。
2. **一種事情只有一種寫法**。動手前先找現成的函式、元件、查詢建構方式並沿用；同一段邏輯出現第二次就收成一份，不要複製改兩個字。
3. **放在對的地方**：照該資料夾既有的分層與檔案順序（repo 的 `.claude/skills/` 有後端、前端、程式排列的慣例，先讀對應的那幾份）。不要把新功能塞進已經超過 1,000 行的檔案，除非它本來就屬於那裡的職責。
4. **用框架與語言的正規做法**：Vue 用元件、props、插槽，不從父元件改子元件的樣式，不手動改畫面節點；TypeScript 不用 `any`、不用 `as unknown as` 蓋過型別；SQL 一律綁定參數。非得繞過時，寫明為什麼沒有正規做法，並在報告列出。
5. **沒用到的就刪**：被取代的程式、欄位、文字、測試一起刪，不留相容層。
6. **名稱說得出用途**；註解只寫程式看不出來的原因，數學式寫在它對應的函式上。推導過程與審查經過寫在報告，不寫進程式；連續 8 行以上的註解要在報告說明。
7. 不可以為了過關把一段程式切成沒有意義的小函式。判斷方法：拆完之後，下一條同類的規則有沒有明確的地方放。
8. 拆既有的函式要先證明行為不變：新舊並排跑差異 0，而且逐條植入錯誤都要變紅（只用隨機資料不夠，曾經 52 萬列差異 0 卻抓不到植入的錯）。比對走公開入口，不為拆分改測試。

整潔關卡：交回前自己跑，把輸出貼在報告（`<ts home>` 是裝了 typescript 的 repo 根目錄）：
```
git fetch origin claude/exit-gate-scripts && git show FETCH_HEAD:tools/session-workflow/tidy-check.mjs > /tmp/tidy-check.mjs
node /tmp/tidy-check.mjs <repo> <基準> <最後提交> <ts home>
```
有「變差」就先處理；確實不能拆的逐一說明理由。有「說明」的項目逐一說明。報告多一節「## 程式碼品質」：上面八點各一句，加上改到的函式改前改後的分支數與行數、淨增減行數。
