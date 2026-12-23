回條盤點：23 個操作，4 種形狀，2 個無法在界內

- 21 個操作算得出上界，且都 ≤ B = 24,000；最大的是 `save_knowledge_page`，20,482。
- 不能用回條守住的 2 個是讀取：`get_report_context` 的 view=full，以及 `get_knowledge_candidate_context`。
- 23 個以外還有兩個實測反例，都在共用出口，建議批次 D 先修：
  - 回補 context 的分頁框架沒算 `server`，實測 24,043／24,135。
  - 未註冊資料夾的 `skipped` 回覆帶 `matchingProjects`，實測 30,306。

本文操作名省略 `work_`。形狀都是設計建議，沒有實作。

## 批次 D 的 commit 分工

| # | 內容與操作 | 檔案 | 測試 |
|---|---|---|---|
| D0 | 抽出 `Leaf`／`Shape`／`boundOf`／`put`，加 `listOf`、`groupsOf`；所有寫入回覆的 `matchingProjects` 改計數；回補 context 的框架計入 `server` | 新檔 `apps/mcp/src/receipt-shape.ts`，`finalize-receipt.ts`、`matching-projects.ts`、`server.ts:1748`（同 `:1612` 的寫法） | 兩個反例加進 `write-receipt-bounds`；既有 finalize 回條測試照舊 |
| D1 | 形狀 A：update_session_metadata、_summary、_work_summary、void_session、link_sessions | `session-update-receipt.ts`、`change-status-follow-up.ts`、`server.ts` | `session-update-receipt`、`next-steps-warnings`、`adv675-p6-mcp`、`adv675-p7-receipt`、`server.test.ts` |
| D2 | 形狀 B：record／update_knowledge、void_evidence、attach_diagram、request_knowledge_page_update、save_knowledge_page | `knowledge-page-receipt.ts`、新的項目回條、`knowledge-page-service.ts`（警告改代碼） | `knowledge-page-receipts`、`knowledge-staleness-signals`、`server.test.ts` |
| D3 | 形狀 C 之一：resolve、cleanup proposals、review verdicts | 新的批次回條、`agent-form.ts:17–24`、`contracts.ts:46,49` | `operation-parameters`、`finalize-hints`、`finalize-receipt-flows`、`agent-form`、`server.test.ts` |
| D4 | 形狀 C 之二：submit candidates、apply backfill、import | 批次回條、`metadata-backfill-service.ts`、`store.ts:1279`（失敗原因給代碼） | `write-project-recheck`、`git-outside-write-lock`、`tools-list-budget:687`、`response-size:2469` |
| D5 | 形狀 D：request／cancel／retry report、save_report_summary | 新的請求回條、`contracts.ts:34` | `server.test.ts:965–1080`、`2158–2195` |
| D6 | 兩個讀取，需先決定（見工作 5–7 之後的「兩個讀取」） | `packages/schema/src/index.ts:952`、`server.ts:1613` | `response-size:2525–2610` |

- 每個 commit 移除自己在 `KNOWN_EXCEEDS` 的列：`write-receipt-bounds.test.ts` 16 列，`requests.test.ts` 7 列。
- 每個 commit 同步改 `docs/mcp-tools.md` 和 Skill 的兩份副本（`.agents/skills` 與 `plugins`，目前內容相同）。

## 形狀與上界

`groupsOf(codes, e, max) = 2 + Σ(|code| + 5) + (k − 1) + max × (b(e) + 1)`，用於「代碼 → 位置」且每個位置只屬於一個代碼的情況。清理的 1,000 組證據若改用每代碼一個 `listOf`，約 42K，會超限，所以需要它。

上界是每個操作所有欄位的聯集（成功與拒絕一起算），A 的三個更新另加 `structuredContent` 的 177。共用欄位：Session 416、redactions 323、server 132。

