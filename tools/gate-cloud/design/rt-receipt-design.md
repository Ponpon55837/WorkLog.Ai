# 紅隊：批次 D 設計（第 1 輪，唯讀）

設計結論：H 0 M 5

c0 的方向成立，可以做，但要先補 M1。D0、D5、D6 的寫法要改（M2–M5）才能派工。五個 M 都是設計或派工順序的洞，不是現有版本的新缺陷。

- 基準：S/w-ci `471ce8b419fd8b1fe65f69de6bdcf06a008e8739`；原型 S/w-proto（只有 sqlite-transaction.ts 不同，`diff -rq` 確認）。
- 環境：Node v24.24.0。實驗在 S/rt-receipt-design/，資料庫已刪。沒有跑測試套件。
- N = `S/nodes/node-v24.24.0-linux-x64/bin/node`。

## H／M

### M1 交易被引擎退回後，外層的「直接寫入」仍會各自存下
- **違反**：`∀ 深度：丟錯 ⟹ 寫入為空`、「整次零寫入」。
- **反例**：外層交易內，巢狀寫入觸發 RAISE(ROLLBACK)，被接住；外層接著直接 `INSERT`（不經 `runImmediateTransaction`）。整次呼叫丟出 `root cause`，但該列留在資料庫。
- **第二個反例**：接住後自己開 `SAVEPOINT`，再進巢狀。`SAVEPOINT` 開了新交易，`db.isTransaction` 又變真，入口檢查放行，寫入存下。
- **重現**：`cd S/rt-receipt-design && N tx.mjs S/w-proto`，第 5、7 列都是 `THROW root cause | rows x,second`（`second` 是事後另一次交易寫的對照列）。
- **試著推翻**：今天的產品沒有找到會走到的路。兩個逐筆迴圈在失敗之後的下一個寫入都先進巢狀入口（回補是 `recoverStale`，metadata-backfill-repository.ts:22；匯入是 store.ts:2483 的交易，之前只有讀取）。所以是保證本身不成立，不是現有資料會壞。T4 只測巢狀入口，抓不到。
- **修在哪一層**：同一個函式。記下 `lost` 時立刻開一個注定退回的 `BEGIN`，巢狀入口與 COMMIT 前先看 `lost`、再看 `isTransaction`。之後任何寫法都落在會被退回的交易裡，不靠呼叫端配合。
- **修法已試**：`N fix.mjs S/w-proto`，六種失敗（直接寫入、自開 SAVEPOINT、連續兩次、兩層、巢狀內吞錯、磁碟滿）都是 0 列；原因都是第一個錯，只有「巢狀內吞錯」報通用訊息。第七種是一般錯誤，外層寫入照常保留。
- **仍有的界線**：引擎退回的錯若在外層回呼裡直接被接住、從未穿過巢狀邊界，函式看不到。要寫進註解。

### M2 「寫入類定義必須有 `receipt`」無法成立，D5 刪掉 KNOWN_EXCEEDS 也會早於 D6
- **違反**：T13、commit 切分「每個 commit 單獨停住仍一致」。
- **反例一**：寫入派發器有 34 個操作，設計只涵蓋 finalize 加 23 個。剩下 10 個沒有任何形狀，D1–D5 也沒排：
  - 寫入 8 個：request_outstanding_cleanup、request_agent_review、update_session_title、attach_evidence、request_knowledge_candidates、mark_knowledge_page_checked、request_metadata_backfill、cancel_metadata_backfill。
  - 讀取 2 個：get_agent_review_context、get_metadata_backfill_context。
- **反例二**：get_report_context 與 get_knowledge_candidate_context 也標成寫入（server.ts:1397、:1599），在 KNOWN_EXCEEDS 裡各有一列（write-receipt-bounds.test.ts:66、requests.test.ts:12），但要到 D6 才處理。D5 先刪清單，`verifyReceiptBounds` 會紅。
- **重現**：`grep -nE 'registerStoreTool\("|annotations: (ADDITIVE|OVERWRITE)' S/w-ci/apps/mcp/src/server.ts`，扣掉盤點表的 23 個與 finalize。
- **修在哪一層**：型別要求改成二選一：`receipt`（形狀）或 `paged`（自己算預算的讀取，4 個 context）。8 個寫入沿用既有形狀：title 併 A；evidence、mark_checked 併 B；5 個請求類併 D。刪清單的動作移到 D1–D6 全部完成之後的最後一個 commit。

