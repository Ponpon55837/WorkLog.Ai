# 紅隊：#659 知識頁審閱進度實作，後半（匯入匯出、提醒指紋、前半的修正）

輪次：知識頁審閱進度紅隊 第 1 輪｜產品改動：有

不變式範圍：全部（匯入匯出對 p、r、W 的每一個寫入點，以及前半紅隊修正動到的每一條路徑）

本任務不屬 Phase 2–4。

資源：可跑測試：需要重現反例。在雲端自己的容器裡執行；Node 用官方 v26.15.1；套件建置並行數 1；單支腳本 ≤90 秒，一次最多兩支測試行程，不跑整套（整套另有驗收線）。

基準：024c4c8cf9d1719ad2cc6928290204e31489df85
受審：46f57a64c55389628db8f4e55c048f980aeb13f5（分支 claude/exit-kp-r2，六個提交）。重點是 925d2b91（匯入匯出）、46f57a64（提醒指紋），以及 1bf0d4af 裡前半紅隊的修正。前半已審過 c1、c2、c4 與 c3 的原始版本（H1 M3 L3），不要重做同樣的隨機測試，但修正後的路徑要審。

## 退一步
結論三選一並說理由：可以進入最後驗收；修後進入；停止並改設計。沒有反例就說沒有，不要湊數。

## 要打破的主張
1. **匯入不漏**：匯入後，每一筆可能與留下內容相關、而且沒有任何一台列過的紀錄，都還會列出。寫多機隨機產生器（2–3 台），交錯：各自完成、補完成、改檔案、作廢與還原、加撤連結、存頁、標記、網頁編輯、匯出、匯入（newer-wins、merge、單一專案、全部）、永久刪除。真值用獨立模型。
2. **收斂與冪等**：同一檔案匯入第二次零寫入；兩台互相匯入後穩定；預覽的計數與實際寫入相同（計畫階段用鋪上去的世界，尾端用寫入後的世界，兩者算出的 moved、revision 必須相同）。
3. **不得取較大值**：任何情況 p 與 r 都不能因為對方比較遠就跳過本機或對方沒審過的。
4. **舊依據不殘留**：檔案（舊格式、第 0 版、手改、缺現行版本列、沒有位置）能不能換掉本機段落卻留下講舊段落的 W，或讓位置停在沒有依據的狀態？
5. **匯出停在待審前**：有晚到、回頭、作廢來源時，檔案的 p、標籤都不擔保沒審過的；review_basis_json 與本機修訂不進檔案。
6. **來源作廢**：「引用來源的檔案」只有一種讀法。找出漏掉的讀者（清單、上下文、匯入檔、匯入後、提醒、匯出）。還原後不得造成漏給。
7. **網頁編輯與游標**：照定案式子；早於位置的游標、未讀歷史、起點那筆在第一次儲存前被永久刪除、第一版用單段更新、連續衝突後用重試憑證，都不漏也不誤稱已審閱。
8. **提醒指紋（c6）**：同一時刻多筆完成時，新的一筆會讓提醒重新出現；沒有變化時不得重新出現；停用提醒後的語意不變。
9. **成本**：頁數增加時讀 Session 的語句數不變；5,000 筆 Session、25 頁的匯入沒有平方成長。給數字。
請各走一次真正的 MCP（stdio）與 HTTP 匯入，不要只呼叫 store 方法。

## 已知、不當成發現
- 工作量帳本與 `finalizeSession (call): project pages` 上限尚未登記，由主會話處理。
- docs/experiments/exit-page-review 的部分紅案例：素材真值正由另一個工作階段更新。
- 同一次讀取與標記之間依據改了又改回來；毫秒級窗口；清單一次最多列固定筆數；回頭超過 60 筆時同輪的新紀錄可能再列一次。
- 由 Agent 儲存而改掉引用後，更早已判無關的紀錄不自動重列；未讀歷史自己改了檔案就當成新的變動列出。
- 警告沒帶游標時的用詞；命令列不印兩個匯入計數。

## 必讀清單
本檔末尾附的全文（使用者裁決 2 > 裁決 1 > 「附：實作期間的主會話裁定」由新到舊 > 主會話裁定 > 設計定稿，前者優先）；儲存庫裡的 AGENTS.md、docs/architecture.md、`docs/experiments/exit-page-review/`。S/redesign/research-kp-review.md 的前例結論已寫進設計定稿。

## 原則與證據
- 原則同 S/redesign/brief-principles.md（儲存庫版：tools/session-workflow/brief-principles.md）：第一性原理、不疊床架屋；公式優先，其次已知演算法，最後才是一般程式碼。四問：根因、同類、公式、有沒有動測試。
- 前例：S/redesign/research-kp-review.md。盤點：S/redesign/research-kp-review-inventory.md。WI：S/wi-q/kp-impl.out。盤點變動 KP-RECEIPT-WRITES 4 → 2、KP-RECEIPT-READS 6 → 9 的處置：前者是 A5 收成一個函式，後者是 c3 本身的讀取，屬本輪受審範圍。
- 欄位讀者：新欄 `knowledge_pages.review_basis_json`（本機專用）、`knowledge_page_versions.read_from_completed_at`、`read_from_session_id`（可攜）。用 git grep 核對所有讀整列（SELECT * 與展開整列）的地方，確認 review_basis_json 不進任何回應或匯出檔。
- 每個 H／M 附最小反例、SHA、違反的契約、可重跑的完整程式、該修在哪一層；先試著推翻自己。毫秒級窗口只列為限制。
- 讀不到本機路徑（S/…）是正常的，必要內容都在本檔與儲存庫。只用合成資料。
- 不改產品、既有測試、基準；不推送、不留言、不開 PR、不派子代理、不建立其他工作階段。被拒的操作不繞過，回報即可。

## 輸出
繁體中文，完整報告放在最後一則回覆，標題第一行：`# 知識頁紅隊 後半`，第二行「H <n> M <n> L <n>」與結論。每個發現：主張、位置、重現程式全文、修法建議。九項主張逐項結果（含跑了幾組、種子）。接著 ## 根因；## 公式與演算法；## 同類（附 git grep 指令）；## 四問；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（格式 `- 查詢：…｜領域：…`，沿用也要寫）；## 未查。

# 附：使用者裁決 2
# 使用者裁決：知識頁三項（待裁決 18，12-22；最高優先，與 ruling-kp-user-1222.md 並列）
原文：
> 1. 同意審閱進度跟著頁面內容走。內容相同時，只合併對相同內容版本有效的審閱證據。不得直接取兩台電腦進度的最大值，避免跳過其中一方未審閱的紀錄。採用對方內容時，從第一筆無法證明已審閱的相關紀錄重新提供。
> 2. 採用第二種門檻，但須明確區分：已確認與頁面無檔案關聯；缺少足夠證據，無法判定相關性。某段已有部分有效檔案來源時，可以降低待審優先度，但不能因此將其餘未知來源當成已審閱。沿用既有完整度與數量提示，不新增機制。
> 3. 同意在既有頁面版本表增加兩個閱讀起點欄位。起點須具備跨裝置可比較的身分，不可直接使用本機 walk_seq 作為可攜識別。首次閱讀起點、實際審閱進度及未讀取歷史維持各自語意。舊資料缺乏證據時一律標示未知。依顧問建議移除待審清單與多餘檢查。

## 推論（主會話）
1. 進度是「對某一份內容」的證據。合併＝從本機進度起，只越過對方對**同一內容版本**有擔保的紀錄，停在第一筆沒有擔保的；max(p_L, p_I) 是錯的。內容文字相同但版本來歷不同時算不算「相同內容版本」要寫明。
2. 「相關紀錄重新提供」：從第一筆無法證明的起，確認不相關的只計數，不必整段重給；但 p 是前綴，要說明怎麼表達。
3. 四類而不是三類：相關（列出）、整體無法確認（列出、待審）、部分證據（某段有有效檔案來源、也有沒檔案的來源，x 與有效的不相交）、確認不相關。「部分證據」可以不優先列出，但不得算進「確認不相關」或「已審閱」的數字，也不得在 r 前進後失去這個身分。
4. 閱讀起點＝(completed_at, session id)。不得用 walk_seq、receipt_revision、本機修訂。空值＝未知，不回填。
5. 起點、審閱進度、未讀歷史三個值各自定義，不得互相推導或互相覆寫。

---
# 附：使用者裁決 1
# 使用者裁決：知識頁甲、乙（12-22 21:35 台灣；優先於 advice-kp-review.md 與 ruling-kp-review.md 的相關段落）
原文：
> 甲：確認與頁面無關的晚到紀錄，只回報數量，維持頁面狀態。無法確認相關性的紀錄，仍須保留待審資格。
> 乙：接受首次建立頁面時有明確的歷史閱讀範圍。範圍外未讀取的紀錄，告知 Agent 數量，不觸發「有新資料」。
> 但必須區分三種事實：已審閱、已確認不相關、未讀取的歷史資料。三者不得混為一談。沿用既有資料結構表達，不另外建立機制。
> 匯入時遺失已審閱來源的疑點，等紅隊實測後再裁決。

## 對設計的影響（主會話讀 49522ac1 後）
1. 相關性是三值：相關、已確認不相關、無法確認。現在 `lateSessions` 只有二值：沒有 changed_files、檔案 JSON 壞掉、引用來源沒有檔案、頁面沒有任何引用（`cited.length === 0` 直接回空）、超過 200 筆候選，都落在「對不到」。這些是無法確認，不得計入 notListed.late，也不得讓 r 越過。
2. advice 的「C 裡每筆都給過或告知過」把三種事實併成一個集合，不足以當契約。要能對任一筆 Session 回答它是哪一種，讀取、儲存、匯入後都一樣。
3. 首次閱讀範圍：儲存後目前沒有任何欄位記得範圍起點，之後和「已審閱」分不開。文字也不得寫「counts as covered／reviewed」。
4. 不新增資料表或平行機制；優先由既有欄位推導。真的推導不出來時，先證明推導不出來，再提最小的既有欄位擴充，由主會話裁定。
5. 匯入疑點（紅隊第 1 項）未裁決：只回報實測，不定案。

---
# 附：實作期間的主會話裁定
## 補充契約（12-23，素材 docs/experiments/exit-context-budget/）
發出的 reviewToken 必須是同一個輸入檢查收得下的：`|token| ≤ 輸入上限`。今天最新 Session 的 id 達 536 字元（只有匯入造得出來）時會發出 1,001 字元、上限 1,000 而被拒。測試要驗「發出 ⟹ 收得下」，做法優先讓 token 的長度不隨 id 長度增加；不調高上限。

## 補充：審閱素材的裁定（12-23）
- 必讀 /tmp/claude-0/-home-user-WorkLog-Ai/37d804dd-3511-54e1-ae60-d3e3aaa6f8aa/scratchpad/redesign/ruling-kp-material-1223.md；驗收腳本在 docs/experiments/exit-page-review/，完成條件見該檔「驗收」。

## 12-23 主會話對 c1 的裁定（13:42）
- 套用 impl-kp/c1-proposed-sql-text-order.patch 並提交 c1。理由：測試資料要同時寫標籤與位置，斷言不變，和准許改的 `project-data-transfer.test.ts` `setCursor` 同型。
- 放寬名單：凡是「測試直接用 SQL 寫頁面標籤或位置」的測試資料，都可以改成同時寫兩者，**斷言一字不改**，不必停下問；提交說明列出檔名。斷言要變、或原因不是這一種，才停。
- 同意：B31 測試資料、79→80、`presentTimeColumns`（檔案停在 56 版，之後才加的欄位本來就掃不到）、位置相同時保留本機非空標籤（c5 會換掉）、migration 72 重產版本表的時間 trigger。
- 帳本由主會話在 c1 量，不必等；繼續 c2 → c4 → c3 → c5。每完成一個 commit 就在 progress.md 記一行，不必停下回報，除非遇到要裁定的事。
- c5 記得 G 列的 F 情況：舊格式檔案的**新增頁面**，標籤比固定值後面時要取標籤的位置；c1 目前是取固定值。
- 整套 storage、server、mcp 不在這台跑。改到 packages 執行期程式後，要跑 server 或 mcp 的單檔前先重建。

## 12-23 主會話對 c1-fix-proposed.patch 的裁定（13:57）
- 同意，**併回 c1**（c1 還沒推送：先提交 c2，再用 fixup 加 `git rebase --autosquash` 併入，或先 stash c2；併回後 c1 的 tsc 與這幾個檔要在 c1 自己的樹上綠）。理由：降版輔助函式要能處理「扮演更早版本、時間 trigger 已拿掉」的檔；版本先後的登記清單跟著寫入點改。
- `ORDERED_ELSEWHERE` 那一列的說明在 c5 要跟著新的合併規則改寫。
- 同一類（覆蓋／登記清單跟著這個 commit 的寫入點、欄位更新）以後直接做，併進造成它的那個 commit，不必停下問。
- c2 相關測試綠了就提交，接著寫 c4，不要停下回報。

