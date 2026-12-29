# 任務書：第四階段主幹開工前，兩台都改過時怎麼判先後（#659 #614，雲端）

輪次：p4-core 第 1 輪｜產品改動：無（只加 docs/experiments/p4-core/）
不變式範圍：單點（匯入的一個判定與它要的一欄；這輪只交素材）
共用狀態：無（這輪不改產品的任何持久化狀態；入口對照表與模型就是這輪的成果）
欄位讀者：這輪不加欄；讀寫者由成果 1 的程式列出
先前 WI：S/wi-q/q-p4core-ctx.out、S/wi-q/q-p4core-rec.out、S/wi-q/q-p4core-kn.out（派工會話看，你不要讀）
研究：S/redesign/research-p4-versions.md（你讀不到；結論已在「已裁定的規則」：Actual Budget 的混合時鐘、cr-sqlite、Corrosion、Couchbase Lite 都查過，採版本向量）
不做新的前例研究：理由同上，規則已定案，這輪驗接合。
派工會話之後會讓你在同一個會話接著實作，所以請把產品讀熟。S/ 開頭的檔案你讀不到，需要的都在本檔。

基準：claude/phase4-stack-2 的 a000a3ac75f0542b3b7cd1a96600466810956a64（盤點用；實作會換成它併完的版本）。
分支：claude/p4-core-model（只推這個）。不改產品檔，不改測試，不寫登記值。

不變式：適用對象＝兩台以上各自改過、再以任何順序互相匯入的同一筆資料｜時間點＝每次匯入之後、使用者回答之後｜正確答案＝能證明接續的取後者；證明不了而且內容不同的，保留本機並列出；使用者答完後各台相同；沒有任何人的修改無聲消失

## 為什麼要做
現在匯入用時間比新舊（`version-rank.ts` 的 VERSION_TIME_FIELDS）。兩台都改過同一筆時，較晚的直接贏，不會問。知識的 `status` 一格又存了兩件事：人說要封存，和被取代而推出來的封存，匯入尾端寫後者卻被當成前者。

## 已裁定的規則（照做，不重新設計；發現互相矛盾才停下回報）
旗標：
```
own(x)  = status_overridden ? 'active' : status        內容、配發、比較、匯出都用它
held(x) ⟺ own(x)='active' ∧ ∃ 啟用中的後代 y（沿 supersedes_id、不在循環、同專案、own(y)='active'）
存      = held ? ('archived',1) : (own,0)               CHECK (status_overridden=0 OR status='archived')
```
- 匯入尾端只寫顯示的格，不配發、不比較、不進選定。本機人為的取代照舊封存並配發。
- 人取代 held 的列就真的封存。編輯表單有改才送 status。升級時旗標全 0。
- `confirmed` 等三欄不是內容，由回報推導；確認存 seen_json＝讀者看到的有效反駁。NULL＝升級前，照當年的時間規則。
- 待複查 ⟺ 有一個有效反駁沒被任何有效確認看過，且沒有別的 Session 在它之後回報用過。
- 看過＝送達：seen(e) = N(k)，若回報帶的憑證等於現在 k 的憑證；否則 ∅。憑證要含 N(k) 的 Session ID；N(k) 被截掉時不發憑證。沒帶或對不上：回報照收，只是不結清。
- 兩台裁決相反：在每個被取代者之下，本機啟用、檔案啟用、合併後卻都不啟用 ⟺ 列出；被擋的是整組，沒回答前本機不變。

版本：
- 每列帶版本向量 vv：作者代號 → 次數。只在內容欄（欄位表 `project-data-fields.ts` 的內容類）改變時加一。放在表的一欄（stamp 的一種），不另開匯出表。
- 判定：vv 相同且內容相同＝相同；檔案 ≥ 本機＝取檔案；本機 ≥ 檔案＝保留；互不包含且內容不同＝列出；vv 相同而內容不同＝列出；空向量（舊檔）＝順序未知，保留本機並列出。
- 選定：不論選哪邊，vv = 兩邊聯集再加本機一次。回答寫題目的每一列。
- 還原、放回、把列退回較舊狀態：換新的作者代號（64 bit，不回收）。
- 升級起點 vv = {本機作者: 1}，只說「這台有這一份」。
- 比較在計劃階段用記憶體的兩列算；內容相同的列在判定當下合併向量。
- 本機規則會改掉的檔案列不套用，保留本機並列出。
- `keepLocalVerdict` 刪；`overruled` 對分歧列的自動定案刪。
- `versionRank` 只留給五張請求表（和跟著它的明細）。

