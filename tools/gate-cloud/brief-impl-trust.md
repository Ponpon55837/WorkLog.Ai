# 任務書：規則之後有沒有新變更，寫入時就記好（第三階段卡 5＋9，#659，雲端）

輪次：trust 第 1 輪｜產品改動：有
不變式範圍：全部（每一個判斷「這條規則之後有沒有被改到」的讀者：規則清單、單一規則、搜尋、回想、開工脈絡、待處理、Agent 審查、收尾提示、網頁）
先前 WI：S/wi-q/q-trust-rec.out、S/wi-q/q-trust-ctx.out（已看過；先前決定：直接改到與同區域只是說明，不可用來標示或排序；大範圍改動與寬的適用路徑是弱訊號，另外回報而不丟掉；確認只在有新證據時才算）
前例研究：S/redesign/research-p3-derived.md、S/redesign/research-prior-art-gaps.md
盤點：S/redesign/research-p3-derived-inventory.md（和本項有關的查詢附在下面，請在基準上重跑並逐一處置）
盤點處置：TRUST-CALC、TRUST-BREADTH、TRUST-STORED、KNOWLEDGE-WRITE、FEEDBACK-WRITE、FEEDBACK-LIVE、SESSION-WRITE、PROJECT-WRITE 就是這一項；ATTN-CALC 只換掉「可能過時」的來源，清單本身是下一張卡；ATTN-HUMAN、ATTN-SOURCE-WRITE、PAGE-CALC、PAGE-WRITE、PAGE-HUMAN、RECEIPT、IMPORT-DYNAMIC、LINK-WRITE、SELECT-STAR、APPLIES-IN、APPLIES-SCAN、APPLIES-WINDOW、APPLIES-NORM、ATTN-NOW 不影響或已由卡 4 做完。
設計紅隊：S/redesign/rt-trust-design.md（最終規格 H 0 M 0 L 3）；裁定 S/redesign/ruling-trust.md、S/redesign/ruling-attention.md

外部前例裁決 S/redesign/ruling-external-prior-art-659.md：3.2「有效與去重先於結果上限」已覆蓋（卡 4 的 tests/storage/applies-to-candidates.test.ts）；3.3「投影失敗不得當作完成」→ 缺：這張卡的每個讀者在落後、重建中、略過時回 pending → 本任務補；「增量等於重建」→ 缺（新表）→ 本任務補。

基準：175836baca80d8fa2238482eef56ea7de45f940e（GitHub 分支 claude/phase3-stack，已含卡 4，遷移 78 與 81）。
分支：claude/knowledge-latest（從基準開，只推這個分支）。
素材：設計紅隊報告全文在 claude/exit-gate-scripts 的 tools/session-workflow/briefs/trust-redteam.md；原型 claude/trust-proto b51da658d70a10e95a08417dc63d23b82f6863d4（兩個提交；它的候選是全掃替身，卡 4 已經有正式的）。S/ 開頭的檔案你讀不到。