## 12-23 主會話對 c2 三件與程式審查的裁定（14:08）
1. **第 4 步：採 A，這就是定稿自己的規則，不是偏離。** 定稿第 404 行：位置比較一律用整個鍵，沒有 id 時「時間相等算在內」，也就是 `(T, 無) = (T, +∞)`。所以條件寫成 `鍵(token) ≤ 鍵(p)`（token 沒有 id 時）：`at < p 時間 ∨ (at = p 時間 ∧ p 也沒有 id)`。用既有的位置比較函式寫，不另寫一條；斷言不動。
2. **review-only：產品的比較式不改。** `use_full_read` 在同一次呼叫裡就回完整內容，所以「兩者取較小的」是正確的公式，token 也是要付的字元，不排除。改測試資料：安靜段落的內容寫長一點（內容與期望值共用同一個函式），讓這支測「對應到哪些段落」時不再踩在大小邊界上；斷言不動。另加一例：review-only 較大時回完整讀取（若已有等價案例就指出名稱）。
3. **response-size：上限改 7_800**，照旁邊那行註解的寫法記下每個欄位實際多幾字元（vi、qd、g、rs 分開量）。這是新增必要欄位的成本，不是放寬。c3 加 `bd`、`bk` 時若再超過，同樣量了再調並列在報告裡，不必停下問。
4. **要修：回條 token 在同一個寫入交易裡產生。** 現在是提交後重讀頁面再發（saveSectionUpdate），中間若有別的程序改了頁面，會替這個 Agent 沒讀過的內容發憑證。
5. **要修：重試 token 的 `qd` 沿用原 token**，和 `g`、`bd`、`bk` 同一條理由（換發憑證不可洗掉舊憑證沒通過的前提）。問題改過時，重試會得到「問題已改，請重讀」。加一例與一個錯版（重試 token 改發現在的 qd 必須變紅）。
6. `VersionWriteOptions` 插在 LateSessions 的說明註解和介面中間，移開。
7. 其餘測試資料的改法同意；`write-receipt-bounds` 那個案例改名成符合現在的內容。
8. c2 剩下的（新測試、長 id 案例、錯版、兩個工具說明、docs/mcp-tools.md、skill 兩份、CHANGELOG）做完就提交，直接接 c4 → c3 → c5。不要停下等我，除非：斷言本身要改而定稿沒寫、或原因不明的紅。大小上限、登記清單、測試資料依本節同樣原則自行處理並列在報告。
9. 每個 commit 前跑「被改函式的讀者」相關檔即可；整套由主會話送雲端。c1 已由主會話送雲端跑整套，有紅會寫在這裡。

## 12-23 14:28 主會話對 c3 換號的裁定（優先於前文「只改那一個 SQL 片段」與「Session 寫入端不加呼叫點」）
主會話已讀碼確認你的發現。定稿第 68 行「沒有呼叫點」講的是**來源那一邊**；x 自己的檔案改變本來就要換號（第 30 行），而賦值只能寫在改那一欄的同一句 UPDATE 裡。准許改三處，寫入點清單只有這三句：session-record-service.ts:804、store.ts:2778、project-data-transfer.ts:3239。
1. **述詞仍只有 session-receipt.ts 一份**：`換號 ⟺ 可見′ ∧ ( ¬可見 ∨ completed_at′ < completed_at ∨ F′ ≠ F )`。`receiptRevisionAssignment` 加一個可省略的參數：新的檔案欄與確認旗標的 SQL 運算式。不改檔案的三個呼叫點不傳。
2. **F′ ≠ F 用 SQL 在同一句裡算，讀的是改寫前的列，呼叫端不自己判斷**：F = 確認時的檔案集合，否則 ⊥。先比文字與旗標（相同就是沒變，短路），不同時才比集合（雙向 EXCEPT 或等價寫法）。「確認」的 SQL 沿用 metadata-backfill-service.ts:115 那一份，兩處共用一個函式，不寫第二份。成本寫進註解與 commit：O(f log f)，f 是這一列的檔案數；沒變時 O(1) 次列讀取。
3. 錯版至少四個，各自要紅：不加這一項；比文字不比集合（只換順序也換號）；不看確認旗標（⊥ ↔ 空集合）；作廢或進行中也換號。
4. 性質測試的「改 x 檔案」動作要同時經過 metadata 更新、原位完成、匯入三個入口。
5. db:redact 若會改這一欄：兩邊同樣遮蔽，不會讓無關的紀錄變相關；讀碼確認後在 session-receipt.ts 註解寫一句，不加機制。
6. 工作帳本若有變動，只記數字放進回報，不改帳本。
其他：c2、c4 的偏差與自行判斷都同意；「回條 token 在交易內」不必另寫測試；readFrom／notListed 只要求給 Agent，REST 沿用頁面物件即可，網頁不加。接著 c3 → c5，不要停在中間；只有既有斷言本身必須改、或原因不明的紅才停。整套測試與 e2e 由主會話送雲端，你只跑相關檔。

## 12-23 14:35 c1 雲端整套結果（650f0cf3：23 步，20 綠 3 紅；vitest 全綠）
1. `work`：預期內（帳本待使用者同意），不用處理。
2. `typecheck` 紅：tests/storage/knowledge-page-position.test.ts:53（c2 之後 :54）`read().sessions` 沒收窄 focused 型別。同類已找過：knowledge-page-token-checks.test.ts:67（c2）也一樣。只改測試裡 read() 的收窄，斷言不變。以後每個 commit 除了 `tsconfig.json`，也要跑 `tsc -p packages/storage/tsconfig.tests.json` 與 `tsc -p apps/mcp/tsconfig.tests.json --noEmit`（各約 20 秒）。
3. `scale` 紅：`finalizeSession (call): project pages` 在 M 的 vmSteps 3420，上限 3374（記錄 3258）。原因是 pagesForProjects（knowledge-page-service.ts:1578）的 `SELECT k.*` 跟著 review_basis_json 變寬。改成具名欄位，只列 toRecords 與 c3 真的會讀的（同 U1「named columns」做法），packages/storage/bench/lib/finalize-call.mjs 的語句文字同步。不為了湊數字而省略需要的欄位；若全部都需要，回報新數字，由主會話請使用者同意調上限，你不改 scale-known-violations.json。
放法：c3、c5 照順序先寫完，這兩件最後做成 fixup：第 2 點各併回 c1、c2，第 3 點併進 c3。整理後每個 commit 自己要過型別檢查。

## 12-23 14:50 c2 雲端整套結果（ce53877e：22 步，19 綠 3 紅）
1. `work`、`typecheck`：與 c1 同因，照上一節處理。
2. `readers-storage` 紅：tests/storage/window-registry.test.ts「knows every module constant that looks like a read window」。REVIEW_TOKEN_ID_LIMIT（knowledge-page-service.ts:296）是權杖裡單一 id 的位元組寬度，不是讀取範圍。照同檔 REVIEW_TOKEN_FIELD_LIMIT 的類別，登記在 tests/storage/fixtures/not-read-window-constants.json，併回 c2。c3、c5 新增的模組常數（含新檔 knowledge-page-progress.ts）只要名稱符合該測試的 WINDOW_NAME，同樣要登記；真的是讀取範圍的登記到 window-registry.ts。
每個 commit 提交前多跑這支：`vitest run --root . --config packages/storage/vitest.config.ts tests/storage/window-registry.test.ts`（數秒）。

## 12-23 14:54 c2 帳本差異裡的重複查詢（主會話查實）
`getKnowledgePageContext` 三個案例在 c2 多 1、2、3 句，每句 1 列 36 位元組：都是 currentVersionId。原因是同一次讀取會簽 1～3 次權杖（reviewContext 先簽一次、useFullRead 比長度時 sessionContext 再簽一次、有 window 時再簽一次），每次都重查同一個版本 id。
不變式：一次讀取的權杖只能擔保它開始時讀到的那一版，所以版本 id 緊接在頁面列之後讀一次，之後簽的都用這個值。讀取途中若有別的寫入，row.version 與版本 id 都是舊的，檢查端會拒絕（較安全的一邊）；今天每次重查反而可能配到新版的 id。做法：併進 ReadPoint（它已經是「這次讀取的時點、位置、依據」），issueReviewToken 用傳入的值，不自己查；檢查端（checkReviewToken）與收據、重試（receiptToken、retryMaterial）各自的交易裡也各查一次。不加快取、不加新機制。
預期：三個案例都只比帳本多 1 句 1 列（c4 之後的 read_from 查詢另計；同一次讀取若也重複查，用同一個做法）。併回 c2；完成後在回報列出 `--work --check` 的每一行不符，由主會話帶給使用者。

## 12-23 15:05 併入 c6：注意清單的同時刻比較（redesign/ruling-s3-equal-instants.md 第 1、2、4 點）
c5 之後加一個 commit，只改 attention-service.ts 知識頁指紋那一句：`s.completed_at > 頁面時間` 換成 `(s.completed_at, s.id) > (頁面時間, 頁面 id)`，兩者都取自存下的 covered_through_*（頁面沒有起點時維持現在「全部都算」）。用列值比較，仍是同一個索引的範圍起點；若因此少走只讀索引，回報數字，不改帳本。
- 驗證：晚補登、同時刻、id 較小的紀錄會讓指紋改變（待審筆數已在 pointer 裡；若指紋不變就回報，不另加規則）。
- 素材：docs/experiments/exit-equal-instants 的 `run-product.mjs` 注意清單指紋那一項轉綠，其餘七項維持基準，更新它的 baseline.json。
- 不碰裁定第 3 點的其他地方（已開卡）。
c3 9314d6b0 的標題改成其他 commit 的格式（`fix(storage): … (#659)`），fixup 時一起改。
併回順序：c1 型別、c2（型別、登記、版本 id 查一次）、c3（具名欄位、標題）→ c5 → c6；交付前每個 commit 過兩份 tsconfig.tests.json 與 window-registry.test.ts。
加上 migration 的批次必然改變工作量帳本的 (fixture) 與召回評測的列數、位元組；你只列數字，由主會話請使用者同意。

### 盤點變動的處置（主會話 12-23 15:08）
KP-RECEIPT-READS 6 → 9：都是 c3 在 knowledge-page-service.ts 裡的讀取（退回候選的列型別、區間條件抽成一處、逐筆比對 e(x)）。寫入仍只有裁定的三處，沒有新的寫入點，不用改。

## 12-23 15:27 主會話裁定：c5 的兩個停止點與一項成本
1. **`setCursor` 准許多寫 `reviewed_through_revision = (SELECT data_revision FROM change_revisions)`。** 真實的標記會一起推進 p、標籤與 r；只寫前兩個是產品到不了的狀態。斷言一字不改。你在實驗中跑過的四支同組測試也要一起留綠。提交說明寫明理由。同型的測試資料（用 SQL 模擬「已標記」）一律比照，不必再停。
2. **標籤採 (a)**，情況 A 的式子定為：
   `標籤′ = p′ ≠ p ? p′ 的 id : (標籤 ?? (檔案標籤 = p 的 id ? 檔案標籤 : NULL))`
   標籤不參與任何式子，所以 p、r、W 都不動。只在 newer-wins；merge 維持不變（既有測試「adds nothing under merge」）。預覽要把這一列算成更新，再匯入一次要是零寫入。錯版：不比對 p 的 id 就採用，要變紅。
3. **成本：** `PageImport.plannedWorld` 與 `vouched` 每一頁都重建整個專案的 Session 表，成本是 O(頁數 × Session 數)。改成每個專案只建一次（計畫階段一份、寫入後一份；計畫階段那份要在 Session 與連結的計畫都定案後才建），總成本 O(Session + 連結 + 頁數 × 引用)，加上每頁走訪待判的那一段。加一個計數測試：頁數由 2 變 20，讀 Session 的語句數不變。若計畫順序使它不可行，停下回報，不要加第二套快取。
4. 你自己做的五項判斷照留。c3 的 ABA 殘留寫進報告的限制：改回來後依據、位置與修訂都相同，讀到的內容就是在同一份依據下讀的。
5. `finalizeSession (call): project pages`：先把每一欄在哪一行被讀到列出來；c3 之後 `review_basis_json` 若確實用得到，就保留 SELECT *，不做沒有效果的改寫，數字由主會話處理。不改 scale-known-violations.json。
接著照原計畫：c5 剩下的多機性質測試、錯版、四支驗收腳本、註解、網頁檢查 → commit → c6 → fixup 併回 → 報告。