| 形狀 | 操作 | 上界 | 最大三個成分 | 清單 max 的來源 |
|---|---|---|---|---|
| A Session 更新 | update_session_metadata | 1,889 | session 426、redactions 336、privateTags 240 | Knowledge 各 30：`knowledgeIdListSchema` |
| A | update_session_summary | 1,435 | session 426、redactions 336、privateTags 240 | 無 |
| A | update_session_work_summary | 2,562 | nextStepsFlags 657、session 426、masked 383 | 20：`workSummarySectionSchema`，5 段 |
| A | void_session | 958 | session 426、redactions 336、server 141 | 無 |
| A | link_sessions | 661 | session 426、server 141、outcome 32 | 連結只回計數 |
| B 記一筆 | record_knowledge | 877 | redactions 336、knowledge 163、server 141 | 無 |
| B | update_knowledge | 948 | redactions 336、knowledge 163、server 141 | 無 |
| B | void_evidence | 734 | redactions 336、evidence 201、server 141 | 無 |
| B | attach_diagram | 729 | redactions 336、diagram 201、server 141 | 無 |
| B | request_knowledge_page_update | 380 | page 192、server 141、outcome 43 | 無 |
| B | save_knowledge_page | 20,482 | invalidSources 9,655、droppedSources 8,695、reviewToken 714 | 12：`KNOWLEDGE_PAGE_MAX_SECTIONS`；200：`AGENT_SAVE_SOURCE_INPUT_MAX`；180 = 200 − `KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT` |
| C 逐筆批次 | resolve_outstanding_items | 2,437 | superseded 983、resolved 981、server 141 | 200：`resolveOutstandingItemIdListSchema` |
| C | submit_outstanding_cleanup_proposals | 7,924 | evidenceIssues 7,152、items 310、server 141 | 100 提案 × 10 證據：schema `index.ts:2164` |
| C | submit_agent_review_verdicts | 6,092 | created 3,312、pages 1,318、redactions 336 | 50：`:2091`；12：`MAX_COMPLETION_PAGES` |
| C | submit_knowledge_candidates | 16,290 | overlaps 15,223、redactions 336、next 182 | 30：`:1617`；× `OVERLAPS_PER_CANDIDATE` 3 |
| C | apply_metadata_backfill | 2,242 | timestamps 991、results 523、gitOmitted 368 | 100：`:1790` |
| C | import_handoffs | 2,497 | results 2,257、server 141、projectId 50 | 500 個 sourcePaths：`:1845` |
| D 請求狀態 | request_report_synthesis | 482 | request 283、server 141、outcome 36 | 來源只回計數 |
| D | cancel_report_synthesis | 519 | request 283、server 141、outcome 46 | 同上 |
| D | retry_report_synthesis | 604 | request 283、server 141、previousRequestId 86 | 同上 |
| D | save_report_summary | 3,675 | incompleteBlocks 2,733、redactions 336、request 283 | 7 段共 290 個區塊：報告區塊 schema |
| 讀取 | get_report_context | 無 | view=full 實測 12,680,278 | 分頁只看 `limit` |
| 讀取 | get_knowledge_candidate_context | 無 | 實測 3,658,357 | 10 個 Session，沒有回覆預算 |

各形狀的主要內容：
- **A**：session 加上 `masked`（段落 → 位置）、`privateTags`、代碼與計數。
- **B**：項目的 id、狀態、時間、警告代碼。頁面儲存另加依請求段落排列的位置。
- **C**：計數加上「代碼 → 位置」，只有伺服器新建的 id 才回 id。
- **D**：請求 id、狀態、期間、來源數。
- **不能再合併的理由**：A 有 `writeRevision`，private 區塊的選取要用；C 的大小由請求的批次上限決定；D 的主體是請求，不是項目。

## 欄位讀者表

S = Skill references，T = tests/mcp，D = `docs/mcp-tools.md`，契約 = `apps/mcp/src/contracts.ts`。`server.ts` 的行號是工具描述。
hook 只讀 finalize 的結果（`codex-finalize-reminder-core.ts:195–205`、`finalize-reminder-core.ts:252`），所以這 23 個操作在 hook、plugins 腳本都沒有讀者。