## 裁定
```
計入列(p)    = session_paths 列，key_head = 1 ∧ role = 'changed' ∧ file_count ≤ 20
相符(k,p)    = ∃ 樣式 a ∈ 規則 k：compile(norm(a)).matches(norm(p.路徑))
latest(k)    = max (completed_at, walk_seq)，取 k 專案的計入列、相符、且不是 k 的來源工作
可能過時(k)  ⟺ latest(k).completed_at > 基準(k)          基準(k) = 最後確認時間，沒有則為建立時間
投影對範圍完整 ⟹ 給旗標；否則回 pending，不猜
```
照紅隊報告「最終規格」做，另加：
1. **由路徑投影維護，同一個檢查點**；比對只看同投影存下的樣式與專案名、根目錄，不讀事實表（紅隊 H1：改名或改樣式再改回來，佇列才被讀，永久漏）。`candidates` 用卡 4 的 `idx_knowledge_applies_key`，不要另寫一份鍵。投影版本 +1，遷移編號 **82**。
2. **能少一張表就少一張**：先試把樣式快照、最新變更、等待理由放在最少的表裡，附你比較過的形狀與數字；卡 4 的 `knowledge_applies` 若能多帶欄位就不要新表。
3. **多交一個給下一張卡用的形狀** `knowledge_waiting(project_id, reason, at, walk_seq, knowledge_id)`：一條需要複查的規則一列、理由互斥，數字是優先序（被指出矛盾在前，可能過時在後；分岔的理由之後由別的分支加，數字留給它 0），`walk_seq` 用規則自己的。它把「latest > 基準」這個跨表條件在寫入時算好；證明它和 latest 對基準的逐筆比較完全一致。能和第 2 點合成一張就合。
4. **確認、撤回確認、反駁、封存**會改變基準或理由：這些寫入要在同一交易或同一投影更新第 3 點的列，二選一並說明，讀到的不可以是舊的。
5. **一次走訪服務全部**：持有最新變更的工作被作廢或刪除時，所有失去持有者的規則用同一次由新到舊的走訪重找，成本壓到「專案的相異路徑數＋命中」；做不到附數字。
6. **讀取端**：清單、待處理、Agent 審查只看旗標並顯示最新一筆；打開單一規則時照舊給筆數與直接、同區域的分類（只算這一條）。畫面與回應的資訊不減少；清單上由「最早一筆」變成「最新一筆」，列進「使用者看得到的改變」。
7. `stalenessUnchecked`、`later-change-index.ts`、工作上限與只剩它們用的快取全部刪除，不留相容寫法。待複查清單改由反駁索引加第 3 點的列驅動（原卡 9）。
8. **兩個規模案例都要過**：`finalizeSession (call)` 的 growth 與 rows，查清楚哪一部分是這張卡的（確認之後的工作、收尾提示要讀的規則數），能有界的就有界；屬於知識頁的留給別的卡並列出句子與數字。收尾提示最多列幾條就只讀到夠列為止，不必讀完全部候選，前提是答案不變；做不到要說明。
9. `docs` 與 MCP 說明同步；網頁只改型別與必要的顯示，不改版面（另一條分支正在改介面）。
10. **登記值與門檻不要動**：只交「要核准的數字」表。因此變紅的測試照實列出。

## 必測與量測（貼實際輸出）
- 先看到紅再修：紅隊 H1、M1 到 M5、L1、L2 各一條。
- **卡 4 與這張卡合在一起**的歷史：樣式 A→B→A、專案改名再改回、搬移再搬回，中間都有新工作寫入；同樣三種再加上作廢與還原。每一步逐筆：真值（從事實全部重算）＝增量＝重建。
- 真資料庫隨機歷史 2,000 段以上（新增、補登日期、同毫秒、改檔、超過 20 檔、作廢、還原、改樣式、封存、確認、撤回、反駁、匯入、永久刪除、投影重設到一半），差異 0；真值寫在測試裡，不引用產品函式。
- 每一個讀者在投影落後、重建中、略過、唯讀開啟時的回應，各一條；MCP 入口的完整 JSON 原文附在報告。
- 紅隊的 15 種錯版重跑，全部要紅；自己加至少 5 種（等待理由沒更新、確認後還在清單、理由重複、重找漏一條、落後時照給旗標）。
- S、M、L 三級各一次，改前改後：規則清單、只看可能過時、待處理、開工脈絡、回想、單一規則、收尾、收進一筆 1／20／200 檔的工作、作廢持有者、確認一條、匯入 5,000 筆（目標不超過基準 1.2 倍，超過就停下回報）；步數、列數、毫秒、檔案大小、遷移、重建、最長切片，以及切片期間前景讀寫被擋多久。
- Node 26.15.1：build、typecheck、lint、format:check、未使用匯出、storage 全套、mcp、server、web 單元；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 只交回不同的案例；`scale.bench.mjs --tier=S,M --check` 的完整失敗清單，和基準的清單相減。
- 每個提交單獨 build、typecheck、lint、它改到的測試都過。做完提交 1 先推上去，再做讀取端。