---
# 附：設計定稿（最後一節優先）
# 顧問：知識頁審閱進度——單一定稿（第 5 輪）

輪次：知識頁審閱進度設計 第 5 輪｜產品改動：無（本輪唯讀；沒有跑 repo 的測試或建置，沒有改狀態的 git 操作，沒有寫 WI）
基準 `49522ac1b04079b661677b49227da9508fffdbab`，行號都是它的，讀法 `git -C S/w-675 show 49522ac1:<path>`。沒寫目錄的檔案在 `packages/storage/src/`；`kps` = `knowledge-page-service.ts`，`pdt` = `project-data-transfer.ts`。
S = `/tmp/claude-0/-home-user-WorkLog-Ai/37d804dd-3511-54e1-ae60-d3e3aaa6f8aa/scratchpad`。實測在 `S/adv-kp5/`（`S/rt-kp4/` 的複本加 `k1.mjs`、`k2.mjs`），打包 `store6.mjs`，Node 24.24.0。
本檔取代 `advice-kp-review-3.md`、`advice-kp-review-4.md` 與三份處置檔的規格部分。實作者只讀本檔與兩份使用者裁決。

## 開頭

**退一步：選（乙），只刪一條規則。** 現在的組合照寫，但「匯入換進內容（C、F）時把 `h` 寫成 0」這一條刪掉：`h` 只有一個寫入點（第 0 版存成第 1 版），其他地方照抄或沒有；沒有 `h` 就是沒有豁免。理由見「和裁定不同之處」第 1 點。沒有 commit 該停：五個 commit 各自有固定案例會紅，打包重跑 0 違反。

**和裁定不同之處**
1. C、F 不寫 `h`（裁定第 2 點寫 0）。`回頭` 的條件是 `e > h`；`h = 0` 會把 `e = 0` 的舊 Session（migration 46 之前的）永遠排除，而它們在匯入來的頁面上不是未讀歷史。改成「`h` 缺 ⟹ 不比」，少一條寫入規則，也少一個特殊值。［推論；打包是 `W.h ?? 0`，沒有 `e = 0` 的資料］
2. `bd`、`bk` 放在 c3，不放 c2（第 4 輪顧問檔寫 c2 先固定發）。`bd` 要算 N，N 的函式在 c3 才有；五個 commit 一次合併、c5 前不發布，前綴不必再換。
3. 不變式多寫一項「對方擔保的未讀歷史」（行為不變，只是把式子寫全，見 §2）。
4. 第 0 版也發 `bd`（N、W 以 `null` 代入），不另開「第 0 版沒有」的分支。
其餘照 `rt-kp-review-design-4-disposition.md` 九點。

**需要使用者知道的行為（白話）**
- 兩個 Agent 同時維護同一頁時，後動手的那個如果是在對方推進進度之前讀的，內容照樣會存，但檢查位置不前進，要重讀一次再標記。
- 從另一台匯入得到的頁面，之後引用來源有變動時，可能把對方建頁時沒讀的、或讀過但當時無關的較早紀錄列出一次。方向是多給，不會漏給；做不到少給而不重開漏洞（§8 c）。
- 頁面的引用改過之後（新增、換掉、拿掉），更早就判為無關的紀錄不會自動再列出，要用搜尋找。

## 1. 記號與欄位

| 記號 | 意思、存放 |
|---|---|
| key(s) | （完成時間, id），整個鍵比較 |
| 可見 | 未作廢 ∧ 不是進行中 ∧ 同專案 |
| e(s) | 收到修訂 `sessions.receipt_revision`，只在本機。Session 變可見、完成時間往前改、**檔案欄改變**時換新值（A5 的單一述詞加 `OR F′ ≠ F`） |
| p | 頁面位置，存下的值 `knowledge_pages.(covered_through_completed_at, covered_through_session_id)`；最前面是 `('', NULL)`。版本 > 0 的頁面一定有值：c1 的 migration 把舊的 NULL 填成 `COALESCE(sourced_through, '')`，之後每個寫入端都寫值，匯入舊格式檔案時同樣換算；所以讀取端沒有「退回 `sourced_through`」的分支（基準 `kps` 430–436 的退路刪掉）。第 0 版是 NULL＝沒有位置。任何讀取都不查 `sessions` 算 p |
| 標籤 | `checked_through_session_id`，對外的 `checkedThrough.sessionId`；不參與任何式子 |
| r | 已審查修訂 `knowledge_pages.reviewed_through_revision`，只在本機 |
| F(s) | s 的檔案集合；`isChangedFilesMetadataConfirmed` 為假時是 ⊥ |
| N | 現在的依據，由頁面現行內容與資料 D 算出：`{lack, cited, files, linked}` |
| W | 上次推進時的依據，新欄位 `knowledge_pages.review_basis_json TEXT`（NULL＝未知）。只在本機、不匯出、不參與 `sameBody` 與 `equalRows`。內容 `{"lack":bool,"cited":[…],"files":[…],"linked":[…],"h":整數}`，陣列排序去重，`h` 可以沒有。沒有大小上限，沒有 `nd`、`k` |
| h | W 裡的整數：第 0 版存成第 1 版時的 r′。意思是「那時 e ≤ h 的紀錄，不是給過就是未讀歷史」 |
| q | 閱讀起點，現行版本列的 `knowledge_page_versions.(read_from_completed_at, read_from_session_id)`；兩欄 NULL＝未知；`('', NULL)`＝從最前面讀起。會匯出 |
| vi | 現行版本列（version 最大）的 id；第 0 版是空字串 |
| 帶子 | 可見、沒被引用、key ≤ p、e > r |

```
有效(c)     = F(c) ≠ ⊥ ∧ F(c) ≠ ∅
N.lack      = 頁面沒有段落 ∨ 某一段的引用裡沒有任何有效來源（沒有 sourceSessionIds 當空清單）
N.cited     = 各段引用的 Session id
N.files     = 被引用而且 F ≠ ⊥ 的來源，其檔案的聯集
N.linked    = 和任一被引用來源有未移除關聯、本身沒被引用的 Session id
候選(x, B)  = x ∉ B.cited ∧ ( B.lack ∨ F(x) = ⊥ ∨ x ∈ B.linked ∨ F(x) ∩ B.files ≠ ∅ )      B 是 N、W 或「匯入檔那一份資料的 N」
頁面證據    = 缺（N.lack）｜部分（¬lack ∧ 某個被引用來源 F = ⊥）｜齊。只用來把非候選分成兩個計數，不進 W
摘要(N,W,p,r) = SHA-256( JSON[ N 四鍵, W 的原字串或 null, r, p 兩欄 ] ) 前 16 碼
```

## 2. 不變式、回頭、待審

```
回頭(x) = 可見 ∧ key(x) ≤ p ∧ e(x) ≤ r ∧ ( W 沒有 h ∨ e(x) > W.h ) ∧ 候選(x, N) ∧ ¬候選(x, W)
          W 是 NULL 或第 0 版 → 空
短路    = N.files ⊆ W.files ∧ N.linked ⊆ W.linked ∧ W.cited ⊆ N.cited ∧ (¬N.lack ∨ W.lack) ⟹ 回頭 = ∅（不掃 Session）
待審    = 帶子裡的 候選(·, N) ∪ 回頭
頁面狀態 = p 之後的可見筆數 + |待審| > 0 ? has_new_data : fresh

I_W：∀ 頁面（第 0 版、W 是 NULL 的除外）、∀ 可見 x、key(x) ≤ p ∧ e(x) ≤ r：
      給過(x) ∨ e(x) ≤ h ∨ 對方擔保的未讀歷史(x) ∨ ¬候選(x, W)
引理：I_W ∧ 回頭 = ∅ ⟹ 每筆已越過的 x：給過 ∨ 未讀歷史（本機或對方）∨ ¬候選(x, N)
```

- 給過＝在這台或對方對這一頁列出過，或使用者網頁編輯時越過（測試自己記；產品不存）。匯入時測試把對方的「給過 ∪ 未讀歷史」併進本機的集合。
- 來源那一邊的任何寫入（來源改檔案、原位完成、來源被刪、來源由匯入新增、關聯增減）都不碰 p、r、W、e(x)、F(x)，所以不可能破壞 I_W；它們只改 N，差集在讀取時算。**Session、關聯的寫入端沒有任何呼叫點**；唯一的例外是永久刪除要縮小 W（§7，清資料的義務）。
- 引理是匯出截短與 G′ 的前提（§6）。

## 3. `advance`：唯一寫 p、r、W 的函式

W 和 p、r 在同一句 UPDATE。帶 token 的三種寫入先在寫入交易裡取**寫入前**的 (N₀, W₀, p₀, r₀)，`相符 = token.bd = 摘要(N₀, W₀, p₀, r₀)`，沒有例外（W 是 NULL、第 0 版都照比）。

| 寫入者（位置） | 條件 | p、標籤、r | W |
|---|---|---|---|
| 標記（`kps` 1888；重播也走這裡） | 相符、沒有 `bk` | 有游標 X：p = max(p, key(X))、標籤 X；r = max(r, min(token.rv, 目前修訂)) | N₀，`h` 照抄 |
| 單段更新帶游標（1783 內容沒變、1801） | 同上 | 同標記 | 存檔後內容的 N，`h` 照抄 |
| 單段更新不帶游標（1801） | 同上 | 不動 | 存檔後內容的 N，`h` 照抄 |
| 整頁儲存、版本 > 0（2215） | 同上 | p = token 的 `at`/`id`（不倒退）；r 同標記 | 存檔後內容的 N，`h` 照抄 |
| 以上四種 | 相符、**有 `bk`** | 不動（游標也不寫） | 「回頭之中 key ≤ `bk` 的 id」併入 W₀ 的 `linked`，**並從 `cited` 拿掉**，其餘照抄 |
| 以上四種 | **不相符** | 不動 | 不動。內容照存；回應帶既有的 `CURSOR_NOT_ADVANCED_WARNING`（標記回 `knowledge_page_checked`，不是拒絕） |
| 第 0 版 → 第 1 版（任何作者） | — | 照既有（Agent：token 的位置與 `rv`；沒有 token：不前進；網頁：p 到儲存當下） | 新內容的 N，`h = r′` |
| 維護確認（1148，沒有 token；N 在這次結案寫完之後算） | 既有條件 ∧ 待審是空的（帶子沒被 200 筆截斷） | 照既有；r = 目前修訂 | N₀，`h` 照抄。條件不成立：三者都不動 |
| 網頁編輯、版本 > 0（沒有 token） | — | p 到儲存當下（一定寫值，不寫 NULL）；待審是空的（帶子沒被截斷）才 r = 目前修訂，和維護確認同一個條件 | 回頭是空的：新內容的 N，`h` 照抄；不空：不動 |
| 整頁儲存、版本 > 0、沒有 token（既有的 `keepReviewedPoint`） | — | 不動 | 不動 |
| 匯入 A（式 1、式 2） | 本機 回頭(W, 匯入後的 N) 是空的 | 式 1、式 2；有推進才寫 | 匯入後的 N，`h` 照抄。回頭不空：三者都不動 |
| 匯入 C、F（式 3） | — | 式 3 | 換進來的內容在匯入後本機的 N，**沒有 `h`** |
| 匯入 D、E | — | 不動 | 不動 |
| 永久刪除 Session（`session-deletion-service.ts` 115 同一個交易） | — | p、r 不動；標籤等於該 id 時設 NULL（既有） | 縮小（§7） |
| 請求更新、建頁（972、978）、migration、還原備份、刪頁、刪專案、`db:redact`、`--remap-root` | — | 不寫 | 不寫 |

為什麼守得住：相符表示讀取時的 N、W、p、r 就是現在的；新越過的是「這次列出」或「讀取時非候選」；沒有 `bk` 表示回頭全列完，舊的越過者在新 W 下也是給過或非候選。有 `bk` 時只把列過的 id 併進 `linked`：`候選(x, W)` 對它們變成真，而它們確實給過。回頭名單在寫入時重算，不靠 token 帶：讀取後才落進「key ≤ `bk`」的紀錄一定換過 e（變可見、時間往前、改檔案），所以不在回頭裡。

## 4. token（前綴 `kpr3.`；舊 token 一律無效、重讀）