### M3 候選 context 的配額在匯入的寬 id 下守不住 B
- **違反**：`F + |server| + K + n·s ≤ B` 與「每個 Session 至少有 id 與標題」。
- **反例**：專案資料匯入只要求 `id` 是非空字串（schema index.ts:2875 附近的 `row.id.length === 0`），沒有長度上限。10 個 3,001 字元的 id 匯入成功，也能開候選請求；光 `request` 一個欄位就是 27,298 字元，超過 B。
- **不必這麼極端**：id 200 字元、不含跳脫，F = 3,248，s = 860，而每個 Session 固定部分的最大值是 1,131，不夠放。UUID 時 s = 1,024、固定部分 967，成立但最壞只剩 57 字元給內容。
- **重現**：`N ctx.mjs S/w-ci`（最後一列）；`N shape.mjs S/w-ci`（最後四列）。
- **試著推翻**：正常產生的 id 都是 UUID；要手改或別的來源的匯入檔才會遇到。但寫入回條已用 `ID` 寬度 66 處理同一件事，這裡沒有。
- **修在哪一層**：組裝候選 context 的那一處。`request.sourceSessionIds` 換成數量（core 已有 `countedSources`，agent-answer.ts:88）；id 的 JSON 寬度超過 66 的 Session 不列出，計入另一個數字。這樣 F 與每筆固定部分都與資料無關。

### M4 有 workSummary 但三段都空的 Session，會變成沒有標記的空預覽
- **違反**：D6 自己的目的「不會漏讀而不自知」。
- **反例**：workSummary 只有 scope 一項，其他段為 `[]`，860 字元的摘要才是內容。設計只對「沒有 workSummary」的 Session 給 240 字預覽，所以這筆得到三個空陣列、總數 0/0/0、`truncated` 不出現。`顯示項數 < 總項數 ∨ 有項目被切` 為假，式子成立，Agent 卻什麼都沒看到。
- **重現**：`N empty.mjs S/w-ci`，輸出 `ws:{"outcomes":[],"decisions":[],"nextSteps":[]}, summary:860`。這種 Session 確實會進請求。
- **修在哪一層**：同一個組裝函式。條件改成「三段總項數 = 0 就給摘要預覽」，沒有 workSummary 只是它的特例。`truncated` 的定義寫成「任何顯示的文字被切（含標題、摘要）或顯示項數 < 總項數」。

### M5 commit 的先後漏了與 A5 的重疊
- **違反**：切分表「D0：c0 之後」「D3：無重疊」。
- **反例**：
  - D0 要改 finalize-receipt.ts 與 server.ts；A5 c4 改 finalize-receipt.ts，c5 與 c7 改 server.ts（prompt-impl-a5.md 的 commit 表）。D0 若在 A5 之前做，抽出 Leaf／Shape 與 A5 c4 直接衝突。
  - D3 要改 contracts.ts、agent-form.ts、工具描述與 docs；A5 c7 改同一批描述、docs/mcp-tools.md 與兩個預算測試。
  - A5 c6 新增 `changed_since_import`，D4 的匯入代碼表是照舊版盤點列的，沒有這一項。
- **重現**：`grep -nE '^\| c[4-8]' S/redesign/prompt-impl-a5.md`。
- **修在哪一層**：派工順序。只有 c0 可以在 A5 前做；c1、D0–D6 全部排在 A5 之後，D4 動工前重列匯入的略過原因。

## 逐項主張