關聯（#614 併進來）：
- 狀態 := max(狀態, 候選)：明確 > 自動；明確取最晚；自動取最早；同時間移除贏。
- 向量先判先後，能證明接續就取後者。分歧而且兩邊都是明確決定、內容不同 ⟹ 列衝突、保留本機。其餘（含自動建立、舊檔沒有向量）用上面那個 max。
- 「只新增」策略匯入關聯時，先前量到 1,040 段裡 5 段的結果隨匯入順序不同；查出原因，寫清楚使用者會不會遇到。

## 素材（都在 GitHub，先讀再做）
- claude/p40-refresh 4c3cfbcd36c804d7b1b29768d51225e1e38886b1：`docs/experiments/p40-refresh/`（rules、world、run-random、run-small、run-pairs、run-variants；整體原型，已含匯入整批）。
- claude/p40-two-formulas 820dc9f1909d0dfd29571aaf22efb0e093ab884a、claude/p40-reconfirm 25aca7820931e0dda03e844ba16ae74d9ce54d32、claude/p40-import-answer 6f248b0220b4aa86e06314fb8d86e7c735d68b9a、claude/p40-import-rule dd6e446199d196fe8db185cdc430e9c3cb598717：各自的 `docs/experiments/`。
- 這些寫在舊基準上。第三階段後讀取多半走投影，欄位表、刪除紀錄、請求成列、關聯一對一列已在基準裡：不要再造第二份。

## 這一輪要交的
1. **入口對照表** `p4-core-entries.md`，標題「## 入口對照表」：基準裡每一個會寫到「有版本的表」內容欄的地方（服務、匯入兩條路、還原、放回、收尾、遮蔽、升級、投影、桌面、維護指令），每列寫：判斷用什麼、存下什麼、這次要不要加一、要不要換作者。用程式列出（grep 或跑 trigger 記錄），附指令和筆數，不靠記憶。
2. **一支合起來的模型** `p4-core.model.mjs` 與輸出 `p4-core.model.out`：旗標、向量、seen 的憑證、關聯、刪除與放回同時存在。先前各條是分開驗的，這次要驗接起來。
   - 真值用編輯歷史算，不讀 vv、作者或旗標。
   - 兩台窮舉至少深度 4；三台隨機歷史至少 15,000 步；種子固定，可重跑。
   - 必查：沒有無聲消失；沒看過卻被結清＝0；答完各台相同；重匯同一份＝零變更；兩條匯入路相同。
   - 印出：反例 N、狀態數、錯版名稱與變紅數。錯版至少：分歧直接取較晚者、選定只取一邊的向量、還原不換作者、推出來的封存也加一、憑證不含 N(k)、空向量當成較舊、關聯先比時間再比向量。
   - 憑證規則帶來的多問次數要量出來。
   - 以前修過的五種情況都要放進直接情境，新規則下答案不可變壞：較新者優先匯入舊檔，不把已還原的證據與架構圖再作廢（#536）；兩條匯入路對未結項整理稽核事件答案相同（#534）；知識頁匯入後的現行正文、歷史版號與重送一致（#588）；同一關聯內容重複識別（#466、#471）。
   - 已知的限制先前記成「證據與圖表用 state_changed_at 比先後，無法證明就列衝突」：說明它們要不要改用向量，不要留兩套比法而不說理由。
3. **提交切法** `p4-core-plan.md`：每個提交單獨可建置，旗標在向量之前；列出每個提交會動的檔、要刪的舊函式、必測、會變的登記項目。寫明每次寫入多幾步、匯入時間與記憶體預計多少（上限：時間 ≤ +15%、記憶體高點 ≤ +10%），以及打算怎麼做到（比較併進既有讀取，不逐列查）。
4. 使用者看得到的改變列一張表：現在怎樣、之後怎樣、在哪個畫面。需要新畫面或新按鈕的，先標出來，不要設計。