| 欄位 | 內容 | 誰檢查 |
|---|---|---|
| `p`、`v` | 頁面 id、版號（既有）；`v` 只用來組 `version_conflict` | 全部；儲存 |
| `vi` | 現行版本列 id | 儲存、標記 |
| `qd` | 遮蔽後問題文字的 SHA-256 前 16 碼 | 儲存、標記 |
| `at`、`id` | 這次讀取讓完整儲存可以主張的位置（既有） | 儲存 |
| `g` | 這次讀取給過的最後一筆新 Session 的 key；和 `at`/`id` 相同時省略 | 標記、單段更新帶游標 |
| `rv` | 這次讀取主張到的修訂（既有 `claimedRevision`：停在第一筆沒列出的候選之前；回頭沒列完時是原本的 r） | 儲存、標記 |
| `rs` | 只在第 0 版的讀取：顯示的最早一筆的 key；沒有更早的是 `['']`；一筆都沒顯示而有更早的就不發 | 只有第 0 版 → 第 1 版的儲存 |
| `bd` | `摘要(N, W, p, r)`，讀取當下 | 標記、儲存：不符 → 不推進 |
| `bk` | 回頭沒列完時，最後一筆列出的回頭紀錄的 key（一筆都沒列是 `["",""]`）；列完就沒有 | 標記、儲存 |
| `t`、視窗四欄 | 既有，不動 | |

```
check(row, token, 操作) =
  1. token.p = row.id                                        否則 invalid_review_token
  2. token.vi = vi                                           否則：儲存 ∧ token.v ≠ row.version → version_conflict（附重試材料）；其餘 → invalid_review_token（內容已改）
  3. token.qd = 摘要(row.question)                            否則 invalid_review_token（問題已改）
  4. token.at/id 等於 p ∨ (token 沒有 id ∧ token.at ≤ p 的時間) ∨ 指到一筆可見而且 key 相符的 Session      否則 invalid_review_token
  5. 有游標 X：X 可見 ∧ key(X) ≤ max(token.at/id, token.g)     否則 invalid_cursor
  之後才比 bd（§3）；bd 不是拒絕
```

- 發行只有一個函式 `issueReviewToken`（收掉 `kps` 502、1027、2048、2556、2582 五處），驗證一個 `checkReviewToken`。
- **回條 token**（單段更新成功後回的）：同位置、同 `rv`、同 `g`、新 vi。`相符 ∧ 沒有 bk ? bd 在 W 寫完之後重算、不帶 bk : 沿用原 token 的 bd、bk`。後半和重試 token 同一條：換發憑證不可洗掉舊憑證沒通過的前提，所以推不動的 token 換發後仍推不動，Agent 要重讀。「讀取 → 自己改一段 → 標記」用它。
- **重試 token**（`version_conflict` 附的）：`g`、`bd`、`bk` 沿用原 token。別人推進過進度或改過依據時它存得了內容、推不動進度。
- **重播**（同一個 `idempotencyKey`）：先回 `duplicate: true`，內容不再驗。帶游標時先問 `key(X) ≤ p`，成立就不驗也不警告（`kps` 1862–1876 既有，不要拿掉）；不成立才走第 3–5 步與 `bd`，不過就回既有警告。
- 標記一定要帶 token。第 0 版的標記不寫位置。不加見證 `w`。

## 5. 讀取端、分批、文字

- 回頭紀錄依 key 排在帶子前面，一起受一次讀取的筆數與字數預算限制；列在既有位置，原因 `late`。對得到段落的進段落；對不到的，完整讀取列在 `sessions`，`reviewOnly` 列在 `unmappedSessions`。不加回應欄位。
- 帶子的候選：`lateSessions`（`kps` 2607–2670）的 SQL 在 `N.lack` 時不套檔案與關聯條件，否則三個 `EXISTS` 再 `OR` 一支「x 沒有可用的檔案清單」；`cited.length === 0` 不再回空；`examined.filter(mapped)` 改成全部保留；拿掉 `lateComplete`。SQL 那一支要和 `isChangedFilesMetadataConfirmed` 有對照測試。
- 回頭用 JS 的 `候選(x, B)`：先短路；過不了才讀一次專案的輕欄位（id、完成時間、`receipt_revision`、兩個檔案欄，`receipt_revision ≤ 這批頁面最大的 r`），同一次呼叫裡的多頁共用。清單的晚到筆數要含回頭，否則頁面不亮。
- `notListed`（有數字才出現；三個數字不重疊；不寫「讀過」「在上次檢查之後才到」）：

```json
"notListed": { "confirmedUnrelated": 31, "partialEvidence": 6, "unreadHistory": 40, "notes": [
  "31 Sessions share no file and no link with any cited source, and every section cites a source with changed files. They are not listed in this read.",
  "6 Sessions share no file or link with the cited sources that have changed files, but some cited sources have no file list, so whether they relate is not established. They are not listed in this read. Find them with work_search if this page needs them.",
  "This page has never been written. This read shows the newest 60 Sessions; 40 older ones are not shown. They stay unread history after you save: not read, and not counted as new data." ] }
```

- `unreadHistory` 只在第 0 版的讀取（= 可見而且 key < `rs` 的筆數）與第一版回條出現：`warnings` 多一則 `"40 older Sessions were not read for this first version. They stay unread history."`
- `page.readFrom`：`"start"`、`"unknown"`、或 `{ "completedAt", "sessionId" }`。
- 帶子超過 200 筆候選而這一輪沒東西可列：`review: "none"`、`truncated: true`，`notes` 加 `"More late Sessions are waiting. Mark checked with this reviewToken, then read again."`
- 拒絕的文字四則（`reason`／`fix`）：
  - `invalid_review_token`：`throughSessionId needs the reviewToken of the read that returned that Session, so nothing was written.`／`Read the page with work_get_knowledge_page_context and pass its reviewToken unchanged.`
  - `invalid_cursor`：`throughSessionId is later than the last Session this read returned, so nothing was written.`／`Pass the last Session with reason "new" from that read (or its checkedThroughCandidate), or read again.`
  - `invalid_review_token`：`The page's question changed after this read, so nothing was written.`
  - `invalid_review_token`：`The page content changed after this read, so nothing was written.`／`Read the page again and pass its reviewToken. After your own section update, pass the reviewToken that update returned.`
- 匯入結果兩個計數（照匯入**後**的頁面證據分）：`knowledgePagesConfirmedUnrelated`「N 筆本機工作紀錄和換進來的頁面內容沒有共用檔案或關聯，匯入時沒有列出。」`knowledgePagesPartialEvidence`「M 筆無法判斷是否相關（頁面有來源沒有檔案清單），匯入時沒有列出。需要時用搜尋找。」

## 6. 閱讀起點、匯入、匯出

**閱讀起點 q**：第 0 版存成第 1 版、作者是 Agent、token 帶 `rs` 時寫進第 1 版那一列；之後每個新版本照抄前一個現行版本列（`insertVersion`，`kps` 2076）；版本列寫入後不改。是值不是參照，不用 `walk_seq`、`receipt_revision`。舊資料、網頁建立的第一版、沒有 `rs` 的第一版是 NULL＝未知，不回填、不由 p 或 `created_at` 推導。同一個 id 的版本列兩邊都有時，這兩欄不比較、以本機為準（`pdt` 990）。**q 不出現在任何進度式子裡**，只用於 `readFrom`。

**擔保**（匯出端先截短，所以檔案的 p_I 之前每一筆在對方都是：給過、對方的未讀歷史、或對方當下非候選）
```
G  = { s 在檔案裡 ∧ 這次匯入對 s 的處置是 新增、更新、或「兩邊逐欄相同」 ∧ key(s) ≤ p_I }
G′ = { s ∈ G：¬候選(s, 匯入後的本機) ∨ 候選(s, 匯入檔) }
```
「匯入檔」那一份資料：Session 的檔案欄取檔案列，**關聯取檔案裡未移除的關聯列**，段落取這一頁匯入後的內容；檔案裡沒有的 Session 當成不存在。前綴(清單, 放行) = 從頭連續放行的筆數。

| 情況 | 判定 | p′、r′ | W | q | 標籤 |
|---|---|---|---|---|---|
| A 同版本同內容 | `sameBody` ∧ 現行版本列 id 相同 ∧ `newer-wins` | 式 1、式 2（本機回頭要是空的） | 有推進：N，`h` 照抄 | 不變 | p′ ≠ p 時是 p′ 那筆的 id，否則不動 |
| B 文字相同、版本列不同 | `sameBody` ∧ 不是同一列 | 不合併，交給既有的版本排序：現行列是匯入的 → 同 C；是本機的 → 同 D | 同左 | 跟著現行列 | 同左 |
| C 換成對方內容 | `importedBody` ∧ `newer-wins` | 式 3 | N，沒有 `h` | 對方那一列的 | p′ = p_I 而且檔案有標籤時沿用，否則 NULL |
| D 保留本機內容（檔案較舊、已在本機歷史、衝突） | | 不動 | 不動 | 不動 | 不動 |
| E `merge` 策略下的既有頁面 | | 不動 | 不動 | 不動 | 不動 |
| F 整頁新增（含 `merge` 下新增的頁） | 本機沒有這一頁 | 式 3，r_L 當 0 | N，沒有 `h` | 跟著列進來 | 同 C |
| G 舊格式檔案（schema 版本 < 本批 migration 號） | | A：不動。C、F：p′ = 檔案的 p（標籤與固定值不同時取較後者，只在這裡做），r′ 照式 3 | 同 C | NULL | 同 C |

```
式 1（A，計畫階段）  U = 匯入後本機可見、key > p_L，依 key；n = 前綴(U, s ∈ G′)；p′ = n = 0 ? p_L : U[n−1] 的 key
式 2（A，尾端）      B = 帶子（key ≤ p′、e > r_L、沒被引用），依 (e, id)；n = 前綴(B, s ∈ G′)；停 = B[n]
                    r′ = max(r_L, { e(s)：s 在前 n 筆 ∧ (停 不存在 ∨ e(s) < e(停)) })
式 3（C、F，尾端）    V = 本機可見、key ≤ p_I，依 key；n = 前綴(V, s ∈ G′ ∨ ¬候選(s, 匯入後的本機))
                    p′ = n = |V| ? p_I : n = 0 ? ('', NULL) : V[n−1] 的 key；r′ = max(r_L, { e(s)：可見 ∧ key(s) ≤ p′ })
                    兩個計數 = { s：key(s) ≤ p′ ∧ 沒被引用 ∧ s ∉ G′ } 依頁面證據分
```
- 沒有任何一處取兩台的最大值。A 只放行 G′；C、F 才放行非候選並計數。r′ 不是「匯入後的目前修訂」；同檔第二次匯入零寫入（整列相同，含 `review_basis_json`，排除 `update_requested_at`）。
- 頁面列逐欄相同時 `planExistingRow` 的 `equalRows` 先回 `skip`：要在那之前登記這一頁是情況 A，尾端才算式 2。
- 尾端順序（同一個交易）：計畫的列先寫 → `settlePagePositions`（式 2、式 3）。位置在 `settleReversedConfirmations` 旁（`pdt` 3310），A5 換號之後。沒有任何尾端換號。
- 計畫階段每個檔案列至多 `hydrateRow` 一次（記在計畫裡）。p_I 沒有 id 時 `key ≤ p_I` 改成「完成時間 ≤ 那個時間」。
- 拿掉 `markAddedPagesReviewed`、`importedCursorIsAhead`、`sessionCompletedAt`；`PAGE_BODY_COLUMNS` 拿掉兩個位置欄（`sameBody` 只比段落、`sourced_through`、`last_author`）。

**匯出截短**（整份與串流兩條路）：`匯出的 p = 待審 是空的 ? p : 待審中 key 最小那筆之前最後一筆可見 Session 的 key（沒有就是 ('', NULL)）`；p 被截短時標籤匯出 NULL。帶子被 200 筆截斷時，沒檢查到的一律當待審（一句 `MIN`）。不匯出 e、r、W。q 跟著版本列原值匯出。

## 7. 永久刪除

`session-deletion-service.ts` 刪除交易裡，對同專案每一頁 `review_basis_json` 非 NULL 而且提到該 id 或可能含它的路徑者：`cited`、`linked` 去掉該 id；`files` = 原 `files` ∩（其餘 `W.cited` 現在的檔案聯集，在刪除該列**之前**算）；`lack`、`h` 照抄。不可清成 NULL。依據變小只會讓 `候選(x, W)` 由真變假，I_W 一定保持，頂多多給。這是清資料的義務（`docs/architecture.md` 310「只保留 id」），不是守進度的義務。`sections_json` 裡的引用 id 照既有留著，所以之後的 N.cited、W.cited 仍會有它（只有 id）。

## 8. 合併後的矛盾檢查

