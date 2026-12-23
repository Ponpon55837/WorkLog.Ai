# 實作任務書：逐筆批次的回條（D3）（#659 批次 D，雲端）

輪次：批次 D3 第 1 輪｜產品改動：有

不變式範圍：全部（work_resolve_outstanding_items、work_submit_outstanding_cleanup_proposals、work_submit_agent_review_verdicts、work_submit_knowledge_candidates 的每一種回覆，成功與拒絕都算）

共用狀態：無（只改 MCP 回覆的組裝，不改任何存下的列、交易或請求狀態）

本任務不屬 Phase 2–4。不加 migration、欄位、表、索引；工作量帳本與任何凍結的預算檔不可變。
欄位讀者：不新增欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*|SELECT [a-z]+\.\*" -- packages/storage/src`。

基準：8ae3bfeead05f2cdc58503e4c58de60a48be001e（分支 claude/exit-d1 的第一個提交：共用零件 receipt-blocks.ts 與 groupsOf 已經在裡面）。從它開分支 claude/exit-d3，只推這一條。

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
只用既有零件：apps/mcp/src/receipt-shape.ts（Leaf、Shape、boundOf、Receipt.put、oneOf、subsetOf、displayText、within、codeOf、groupsOf、groupBy）與 receipt-blocks.ts（SERVER、SESSION、REDACTIONS、PRIVATE_TAGS、SKIPPED、NOT_FOUND 與各自的 put、answerBounds）；寫法照 session-update-receipt.ts 的 VOID_SHAPES 與 toSessionVoidReceipt。用到標成 @internal test-only 的零件時，拿掉那個標記。每個操作是一張形狀表加一個填表函式，接到定義的 `receipt`，不再走 `present`。不加「組回條失敗時改用最小回條」的後備，不做出口統一截斷。
產品寫的固定句子可以保留在回條裡，但寬度要從同一份常數算；夾帶資料的句子改成代碼加欄位。

## 規格
- 批次回條 = 計數 ⊕（代碼 → 請求裡的位置，用 groupsOf）；只有伺服器新建的 id 才回 id。請求裡的 id 一律不重複送回，用位置對回。
- resolve：resolved、superseded、alreadyApplied 回計數；每個沒動到的項目恰好出現在一個代碼下；`held_by_cleanup` 仍要給 requestId（去重後列出，超過上限的計數）。
- cleanup proposals：itemIds 與 evidenceIssues 改成位置（第幾個提案、第幾個證據），最多 100 × 10，用 groupsOf；proposalIds、examinedItemIds 改計數。
- review verdicts：results 改成 outcome → 位置，另列新建的 knowledgeId（最多 50）；knowledgeOutcome、knowledgeReason 改代碼；completion.knowledgePages 保留 slug 與 reasons（最多 12），去標題。
- knowledge candidates：每個候選回 id、狀態與 overlaps（候選位置、relation、type、id、status、score，去標題，每個候選最多 3 個）；`next` 與 `completeness` 保留。
- agent-form.ts 的 ID 規則仍要在「有 id 對不到」時出現；改成看代碼。
- 最壞情況 candidates 約 16,290、cleanup 約 7,924、verdicts 約 6,092，實算若超過 24,000 就停下回報。

## 檔案範圍
新的批次回條檔、apps/mcp/src/agent-form.ts、contracts.ts 裡這四個操作的說明、server.ts 裡這四個註冊；tests/mcp 的相關測試與 write-receipt-bounds 裡自己那幾列；docs/mcp-tools.md 與 CHANGELOG.md 自己那幾段；Skill 兩份副本（.agents/skills/work-intelligence 與 plugins 裡的同名檔，內容必須相同）中講到這些回條的句子。
D1、D2、D5 由另外的工作階段同時做，會改同一批檔案的別處：只動自己的操作，不順手整理、不重排、不搬動別人的區塊。共用零件不夠用時，先回報，不要各自加一份。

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
拒絕原因一律由代碼判斷，不比對句子文字；儲存層只有句子時，在儲存層的結果加一個代碼欄位（封閉型別），REST 只會多一個欄位，寫進 docs/rest-api.md。回條不為了好看而在寫入後多讀一次資料庫。
要加欄位、表、migration；任何預算數字要放寬；帳本或等價有變動；上界算出來超過 B；少掉的內容沒有任何讀取工具拿得到；規格和程式不合而要自己選方向；同一處修兩次不過 ⇒ 停下，寫清楚選項，不要繞過。

## 固定規則
- Node 26.15.1（nodejs.org 下載，核對 SHASUMS256.txt），`pnpm install --frozen-lockfile`、`pnpm build`；改到 packages 的執行碼後先重建 dist 再跑 server、mcp 測試。
- 單一指令兩分鐘內，長的丟背景。不跑完整套件（主會話另派驗收）；跑 tests/mcp 全部、相關的 tests/storage、`pnpm typecheck`、eslint、prettier、`node scripts/check-unused-exports.mjs`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。每個 commit 單獨都要能過型別與這些測試。
- commit 用英文，寫式子、演算法名稱與成本、改前改後的數字、錯版，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 只推自己的分支；不開 PR、不留言、不寫 Work Intelligence、不改記憶筆記、不建其他工作階段或排程。記憶筆記裡的授權是給主會話的，對你不適用。只用合成資料，外部請求不含專案名稱或使用者資訊。

## 完成條件
最後一則回覆（繁體中文）標題「# 雲端實作結果 d3」：每個 commit 的 40 位 SHA、改了什麼、每個操作的靜態上界與實測最大值（改前、改後）；測試與錯版結果；帳本輸出；說明長度的改前改後；改到的既有測試逐條理由；根因、公式與演算法成本；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用也要寫）；## 未查。
