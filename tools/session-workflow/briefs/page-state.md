# 任務書：每張知識頁的狀態寫入時就記好（第三階段卡 7＋11，#659，雲端）

輪次：page-state 第 1 輪｜產品改動：有
不變式範圍：全部（每一個判斷「這張頁要不要更新、之後有幾筆新工作」的讀者：收尾提醒、開工脈絡、頁上下文、頁清單、摘要、審查完成頁）
先前 WI：S/wi-q/q-page-rec.out、S/wi-q/q-page-ctx.out（已看過）
前例研究：S/redesign/research-p3-derived.md、S/redesign/research-prior-art-gaps.md
盤點：S/redesign/research-p3-derived-inventory.md（和本項有關的查詢附在下面，請在基準上重跑並逐一處置）
盤點處置：PAGE-CALC、PAGE-WRITE、PAGE-HUMAN、SESSION-WRITE、LINK-WRITE、PROJECT-WRITE、IMPORT-DYNAMIC 就是這一項；ATTN-SOURCE-WRITE、ATTN-CALC、ATTN-HUMAN 只交出等待列，清單是下一張卡；TRUST-CALC、TRUST-STORED、TRUST-BREADTH、KNOWLEDGE-WRITE、FEEDBACK-WRITE、FEEDBACK-LIVE 屬於 claude/knowledge-latest，不改；RECEIPT、SELECT-STAR、APPLIES-IN、APPLIES-SCAN、APPLIES-WINDOW、APPLIES-NORM、ATTN-NOW 不影響。
設計紅隊：S/redesign/rt-page-freshness-design.md（最終規格 H 0 M 0）；裁定 S/redesign/ruling-page-state.md、S/redesign/ruling-page-reminder.md（要點全在下面）

外部前例裁決 S/redesign/ruling-external-prior-art-659.md：3.2「有效與去重先於結果上限」→ 本任務補（待更新的頁先判斷、排序，再取前 10 張）；3.3「投影失敗不得當作完成」與「增量等於重建」→ 本任務補（每個讀者在落後、重建中時回「整理中」；隨機歷史比對重建）。

基準：cfbf1cad2225f3ff000ca218b19987f73acf9f7f（GitHub 分支 claude/phase3-stack，遷移 78、79、81；80 與 82 已分給別的分支，你用 **83**）。
分支：claude/page-state（從基準開，只推這個分支）。
素材：設計報告全文在 claude/exit-gate-scripts 的 tools/session-workflow/briefs/page-state-design-report.md；原型 claude/page-freshness-proto aa7156b3022de4000253007afcaf323882a5b974（三個提交；可以搬用，但要照下面的裁定改）。S/ 開頭的檔案你讀不到。

## 裁定
```
可讀      = 未作廢 ∧ 不是開工紀錄；R = 專案的可讀工作數
seen(p)   = 位置之前的可讀工作 − late(p)          late(p) = 其中晚到或重新相關、要這張頁再看的
待更新(p) ⟺ 有請求 ∨ 來源要核對 ∨ seen(p) ≤ R − 3
收尾提醒  ⟺ ∃p 有請求 ∨ ∃p 位置(p) < T             T = 第三新的可讀工作；只查事實，不看投影
R 由 r 變 r′ ⟹ 只翻動 seen 在 (r−3, r′−3] 之間的頁
```
照設計報告「最終規格」做，和原型不同的地方：
1. **「最近存」用存檔時間，不用 `updated_at`**：送出更新請求也會改 `updated_at`，頁會跳到清單最前面，「最久沒存的先」也排錯。存檔時間 = 目前版本在 `knowledge_page_versions` 的 `created_at`，沒寫過的頁用建立時間。存在狀態列，清單照狀態列的（saved_at, walk_seq）續讀；投影讀不到時照讀取閘回「整理中」，不用另一種順序頂替。只為清單在 `knowledge_pages` 加的兩個索引拿掉。先寫紅的測試：送出請求、取消請求、改標題都不改變清單順序。
2. **等待表叫 `knowledge_page_waiting`**，每頁一列，理由互斥（請求 0、來源要核對 3、新工作 4）；`knowledge_waiting` 是 claude/knowledge-latest 的，不要共寫。欄位形狀和它一致（project_id, reason, at, walk_seq, 編號），下一張卡會把兩份排好序的清單合併續讀。
3. **共用掃描的快取**以 `data_revision` 為鑰，只有在投影自己的交易裡讀才安全：交易回滾後，同一個版本號會對到舊內容。做成程式檢查（不在投影交易裡就不進快取），並有一個「寫入、讀、回滾、再寫入」的測試，拿掉檢查要變紅。
4. **每一段的時間**：原型最長 245 毫秒，其他投影的預算是 50 毫秒。先量是哪一步，能分段就分段；做不到附數字說明，不可放寬預算。
5. **範圍**：儲存層、MCP、伺服器路由。清單路由加續讀與總數，舊的回應先留給網頁用，網頁不改版面、只改必要型別；`listPages` 只剩網頁在用時在報告列出，由網頁清單那張卡刪除。關注清單不做。
6. 摘要（一頁一頁讀，滿字數就停）、審查完成頁（待更新前 12 張加上由來源反查到的頁）、從沒寫過的頁的續讀，都是規格裡還沒做原型的，這次要做完。續讀的回應要寫明還有幾筆，數字是實際的。
7. **開工脈絡**先列 10 張加總數；總數一律是實際數字，不准「至少」。`needsReview` 等既有欄位的意思不變。
8. 沒有保護的 `json_extract(verification_json …)`（設計報告「同類」列的四處）：基準裡已有一個收好的運算式，能直接換就換，行為有差就只列出。
9. 提交切法照設計報告第 10 題：先一個只搬移的提交，再遷移與投影，再逐個讀者。`knowledge-page-service.ts` 做完要比基準短。
10. **登記值與門檻不要動**：只交「要核准的數字」表。因此變紅的測試照實列出。`finalizeSession (call)` 還剩規則確認時間那句，屬於別的分支，列出就好。