**a. `bd` 含 p、r 之後的既有測試**（讀碼，沒有跑）
- 契約變更一句：讀取之後頁面進度被別的操作推進過（標記、維護確認、匯入、另一個 Agent 帶游標的儲存），或依據變了，這個 token 仍可存內容，但不推進位置。以前是「游標不倒退，較遠的照推」。
- 讀過的案例裡，**沒有一條斷言要放寬**：
  - `tests/storage/knowledge-page-review-token.test.ts:337`「keeps the review cursor when an older legal token saves after a check」：存檔成功、位置留在 third，結果相同，原因由「不倒退」變成「不相符」。只要換寫法：標記要帶讀到 third 的那次 token（原本就在「標記要帶 token」名單）。
  - 同檔 `:304`、`tests/storage/knowledge-page-late-sessions.test.ts:191、217`：讀取後只多了新 Session 或匯入的 Session，來源庫沒有這一頁，N、W、p、r 都沒變，照舊推進。**`bd` 不可以放目前修訂或 Session 筆數，否則這三支會紅。**
  - `tests/storage/knowledge-page-save-flow.test.ts:339、281`（重試 token）：內容照存，位置本來就不動。`:432`（重送時才補游標）：第一次呼叫沒改引用，W 的字串不變，`bd` 仍相符。第一次呼叫若改了引用，重送補的游標不會生效並帶警告，這是新行為，沒有既有測試。
  - `:160`、`tests/storage/knowledge-page-maintenance.test.ts:102`：只是標記要帶 token。
- 沒有逐支看的：`tests/mcp/server.test.ts`、`tests/storage/knowledge-pages.test.ts`、`retrieval-quality.test.ts`、e2e。找法：`git -C S/w-675 grep -nE "markKnowledgePageChecked|acknowledge|maintainedKnowledgePages" 49522ac1 -- tests`，看同一支裡是否「先取 token、再有別的推進、最後用舊 token 期待位置前進」。這種紅了算契約變更，交主會話看；其餘紅燈停。

**b. 分批與重送**（`k1.mjs`，150 筆回頭）
- 標記一批後 W 多了 60 個 id，下一次讀取的 `bd` 不同，這是預期。
- 同一批沒有鍵再送一次：`bd` 不符，零寫入，回 `knowledge_page_checked`（打包沒有帶警告，規格要帶）；之後 2 輪列完，漏 0、重給 0。
- 同一批帶同一個冪等鍵的單段更新再送：`duplicate: true`，零寫入；之後同上。

**c. 匯入的 `h` 與三種事實**
| 情況 | `h` | 理由 |
|---|---|---|
| C、F | 沒有 | 對方沒說哪些是未讀歷史；本機到達序號和對方無關 |
| A 有推進 | 照抄 | 新越過的都在 G′，由對方擔保；本機舊的越過者由「回頭是空的」保住 |
| A 沒推進、D、E | 不動 | 什麼都沒寫 |

匯入來的頁面上，一筆已越過的紀錄是下列之一，文字各不相同：
- 對方擔保（G′ 而且在兩邊都是候選）：對方列出過，或在對方第一次閱讀範圍之外。本機不列、不計數、不說讀過；`readFrom` 照對方那一列顯示，Agent 看得到範圍起點。
- 確認不相關／部分證據（越過時本機非候選）：匯入結果的兩個計數；之後變成候選就回頭。
- 未讀歷史的數字：匯入來的頁面不顯示（只有第 0 版的讀取與第一版回條有）。

**用 q 讓匯入端少列未讀歷史：做不到，維持多給。**試過的式子是「匯入來的頁面上，`e(x) ≤ 匯入當時的 r′ ∧ key(x) < q` 就不回頭」。反例［推論，打包沒有 q］：R 建頁後補登較早的 x（key < q），當時確認不相關、已越過，匯出。L 匯入（F），x 隨檔案來，兩個條件都成立。L 替來源補上會和 x 相交的檔案：L 不回頭，匯出不截短。L 存新版本後 R 匯入（C）：x 在檔案的資料下是候選，屬於 G′，式 3 越過它，W 寫成 N，x 在兩台都沒給過而 R 是 `fresh/0`。這正是第 4 輪的 H-2。根因沒變：key 與 q 是業務時間，分不出「第一次閱讀時就在」與「之後才補登」；能分的只有到達序號，而它不可攜。

**d. 永久刪除與 `source_missing`、N.lack 同時發生**（`k2.mjs`）
- 被刪的是某段唯一的有效來源：N.lack 變真，p 之前 `e > h` 而且在 W 下非候選的全部回頭（實測 5 筆加原本亮著的 1 筆，`has_new_data/1 → /6`，一輪給完，最後 `fresh/0`、W.lack = true）。`e ≤ h` 的未讀歷史不回頭。那一段另外由既有的 `source_missing` 標示，兩個訊號互不依賴。
- 刪除前發的 token：N 變了，`bd` 不符，標記不推進（實測仍是 `/6`）。
- 縮小與不縮小在進度上結果相同；差別只有 W 裡還有沒有路徑與 id（縮小：都沒有）。
- 被刪的不是唯一有效來源（`b6.mjs`）：N.lack 不變，只少了它的檔案，沒有多給。

**e. 清單與詳情共用一次專案讀取**
- 清單（`toRecords`，`kps` 1506 起）現在讀被引用列時只取 id、標題、時間、作廢，沒有檔案欄也沒有關聯。算 N 要多讀：同一句加兩個檔案欄，另加一次以被引用 id 批次查 `session_links`（兩個方向）。這是每次清單都有的固定增加。
- 全部頁面都短路時，不掃 Session（紅隊 `perf.mjs`：200 頁 0.9–1.4 ms、0 列）。有頁面過不了短路時，讀一次專案輕欄位，多頁共用（5,000 筆 × 200 頁全變：345 ms，合成資料）。
- `knowledgePages.list`、`knowledgePage.context` 在 `packages/storage/bench/scale-known-violations.json` 已有紀錄。本輪沒有量 work 閘門；c3 用既有的 raised 流程記錄，超過而且「短路後仍超過」就停。
- 既有測試與 bench 直接改 p、r 而沒有 W 的（`tests/storage/scope-work.test.ts` 254、538；`packages/storage/bench/read-paths.bench.mjs` 511）W 是 NULL，量到的不含回頭；c3 另補一組有 W 的。

## 9. 五個 commit（同一人、同一條分支、一次合併；c5 之前不發布）

順序 c1 → c2 → c4 → c3 → c5。c4 提前：它不依賴 A5，而且先把「第 0 版存成第 1 版」那一段的寫入整理好，c3 只在同一處多寫 `h`。每個 commit 在自己的 SHA 上單獨通過，分層照 `brief-principles.md`。migration 一個，號碼合入時才取（A5 → 批 B 的索引 → 本批 → #718）。

**共同不可碰**：`store.ts`、`session-record-service.ts`、`metadata-backfill-service.ts`、`sessions` 的其他寫入（A5、A4 k6 的範圍）；`reviewSections` 的邏輯；`tests/storage/knowledge-page-review-token.test.ts:236、267` 的斷言；`tests/storage/project-data-transfer.test.ts:2951`「lets a content edit win…」的斷言（只准把 `setCursor` 改成同時寫固定值）；`project-data-import-stream.test.ts`。

### c1 欄位與固定的 p
- 檔案：`schema-migrations.ts`、`database-schema.ts`、`kps`（`reviewedPoint` 不查 Session；1148、1783、1803、1888 寫 `covered_through_* = key(X)`；`PageRow` 加 `review_basis_json`；`insertVersion` 多兩欄先寫 NULL）、`attention-service.ts` 297、`pdt` 261–267 與 990、`packages/core/src/{project-data-columns,time-columns}.ts`（只加版本表兩欄；`read_from_completed_at` 是時間欄、`empty: "kept"`）、`packages/schema/src/index.ts` 2623（兩欄預設 NULL）。
- migration：三個 `ALTER TABLE … ADD COLUMN`（版本表兩欄、`knowledge_pages.review_basis_json`），不回填；再加舊列換算：
```sql
UPDATE knowledge_pages SET covered_through_completed_at = COALESCE(sourced_through, '')
WHERE version > 0 AND covered_through_completed_at IS NULL;
UPDATE knowledge_pages SET covered_through_completed_at = s.completed_at, covered_through_session_id = s.id
FROM sessions s WHERE s.id = knowledge_pages.checked_through_session_id AND s.project_id = knowledge_pages.project_id
  AND knowledge_pages.version > 0
  AND (covered_through_completed_at < s.completed_at
       OR (covered_through_completed_at = s.completed_at
           AND (covered_through_session_id IS NULL OR covered_through_session_id <= s.id)));
UPDATE knowledge_pages SET checked_through_session_id = NULL
WHERE checked_through_session_id IS NOT NULL AND checked_through_session_id IS NOT covered_through_session_id;
```
- 位置合併先沿用「較後者」、比固定值（c5 才換）。W 不進 `project-data-columns.ts`、`PAGE_BODY_COLUMNS`、`equalRows`。
- 測試：改完成時間不移動游標；兩台只差標記位置不報內容衝突；換算第二次零改動、第 0 版不被寫上位置；網頁編輯過的舊頁（位置是 NULL）換算後的位置和 `sourced_through` 相同，讀到的待審清單前後一致；網頁編輯後位置不是 NULL；覆蓋類登記（`text-column-coverage`、`session-copies-coverage`（`read_from_session_id` 與 W 裡的 id：歷史裡的一個位置）、`time-columns`、`stored-times`、`tests/schema/project-data-transfer.test.ts:160`、`project-data-world.ts`、`schema-migrations`、`upgrade-samples` 與 `tests/fixtures/upgrade/manifest.json` 附上一版樣本、`knowledge-page-import-merge.test.ts:312`）。
- 錯版：`reviewedPoint` 改回查 Session；兩欄留在 `PAGE_BODY_COLUMNS`；換算不加 `version > 0`；網頁編輯仍寫 NULL。
- CHANGELOG：「已經因為改完成時間而漏掉的紀錄救不回來。」「舊版 App 匯入新檔，遇到只差位置的頁面會報內容衝突，資料不遺失。」

### c2 token 骨架
- 檔案：`kps`（`issueReviewToken`、`checkReviewToken`；§4 的 `vi`、`qd`、`g`、`rs`、第 1–5 步、回條 token、重播）、`apps/mcp/src/server.ts`（兩個工具的說明與回應型別，先刪字再加字）、`docs/mcp-tools.md` 的 token 段、skill `references/knowledge.md` 第 27 行（標記要帶 token）。
- 測試：游標超過 `g` 被擋；問題被改被擋；匯入換內容後舊 token 標記被擋；讀取 → 自己改一段 → 原 token 擋、回條 token 過；沒有 id 的較舊位置過、兩種竄改擋（`:236`、`:267` 不改）；作廢後重播仍是 `duplicate: true` 沒有警告（`save-flow.test.ts:559`）。「標記要帶 token」的 31 個呼叫與 `kpr3.` 前綴的 8 處照第 3 輪名單改造法。
- 錯版：不比 `g`；不比 `qd`；標記不比 vi；第 4 步放寬成「≤ 現在的 p」；重播不先問 `key(X) ≤ p`。
- CHANGELOG：「標記要帶 token。」「舊 token 要重讀一次。」「別人改過頁面內容後要重讀才能標記。」

### c4 閱讀起點
- 檔案：`kps`（第 1 版寫 `rs`、之後照抄、`readFrom`、建立 `notListed` 欄位並放 `unreadHistory` 與回條文字，c3 再加另外兩個數字）、`apps/mcp/src/server.ts`、`docs/mcp-tools.md:671`。
- 測試：60 筆上限截掉較早的 → 起點是顯示的最早一筆；全部顯示 → `('', NULL)`；第 2 版之後 `readFrom` 不變；舊頁、網頁建的頁是 `"unknown"`；起點那筆被刪、作廢、改時間後值不動；12 種匯入組合後仍是「合併後 version 最大那一列」的值。
- 錯版：新版本不照抄；用 p 回填舊頁。
- 文件：「第一次寫頁面時只讀最近的一段工作紀錄。更早的紀錄是『未讀取的歷史』：不算新資料，也不算讀過。」「升級前建立的頁面沒有第一次閱讀範圍的紀錄，顯示為未知。」

### c3 相關性、W、回頭（相依：A5 已合入）
- 檔案：新檔一個（`N`、`候選`、`摘要`、`回頭`、短路、`前綴`）、`kps`（`advance`、`lateSessions`、清單、`bd`／`bk`、`notListed`）、`session-deletion-service.ts`（§7 一處）、A5 的換號述詞加 `OR F′ ≠ F`（那一個 SQL 片段所在的檔案，只加這一項）、`apps/mcp/src/server.ts:1447、1476`、`docs/mcp-tools.md:659`、skill `references/knowledge.md:35`。
- 固定案例（新檔 `tests/storage/knowledge-page-review-basis.test.ts`；隨機序列不能代替）：

