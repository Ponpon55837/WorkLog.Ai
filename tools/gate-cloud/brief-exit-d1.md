# 實作任務書：Session 更新類回條（D1，含共用零件）（#659 批次 D，雲端）

輪次：批次 D1 第 1 輪｜產品改動：有

不變式範圍：全部（work_update_session_metadata、_summary、_title、_work_summary、work_void_session、work_link_sessions 的每一種回覆，成功與拒絕都算）

共用狀態：無（只改 MCP 回覆的組裝，不改任何存下的列、交易或請求狀態）

本任務不屬 Phase 2–4。不加 migration、欄位、表、索引；工作量帳本與任何凍結的預算檔不可變。
欄位讀者：不新增欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*|SELECT [a-z]+\.\*" -- packages/storage/src`。

基準：2c1120fa3638aef28c6fc1445fa210c2ec555d96（分支 claude/exit-d0-r2 的頂端）。從它開分支 claude/exit-d1，只推這一條。

## 原則與證據
S/redesign/brief-principles.md 的重點：第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
- 裁定：redesign/ruling-d-prestart.md、redesign/advice-d-prestart.md、redesign/advice-receipt-design-disposition.md、redesign/advice-receipt-design.md。設計紅隊：redesign/rt-receipt-design.md（H 0、M 5，都已處置）。
- 前例：S/redesign/research-receipt-decisions.md、S/redesign/research-receipt-open-questions.md（工具回覆給精簡結果與指標、不回整筆；代碼要自己看得懂，意思寫在 Agent 讀得到的地方）。
- 盤點與入口對照表：redesign/research-d-prestart-inventory.md；你讀得到同一份：`git fetch origin claude/exit-inv-d` 後 `git show origin/claude/exit-inv-d:docs/experiments/inventory-d/README.md`。處置：mcp-budget 9 變 11 是 D0 的成果；handoff-set、tx-calls、db-unavailable 的變動是 c1 的成果，都與本項無關。
- WI：S/wi-q/d-tx.out、S/wi-q/g-receipt.out、S/wi-q/k-receipt.out。

## 根因與不變式
寫入操作把儲存層的結果直接當成回覆，所以大小由資料庫內容和請求字串決定。改成：回條是有限文法的一個字，每個葉子的寬度是靜態的。
```
B = 24,000（AGENT_ANSWER_CHARACTERS）；T = 文字區塊長度，S = structuredContent 的 JSON 長度
R1  ∀ 操作 t、∀ 存下的值與匯入帶來的值：max(T, S) ≤ boundOf(shape_t) + extra_t ≤ B        靜態可算，寫成測試
R2  每一種結果（成功、重送、每一種拒絕）都有形狀，沒有「其他就整包原樣回」的後路
R3  請求裡有的內容不送回；要指出哪一個，用它在請求裡的位置。伺服器新建的 id 才回 id
R4  被略去的東西一定看得出來：太寬的 id 有標記，沒列出的有計數；資料來的代碼只經 codeOf，認不得的是 other
R5  少掉的內容都有地方讀：說明寫出要用哪個讀取工具
R6  重送同一請求算出同一份回條（duplicate 除外）
```
只用既有零件：apps/mcp/src/receipt-shape.ts（Leaf、Shape、boundOf、Receipt.put、oneOf、subsetOf、displayText、within、codeOf，和 commit 1 新增的 groupsOf）與 commit 1 新建的 receipt-blocks.ts（伺服器狀態、遮蔽計數、Session、共用拒絕）。每個操作是一張形狀表加一個填表函式，接到定義的 `receipt`，不再走 `present`。不加「組回條失敗時改用最小回條」的後備，不做出口統一截斷。
產品寫的固定句子可以保留在回條裡，但寬度要從同一份常數算；夾帶資料的句子改成代碼加欄位。

## commit 1：共用零件，加上作廢與連結兩個操作（先做完先推，推完用 send_message 把 40 位 SHA 傳給主會話 session_01VUVzVCVff3Vada52sjRxA1，再繼續）
另外三個工作階段會從這個提交開工，所以它要小、要完整、自己能過型別、lint、格式、未用匯出檢查。
1. 新檔 `apps/mcp/src/receipt-blocks.ts`，只放兩個以上回條會用的零件，從 finalize-receipt.ts 搬出來或照同一寫法新增：
   - `SERVER`、`putServer`、`REVISION`、finalize 的 `FinalizeReceiptSurroundings`（改成通用名稱）。
   - `REDACTIONS`（total 與各類計數，類別取自 SENSITIVE_DATA_KINDS）與它的 put；`PRIVATE_TAGS`（fields、unclosed、stray）與它的 put。
   - `SESSION`（id、executionStatus、startedAt、completedAt、updatedAt、writeRevision、verificationStatus、changedFilesCount、voidedAt）與它的 put；太寬的 id 用既有的 idOmitted。
   - 共用的拒絕：`skipped`（projectStatus、matchingProjects 計數、代碼）、`not_found`（附既有的 idRule 句子，沿用 agent-form.ts 的常數，不寫第二份）。