| 操作 | 欄位 | 讀者與用途 | 可再取得 |
|---|---|---|---|
| update_session_metadata | session.*（含 writeRevision） | S private-content「Making a selection」1、repair:14；T server:300、458 | get_session |
| | changedFiles（與請求不同時） | D:423；T server:303、session-update-receipt | get_session |
| | changedFileChangesFollowUp | D:427；T session-update-receipt:106–120 | 看自己的 diff；get_session |
| | timestampWarnings | `server.ts:1211`、S repair:14、D:429 | get_session 比對時間 |
| | knowledgeFeedback／knowledgeWarnings | D:431；T server:351、362 | get_session |
| | gitOmitted | S repair:30；T session-update-receipt | 否，保留 |
| update_session_summary | summary（遮罩後） | `server.ts:1232`；T session-update-receipt | get_session |
| | duplicate、mode、redactions、privateTagWarnings | S private-content「Reading the receipt」；T adv675-p7-receipt | 否，保留 |
| update_session_work_summary | workSummary（遮罩後段落） | `server.ts:1262`；T session-update-receipt | get_session |
| | outstandingItems、nextStepsWarnings | T server:2552、next-steps-warnings:97 | 否，保留 |
| void_session | session（整筆） | T server:2402 讀 `voided.reason` | get_session |
| link_sessions | links | T server:2486；D:518–520 | get_session `links` |
| record_knowledge | knowledge.id | T server:2203、staleness:93 | 保留 |
| | knowledge 其餘內容 | 無 | search_knowledge |
| | appliesToBreadth、warnings | S knowledge:15、`server.ts:1339`；T staleness:84–85 | 保留，警告改代碼 |
| update_knowledge | outcome、reason、successorId | S knowledge:17、D:715；T staleness:163–168 | 保留 |
| | appliesToBreadth、warnings | S knowledge:15；T staleness:95–97 | 保留 |
| | knowledge 內容 | 無 | get_knowledge_history |
| void_evidence | evidence.voided.reason | T server:2421 | get_session |
| attach_diagram | duplicate | T server:3453–3457 | 保留 |
| | diagram.source 等 | 無 | get_session |
| request_knowledge_page_update | page.slug、status | T server:2887 | 保留 |
| | page.sections | 無 | get_knowledge_page_context |
| save_knowledge_page | page.version、status、newSessionCount | T server:2912、3020 | 保留 |
| | page.sections（整頁儲存） | 無 | get_knowledge_page_context |
| | sectionChanges | D:678；T server:3023、3033、receipts:129 | 改位置 |
| | droppedSourceSessionIds、sessionIds | D:672；T receipts:173 | 改段落內位置 |
| | reviewToken、changedHeadings | S knowledge:27、D:673；T receipts:198 | token 保留；標題改碰撞位置 |
| | size、splitSuggestion | S knowledge:34、D:679；T server:3108–3123 | size 保留；標題由 get_knowledge_page_context |
| resolve_outstanding_items | resolved／superseded／alreadyApplied ids | D:530–538；T server:2524–2538、flows:83、126 | 改計數；list_outstanding_items |
| | outstandingItemWarnings.reasons、hint | `server.ts:1085`；T server:1736–1744、parameters:335、344、finalize-hints:178 | 改代碼 → 位置 |
| submit_outstanding_cleanup_proposals | itemIds、evidenceIssues | S cleanup:11、契約:46、D:342；T server:1756–1766、agent-form | 改位置 |
| | proposalIds | T server:1650（只比較重送相同）；描述說會重放 | 改計數 |
| | examinedItemIds | 無 | 改計數 |
| submit_agent_review_verdicts | results[].outcome、knowledgeId | S agent-review:41–45、契約:49、D:648；T server:2653、2780、2817 | 改代碼 → 位置，加新建 id |
| | knowledgeOutcome、knowledgeReason | S agent-review:44、D:648；T server:2811–2825 | 改代碼 |
| | completion.knowledgePages | S agent-review:51、D:650；T server:2677 | 保留 slug 與 reasons，去標題 |
| submit_knowledge_candidates | candidates[]（本文） | T server:2587 只讀 status | 自己送的；D 未列可讀回全文的 MCP 操作 |
| | candidates[].overlaps | S knowledge:21、契約:40、`server.ts:1413`、D:632 | 保留，去標題 |
| | next、completeness | S knowledge:23；T response-size:2484 | 保留 |
| apply_metadata_backfill | updated、skipped、failures | D:798；T recheck:163、180、git-outside:150–167、budget:695 | 改代碼 → 位置 |
| | request、remainingItems | D:798 | 狀態與計數；get_metadata_backfill_context |
| import_handoffs | imported、failures | T git-outside:182–187 | 改代碼 → 位置；list_sessions |
| | skipped（already_imported） | D:807 | 改代碼 → 位置；preview_handoff_import |
| request／cancel／retry report | request.id、status、projectId、previousRequestId | T server:971、1033–1040、2160 | 保留 |
| | request.sourceSessionIds | 無 | get_report_context |
| save_report_summary | summary.id、duplicate、redactions | T server:982–995、D:793 | 保留 |
| | summary 本文與區塊 | 無 | get_report |
| | incompleteBlocks.missingSessionIds | S synthesis:20、契約:34；T server:1014–1018 | Agent 用自己的請求算出 |
| get_report_context | sessions、report、coverage、completeness | S synthesis:11、19，契約:34；T response-size:2525–2610 | 本身就是讀取 |
| get_knowledge_candidate_context | sessions、existingKnowledge | S knowledge:21、契約:40；T server:2569、response-size:2490 | get_session 讀全文 |