| 測試名 | 來源 | 正確結果 | 會讓它紅的錯版 |
|---|---|---|---|
| two readers: the earlier token does not pass a Session neither read listed | `b1b` | `has_new_data/2`，x2 之後給 | `bd` 只算 N |
| a basis that changed and changed back does not let an old token advance | `b2b` | `has_new_data/1`，x 給 | `bd` 只算 N；不比 `bd` |
| a source changed after the read keeps the mark from advancing | `a6` 第二列 | x 給 | 不比 `bd`，直接寫 W |
| an upgraded page without a basis still compares the state | `b8` | `has_new_data/1` | W 是 NULL 時不比 |
| the receipt token of a section update marks; the read token does not | `b7` | 回條 token 推進 | 回條沿用原 `bd` |
| a receipt token issued after a source changed does not advance | `S/rt-kp5/r1.mjs` 乙（帶、不帶游標各一） | 仍 `/2`，x 之後給 | 回條一律重算 `bd` |
| a receipt token issued before the raised Sessions were all listed does not advance | 同檔 丙 | 仍 `/90`，90 筆都會給 | 回條一律不帶 `bk` |
| a receipt token issued after another reader advanced does not advance | 同檔 丁 | 仍 `/2`，x2 之後給 | 回條一律重算 `bd` |
| a Web edit while Sessions are raised moves neither the basis nor the revision | `S/rt-kp5/w6.mjs` | x2 之後給 | r 的條件只看帶子 |
| a section update without a cursor rewrites the basis only | `b4` 末列 | p、r 不動，W 換 | 表裡漏這一列 |
| a Session recorded after the page was written, earlier than its start, returns when its source gains a file | `b3` 單機半 | 回頭列出 | 用 key 與 q 判斷 |
| unread history of the first read does not return | `b3` 的建頁前三筆、`k2` | 不列 | 不變式沒有 `h` 那一項（要有建頁時超過 60 筆的資料） |
| raised Sessions page through 59, 60, 61, 120, 200, 201 without loss or repeat | `b6`、`a6` 250 筆 | 1、1、2、2、4、4 輪 | 有 `bk` 仍把 W 寫成 N |
| a resend of the same batch writes nothing | `k1` | 零寫入 | — |
| an in-place completion that adds files or links brings back the earlier Session | `a1` 五列 | 給，x 的 e 不變 | 讀取不算回頭 |
| a source added by import brings back the earlier Session | `a3` 兩列 | 給 | 同上 |
| a source change on one page does not relist on another | `a3` 副作用 | 別頁 x 的 e 不變 | 用換號處理回頭 |
| deleting a cited Session leaves no path in the basis and keeps the pending one | `b6` 永久刪除、`k2` | 找不到路徑，x 仍給 | 不縮小；清成 NULL |
| deleting the only sourced Session of a section brings back the earlier ones | `a6` E2、`k2` | 全部列出 | — |
| a changed citation does not bring back earlier unrelated Sessions (limit) | `b4` 前三列、`a6` E1 | `fresh/0`，標明限制 | — |
| a `[]` source alone makes the section lack evidence | 第 3 輪 `c12` | `has_new_data/1` | 有效(c) 不要求非空 |
| partial evidence is counted apart and does not hold r | 第 3 輪 | 兩個數字分開 | 併成一個數字 |
| 201 candidates leave the 201st unchecked | 第 3 輪 `r3` | r 停在它之前 | 放回 `lateComplete` |
- `F′ ≠ F` 比的是 F（含確認旗標），不是檔案欄的文字。
- c5 還沒到時，匯入換內容（C、F）先把 W 設成 NULL（未知，不回頭），c5 再換成正式規則。
- 單機性質測試（`knowledge-page-progress-property.test.ts`；「給過」含維護結案的那一筆自己；動作含用回條 token 標記，頁面要有未讀歷史；產生器可參考 `S/rt-kp5/g6.mjs`）：新增、補登、標記、儲存、維護確認、網頁編輯、作廢還原、改時間、加關聯、改 x 檔案、改來源檔案、引用開工記錄再原位完成、結案帶關聯、永久刪除來源（要檔案資料庫）、較早的 token 標記。每步斷言 I_W，最後反覆讀取加標記要收斂。引用改變記成限制，其餘不得排除。
- 「有 `bk` 仍推進 p、r」是等價錯版，不要求測試。
- 文件：`docs/mcp-tools.md:659` 改成「晚到的工作紀錄：和頁面來源有共用檔案或關聯的會列出；無法判斷的（它沒有檔案清單，或頁面某一段沒有任何有檔案的來源）也會列出；確認無關的只回報筆數。引用來源之後補了檔案、加了關聯、被永久刪除或才匯入，而讓較早的紀錄變得相關時，那筆會再出現一次。」限制三句：「頁面的引用改變後（新增、換掉或拿掉），更早就被判為無關的紀錄不會自動再列出；需要時用 `work_search` 找。」「升級前就越過的紀錄不會因為升級前的來源變動而再列出；升級後第一次標記或儲存之後，來源改變時可能列出升級前沒讀過的較早紀錄。」「讀取之後頁面進度被別的操作推進過時，這次的 token 仍可儲存內容，但不推進檢查位置；重讀後再標記。」另：回頭讓頁面變成有新資料，但不改「需要處理」的指紋，已延後的提醒不會提早出現。

### c5 匯入與匯出（相依：c3、A5、批 A 的 a1 與 a6；修 `ruling-exit-version-rank-a7.md` 收件裁定第 4 點）
- 檔案：`pdt`、`project-data-export.ts`、`project-data-export-stream.ts`、`packages/schema/src/index.ts`（兩個計數）、顯示匯入結果的網頁元件與兩個翻譯檔、`docs/architecture.md:31`、`docs/mcp-tools.md:673`、`CHANGELOG.md`。
- 固定案例（`tests/storage/knowledge-page-import-progress.test.ts`）：

| 測試名 | 來源 | 正確結果 | 會紅的錯版 |
|---|---|---|---|
| two machines: a Session recorded before the start is not swallowed by a round trip | `b3` | L `has_new_data/1`，x 給 | 起點規則 q |
| a same-content import does not advance while local Sessions are raised | `b6`「錯版 A」 | 匯入後仍亮，x 給 | A 有回頭仍推進 |
| an adopted page takes the basis of its new content | `b6`「錯版 C」 | W 是新來源的檔案；補檔案後 x 給 | C、F 不寫 W |
| the peer deleting a cited Session does not hide a pending one | `a2` 第一、二列，`a5` | L 維持亮，x 給 | 只用 G；匯出不截短 |
| the peer voiding a cited Session is not a deletion | `a2` 第三列 | `fresh/0` 正確 | — |
| the peer changing a citation is the documented limit | `a2` 第四列 | `fresh/0`，標明限制 | — |
| a source only one side gave files keeps the Session pending | 第 3 輪 `c1` A、C | 維持待審，第二次零寫入 | 只用 G |
| a link only one side has is read from the file | 第 3 輪 `c15` 關聯 | 維持待審 | G′ 的關聯讀本機 |
| the export stops before the first pending Session, raised ones included | 第 3 輪 `c7`、`a2` | 檔案的 p 在它之前 | 截短不含回頭 |
| the two import counts follow the page evidence | `b6` M-1 | 齊 1／0，部分 0／1 | 不分證據 |
| importing the same file twice writes nothing | 全部 | 整列相同 | r′ 設成目前修訂 |
- 多機性質測試：兩台、三台，含舊檔重匯、`merge`、永久刪除；斷言 I_W（給過集合照 §2 併入）與第二次零寫入。
- 不該紅：`project-data-transfer.test.ts:2892`、`:2951` 及同檔「never moves backwards」「converges both ways」「adds nothing under merge」「still reports a conflict」；`knowledge-page-late-sessions.test.ts:365、373`。
- 文件：`docs/architecture.md:31`「頁面隨檔案新增，或換成對方內容時，位置從最前面重新算：只越過對方有擔保的紀錄（對方列出過，或在對方第一次閱讀範圍之外），以及當下確認和頁面無關的紀錄，停在第一筆沒有擔保而且可能相關的紀錄之前。」「另一台還有待看的較早紀錄時匯出，匯入端採用它的頁面內容後，會從那一筆起重新列出。」「由匯入得到的頁面，引用來源改變時可能把對方建頁時沒讀、或讀過但當時無關的較早紀錄列出一次。」`docs/mcp-tools.md:673`「Web 手動編輯會把頁面位置移到儲存當下。這是使用者自己的檢查：系統沒有把儲存前完成的 Session 給任何人讀過，之後也不把它們算成新資料。」翻譯鍵 `已檢查至 {value}` → `檢查位置：{value}`（en `Check position: {value}`）。
- CHANGELOG：「匯入不再取兩台較後的位置。」「升級後少數『需要處理』的延後會再出現一次。」「舊格式匯出檔沒有截短：同內容時不用它推進，換內容時沿用檔案的位置。」

## 欄位讀者

指令：`git -C S/w-675 grep -nE "SELECT \*|[ (][a-z_]+\.\*" 49522ac1 -- packages/storage/src`（本輪重跑 63 行）；bench 另看 `packages/storage/bench/lib`。

| 整列讀者 | 處置 |
|---|---|
| `kps` 1463、1468（`findPage`、`findPageById`） | 帶出 W，要的：`advance`、回頭、token 都從這一列讀 |
| `kps` 926（清單，LIMIT 200）、1492（依專案） | 帶出 W，清單要用（晚到筆數含回頭）。不改查詢，量讀取量 |
| 其餘 59 行 | 不是 `knowledge_pages`；版本表沒有整列讀者（15 處都明列欄位） |
| `bench/lib/finalize-call.mjs` 約 247（照抄 1492 的 SQL） | 會帶出 W；SQL 文字不變，不用改 |
| `bench/lib/synthetic-scale.mjs` 479、`synthetic-window.mjs` 319（整列當樣板複製） | W 跟著樣板複製，樣板是 NULL 就全是 NULL；c3 補一組有 W 的量測 |
| `bench/lib/work-result.mjs` 約 128（整表比對） | 會比到 W；W 的字串是確定的（陣列排序、鍵序固定），**寫入時鍵序要固定** |
| `pdt`、兩個匯出檔 | 照欄位清單走，清單不加 W |

## 實測（本輪，`S/adv-kp5/`）

重跑：`cd S/adv-kp5 && export STORE=p STOREFILE=./store6.mjs && nice -n 10 ../nodes/node-v24.24.0-linux-x64/bin/node b6.mjs merge useH`；其餘同式。輸出 `out-fixed.txt`、`out-b6.txt`、`out-g5-m2.txt`、`out-g5-m1.txt`、`out-k1.txt`、`out-k2.txt`。

| 項目 | 結果 |
|---|---|
| `b1b bind`、`b2b bind`、`b3 h`、`b8` | 與紅隊報告相同：`has_new_data/2`、`/1`、L `/1` 而 R `/4`、`/1`；x 都給了 |
| `b6 merge useH` | 59–201 筆 1、1、2、2、4、4 輪；漏 0；刪除四種與報告相同；M-1 兩個數字分開 |
| `g5 m=2 bind=1 wrong=merge,useH` | 33 組、1,664 次檢查：違反 0、第二次寫入 0、收斂未完 0 |
| `g5 m=1 hot=1` 同參數 | 47 組、2,066 次檢查：0 |
| 加 `noW`（讀取不算回頭） | 31 組：違反 7（紅） |
| `k1`、`k2` | §8 b、d |

**打包沒有**（規格有、沒有跑過）：回條 token 在 W 寫完後重算（`b7 bind` 在打包裡回條 token 推不動進度，正是這個缺口）；永久刪除的縮小（手動改值）；`h` 缺就不比、C 與 F 不寫 `h`；第 0 版的 `bd`；`bd` 不符時的警告；W 與 p、r 同一句 UPDATE（打包事後補寫再還原）；q、`rs`、`readFrom`、`notListed`、未讀歷史的數字；網頁建第一版時的 `h`；短路與多頁共用讀取（只在 `perf.mjs` 另測）；兩個計數接進匯入結果型別；帶子的 SQL 新分支；G′ 遇到對方的未讀歷史（產生器的頁面沒有未讀歷史）。

## 參考資料對照