| # | 主張 | 結果 |
|---|---|---|
| 1 | 任何深度丟錯就沒寫入 | 一般錯誤成立；引擎退回後有洞（M1） |
| 2 | 沒有一處靠留下前半 | 成立，沒找到反例 |
| 3 | `lost` 原因 | 跨交易不會漏；有兩種情況說錯原因（L1） |
| 4 | `failed` 就是沒寫入 | 逐筆迴圈只有 :821；另有一個同類（L2） |
| 5 | 形狀上界 | 21 個操作沒找到破口；`groupsOf` 0 個代碼時差 1（L3） |
| 6 | 兩個讀取 | M3、M4、L4 |
| 7 | commit 切分 | M2、M5 |
| 8 | 會紅的測試 | 見名單 |

**主張 1 細節（`N tx.mjs`，w-ci 對照 w-proto）**
- 三層、內層成功、中層丟錯：只剩外層；內層的 `abandoned` 執行一次，`committed` 不執行。
- 同一連線讀取游標未結束（同表與異表）：巢狀退回後游標繼續走，沒有多寫。
- 游標未結束時退回 DDL：游標丟 `abort due to ROLLBACK`，整次退回。產品的巢狀寫入沒有 DDL，列為限制。
- `RETURNING` 用 `.get()`：正常。用 `.iterate()` 途中進巢狀：`cannot open savepoint - SQL statements in progress`，整次退回、零寫入。讀碼看到的四處都是單次取值。
- FTS5 觸發器：退回後索引筆數與資料一致。
- 仿 `carry_time_hashes` 的內層 SAVEPOINT：一般錯誤正常。

**主張 2：獨立重列**
指令 `git grep -nE "\} catch" -- packages/storage/src`，再逐一看是否在寫入交易內、是否包住 SQL。全接後繼續的只有匯入逐筆、回補逐筆、讀取稽核；其餘是 JSON／檔案解析、只接 schema 已變，或換錯重丟。
資料庫退回後不會跟著退回的記憶體狀態：
- `DataRevisionCache`：交易開著時不存也不供應（data-revision-cache.ts:55、:77），安全。
- `readConnectionDatabaseId`：連線常數，安全。
- `insertsSincePrune`（稽核，:313）：失敗時多數一次，只影響何時清理，無害。
- `openWrites`、交易登記、提交後清單：失敗與連續兩次交易後都乾淨（每列都再跑一次交易並查閘門）。
- `segmentObserver`：在 `withCompatibleSchema` 返回後才動，安全。

**主張 3**：連續兩次交易各得到自己的原因，第三次一般錯誤不受影響（第 11 列：`root cause`、`second cause`、`plain`）。

**主張 5**：`N shape.mjs`。`listOf` 在 0、1、9、10、11、100、101、200、500、1,000 筆都不小於實際值；`groupsOf` 對 1–5 個代碼 × 0–100 筆共 505 組無違反；清理的 1,000 對位置實際 6,907，與盤點的 7,152 相符。清理的每個證據只有一個代碼（outstanding-cleanup-service.ts:838）、nextSteps 每項只有一個類別（transient-next-steps.ts:110），`groupsOf` 的前提成立。非 BMP 與跳脫字元不影響，因為形狀裡沒有呼叫端文字。`server` 與 `matchingProjects` 同時存在只多一個計數。

## L（批次處理，不擋）
- **L1 原因說錯**：
  - 巢狀回呼自己吞掉引擎退回的錯再正常返回，原型報 `no such savepoint: nested_write`（第 6 列）。RELEASE 前先看 `isTransaction` 即可，fix.mjs 已含。
  - `carryTimeHashesOverRespelling` 的 `finally` 在交易消失時丟 `no such savepoint`，蓋掉磁碟滿等真正原因（stored-time-hashes.ts:224，第 8 列用同形程式重現）。基底已有，整個匯入仍完整退回，只是訊息錯。