搜尋指令：`git grep -nF -e <欄位> -- docs .agents/skills/work-intelligence plugins apps/mcp/src tests/mcp`。

基準：20b74e0031dc476ffd65c4167bffe05e0ce3bfae
```inv
work_get_report_context	1	grep -oF -e 'context("full")' -- tests/mcp/response-size.test.ts
work_apply_metadata_backfill	2	grep -oF -e answer.updated -- tests/mcp/write-project-recheck.test.ts
work_get_knowledge_candidate_context	1	grep -oF -e 'raw handoff text within a 40,000-character budget' -- apps/mcp/src/server.ts
work_resolve_outstanding_items	2	grep -oF -e outstandingItemWarnings -- tests/mcp/operation-parameters.test.ts
work_submit_knowledge_candidates	1	grep -oF -e 'carry overlaps' -- apps/mcp/src/contracts.ts
work_save_report_summary	1	grep -oF -e missingSessionIds -- apps/mcp/src/contracts.ts
work_import_handoffs	1	grep -oF -e imported.imported -- tests/mcp/git-outside-write-lock.test.ts
work_void_session	1	grep -oF -e 'session: { voided: { reason:' -- tests/mcp/server.test.ts
work_submit_outstanding_cleanup_proposals	1	grep -oF -e rejected.evidenceIssues -- tests/mcp/server.test.ts
work_save_knowledge_page	2	grep -oF -e droppedSourceSessionIds -- tests/mcp/knowledge-page-receipts.test.ts
work_request_knowledge_page_update	1	grep -oF -e 'outcome: "knowledge_page_update_requested"' -- tests/mcp/server.test.ts
work_update_session_metadata	1	grep -oF -e 'changedFiles: session.changedFiles' -- apps/mcp/src/session-update-receipt.ts
work_update_session_work_summary	6	grep -oF -e 'toSessionWorkSummaryReceipt(' -- tests/mcp/session-update-receipt.test.ts
work_record_knowledge	1	grep -oF -e recorded.appliesToBreadth -- tests/mcp/knowledge-staleness-signals.test.ts
work_update_knowledge	1	grep -oF -e narrowed.appliesToBreadth -- tests/mcp/knowledge-staleness-signals.test.ts
work_link_sessions	1	grep -oF -e 'outcome: "session_link_updated", links: { items: [] }' -- tests/mcp/server.test.ts
work_update_session_summary	1	grep -oF -e '{ summary: masked }' -- apps/mcp/src/session-update-receipt.ts
work_attach_diagram	2	grep -oF -e 'outcome: "diagram_attached"' -- tests/mcp/server.test.ts
work_submit_agent_review_verdicts	1	grep -oF -e refused.results -- tests/mcp/server.test.ts
work_request_report_synthesis	1	grep -oF -e 'request: { projectId: project.id }' -- tests/mcp/server.test.ts
work_cancel_report_synthesis	1	grep -oF -e report_synthesis_request_cancelled -- docs/mcp-tools.md
work_retry_report_synthesis	1	grep -oF -e 'outcome: "report_synthesis_request_retried"' -- tests/mcp/server.test.ts
work_void_evidence	1	grep -oF -e 'outcome: "evidence_void_updated"' -- tests/mcp/server.test.ts
```

## 會壞的東西