| 資料 | 用在哪裡 |
|---|---|
| `ruling-kp-user2-1222.md` | 裁決 1 → §6（不取最大值、只合併同一版本列的證據）；裁決 2 → 頁面證據三態與兩個計數；裁決 3 → q 的身分是值、三者各自定義、舊資料未知 |
| `ruling-kp-user-1222.md` | 甲 → 待審含無法確認的；乙 → `h` 與未讀歷史不回頭；「不另建機制」→ 不加表 |
| `rt-kp-review-design-4-disposition.md` | 九點全部併入；第 2 點的「寫 0」改成不寫 |
| `rt-kp-review-design-4.md` | H-1、H-2、M-1–M-3、寫入者表、短路、bench 四處、錯版表 |
| `advice-kp-review-4.md`、`-4-disposition.md` | W、回頭、`advance`、匯入前置條件；`nd`、`k`、64 KB、起點規則、W 是 NULL 不比，都已刪 |
| `advice-kp-review-3.md`、`-3-disposition.md` | 固定的 p、候選、G′ 與三式、截短、token 第 1–5 步、閱讀起點、文字、測試名單；規則 R、`renewRaised`、關聯換號已刪 |
| `research-kp-review-r4.md` | 「依據是進度的一部分」的前例與三條路 |
| `research-kp-review.md`、`research-kp-review-inventory.md` | 兩份逐位元組相同（`cmp`）；「別台的 p 不能配本機的 r」、e = 0 的舊 Session |
| `research-a5-recheck-disposition.md` | 第 4 點換號述詞（加 `F′ ≠ F`）；第 6 點取號順序 |
| `ruling-exit-version-rank-a7.md` | 收件裁定第 4 點（標籤取較遠者）由 c5 的標籤欄改掉 |
| `S/wi-q/k-exit1.out` | 只改狀態不建版本會卡內容衝突 → W 與位置欄不進正文欄 |
| `S/wi-q/k-exit2.out` | `max_page_count` 一則，和本題無關 |

## 主張分級

- ［實測·打包］「實測」表每一列；§8 b、d 的數字。
- ［讀碼］清單沒有讀檔案欄與關聯（`kps` 1506–1570）；永久刪除只有一處刪 Session 列（`git -C S/w-675 grep -nE "DELETE FROM sessions\b" 49522ac1 -- packages apps` 一行）；維護確認「別的 Session 在中間完成就都不動」（`kps` 1143 的註解）；§8 a 的六支測試；bench 四處。
- ［沿用，沒有重驗］第 3 輪的行號、31 個標記呼叫、`c*`／`r3` 案例；紅隊的 `perf.mjs`、`db:redact` 與 `--remap-root` 不必處理。
- ［推論］`h` 缺就不比（e = 0）；§8 c 的反例；回頭名單可在寫入時重算（靠 A5 加 `F′ ≠ F` 的換號）；`bd` 在重播時的行為；清單多讀兩欄的量。
- 待實作者驗證：`node:crypto` 摘要在兩個 Node 版本一致；`save-flow.test.ts:432` 不紅；SQL 分支與 JS 候選等價；清單與 `context` 的 work 閘門數字；`e = 0` 的 Session 在沒有 `h` 的頁面會回頭。

## 反例嘗試

| 試了什麼 | 結果 |
|---|---|
| 同一批回頭不帶鍵重送、帶鍵重送 | 守住：零寫入，漏 0、重給 0 |
| 刪掉某段唯一的有效來源，再用刪除前的 token 標記 | 守住：全部回頭，舊 token 推不動 |
| 用 q 加匯入當時的 r′ 讓匯入端不列未讀歷史 | **打破**（推導）：H-2 經由 C 回來。不採用 |
| C、F 寫 `h = 0` 遇到 e = 0 的舊 Session | **打破**（推導）：永遠不回頭。改成不寫 `h` |
| `bd` 放目前修訂 | **打破**（讀碼）：`review-token.test.ts:304` 與 `late-sessions.test.ts:191、217` 會紅，而且每多一筆新紀錄就要重讀 |
| 回條 token 沿用原 `bd`（打包現狀加 `bind`） | **打破**：`b7 bind` 進度不動 |
| 對方的未讀歷史經 G′ 進來 | 不變式照字面不成立；補一項後成立，行為符合裁決乙。沒有打包 |
| 重送時才補游標，而第一次呼叫改了引用 | 不推進並警告（多一次重讀，不漏）。沒有打包 |

## 與前例的差異

- JMAP `ifInState`：狀態不符就整個中止。本案比的也是整個狀態（N、W、p、r），但內容照存、只有進度不動，因為內容另有 vi 這道鎖。
- CouchDB 複寫把篩選條件算進檢查點身分，條件變了從頭來。本案存依據的內容而不是摘要，才能只給差集；「從頭來」量過太貴（1,000 筆約 17 輪）。
- CouchDB 的序號是到達順序。`h` 借的是這一點，所以它不可攜；匯入端沒有對應的值，本案選擇不造一個（§8 c），和「檢查點不跨來源沿用」一致。
- 從第一性原理：系統不存「給過」，能存的最小替代是「當時在哪一份依據下它不是候選」與「從哪個到達序號開始負責」。兩者都只在推進的那一刻寫，所以寫入者就是 §3 那張表，別無他處。

## 給實作者的邊界清單

1. 所有位置比較用整個鍵；位置沒有 id 時「時間相等算在內」。最前面寫 `''`，不可寫 NULL。
2. `grep -n "review_basis_json" packages/storage/src` 的寫入只能在 `advance` 與刪除的縮小。
3. `候選` 只有一份 JS 函式，資料來源是參數；帶子的 SQL 分支要有對照測試。
4. 有效(c) 要求清單非空；x 自己的 `[]` 且已確認是 ∅，不是 ⊥。
5. `bd` 的輸入只有 N、W 的原字串、p、r；W 寫入時鍵序固定、陣列排序去重。
6. `bd` 不符不是拒絕；有 `bk` 時連游標也不寫。
7. `h` 只在第 0 版 → 第 1 版寫；讀取時「沒有 `h`」不可當成 0。
8. 回條 token：相符而且沒有 `bk` 才在 UPDATE 之後重算；否則和重試 token 一樣沿用原值。重播回 `duplicate: true` 時不附 token（既有，`kps` 1707–1716）。
9. 空集合：頁面沒有段落或引用 → `lack`；p 之前沒有可見 Session → 回頭空。全部被作廢：不可見，不在任何集合；被引用的來源作廢仍可讀，不等於不存在。同一時間不同 id：整個鍵。第 0 版：沒有回頭、沒有位置。起點未知：不影響任何式子。
10. A 的「本機回頭是空的」在計畫階段與尾端用同一個答案。G′ 的對方資料含檔案的關聯。情況 B 不走 `sameBody` 的捷徑。
11. 匯出截短要處理 200 筆截斷，兩條路都做。
12. 文字不用 covered、reviewed、已涵蓋、已檢查描述沒讀過的紀錄。

## 停止條件

- 要在 Session、關聯的寫入端加呼叫點才過得了測試（刪除的縮小除外）；要第四個欄位，或要把 W、e、r 放進匯出檔。
- 性質測試在 I_W 上出現違反而不是「引用改變」的限制：附種子。
- 短路之後清單或 `context` 仍超過 work 閘門：回報數字。
- 計畫階段還原的檔案列超過每列一次；「lets a content edit win…」變紅；名單外的既有測試變紅。
- 同一處修兩次不過：回報「方向可能錯了」。

## 四問

- **根因**：進度沒有記下它是在哪一份依據、哪個到達序號之後推進的；token 只證明了一半的前提。本檔沒有為單一反例加規則，五輪的反例都由 I_W 的四個析取項之一解釋。
- **同類**：寫入者 `git -C S/w-675 grep -nE "(UPDATE|INSERT INTO|DELETE FROM) +knowledge_pages" 49522ac1 -- packages apps`（本輪重跑，§3 每列對得上，bench 三處另列）；刪除 Session 的地方只有一處；整列讀者見上表；token 發行五處收成一處。
- **公式**：候選、回頭、短路、I_W、摘要、G′、三式、截短，各一條；演算法是最長前綴掃描（沿 key、沿 e 各一次索引範圍掃描）與集合包含。
- **測試**：沒有改任何既有測試或紅隊原檔；`k1`、`k2` 是新增的實驗。固定案例各有會紅的錯版，一個等價錯版已標明不要求。

## 未查

1. 既有測試一支都沒有跑；§8 a 只讀了七個檔的相關案例。
2. `h` 缺就不比、G′ 遇到未讀歷史、§8 c 的反例：都沒有打包。
3. work 閘門與讀取量：清單多讀兩欄與一次關聯查詢的實際數字；L 級資料；真實資料上 W 的大小。
4. `source_missing` 在 `k2` 的讀取裡沒有確認到顯示（我的檢查欄位可能不對），只依讀碼。
5. `apps/server` 的 REST 回應要不要帶 `readFrom`、`notListed`、兩個計數；工具說明的字數額度還剩多少。
6. A5 合入後 `F′ ≠ F` 的真實換號；兩個行程同時寫入；Node 26.15.1。
7. 批 A 交易層級性質表對 `covered_through_*`、標籤、`receipt_revision`、`review_basis_json` 的豁免要不要補一列，沒有看批 A 的現況。
8. 舊格式檔案（情況 G）與 `merge` 下新增頁面只有隨機序列間接碰到。

## 修訂（主會話 12-23 01:24，第 5 輪紅隊後）

依 `rt-kp-review-design-5.md` 改了本檔：回條 token（§4、清單 8）、網頁編輯列與不帶 token 的整頁儲存列（§3）、位置的退路改成 migration 回填（§1、c1）、四個固定案例（c3）、c3 單獨存在時 W 設 NULL、三句文字、skill 第 27 行提前到 c2。修訂前的版本是 `advice-kp-final.r5.md`。

## 第 6 輪複核後的定案（主會話，以本節為準）
第 6 輪：H 0、M 1、L 5。M-1 已由主會話重現並改好（§3「有 `bk`」列）：只併 `linked` 時 `x ∈ W.cited` 仍使 `候選(x, W)` 為假，超過 60 筆就永遠重給同一批。固定案例：80 筆被拿掉的引用能列完、不重給；錯版「只併 `linked`」要紅（S/rt-kp6/c2.mjs）。
以下照 rt-kp-review-design-6.md 併入，實作任務書逐項引用：
1. 網頁編輯：待審與回頭都用寫入前的 N₀、W₀、p₀、r₀ 判斷，r 與 W 用同一個答案。
2. `docs/mcp-tools.md:673`「之後也不把它們算成新資料」改寫：編輯時還有待審，儲存前的紀錄仍會列出。
3. 三個整頁寫入列（帶 token、不帶 token、網頁編輯）的標籤一律設 NULL（既有行為）。
4. c1 位置回填：照 migration 42、44 先存再還原 `data_revision`；第二句 `<=` 改 `<`。
5. 情況 G：檔案的 p = `COALESCE(covered, sourced_through, '')`。
6. c1 的寫入端、讀取端與「會紅的既有測試」清單，以 rt-kp-review-design-6.md 為準；測試資料補 `''` 屬允許範圍。
設計結論：H 0 M 0。

# 附：實作期間的主會話裁定
（同一題以較新的為準；「暫停」與第 4 項的舊文字已由最後一節取代）
## 12-23 15:27 主會話裁定：c5 的兩個停止點與一項成本
1. **`setCursor` 准許多寫 `reviewed_through_revision = (SELECT data_revision FROM change_revisions)`。** 真實的標記會一起推進 p、標籤與 r；只寫前兩個是產品到不了的狀態。斷言一字不改。你在實驗中跑過的四支同組測試也要一起留綠。提交說明寫明理由。同型的測試資料（用 SQL 模擬「已標記」）一律比照，不必再停。
2. **標籤採 (a)**，情況 A 的式子定為：
   `標籤′ = p′ ≠ p ? p′ 的 id : (標籤 ?? (檔案標籤 = p 的 id ? 檔案標籤 : NULL))`
   標籤不參與任何式子，所以 p、r、W 都不動。只在 newer-wins；merge 維持不變（既有測試「adds nothing under merge」）。預覽要把這一列算成更新，再匯入一次要是零寫入。錯版：不比對 p 的 id 就採用，要變紅。
3. **成本：** `PageImport.plannedWorld` 與 `vouched` 每一頁都重建整個專案的 Session 表，成本是 O(頁數 × Session 數)。改成每個專案只建一次（計畫階段一份、寫入後一份；計畫階段那份要在 Session 與連結的計畫都定案後才建），總成本 O(Session + 連結 + 頁數 × 引用)，加上每頁走訪待判的那一段。加一個計數測試：頁數由 2 變 20，讀 Session 的語句數不變。若計畫順序使它不可行，停下回報，不要加第二套快取。
4. 你自己做的五項判斷照留。c3 的 ABA 殘留寫進報告的限制：改回來後依據、位置與修訂都相同，讀到的內容就是在同一份依據下讀的。
5. `finalizeSession (call): project pages`：先把每一欄在哪一行被讀到列出來；c3 之後 `review_basis_json` 若確實用得到，就保留 SELECT *，不做沒有效果的改寫，數字由主會話處理。不改 scale-known-violations.json。
接著照原計畫：c5 剩下的多機性質測試、錯版、四支驗收腳本、註解、網頁檢查 → commit → c6 → fixup 併回 → 報告。