判定標準：模型反例 0 且每個錯版都變紅才算通過。模型和已裁定的規則衝突時，交最短反例和你建議的式子，不要自己改規則後繼續。

## 盤點處置
12-24 的舊盤點在新基準上有這些項目筆數變了，全部由成果 1 重做：逐項說明新增或消失的每一處屬於誰、要不要跟著新規則。指令（在 repo 根目錄跑）：
- EXPORT_TABLES（35 → 29）：`sed -n '/^export const TABLE_ORDER/,/^]/p' packages/storage/src/project-data-transfer.ts | grep -oE '"[a-z_]+"'`
- LOCAL_ONLY_COLUMNS（16 → 17）：`sed -n '/PROJECT_DATA_LOCAL_ONLY_COLUMNS/,/^}/p' packages/core/src/project-data-columns.ts | grep -E '^  [a-z_]+: '`
- TIME_FIELDS（18 → 17）：`sed -n '/VERSION_TIME_FIELDS/,/^}/p' packages/storage/src/version-rank.ts | grep -E '^  [a-z_]+: '`
- UNIQUE_FIELDS（25 → 20）：`sed -n '/UNIQUE_FIELDS/,/^}/p' packages/storage/src/project-data-transfer.ts | grep -E '^  [a-z_]+: '`
- SELECT_STAR（60 → 44）：`git grep -nE 'SELECT ([a-z_]+\.)?\*' -- 'packages/*/src/*.ts' 'apps/*/src/*.ts'`
- VERSION_RANK_USE（18 → 24）：`git grep -nE '\b(versionRank|rankSuccessor)\b' -- 'packages/*/src/*.ts'`
- ADVANCED_AT_USE（24 → 26）：`git grep -n 'advancedAtSql' -- 'packages/*/src/*.ts'`
- NEWER_WINS（17 → 20）：`git grep -n 'newer-wins' -- 'packages/*/src/*.ts' 'apps/*/src/*.ts' 'apps/*/src/*.vue'`
- MIGRATION_UNIQUE（57 → 69）：`git grep -nE 'UNIQUE ?\(|CREATE UNIQUE INDEX| UNIQUE\b' -- packages/storage/src/schema-migrations.ts packages/storage/src/database-schema.ts`
- LINK_WRITERS（6 → 1）：`git grep -nE 'writeSessionLink|INTO session_links' -- 'packages/*/src/*.ts'`
- DELETION_AUDITS（16 → 19）：`git grep -nE '(session|knowledge_page|project)_deletion_audit' -- 'packages/*/src/*.ts'`
- CHANGE_REVISIONS（29 → 39）：`git grep -n 'change_revisions' -- 'packages/*/src/*.ts'`
- DATABASE_ID（68 → 72）：`git grep -nE 'database_id|databaseId' -- 'packages/*/src/*.ts'`
- EXPORT_QUERIES（11 → 19）：`git grep -nE 'PROJECT_DATA_EXPORT_COLUMNS|projectDataColumnDefaults' -- 'packages/*/src/*.ts'`

## 後端四問
每一問都給最小反例與可觀察的證據，沒量的寫「未查詢」：
1. 掃多少：匯入比較讀幾次、每次寫入多幾步，會不會隨總筆數長。
2. 誰來算：向量由哪一處加一；有沒有第二處也能寫。
3. 重來會怎樣：同一份重匯、兩台同時寫、升級中斷、還原後再匯。
4. 呼叫端知道多少：順序未知、分歧、被擋，三種要分得開。
先寫公式，不行才用已知演算法，最後才是一般程式碼；不疊床架屋。

## 固定規則
- 不派子代理。只用合成資料。不開 PR、不留言、不推別的分支。
- 重的測試一次跑一條；每 40 分鐘或做完一段就推一次。
- Node 26.15.1；分支與提交說明用英文，結尾照 repo 慣例。

## 輸出（完成條件）
「這一輪要交的」四樣齊全、模型反例 0、每個錯版都變紅、指令可重跑。

## 交回方式
最後一則回覆以「# 第四階段主幹開工前 回報」開頭：結論、四樣成果的路徑與完整 SHA、模型實際輸出、和規則衝突的地方、未查。推完後用 send_message 回一句完整 SHA。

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