- **L2 同類**：session-record-service.ts:341 也在交易返回後丟「更新後讀不回」。不在逐筆迴圈內，但屬同一規則，c1 一起搬進交易。:1009、:1104、:1347、:1662 已在交易內。
- **L3** `groupsOf` 在 0 個代碼時算 1，實際 `{}` 是 2。`(k − 1)` 改 `max(0, k − 1)`，與 `boundOf` 現行寫法一致。
- **L4 刪掉 `view` 的提示不夠**：
  - 回覆本身寫 `projection.view: "agent"`，文件也說預設是 agent；照抄 `view:"agent"` 的 Agent 同樣被拒。
  - Skill 寫 `12,000–60,000 configurable`，照做的 60,000 也會被拒。
  - 兩者都收到「全文用 work_get_session」，答非所問。`invalidMessage` 要一句涵蓋三件事：不收 `view` 與 `maxHandoffCharacters`、`maxCharacters` 最多 24,000、全文用 work_get_session。
  - `REPORT_SOURCES_PAGE_LIMIT` 用 60,000 推出 474（agent-page-limits.ts:288）；context 上限改 B 後，它的註解對 context 不再成立。
- **L5 配額的邊界要寫明**：
  - n = 0（來源全作廢）今天仍回 `knowledge_candidate_context` 加空清單，除法要 `max(n, 1)`。
  - 沒說 n = 1 時每項還切不切 100 字。建議不切，只由配額決定，否則 s 有一萬字也只給 100。
- **L6** `matchingProjects` 改計數時，`MATCHING_PROJECTS_REASON` 仍說它「lists registered projects」，work_get_project_status 的描述也說任何被拒操作會列出名單。D0 要同步改。
- **L7** 匯入結果不是 `finalized` 時（例如專案途中停止追蹤）也記成 `import_failed`。改成 `failed` 後指示「只重送一次」，對這種情況沒有用。

## 可以拿掉的機制
- **保留** `lost`、`mark`、一般保存點：各擋一種已重現的情況。
- **縮小** 逐筆 catch 的「交易已不在」判斷：M1 修好後，MCP 路徑不需要它；只剩 store／REST 的環境類錯誤要重丟。
- **保留** 四種形狀：它們是資料表，不是程式；合併 B 與 D 省不到程式碼，還會放寬可用的鍵。
- **保留但只留一條寬度公式** `groupsOf`：只有清理證據真的需要（逐代碼清單約 42K）。其他「代碼 → 位置」也用它，不必混用 `listOf` 逐代碼算。
- **沿用** `capExistingKnowledge(entries, omitted, characters)` 已有的字元參數與 core 的 `itemWeight`、`countedSources`。`fill` 是 apps/mcp 的私有函式、綁 finalize 的清單鍵，storage 用不到；候選那邊寫一個短迴圈即可，不要為此搬 `fill`。
- **拿掉** 候選的 `HANDOFF_BUDGET` 與 `perSessionBudget`，連同 not-read-window-constants.json:60。

## 會紅的測試名單
讀斷言推得，沒有執行。

**c0**：沒有找到會紅的既有測試。sqlite-transaction.test.ts 三支巢狀案例的期待與新語意相同；backup-prune-interleave.test.ts:379 是最外層丟錯；攔截 `exec` 的測試只比對 `BEGIN IMMEDIATE`、`COMMIT`、`ROLLBACK` 全字。帳本 M-1 未定。

**契約變更（依據：回條改形狀）**

| commit | 測試 | 依據 |
|---|---|---|
| c1 | 無 | 讀回移進交易不改回覆 |
| D0 | 無既有紅；server.test.ts:1423 的 finalize 已是計數，唯讀操作仍列名單，:1400–1437 不該紅 | matchingProjects 只改寫入 |
| D1 | session-update-receipt.test.ts:73、87、115、135–162、204–242、269；next-steps-warnings.test.ts:94–95；adv675-p7-receipt.test.ts:78、80、83；server.test.ts:300、2402、2486、2552 | 不回存下的文字，改位置與計數 |
| D1（若 title 併入，M2） | session-update-receipt.test.ts:182、188 | 同上 |
| D2 | knowledge-page-receipts.test.ts:129、173–174、198；knowledge-staleness-signals.test.ts:84–97 的警告文字；server.test.ts:2421、3023、3033、3116、3122、3264 | 標題改位置、警告改代碼 |
| D3 | agent-form.test.ts:21、35；finalize-hints.test.ts:178；operation-parameters.test.ts:335–344；finalize-receipt-flows.test.ts:86、126；server.test.ts:1650、1681、1688、1741–1744、1764、2524–2538、2653、2823–2824 | id 改位置、原因改代碼 |
| D4 | git-outside-write-lock.test.ts:151、168、186–187；write-project-recheck.test.ts 的 `answer.updated`／`skipped`；tools-list-budget.test.ts:698；server.test.ts:2587；response-size.test.ts:2484 附近 | 逐筆結果改代碼 → 位置 |
| D5 | server.test.ts:1017 | missingSessionIds 改每塊缺少數 |
| D6 | knowledge-candidates.test.ts:128（handoff）、:220 起的 `omittedWorkSummarySections`；completeness-contract.test.ts:200–214；response-size.test.ts:2592–2595，以及 `context()` 輔助函式每次都送 `view`；report-paging.test.ts:47；not-read-window-constants.json:60 | 兩個讀取的契約 |
| 各 commit | write-receipt-bounds.test.ts 與 requests.test.ts 自己那幾列；requests.ts:122、126–133 | 清單只能變短；參數被刪 |