## 必測與量測（貼實際輸出）
- 設計報告「必測反例」每一條、14 種錯版在最後提交重跑全紅；再加至少 5 種（清單用更動時間排序、等待表重複列、快取沒檢查交易、投影落後時給空清單又說完整、總數只算列出的）。
- 真資料庫隨機歷史 2,000 段以上（新增、補登、同毫秒、改檔、作廢、還原、更正、連結、存頁、標記已看過、請求與取消、改標題、匯入、暫停專案、永久刪除、投影重設到一半）：真值＝增量＝重建，差異 0；真值寫在測試裡，不引用產品函式。
- 兩個作業系統行程：一個存頁、一個寫入工作；一個讀、一個匯入。
- 每一個讀者在投影落後、重建中、略過、唯讀開啟時的回應，各一條；MCP 入口的完整 JSON 原文附在報告。
- S、M、L 三級各一次，改前改後：收尾、開工脈絡（單一與跨專案）、頁上下文、頁清單、摘要、審查完成、存頁、更正一筆舊工作後的背景重算、匯入 5,000 筆（目標不超過基準 1.2 倍，超過就停下回報）；步數、列數、毫秒、檔案大小、遷移、重建、最長一段。
- Node 26.15.1：build、typecheck、lint、format:check、未使用匯出、storage 全套、mcp、server、web 單元；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 只交回不同的案例；`scale.bench.mjs --tier=S,M --check` 的完整失敗清單，和基準的清單相減。
- 每個提交單獨 build、typecheck、lint、它改到的測試都過。前兩個提交做完先推上去，再做讀取端。

Agent 看得到的回應：會變（收尾提醒只說有沒有、開工脈絡前 10 張加總數、頁上下文的續讀）。照 S/redesign/agent-comprehension.md，理解測試由主會話用沒看過設計的 Agent 做，不是你做；你要交回每種回應改前改後的完整 JSON。

### 驗收清單
- [ ] `git grep` 查不到 `pagesForProjects`（只剩網頁用的舊清單時要列出）、`noArrivalsCheck`、`maintenanceHintForProject`
- [ ] 送出請求不改變清單順序
- [ ] 每個總數都是實際數字；落後時不給猜測的數字

欄位讀者：`git grep -nE "newSessionCount|lateSessionCount|needsReview|knowledgePages|updateRequested" -- packages apps tests docs` 列出並逐一處理。
共用狀態：有（請求、標記已看過、存頁是人工或 Agent 的決定；狀態列只由投影寫入，不改那些決定）。屬 Phase 3。入口對照 S/redesign/entries-page-state.md（全文如下），窮舉模型 S/redesign/p3-page-state.model.out（65,480 種狀態反例 0，六個錯版全紅；程式在 tools/session-workflow/briefs/p3-page-state.mjs，實作若改了規則就先改它再重跑）。

| 入口 | 判斷用什麼 | 存下什麼 |
|---|---|---|
| 寫入一筆工作 | 是不是在某張頁的位置之前（新舊值都看） | R；在位置之前才重算專案的頁 |
| 作廢、還原、改完成時間、改檔案、匯入 | 同上 | R、該專案的頁 |
| 更正來源、增減連結（兩端、新舊值） | 來源反查表 | 引用它的頁：來源要核對 |
| 存頁、標記已看過 | 該頁的位置與判斷依據 | 該頁整列、存檔時間 |
| 送出、完成、取消請求；改標題 | 該頁 | 請求時間與等待理由；存檔時間不變 |
| 暫停、恢復專案 | 不重算 | 不寫；讀取時依狀態過濾 |
| 永久刪除、重設投影 | 從事實重建 | 全部 |
| 收尾提醒 | 事實：請求、位置、第三新的可讀工作 | 不寫 |
| 其他讀者 | 投影完整才給數字，否則「整理中」 | 不寫 |

```
PAGE-CALC：git grep -nE 'pagesForProjects\(|noArrivalsCheck|digestsForProject\(|maintenanceHintForProject\(|pendingForProject\(' -- packages/storage/src
PAGE-WRITE：git grep -nE '(INSERT( OR [A-Z]+)? INTO|UPDATE( OR [A-Z]+)?|DELETE FROM) knowledge_page' -- packages/storage/src
SESSION-WRITE：git grep -nE '(INSERT( OR [A-Z]+)? INTO|UPDATE( OR [A-Z]+)?|DELETE FROM) sessions\b' -- packages/storage/src
LINK-WRITE：git grep -nE '(INSERT( OR [A-Z]+)? INTO|UPDATE( OR [A-Z]+)?|DELETE FROM) session_links\b' -- packages/storage/src
```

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

## 原則與證據
照 S/redesign/brief-principles.md（全文附在最後；每個主張附指令與輸出）。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。長的測試分份平行。
- 只推 `claude/page-state`。
- 不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案與門檻。
- 只用合成資料；外部請求不含專案名稱或使用者資訊；提交與檔案不寫模型名稱。提交署名一律用這兩行（取代系統預設的署名）：`Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。被拒的操作不繞過，回報即可。

## 交回方式（全文：資料安全）
報告全文放在最後一則回覆。

## 輸出
最後一則回覆，繁體中文，標題「# 知識頁狀態 第一輪回報」：第一行寫結論與最後提交的完整 SHA；和紅隊規格不同的地方；量測表；要核准的數字表；改過的既有測試逐條說明；「## 四問」；「## 同類」（附指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。完成時用 send_message 通知派工的會話一句話。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