Agent 看得到的回應：會變（可能過時的筆數、最新一筆、不完整的說法）。照 S/redesign/agent-comprehension.md，理解測試由主會話用沒看過設計的 Agent 做，不是你做；你要交回每種回應改前改後的完整 JSON。

### 驗收清單
- [ ] `git grep` 查不到 `stalenessUnchecked`、`LaterChangeIndex`、`STALENESS_`
- [ ] 每個總數都是實際數字，沒有「至少」
- [ ] 落後時不給猜測的旗標

欄位讀者：`git grep -nE "possiblyStale|stalenessUnchecked|laterSessions|directSessions|areaSessions|broadChangesSince" -- packages apps tests docs` 列出並逐一處理。
共用狀態：有（確認、反駁、收起是人工或 Agent 的決定；衍生列只由投影或同一交易寫入，不改那些決定）。屬 Phase 3。入口對照 S/redesign/entries-knowledge-latest.md（全文如下），窮舉模型 S/redesign/p3-knowledge-latest.model.out（80,384 種狀態反例 0，五個錯版全紅；程式在 tools/session-workflow/briefs/p3-knowledge-latest.mjs，實作若改了規則就先改它再重跑）。

| 入口 | 判斷用什麼 | 存下什麼 |
|---|---|---|
| 寫入、修改、改時間、作廢、還原工作 | 同投影存下的樣式 | 工作的路徑列；latest 取最大，持有者失去才重找；等待理由 |
| 改規則的樣式、專案改名或搬移 | 規則列有變才重找 | 樣式快照、latest、等待理由 |
| 確認、撤回確認 | 不看工作 | 基準變了，只重算等待理由 |
| 反駁、撤回反駁、封存 | 不看工作 | 只重算等待理由 |
| 匯入 | 同上各列，逐筆進佇列 | 同上 |
| 永久刪除、重設投影 | 從事實重建 | 全部 |
| 讀者 | 投影完整才給旗標，否則 pending | 不寫 |

```
TRUST-CALC：git grep -nE 'laterChanges\(|knowledgeStaleness\(|computeStaleness\(|stalenessOf\(|evidenceFor\(|loadLaterSessions\(|inDoubt\(|laterSessionsOf\(' -- packages/storage/src
TRUST-STORED：git grep -nE 'last_confirmed_at|last_confirmed_session_id|review_json' -- packages/storage/src
KNOWLEDGE-WRITE：git grep -nE '(INSERT( OR [A-Z]+)? INTO|UPDATE( OR [A-Z]+)?|DELETE FROM) knowledge\b' -- packages/storage/src
FEEDBACK-WRITE：git grep -nE '(INSERT( OR [A-Z]+)? INTO|UPDATE( OR [A-Z]+)?|DELETE FROM) knowledge_feedback\b' -- packages/storage/src
FEEDBACK-LIVE：git grep -nE 'LIVE_FEEDBACK_SQL' -- packages/storage/src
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
- 只推 `claude/knowledge-latest`。
- 不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案與門檻。
- 只用合成資料；外部請求不含專案名稱或使用者資訊；提交與檔案不寫模型名稱。提交署名一律用這兩行（取代系統預設的署名）：`Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。被拒的操作不繞過，回報即可。

## 交回方式（全文：資料安全）
報告全文放在最後一則回覆。

## 輸出
最後一則回覆，繁體中文，標題「# 規則之後的變更 第一輪回報」：第一行寫結論與最後提交的完整 SHA；和紅隊規格不同的地方；量測表；要核准的數字表；改過的既有測試逐條說明；「## 四問」；「## 同類」（附指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。完成時用 send_message 通知派工的會話一句話。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