工具描述變動會碰 tools-list-budget 與 agent-reading-budget，要看實測。

**不該紅，紅了就停**
- sqlite-transaction、backup-prune-*、project-data-import-*、schema-gate-surface、read-probe。
- adv675-p6-mcp 全部（`writeRevision` 與 `currentVersion` 是安全欄位）。
- finalize-receipt*（D0 只搬程式）。
- report-paging.test.ts:34（REST 用的基底 schema 保留 `maxHandoffCharacters`）、store.test.ts:2393。
- store.test.ts:1389–1530、:1720–1742、handoff-importer-*、metadata-backfill-*（store 結果不變；若代碼做在 store 層則 REST 也會變，要先說明）。
- work_get_report 的 `view:"full"` 測試（response-size.test.ts:2548）。
- tests/e2e/work-intelligence.spec.ts:110、3814、4316（只用 id）。
- plugin.test.ts:208–225：只改一份 Skill 就會紅，兩份要同步。

## 給實作者的清單
1. c0：照 fix.mjs 補「失去交易就開注定退回的 BEGIN」「入口先看 `lost`」「RELEASE 前看 `isTransaction`」。`ROLLBACK TO` 與 `RELEASE` 分兩次 exec（帳本正規式一次只認一句）。
2. c0 加測試：T4b 失去交易後的直接寫入為 0 列；T4c 失去交易後自開 SAVEPOINT 再進巢狀為 0 列；連續兩次交易的原因不互漏；`RETURNING` 途中進巢狀整次退回。
3. c0 先等 M-1 結果（S/proto-m1.log 目前只有建資料的輸出）。
4. c1、D0–D6 全部排在 A5 之後。c1 連 :341 一起搬。
5. 定義型別改 `receipt | paged`；補 8 個寫入操作的形狀；最後一個 commit 才刪 KNOWN_EXCEEDS。
6. D0 同步改 `MATCHING_PROJECTS_REASON` 與相關描述。
7. D4 動工前依 A5 後的程式重列匯入略過原因；非暫時性的拒絕不要歸入 `failed`。
8. D6：`countedSources`、id 寬度 66、三段總數為 0 就給摘要、`max(n, 1)`、寫明單項是否切。
9. D6 測試加：200 字元 id、10 個 3,000 字元 id、只有 scope 的 Session、來源全作廢、知識清單滿載。
10. `invalidMessage` 涵蓋 `view`、`maxHandoffCharacters`、`maxCharacters` 三件事；兩份 Skill 的 synthesis.md:9 與 docs/mcp-tools.md:792、819、828 同一個 commit 改。