## 主會話裁定：c3 工作量查因後的修正（12-23 15:55，c5 之後、c6 之前或併入 fixup 都可，內容歸 c3）
依據：redesign/research-kp-c3-work-result.md；窮舉 redesign/kp-ledger/mr.mjs。
1. **`mayReturn` 換成精確公式**（根因：W.lack 為真時，除了 W.cited，每筆都早已是候選，不可能回頭）：
   `可能回頭 ⟺ W.cited ⊄ N.cited ∨ (¬W.lack ∧ (N.lack ∨ N.files ⊄ W.files ∨ N.linked ⊄ W.linked))`
   窮舉 5,184 組：與真值逐組相同（3,292），舊式 4,212，兩者都無漏判。註解同步改寫。
   測試：把窮舉改寫成產品測試（以 `candidateUnder` 為真值，斷言 ⟺，不是只斷言不漏）；改回舊式要紅。
2. **`returnedSessions` 的守門加 `r ≤ h` 就回空**（可見條件是 `h < e ≤ r`，區間為空）。一個條件，不另開函式。
   不做：把整個專案讀取縮成 (h, r]。沒有 h 的舊頁本來就要整段，多頁共用一次讀取還要另算最小值；規模問題由第三階段的頁面新鮮度處理。
3. **同一次頁面 context 只算一次 N、只算一次回頭名單**：`unrelatedArrivals` 重算 `readPageBasis` 改成收參數；getContext、reviewSources、退回完整讀取共用同一份。沿用現有參數或既有的讀取物件；若需要新的快取結構就停下回報。
   `readFrom` 只在會回傳它的分支查。
4. 不改：首次存頁多一個 UPDATE（`advance`／`writeProgress` 是進度唯一寫入者），只讓 writeRevision 位移，照帳本登記；Web 編輯保留舊 W 是既定設計；共用的檔案確認 SQL 不動。
5. `getStalePageCandidates` 那類整頁讀取的 `SELECT *` 與 `ORDER BY` 維持原樣（使用者已批准如實登記上限），不要改寫，也不要改 scale-known-violations.json 或 work-baseline.json。
6. 做完跑一次 `--work --check`，只列剩下的不符項目：backlog 的 +2,502 列必須消失；getKnowledgePageContext 三案列出新的語句數。
這是現有提交的修正，不是新一輪；沒有新增機制。

## 主會話裁定：前半紅隊的修正，第一部分（12-23 16:20；你目前的 rebase 做完、c6 提交後再做）
依據：redesign/rt-kp-1.md（H 1、M 3、L 3）；主會話用 rt-kp-1/*.mjs 全部重現。M-1、M-2 的公式還在給顧問複核，**先不要改 `checkedCursor` 與第 0 版的單段分支**；紅隊對 M-1 的建議（整段刪掉）已實測會漏給，不採用。
1. **H-1（歸 c3）重試 token 漏帶前提**，違反定稿 §4。不變式：換發後的 `(g, bd, bk, qd)` = 原 token 的 `(g, bd, bk, qd)`，只有版本可換。`retryMaterial` 帶上原 token 的 basis 與 unreturned（unreturned 要像 given 一樣解回真正的 id）。同類一起查：每個 `issueReviewToken` 呼叫處，換發舊 token 的都要守這個式子；若「回條」與「重試」能共用同一個組裝函式就共用，不要兩份。
   測試：rt-kp-1.md 的 retry2（回頭 90 筆只列了一部分就衝突，最後每筆都列過）與 retry（依據變了）兩個固定案例，斷言有「沒有推進」警告；性質測試產生器加入「衝突後用重試 token」這個動作。錯版：不帶 bd、不帶 bk，各要紅。
2. **M-3（歸 c3）別專案的 Session id 留在 W**。候選一定是同專案的 Session，所以 `linked := 引用來源的連結對象 ∩ 本專案的 Session`，在 `readLinkedSessions` 那一處收窄；不要另外加清除程式。測試：連到別專案後，永久刪除那筆、刪除那個專案，W 都不含它的 id。錯版：不收窄要紅。
3. **L-1** `raised`（回頭還沒列完，所以沒推進）也回一句警告，說明還有沒列完的紀錄、請再讀一次。**L-2** 過期憑證的警告改說真正原因：讀取之後頁面依據或進度變了，請重讀；標記工具沒有 checkedThroughSessionId 這個參數，不要提它。**L-3** 補 12-23 14:28 裁定第 5 點要的註解。
4. 不改：驗收素材。16 個紅案例另有人歸因，之後給你清單。
欄位讀者：沒有新欄位；`review_basis_json` 仍不得經 SELECT * 進任何回應或匯出。
這三項做成歸屬 c3（L-3 歸它所在的提交）的 fixup，提交後在 progress.md 記一行並繼續原本的收尾；M-1、M-2 的裁定到了再接。

## 主會話裁定：c5 雲端驗收的兩個新紅燈（12-23 16:28，與前半紅隊的修正一起做，歸 c5）
1. `exportRows`（project-data-export.ts）只剩檔內使用：拿掉 `export`，不要登記到例外清單。
2. query-contract-inventory：knowledge-page-export.ts 的 `SELECT * FROM knowledge_pages` 改成具名欄位。可攜欄位 `row` 裡已經有（project_id、version、sections_json、covered_through_*），只有 reviewed_through_revision 與 review_basis_json 要另外讀。舊格式資料庫沒有 review_basis_json 欄：用匯出流程既有的 schema 判斷決定要不要讀，不要靠「欄位是 undefined」。**不要改 inventory 的登記數字。** 沒有現成判斷可用就停下回報。
欄位讀者：這是 `review_basis_json` 在匯出端唯一的讀者；它仍不得進檔案，SELECT * 拿掉後由具名欄位保證。
兩項做完各跑 check-unused-exports 與 tests/storage/query-contract-inventory 那支。

## 主會話裁定：前半紅隊的修正，第二部分（12-23 16:35；第一部分與 c5 兩個紅燈做完後接著做）
依據：redesign/advice-kp-rt1.md 的「可直接貼進任務書的裁定句」1–5，**全部採用**；公式、固定案例名稱與錯版照該檔。主會話另外實測第 3、4 題（redesign/kp-rt1-adv/q34.mjs，結果 q34.out，改法在 wt34 的 dist），與顧問不同的只有下面第 3 項。
欄位讀者：沒有新欄位；`review_basis_json` 仍不得經 SELECT * 進任何回應或匯出。
1. **M-1 游標（歸 c3）**：`推進 ⟺ bd 相符 ∧ 沒有 bk ∧ (沒有游標 ∨ key(X) ≥ p₀)`。順序固定：bd → 游標早於 p₀ → bk。`checkedCursor` 只留「X 可見」。儲存照存內容；標記在 bd 相符時回 invalid_cursor。
   第四個固定案例（回頭 90 筆只列 60 筆、游標傳晚到紀錄）顧問沒實測：錯版若不紅，停下回報，不要硬湊。
2. **M-2 第一版（歸 c3）**：整頁、單段帶游標、單段不帶游標收成一式：`r = h = max(r₀, min(rv, 目前修訂))`；`p = max(起點前一筆(rs), 整頁 ? token 的 at/id : 有游標 ? key(X) : −∞)`。只在第 0→1 版這次寫入使用 token 的 `rs`；任何地方都不由版本列的 q 推 p。h 的註解改成「第一版那次讀取主張到的修訂」。
3. **來源作廢（讀取端歸 c3，匯入端歸 c5）**：`F依據(c) = 作廢(c) ? ⊥ : F(c)`。顧問只列了 `readPageBasis`；**頁面清單（knowledge-page-service.ts 約 1814 行）另有一份「引用來源的檔案」讀法**，只改一處時實測清單仍是 fresh/0。所以做成一個共用函式，所有把 Session 當「引用來源」讀檔案的地方都用它：readPageBasis、清單、匯入檔與匯入後本機兩個世界。當「候選」讀檔案的地方（progressSession）與換號判斷不變。只看 voided_at，不可用 `visible` 代替（它還含未完成）。
   c5 固定案例 `the peer voiding a cited Session is not a deletion` 的預期依裁決 2 第 2 點（缺證據不能算確認無關）改為維持待審；提交說明寫明這是規則改變。來源的提示仍是「已作廢」，不是「不見」。
4. **網頁編輯（歸 c3）**：`W ← N′ ⟺ 回頭(N′, W₀, p₀, r₀) = ∅`；`r ← 目前修訂 ⟺ 待審(N′, W₀, p₀, r₀) = ∅`。只有 N 換成存檔後的；`revisionWithoutToken`／`hasPendingLate` 收一個段落參數，維護確認等其他呼叫者不變。
   實測：拿掉 80 筆引用 → 2 輪列完、每筆一次；新增來源 → 兩筆變相關的紀錄各列一次；只改文字 → 仍 fresh/0。這個結果取代第 6 輪定案第 1 點的「N₀」與 ruling-kp-material-1223.md 的對應句。
5. **未讀歷史自己改檔案**：行為不變，只在 docs/mcp-tools.md 加明文規則與固定案例。
6. 驗收素材仍不要動；16 個紅案例的清單到了另給。性質測試的真值與動作（作廢／還原來源、網頁增減引用、帶較早游標的標記與儲存、第一版單段更新）要一起補，否則這四項等於沒有被性質測試守住。
做法：fixup 併回歸屬的提交，每個提交自己要過 src、storage 測試、mcp 測試三份 tsc；不跑整套（雲端跑）。完成後照原計畫交 S/redesign/impl-kp.md。

## 主會話裁定：匯出端的 SELECT *（12-23 16:43，回應 c5 第二項的停下回報；與第二部分一起做，歸 c5）
「舊格式資料庫沒有 review_basis_json」這條分支是死碼：匯出對每一張表都用具名欄位，knowledge_page_versions 的 read_from_* 也是第 72 版才有。實測 71 版結構的 exportProjectData 直接丟 `no such column: read_from_completed_at`（redesign/kp-rt1-adv/oldexp.mjs），走不到 exportedPageRow 的判斷。
所以：`SELECT *` 改成 ProgressColumns 的七個具名欄位，刪掉 `page.review_basis_json === undefined` 分支與那句註解，不加任何 schema 判斷。inventory 登記數字不動。
欄位讀者：這是 `review_basis_json` 在匯出端唯一的讀者；它不進檔案，也不經 SELECT * 讀出。

## 主會話裁定：第二部分第 4 項暫停（12-23 16:49）
網頁編輯的 W ← N′ 規則先**不要做**（做了就留著不提交）：雲端查因量到它會把使用者已看過的引用整批重給（redesign/research-kp-acc-result.md 問題 2 情境 2、8）。主會話正在比較，定案後補一節。其餘各項照做。另外第 1 項同時要讓「單段更新不帶游標、依據已變」也回沒有推進的警告：`stale: progress === "stale"`，不再要求帶游標；固定案例照該檔 repro.mjs 三例。

## 主會話裁定：第二部分第 4 項定案（12-23 16:52，取代第 4 項與「暫停」一節；歸 c3）
依據：advice-kp-rt1.md 第 7 節（顧問撤回候選式，同意本式）；實測 redesign/kp-rt1-adv/web10.mjs、web11.mjs。
網頁編輯、版本 > 0：
```
p ← 儲存當下
回頭_web = 回頭(N′, W₀, p₀, r₀) \ N₀.cited
W ← N′（h 照抄） ⟺ 回頭_web = ∅，否則 W 不動
r ← 目前修訂 ⟺ 回頭_web = ∅ ∧ 帶子(p₀, r₀) 裡沒有候選(N′)；帶子不排除 N₀.cited
```
N′ 是存檔後的段落，其餘取寫入前的值。排除 N₀.cited 的理由：定稿 §2「給過 = 列出過，或使用者網頁編輯時越過」，被引用的已由作者判斷過；使用者自己拿掉引用，不再叫 Agent 看一次。引用期間改過檔案的在帶子裡，照候選判斷，會以晚到列出一次。
r 要照式子寫：不可直接用 `hasPendingLate`（它含沒濾過的回頭），兩個條件共用同一次算出的 回頭_web。不加「併入」：混合情況只會多給一次，不漏。
固定案例（情境編號照 web10/web11）：1 與 4 維持 fresh；2、8 重給 0；5、6、9 各列出一次；引用期間來源改檔案後拿掉 → 列一次；只改文字 → 不變。
錯版要紅：N′ 換回 N₀；不排除 N₀.cited；帶子也排除 N₀.cited。