- **測試**：上表 T 欄標「改」的斷言都要改期待值；「保留」的欄位若搬位置（例如 `voided.reason` 變成 `voidedAt`）也要改。
- **文件**：`docs/mcp-tools.md` 342、423、427、429、431、518–520、530–542、618–623、632、648–650、672–679、793、794、798、807。
- **Skill（兩份）**：repair-and-backfill:14，knowledge:15、21、27、34，synthesis:20，outstanding-cleanup:11，agent-review:41–51，private-content「Reading the receipt」。
- **描述與契約**：`server.ts` 950、1085、1211、1232、1246、1262、1339、1413、1425、1471；契約 34、40、43、46、49。代碼對照表會進工具描述，要通過 `tools-list-budget` 與 `agent-reading-budget`。

**多出的呼叫**

| 情況 | 多幾次 |
|---|---|
| 想看遮罩後或合併後存下的內容 | 每個 Session 1 次 get_session |
| 匯入後要補 metadata | 1 次以上 list_sessions 或 preview_metadata_backfill（依頁數） |
| 回補單筆失敗，且代碼是 `failed` | 每筆 1 次，單獨重送看錯誤 |
| 頁面版本衝突 | 沒碰到相同段落 0 次；有碰到 1 次 |
| 要拆頁時取得建議標題 | 1 次 get_knowledge_page_context |
| 向使用者說出重疊 Knowledge 的標題 | 每筆 0–1 次 get_knowledge_history |
| 報告來源不足、清理拒絕、resolve 警告 | 0 次，用位置對回自己的請求 |

**逐一說明保留什麼**
- **Knowledge 重複提示**：record_knowledge 只看到 `duplicate`，保留。內容相似的提示只在候選的 `overlaps`。
- **`superseded_by_active`**：outcome、reason、successorId 全部保留。
- **候選 `overlaps`**：保留候選位置、relation、type、id、status、score，只去掉標題。90 個標題最壞約 65K，放不下。
- **遮罩後內容**：改成位置，見工作 5。

## 工作 5：遮罩後回送

- 摘要只有一個欄位，回 `masked: true`。工作摘要回「段落 → 位置」，最多 5 × 20 = 100 個，寬 383。兩者都附 `redactions` 的各類計數。
- 遮罩是請求的純函數，重送會算出同樣的位置，所以仍符合 `adv675-p7-receipt` 的 M-1 規則。
- **沒有少掉安全上必要的資訊**：哪一項被遮、哪一類、幾個都在。`privateTags` 的 fields／unclosed／stray 與 `writeRevision` 必須保留，否則 Agent 不知道有區塊以明文存下。
- 少掉的只有「誤遮時直接看到結果文字」，讀一次 get_session 即可。

## 工作 6：量測輪的缺口

- **匯入大檔：不改結論。** 檔案超過 4 MiB 不讀取。新回條只有位置，與檔案內容無關。
- **摘要帶 10,000 個來源：不改結論。** 成功時只回來源數；未知來源在產生回條前就以錯誤結束。我沒有實跑 10,000 筆。
- **重啟提示：改變結論。** 最小反例是 150 個有缺口的 Session，其中一個標題 181 字元：一般狀態（server 53 字元）24,043，更新提示（145 字元）24,135。572 的餘裕只是那組資料剛好留下的。
  - `get_agent_review_context` 已預留 `SERVER_STATUS_RESERVE = 200`（`agent-review-service.ts:229`），`get_report_context` 直接計入，只有回補 context 漏掉。
  - 我手算 launcher 需重連時，`server` 加鍵名約 208，可能比預留的 200 多 8。建議三處都改成計入實際值。

## 工作 7：更簡單的做法

- **一種通用形狀**（`outcome`、`id`、計數、代碼 → 位置）也守得住界限。但會少掉 `put` 對未知鍵的檢查粒度，也看不出哪個操作該有哪些欄位。
- **出口統一截斷**只要一個檔，但會切掉 `reviewToken`、`writeRevision` 或錯誤位置，也違反「max 不是截斷」。
- **建議**：4 種形狀，加上 D0 的共用出口。每種形狀是一張表，不是一套程式。

## 兩個讀取

- **get_report_context**：view=agent 在 `maxCharacters` > 24,000 時也超限，實測 57,434。把 context 查詢的上限改為 B 即可。view=full 沒有回覆預算，單一 Session 就可能超限；建議拿掉它，全文改用 get_session。
- **get_knowledge_candidate_context**：加游標就是新增種類，依規則不做。不用游標的做法是每個 Session 給固定預覽：(24,000 − 12,000 既有標題 − 約 1,300 框架) ÷ 10 ≈ 1,070 字元。代價是最多多 10 次 get_session，需要主會話決定。