## 四問
1. **根因？** c0 是，把保證放回同一個函式。M1 是同一根因還差一步：只守了巢狀入口，沒守「交易已不在」這個狀態。M3 的根因是 id 被當成固定寬度，其實匯入不限。
2. **同類？** `git grep -nE "\} catch" -- packages/storage/src`、`git grep -nE "could not be loaded" -- packages/storage/src`（找到 :341）、`git grep -nE "SAVEPOINT|isTransaction" -- packages/*/src`，並追了兩個逐筆迴圈的呼叫者。
3. **公式？** 交易：`lost ≠ ∅ ⟹ 之後所有寫入都在注定退回的交易內`。讀取：`固定部分(id ≤ 66) ≤ s` 必須是靜態式，才推得出「每個 Session 都列得出」。操作：`∀ 寫入操作：有形狀 ∨ 自己分頁`。
4. **為了過關動測試？** 沒有動任何測試。D5 提早刪 KNOWN_EXCEEDS 會變成拿掉守門，已列 M2。

## 主張分級
- **實測**：tx.mjs 全部列、fix.mjs、shape.mjs、ctx.mjs、empty.mjs；`S/rt-sp/p.mjs` 在 w-proto 的 outer ABORT（失敗那筆 0 列、重試補上）與 outer ROLLBACK（整次報 `disk trouble`、零寫入）。9 次外層交易內的 finalize 共開 9 個保存點，`total_changes` 與 FTS 資料列數和對照組相同（小樣本，不能代替 M-1）。
- **讀碼**：catch 與記憶體狀態清單、34 個操作的分類、A5 重疊、紅測名單。
- **沿用未重跑**：盤點的 21 個形狀上界、三個 D0 反例數字。
- **推論**：Agent 照抄 `view:"agent"` 的情境。

## 反例嘗試
- 讀取游標、DDL、RETURNING、FTS5、內層 SAVEPOINT 打破保存點 → 沒有留下半套寫入。
- `lost` 漏到下一次交易 → 沒有。
- 快取在退回後留下錯值 → 沒有，交易內不用快取。
- 磁碟滿（max_page_count）加直接寫入 → 修正版 0 列。
- `groupsOf` 位數邊界 → 只有 0 個代碼差 1。
- 一個位置屬於兩個代碼 → 在清理與 nextSteps 都不會發生。
- 提交後動作丟錯使「丟錯但已寫入」（tx.mjs 第 10 列可重現）→ 產品登記的四處都自己接住錯誤，不成立。

## 與前例的差異
- SQLite 規定交易外的 SAVEPOINT 等於 BEGIN DEFERRED。設計用它說明為何要先檢查；M1 的第二個反例是同一條規定從呼叫端繞進來。
- Elastic bulk 逐筆回錯誤，前提是每筆獨立提交。本案 MCP 共用一個交易，所以「交易消失」必須是整批錯誤，不能逐筆。
- 分頁 API 的 id 通常由伺服器產生、寬度固定。本案可匯入外部資料，不能沿用這個假設。

## 前例搜尋紀錄
本輪沒有上網，沿用兩份研究報告與顧問報告已讀的來源：
- 查詢：交易自動回滾與 autocommit｜領域：資料庫官方文件（sqlite.org lang_transaction、lang_savepoint）
- 查詢：bulk 逐筆錯誤與重試｜領域：搜尋引擎 API（elastic.co）
- 查詢：固定的錯誤原因代碼｜領域：API 設計規範（google.aip.dev/193）
- WI（S/wi-q/d-tx.out、s-receipt.out）：只看了命中的標題與部分摘錄，沒有逐筆打開；相關的有（PR #285 提醒延後到 commit 後、地基卡 R 收據上界 2,000），標題層級沒有看到與本設計衝突的決策。

## 未查
- WI 命中紀錄的全文（例如 #706 A4「Git 讀取移出寫入交易」、1.6.10「作廢交易」），只看標題與部分摘錄。
- M-1：保存點對正式帳本、Scale 與匯入 bench 的影響。
- 沒有跑任何既有測試，紅測名單可能漏掉間接斷言。
- #718 第二階段的檔案：任務書沒有列出 .ts 檔名，無法核對重疊，只有顧問說的 database-redaction.ts。知識頁批次沒有找到任務書，同樣未核對。
- 真實 I/O 錯誤與檔案損壞；只用 RAISE(ROLLBACK) 與頁數上限模擬。
- 8 個補上的操作沒有算形狀上界（今天都在 B 內）。
- 工具描述加代碼表後是否超過描述預算。