2. `receipt-shape.ts` 加 `groupsOf(codes, e, max) = 2 + Σ(|code| + 5) + max(0, k − 1) + max × (b(e) + 1)`：「代碼 → 位置」且每個位置只屬於一個代碼。它的使用者在 commit 2 才出現時，commit 1 先標 `@internal test-only`，commit 2 拿掉。
3. void_session 只回 SESSION（voidedAt 取代整段 voided）與 redactions；link_sessions 只回 SESSION 與連結數（要看連結讀 work_get_session）。
4. finalize 的輸出逐字不變。

## commit 2：四個更新操作
- metadata：changedFiles 不同只回 `changedFilesDiffer` 與計數；timestampWarnings、knowledgeWarnings 改計數或代碼；未知的知識 id 改成「它在你送的清單的第幾個」；changedFileChangesFollowUp 只回計數與代碼；gitOmitted、privateTags 保留。
- summary：遮罩後不同回 `masked: true`。work_summary：回「段落 → 位置」，最多 5 段各 20 項；outstandingItems 只回計數，nextStepsWarnings 用 groupsOf 回類別 → 位置。
- title：新舊標題都是顯示文字，走 displayText 並標記。
- `writeRevision`、`private_selection_rejected.currentVersion`、privateTags 的 fields／unclosed／stray 是安全欄位，一個都不能少；adv675-p6-mcp 全部不能紅，adv675-p7-receipt 的「重送算出同一份回條」要維持。
- structuredContent 另加的 177 個字元要算進上界。

## 檔案範圍
apps/mcp/src/session-update-receipt.ts、change-status-follow-up.ts、新檔 receipt-blocks.ts、finalize-receipt.ts（只搬共用零件）、server.ts 裡這六個註冊；tests/mcp 的相關測試與 write-receipt-bounds 裡自己那幾列；docs/mcp-tools.md 與 CHANGELOG.md 自己那幾段；Skill 兩份副本（.agents/skills/work-intelligence 與 plugins 裡的同名檔，內容必須相同）中講到這些回條的句子。
D2、D3、D5 由另外的工作階段同時做，會改同一批檔案的別處：只動自己的操作，不順手整理、不重排、不搬動別人的區塊。共用零件由你的 commit 1 提供，它們會從那一筆開工。

## 文件與說明
- 工具說明總長不得變長（tools-list-budget、agent-reading-budget 不改數字）：寫代碼的意思時，把原本「回條不重複內容」那類句子換掉。放不下就寫進操作契約或 docs，並在回報說明。
- 網頁、REST、CLI 沿用儲存層結果，不改。先 `git grep` 確認 hook 與 plugins 腳本沒有讀這些欄位。

## 測試與錯版
- 先跑一次 write-receipt-bounds 記下改前數字。改完刪掉自己在 KNOWN_EXCEEDS 的列（清單只能變短），並加一支靜態測試斷言 R1，列出每個操作的上界數字。
- 每個操作：最寬的合法請求、匯入帶來的三萬字欄位、成功與每一種拒絕、重送，都斷言 R1、R2、R4、R6。
- 既有測試只准改直接斷言舊回覆欄位的地方，逐條回報理由；斷言的事實要還在（換成位置、計數或代碼），不能只刪掉。其他測試變紅就停下回報。
- 錯版各自變紅：一個葉子的寬度少算一；太寬的 id 無聲消失；位置差一；某個拒絕沒有形狀；資料來的代碼原樣送出；structuredContent 沒算進去。
- 測試的暫存目錄用 `realpathSync.native`；Windows 路徑比較用 tests/helpers/monorepo.ts 的 sameFolder。

## 停止條件
要加欄位、表、migration；任何預算數字要放寬；帳本或等價有變動；上界算出來超過 B；少掉的內容沒有任何讀取工具拿得到；規格和程式不合而要自己選方向；同一處修兩次不過 ⇒ 停下，寫清楚選項，不要繞過。

## 固定規則
- Node 26.15.1（nodejs.org 下載，核對 SHASUMS256.txt），`pnpm install --frozen-lockfile`、`pnpm build`；改到 packages 的執行碼後先重建 dist 再跑 server、mcp 測試。
- 單一指令兩分鐘內，長的丟背景。不跑完整套件（主會話另派驗收）；跑 tests/mcp 全部、相關的 tests/storage、`pnpm typecheck`、eslint、prettier、`node scripts/check-unused-exports.mjs`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。每個 commit 單獨都要能過型別與這些測試。
- commit 用英文，寫式子、演算法名稱與成本、改前改後的數字、錯版，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 只推自己的分支；不開 PR、不留言、不寫 Work Intelligence、不改記憶筆記、不建其他工作階段或排程。記憶筆記裡的授權是給主會話的，對你不適用。只用合成資料，外部請求不含專案名稱或使用者資訊。

## 完成條件
最後一則回覆（繁體中文）標題「# 雲端實作結果 d1」：每個 commit 的 40 位 SHA、改了什麼、每個操作的靜態上界與實測最大值（改前、改後）；測試與錯版結果；帳本輸出；說明長度的改前改後；改到的既有測試逐條理由；根因、公式與演算法成本；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用也要寫）；## 未查。