## 根因

寫入操作把儲存層的結果直接當成回覆，所以大小由資料庫內容和請求字串決定。只有 finalize 的回覆經過形狀。共用出口在算完預算之後才加上 `server` 與 `matchingProjects`，原本在界內的操作也因此失守。

## 同類搜尋

```sh
git grep -n 'receipt:\|present:' -- apps/mcp/src/server.ts          # 哪些操作經過形狀
git grep -n 'withServerRestartStatus\|withMatchingProjects' -- apps/mcp/src
git grep -n 'capacity:' -- apps/mcp/src packages/storage/src        # 每個預算有沒有算 server
git grep -n 'SERVER_STATUS_RESERVE' -- packages apps tests
git grep -n 'error instanceof Error ? error.message' -- packages/storage/src
```

`matchingProjects` 影響 34 個寫入派發器操作中收 `projectRoot` 的 14 個，扣掉 finalize 剩 13 個：request_outstanding_cleanup、request_agent_review、get_agent_review_context、record_knowledge、update_knowledge、request_knowledge_candidates、get_knowledge_candidate_context、request_knowledge_page_update、save_knowledge_page、mark_knowledge_page_checked、import_handoffs、request_report_synthesis、request_metadata_backfill。

## 主張分級

- **實測**：23 個操作的現況大小（`write-receipt-bounds` 36 個測試通過）；上界表（腳本 import 真正的 `boundOf`）；回補 context 24,043／24,135；`matchingProjects` 30,306（實跑 request_report_synthesis 與 record_knowledge）；34 與 14 的操作數；inv 命中數。
- **讀碼**：讀者表、hook 只讀 finalize、`MAX_COMPLETION_PAGES` = 12、清單的 schema 上限。
- **推論**：形狀足夠 Agent 使用、多出的呼叫數、`reviewToken` 寬 700 足夠（估約 440，更寬時省略）、`server` 208、候選預覽 1,070。

## 反例嘗試

- 清理的證據配對用每代碼一個清單：約 42K，超限，所以改用 `groupsOf`。
- 匯入回 id 加位置：約 28K，超限，所以只回位置。
- 報告缺少的來源回完整位置：29,000 個，放不下，所以回每個區塊的缺少數。
- 版本衝突回全部標題：約 17.4K，放得下，但那是存下的文字，違反欄寬規則，所以改回碰撞位置。
- `get_agent_review_context`：40 個 Session、160 個決策共 4 頁，最大 23,567，沒有找到超限。

## 前例搜尋紀錄

沒有新查，沿用量測輪（Elasticsearch、Stripe、AIP-233/234、RFC 7240）。

## 四問

1. **根因是什麼？** 回覆大小由資料決定，不由形狀決定。
2. **同類有哪些？** 23 個操作，加上回補 context 和 13 個操作的 `skipped` 回覆。
3. **能不能用公式？** 能。∀ 操作 t：`max(T, S) ≤ boundOf(shape_t) + extra_t ≤ B`，其中 `boundOf(listOf(e, m)) = m(b(e) + 1) + 2`。分頁則是 `F + |server| + Σw ≤ B`。
4. **有沒有為了過關動測試？** 沒有，本輪唯讀。實作時要改的斷言是回覆契約改變造成的，`KNOWN_EXCEEDS` 只會縮短。

## 未查

- 沒跑 `pnpm build` 與整套測試，形狀也沒接到真正的派發器。
- 回補的失敗原因目前是任意錯誤文字，沒有逐一列出能對應成代碼的來源。
- `server` 208 沒有實測；launcher 狀態下的 `get_agent_review_context` 也沒有。
- 沒查 Web 或外部使用者是否解析這些 MCP 回覆；REST 沿用儲存層結果，不在本輪。
- 工具描述加入代碼表後是否超過描述預算，沒有計算。

計算腳本在 `/tmp/claude-0/s/684200236865/scratchpad/calc/bound.test.ts` 與 `/tmp/claude-0/s/684200236865/scratchpad/calc/gaps.test.ts`。結束時 `git status --short` 為空，HEAD 仍是 20b74e0031dc476ffd65c4167bffe05e0ce3bfae。
