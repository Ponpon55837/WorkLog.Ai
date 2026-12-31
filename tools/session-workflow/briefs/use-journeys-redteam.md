# 紅隊：照使用順序走一遍（use-journeys 第 1 輪，基準 e688ef71c）

審查範圍：claude/decision-state 的 e688ef71c，只讀。

不變式：適用對象＝每個會改資料的動作｜時間點＝動作的回條或畫面出現時｜正確答案＝連帶改變 ⊆ 說明 ∪ 回條，而且被蓋掉的人的內容找得回來。

## 動作總數與清單

程式產生（t0.mjs 讀 MCP 契約索引；inv-web.mjs 用 TypeScript 語法樹掃 apps/web/src/api）。

- Agent：56 個操作，其中寫入 34 個。34 個都至少成功跑過一次，而且都有列改變。
- 網頁：60 個用寫入方法的呼叫。15 個不改資料庫內容（預覽、暫存與丟棄、差異清單、匯出、備份檔、選資料夾、桌面設定、語言、用量掃描；預覽、暫存、丟棄、匯出沒有逐一比對列，是讀碼判斷）。其餘 45 個會改資料。
- 45 個裡有 6 個 API 函式沒有畫面在用：updateOutstandingItemStatus、importProjectData、updateSessionVerification、updateSessionTitle、updateSessionSummary、updateSessionWorkSummary。畫面真正會改資料的是 39 個。

Agent 寫入：work_finalize_session、work_request_outstanding_cleanup、work_submit_outstanding_cleanup_proposals、work_request_agent_review、work_get_agent_review_context、work_attach_evidence、work_attach_diagram、work_record_knowledge、work_request_knowledge_candidates、work_get_knowledge_candidate_context、work_save_knowledge_page、work_mark_knowledge_page_checked、work_get_report_context、work_save_report_summary、work_cancel_report_synthesis、work_get_metadata_backfill_context、work_cancel_metadata_backfill、work_import_handoffs、work_submit_agent_review_verdicts、work_resolve_outstanding_items、work_update_session_metadata、work_update_session_summary、work_update_session_title、work_update_session_work_summary、work_void_session、work_link_sessions、work_void_evidence、work_update_knowledge、work_apply_metadata_backfill、work_submit_knowledge_candidates、work_request_knowledge_page_update、work_request_report_synthesis、work_retry_report_synthesis、work_request_metadata_backfill。

網頁呼叫：
1. createAgentReviewRequest（agent-review.ts:47，POST）
2. cancelAgentReviewRequest（agent-review.ts:50，POST）
3. overturnAgentReview（agent-review.ts:59，POST）
4. updateAttentionPreference（attention.ts:17，PATCH）
5. createBackup（backups.ts:19，POST）
6. deleteBackup（backups.ts:23，DELETE）
7. exportDatabase（backups.ts:27，POST）
8. importHandoffs（handoff-import.ts:31，POST）
9. requestKnowledgePageUpdate（knowledge-pages.ts:49，POST）
10. updateKnowledgePage（knowledge-pages.ts:59，PATCH）
11. deleteKnowledgePage（knowledge-pages.ts:92，DELETE）
12. recordKnowledge（knowledge.ts:75，POST）
13. requestKnowledgeCandidates（knowledge.ts:95，POST）
14. cancelKnowledgeCandidateRequest（knowledge.ts:104，POST）
15. decideKnowledgeCandidate（knowledge.ts:117，POST）
16. updateKnowledge（knowledge.ts:159，PATCH）
17. setKnowledgeConvention（knowledge.ts:172，PUT）
18. keepKnowledgeFork（knowledge.ts:196，POST）
19. createMetadataBackfillRequest（metadata-backfill.ts:44，POST）
20. cancelMetadataBackfillRequest（metadata-backfill.ts:56，POST）
21. createOutstandingCleanupRequest（outstanding-cleanup.ts:37，POST）
22. cancelOutstandingCleanupRequest（outstanding-cleanup.ts:47，POST）
23. batchUpdateOutstandingItemStatus（outstanding-items.ts:67，PATCH）
24. updateOutstandingItemStatus（outstanding-items.ts:77，PATCH）
25. previewProjectDataImport（projects.ts:84，POST）
26. importProjectData（projects.ts:88，POST）
27. stageProjectDataImport（projects.ts:97，POST）
28. previewStagedProjectDataImport（projects.ts:113，POST）
29. listImportDifferences（projects.ts:121，POST）
30. importStagedProjectDataImport（projects.ts:128，POST）
31. discardStagedProjectDataImport（projects.ts:132，DELETE）
32. createProject（projects.ts:148，POST）
33. updateProject（projects.ts:156，PATCH）
34. updateProjectLocation（projects.ts:164，PATCH）
35. updateProjectGitSource（projects.ts:177，PATCH）
36. deleteProject（projects.ts:186，DELETE）
37. exportProjectData（projects.ts:197，POST）
38. previewProjectExport（projects.ts:209，POST）
39. updateReportPresentation（report-presentation.ts:42，PATCH）
40. createReportSynthesisRequest（reports.ts:200，POST）
41. retryReportSynthesisRequest（reports.ts:216，POST）
42. cancelReportSynthesisRequest（reports.ts:225，POST）
43. deleteReportSummary（reports.ts:234，DELETE）
44. reviewSessionDecision（session-decisions.ts:33，PATCH）
45. updateSessionVerification（sessions.ts:129，PATCH）
46. linkSession（sessions.ts:143，POST）
47. unlinkSession（sessions.ts:152，DELETE）
48. setSessionVoid（sessions.ts:170，PATCH）
49. setDiagramVoid（sessions.ts:180，PATCH）
50. setEvidenceVoid（sessions.ts:190，PATCH）
51. deleteSession（sessions.ts:199，DELETE）
52. updateSessionTitle（sessions.ts:209，PATCH）
53. saveSessionEdits（sessions.ts:219，PUT）
54. updateSessionSummary（sessions.ts:229，PATCH）
55. updateSessionWorkSummary（sessions.ts:242，PATCH）
56. pickFolder（system.ts:28，POST）
57. openDesktopAgentSetup（system.ts:32，POST）
58. openDesktopPortSettings（system.ts:36，POST）
59. setDesktopLanguage（system.ts:40，POST）
60. scanUsage（usage.ts:16，POST）

## 問題表

| 編號 | 級 | 一句話 | 影響誰 |
|---|---|---|---|
| H1 | H | 人改過開工紀錄後，Agent 完成同一筆，人的摘要與成果被整段蓋掉，沒人被告知，資料庫裡也找不回 | 人與 Agent |
| M1 | M | Agent 結掉、人重新開啟、同一筆工作再結一次：回「已套用過」，其實仍未完成 | Agent |
| M2 | M | Agent 回報「這條知識不對」，會順帶取消使用者設的專案慣例，回條沒說；更正後慣例不回來，提醒也消失 | 人與 Agent |
| M3 | M | 作廢一筆工作的影響清單漏了未結項：它自己的會從清單消失，它結掉別人的仍算完成 | 人與 Agent |
| M4 | M | 人作廢了紀錄，Agent 完成或重送仍得到 finalized，契約沒解釋 voidedAt | Agent |
| M5 | M | 整理請求開著時清掉下一步，項目其實沒結，回條一個字都沒有 | Agent |
| M6 | M | 人在網頁改寫使用者決定的字句，來源與「還剩什麼」一起不見 | 人與 Agent |
| M7 | M | 人在網頁刪掉一行下一步，會記成不再需要，畫面只說「Session 已更新」 | 人 |
| L1 | L | 對已作廢的工作，改標題與下一步被拒，改摘要與驗證卻成功 | Agent |
| L2 | L | 項目已是「不再需要」，Agent 說做完了只得到 not_pending，不說現在是哪個狀態 | Agent |
| L3 | L | 工作把完成時間改成現在後，較早完成的工作不能再結它的項目，只回 not_earlier | Agent |

### H1 完成開工紀錄會蓋掉人改過的內容
重現（j1.mjs S1、j4.mjs S1c）：
```
Agent 存開工紀錄 → 人在網頁把摘要改成 HUMAN SUMMARY、成果改成 HUMAN OUTCOME，加一筆 HUMAN STEP
Agent 用同一把鍵完成 → {"outcome":"finalized","duplicate":false,...,"counts":{"notNeeded":1}}
結果：摘要 "Agent end."，成果 ["o"]，HUMAN STEP=not_needed
全表搜尋 HUMAN：只剩標題的事件與未結項的文字；摘要與成果都沒有
```
- 做之前有沒有講：契約只說 "the same idempotencyKey completes it"。repair-and-backfill 指南的開工紀錄一段也沒提人可能改過。
- 做完有沒有講：回條只有 notNeeded 1，沒說蓋掉文字。
- 補不補得回來：不行。session_summary_updates 只存指紋（實測內容為 `{"wiUpdateLog":2,"fingerprint":...}`）。
- 位置：store.ts:3232，完成時直接 UPDATE sessions，沒有先比對內容是誰寫的。
- 不對稱：網頁存檔帶 baseVersion，對方先改過就拒絕（session-record-service.ts:1651 `session_edits_stale`）；Agent 完成時不比對。
- 同一個根：工作完成後，人改過摘要，Agent 用 work_update_session_summary（replace）或 patch 改 workSummary，舊值同樣沒有留下，回條也沒說（j1 S1b、j5 S1e，「任何表留著? false」）。這條指南有寫先讀、不要蓋掉人的修改（repair-and-backfill.md:9），但兩個操作的契約沒寫。標題與驗證會留舊值，摘要與 workSummary 不會。
- 先前有沒有人提過：advice-a5.md:83 提過相鄰的情況（人把完成紀錄改回進行中），建議開後續卡；card-*.md 裡沒找到。本條是一般的開工到完成，不需要改回進行中。
- 最小修法：(1) 覆寫摘要與 workSummary 時，照標題現有的做法把舊值留成一則 note 事件；(2) 回條列出被換掉而且最後是由人寫的欄位名稱；(3) 契約補一句：完成會取代整份文字，先讀目前內容。只做 (3) 不夠，因為內容仍補不回來。

### M1 重新開啟後，同一筆工作再也結不掉
重現（j1 O1、j4 O11）：
```
結案 → resolved 1；人重新開啟 → pending
同一筆工作再結 → {"duplicate":true,"resolved":0,"alreadyApplied":1}，項目仍是 pending
```
- 原因：outstanding-item-service.ts 的 admitResolution 用 transitionedByActorSession 看「曾經結過」的事件，不看現在的狀態。
- 說明只有 "Repeating a call counts alreadyApplied"。Agent 會向使用者說已經結了。
- 補救：另一筆較晚的工作可以結（j4 O10 實測），或由人打勾。同一筆工作沒有辦法。
- 最小修法：已套用(i) ⟺ 這筆工作結過 i ∧ i 現在仍是那個狀態。不成立時不可自動再結（人剛剛反對過），在 unchanged 回一個代碼，例如 reopened，契約寫「人重新開啟了，先確認」。

### M2 回報知識不對，會順帶取消專案慣例
重現（j5 K9、j2 K1、K1b、K1d）：
```
開工脈絡慣例：[Convention]
finalize 帶 contradictedKnowledgeIds → 回條不含 convention 一字；開工脈絡慣例：無；提醒 1 → 2
Agent 更正為 applied → knowledgeWarnings {applied_replaced_contradiction:[0]}；慣例仍是無；提醒回到 1
```
- 作廢那筆回報錯的工作，慣例也不回來（K1b）。還原一筆含反駁的工作，會再取消人剛重設的慣例，回條同樣沒說（K1d）。
- 做之前：finalize、metadata、void 三份契約都沒有「convention」。封存、取代與審查三條路都有 convention_withdrawn 並寫「告訴使用者」，只漏了這條。
- 位置：knowledge-service.ts:747-749（applyKnowledgeFeedback 算出 conventionWithdrawn，只寫進歷史，沒放進警告），以及 withdrawConventionsInDoubt（:563）。
- 網頁：打開那條知識會看到「專案慣例已撤回：有 Session 回報內容已不成立」，但更正後提醒消失，沒有東西帶人去看。
- 補救：人可以在網頁重新設定，前提是知道。
- 最小修法：metadata 的 knowledgeWarnings 與 finalize 的 next 沿用既有的 convention_withdrawn；void 還原的回條同樣加上；契約補一句。不自動恢復慣例。

### M3 作廢的影響清單沒有未結項
重現（j3 V1、j1 O9、j3 DEL）：
```
作廢 first：未結項總數 3 → 1；影響查詢只有 pages、reports、knowledge
second 結掉 first 的一筆，再作廢 second：那筆仍是 completed，closedBy later_session；影響查詢沒提
永久刪除 second 之後：仍是 completed
```
- 畫面：onceVoidedThisSessionNo（zh-TW.json:1762）沒提未結項；voidImpactNone（:1826）在只有未結項受影響時會說「沒有知識頁或報告引用…」。刪除訊息有提它建立的未結項，沒提它結掉的。
- Agent 契約：說會離開清單、報告、圖譜、脈絡與召回，沒提未結項與決定；回條也沒有。
- 結果：作廢的理由若是「這筆記錯了」，它宣稱做完的項目仍顯示做完。
- 補救：還原會把自己的項目帶回來。被它結掉的，要人自己想到去重新開啟。
- 最小修法：影響查詢加兩個數字：自己還沒做的幾筆、由它結掉且目前仍結案的幾筆；對話框與作廢回條各顯示一次。不自動重新開啟。

### M4 作廢的紀錄仍回 finalized
重現（j1 S4、j3 V3）：人作廢開工紀錄後，Agent 完成得到 `{"outcome":"finalized","duplicate":false,"session":{...,"voidedAt":...}}`；已完成後才作廢再重送也一樣。
- 做之前：finalize 契約全文搜尋不到 voidedAt。
- 詞義：finalized 會被讀成「存好了、看得到」，實際上不在任何清單裡。
- 補救：work_void_session voided:false，或人在網頁還原。
- 最小修法：契約一句「session.voidedAt：這筆已被作廢，內容不會出現在清單；告訴使用者，不要自行還原」。

### M5 整理請求開著時清掉下一步
重現（j3 C2、j4 H1）：
```
開著整理請求，patch nextSteps: [] → 回條沒有 outstandingItems 欄位
資料：兩筆仍是 pending，但已不在工作的清單；取消請求後仍是 pending，網頁未結項照樣列出
finalize 完成開工紀錄同樣，沒有 counts.notNeeded，也沒有提示
```
- 說明：只有整理請求自己的契約寫了 "preserves active-request items against … nextSteps removal"；更新摘要的契約沒有。
- 正是使用者問的「清空後清單會更新嗎」：這時不會，而且沒人說。
- 原因：session-record-service.ts:1516 只在 created、reworded、closed 有值時才給回條；syncForSessionInTransaction 知道 heldIds，但沒有回傳。
- 補救：可以，之後仍能結案（實測 resolved 1）。
- 最小修法：摘要多一個 held 計數，更新摘要與 finalize 兩個回條都帶。可以和 prompt-receipt-nudges 第 6 點一起做，那張單子沒有涵蓋這個情況。

### M6 改寫使用者決定的字句，追蹤就斷了
重現（j1 D5）：使用者決定「All gates are green」帶 rule 與一筆還沒做的下一步。網頁改成「All gates are GREEN now」：
```
改前 user_requested，left_json {"items":[...],"rule":true}
改後 unspecified，left_json 空，unspecifiedOriginCount 1
```
- 只差句尾句點時會保留（j4 D9），因為比對只容許空白與句尾句點（session-decision-service.ts:131）。
- 網頁編輯器每段都送純文字（useSessionEditor.ts 的 sectionItems），人沒有地方指定來源，畫面也沒說。work_list_decisions 用 origin user_requested 篩時找不到它。
- 補救：Agent 用物件形式重送可以補，但沒人知道要補。
- 最小修法：決定欄的提示加一句「改寫一項會當成新的決定，來源與進度不保留」，存檔後的通知說出有幾項。是否改成照位置沿用，是另一個設計題，這裡不建議直接做。

### M7 人清掉一行，不知道會記成不再需要
重現（sweep「saveSessionEdits」）：清空 nextSteps，兩筆 pending → not_needed。欄位提示是「只寫已知的限制、未完成項目或未驗證情境…」（zh-TW.json:1833），通知是「Session 已更新。」（:1801）。
- 事後在未結項清單會標「來源 Session 更新時移除」，那裡說得清楚，但要自己去找。
- 補救：可以重新開啟再標完成。
- prompt-receipt-nudges 第 6 點只處理 Agent 的契約與回條，沒有人的這一側。
- 最小修法：欄位提示加「刪掉的項目會記成不再需要；做完的請到未結項打勾」。

### L1 到 L3
- L1（j3 V2）：作廢後 title、work summary、evidence、diagram 回 session_voided；summary、metadata、link 照寫。摘要與 metadata 的回條有 voidedAt。修法：兩份契約各一句，或統一拒絕。
- L2（j1 O2）：回 `unchanged.not_pending`；finalize 的表寫 "nothing to do"。人標不再需要、Agent 驗證其實做完時，這句會讓它停手。修法：代碼分成 already_completed 與 already_not_needed。和 nudges 第 6 點的「先拿掉再結案」同根，請併在一起。
- L3（j3 M3）：completedAtNow 後，較早完成的工作結它的項目得到 not_earlier，契約沒提這個後果。

## 連帶改變：四格

| 動作 | 沒說卻跟著變 | 事前說明 | 回條或畫面 | 詞義 | 補救 |
|---|---|---|---|---|---|
| finalize 完成開工紀錄 | 人的文字被換掉 | 無 | 無 | 會誤會 | 不行（H1） |
| finalize、metadata 回報反駁 | 慣例被取消 | 無 | 無 | 會誤會 | 人重設（M2） |
| 更新 nextSteps | 移除的項目記成不再需要 | 技能檔有，契約無 | closed n | 會誤會 | 已在做（nudges 6） |
| 同上，整理請求開著 | 項目留著未結 | 只在整理契約 | 無 | 會誤會 | 可以（M5） |
| 更新 decisions | 沒有裁決的舊決定刪除，有裁決的留作離開清單 | 契約無 | 無 | 清楚 | 重送同字會接回（j2 D1c） |
| 作廢、還原 | 未結項與決定離開或回到清單 | 部分 | 無 | 部分 | 還原（M3） |
| 永久刪除工作 | 決定、未結項、證據、圖、連結刪除；知識與候選失去來源 | 對話框寫得完整 | deletedCounts | 清楚 | 刪除前備份 |
| 永久刪除專案 | 全部資料 | 對話框 | deletedCounts 與備份檔名 | 清楚 | 備份 |
| 設定關聯 | 換掉原關係與方向 | 契約有 | relation | 清楚 | 重設；人設過的見 card-link-person-wins |
| 取代知識 | 舊知識封存、慣例取消 | 契約有 | convention_withdrawn | 清楚 | 先封存新的再恢復舊的（j2 K4） |
| 封存慣例 | 慣例取消 | 契約有 | 有 | 清楚 | 網頁恢復 |
| 審查升級為知識 | 建立知識 | 契約有 | knowledgeIds | 清楚 | 網頁撤銷 |
| 撤銷升級 | 建立的知識封存 | 對話框有 | action archived | 清楚 | 可以 |
| 整理提案 | 直接改項目；acknowledged 存成 not_needed | 契約有 | 只有筆數 | 清楚 | 網頁重新開啟 |
| 改標題 | 舊標題留成事件 | 契約有 | previousTitle | 清楚 | 可以 |
| 換檔案清單、換驗證 | 舊值整個換掉，gaps 沒重送就消失 | 契約有 | 只有筆數或狀態 | 清楚 | 驗證留歷史 |
| 存知識頁不帶憑證 | 人的版本被蓋 | 契約有 | missing_review_token | 清楚 | 版本歷史 |
| 隱藏提醒 | 來源有新項目時再出現（j3 A1） | 按鈕「此次不顯示」 | 有 | 清楚 | 可以 |
| 暫停專案 | 未結項清單變 0 筆，Agent 寫入回 skipped | 未逐字核對畫面 | cause 缺，只有 projectStatus | 清楚 | 改回記錄中 |
| 匯入（合併、較新者優先） | 本機較新的完成狀態與標題都保留，只多一筆匯入紀錄 | 預覽 | 有 | 清楚 | 不需要 |

## 三種順序

| 主題 | 人先、Agent 後 | Agent 先、人後 | 反悔 |
|---|---|---|---|
| 未結項 | 人打勾後 Agent 再列同一句：仍是完成，回條沒說（已知，card-decision-left-later L1） | M1 | M1、M5 |
| 決定 | 人推翻後 Agent 重送：推翻保留；改來源也保留（j1 D4） | 人改寫字句：M6 | 拿掉再放回，裁決還在（j2 D1c） |
| 知識與慣例 | 人設慣例後 Agent 反駁：M2；改標題內文被拒且有 fix | 人封存後 Agent confirm：仍是封存，回條有 status | 更正反駁：慣例不回來（M2） |
| 知識頁 | 人改後 Agent 不帶憑證存：有警告、有版本 | 人改完 lastAuthor 為 web | 只更新一段不算回應請求，回條有 updateRequestsWaiting |
| 開工轉完成 | H1、M4；人推翻的決定會保留（j4 S1d） | S1b 同 H1 的根 | 作廢後重送：M4 |
| 關聯 | 人移除後 Agent 再連會成功（契約只要求不要，見 card-link-person-wins） | 人可改 | 可以 |
| 提醒 | 人隱藏後 Agent 加新步驟：再出現 | 同左 | 恢復提醒（讀文字） |

## 每個動作改了哪些表（實測）

已略去 projects 的時間欄與 open_sessions（衍生索引）；搜尋與投影等衍生表不比對。A＝Agent，W＝網頁 API。

| 動作 | 改變（+ 新增，- 刪除，~ 欄位） |
|---|---|
| A work_finalize_session (new; resolves+supersedes+contradicts) | knowledge ~convention_confirmed_at,convention_withdrawal_json,change_seq；knowledge_audit +1；knowledge_feedback +1；outstanding_item_events +3；outstanding_items +1 ~status×2,updated_at×2,vv×2；session_links +1；sessions +1 ~updated_at,change_seq；work_events +1 |
| A work_finalize_session (complete a start) | outstanding_item_events +1；outstanding_items ~status,updated_at,retired_at,vv；session_decisions -1；session_verification_updates +1；sessions ~title,summary,work_summary_json,completed_at,changed_files_json,changed_files_provenance_json,verification_json,started_at,updated_at,content_updated_at,receipt_revision,change_seq,request_fingerprint,content_seq,vv；work_events +2 -1 |
| A work_update_session_metadata | knowledge_audit +1；knowledge_feedback +1；session_verification_updates +1；sessions ~changed_files_json,changed_files_provenance_json,verification_json,updated_at,content_updated_at,receipt_revision,change_seq,content_seq,vv |
| A work_update_session_summary | session_summary_updates +1；sessions ~summary,updated_at,content_updated_at,change_seq,content_seq,vv |
| A work_update_session_title | sessions ~title,updated_at,content_updated_at,change_seq,content_seq,vv；work_events +1 |
| A work_update_session_work_summary (patch nextSteps) | outstanding_item_events +1；outstanding_items ~position×2,status,updated_at,retired_at,vv；session_work_summary_updates +1；sessions ~work_summary_json,updated_at,content_updated_at,change_seq,content_seq,vv |
| A work_update_session_work_summary (patch decisions) | session_decisions -2 ~origin,vv,left_json；session_work_summary_updates +1；sessions ~work_summary_json,updated_at,content_updated_at,change_seq,content_seq,vv |
| A work_void_session | sessions ~voided_at,void_reason,updated_at,content_updated_at,change_seq,content_seq,vv；void_audit +1 |
| A work_void_session (restore) | sessions ~voided_at,void_reason,updated_at,content_updated_at,receipt_revision,change_seq,content_seq,vv；void_audit +1 |
| A work_link_sessions (change) | session_links ~session_id,related_session_id,relation,changed_at,vv；sessions ~updated_at×2,change_seq×2 |
| A work_link_sessions (unlink) | session_links ~removed_at,changed_at,vv；sessions ~updated_at×2,change_seq×2 |
| A work_void_evidence | evidence ~voided_at,void_reason,state_changed_at,vv；sessions ~updated_at,change_seq；void_audit +1 |
| A work_attach_evidence | evidence +1；sessions ~updated_at,change_seq |
| A work_attach_diagram | session_diagrams +1 |
| A work_record_knowledge (supersede convention) | agent_review_request_items +1；agent_review_requests +1；knowledge +1 ~status,updated_at,convention_confirmed_at,convention_withdrawal_json,change_seq,vv；knowledge_audit +2 |
| A work_update_knowledge (archive convention) | agent_review_request_items +1；agent_review_requests +1；knowledge ~status,updated_at,convention_confirmed_at,convention_withdrawal_json,change_seq,vv；knowledge_audit +1 |
| A work_update_knowledge (title) | knowledge ~title,updated_at,change_seq,vv；knowledge_audit +1 |
| A work_request_knowledge_candidates | knowledge_candidate_requests +1 |
| A work_get_knowledge_candidate_context | knowledge_candidate_requests ~status,started_at |
| A work_submit_knowledge_candidates (empty) | knowledge_candidate_requests ~status,completed_at |
| A work_request_knowledge_page_update | knowledge_page_update_requests +1；knowledge_pages ~updated_at |
| A work_save_knowledge_page | knowledge_page_versions +1；knowledge_pages ~sections_json,version,sourced_through,updated_at,covered_through_completed_at,covered_through_session_id,reviewed_through_revision,review_basis_json,source_marks_json |
| A work_mark_knowledge_page_checked | knowledge_pages ~reviewed_through_revision,review_basis_json |
| A work_request_agent_review | agent_review_request_items +4；agent_review_requests +1 |
| A work_get_agent_review_context | agent_review_requests ~status,started_at |
| A work_submit_agent_review_verdicts (promote,complete) | agent_review_request_items ~submission_id,verdict,outcome,reason,knowledge_id,decided_at,decision_sequence；agent_review_requests ~status,started_at,completed_at；agent_review_submissions +1；knowledge +1；knowledge_audit +1；session_decisions ~review_status,reviewed_at,knowledge_id,reviewed_by,review_reason,review_request_id,vv |
| A work_request_report_synthesis | report_synthesis_requests +1 |
| A work_get_report_context | report_synthesis_requests ~status,started_at,read_revision |
| A work_save_report_summary | report_summaries +1；report_synthesis_requests ~status,completed_at |
| A work_cancel_report_synthesis | report_synthesis_requests ~status,completed_at,failure_reason |
| A work_retry_report_synthesis | report_synthesis_requests +1 ~completed_at,failure_reason |
| A work_request_metadata_backfill | metadata_backfill_requests +1 |
| A work_get_metadata_backfill_context | metadata_backfill_requests ~status,started_at |
| A work_apply_metadata_backfill | metadata_backfill_requests ~status,started_at,completed_at；session_verification_updates +1；sessions ~changed_files_json,changed_files_provenance_json,verification_json,updated_at,changed_files_confirmed,content_updated_at,receipt_revision,change_seq,content_seq,vv |
| A work_cancel_metadata_backfill | metadata_backfill_requests ~status,completed_at,failure_reason |
| A work_request_outstanding_cleanup | outstanding_cleanup_request_items +3；outstanding_cleanup_requests +1 |
| A work_submit_outstanding_cleanup_proposals | outstanding_cleanup_proposal_evidence +1；outstanding_cleanup_proposals +1；outstanding_cleanup_request_items ~examined_submission_id×3；outstanding_cleanup_requests ~status,completed_at；outstanding_cleanup_submissions +1；outstanding_item_events +1；outstanding_items ~status,updated_at,vv |
| A work_resolve_outstanding_items | outstanding_item_events +1；outstanding_items ~status,updated_at,vv |
| A work_import_handoffs | raw_snapshots +1；sessions +1；work_events +2 |
| W createAgentReviewRequest | agent_review_request_items +4；agent_review_requests +1 |
| W cancelAgentReviewRequest | agent_review_requests ~status,completed_at |
| W overturnAgentReview (decision promote) | agent_review_request_items ~overturned_at；knowledge ~status,updated_at,change_seq,vv；knowledge_audit +1；session_decisions ~review_status,reviewed_at,knowledge_id,reviewed_by,review_reason,review_request_id,vv |
| W updateAttentionPreference (hide) | attention_preferences +1 |
| W createBackup | 沒有列改變 |
| W importHandoffs | raw_snapshots +1；sessions +1；work_events +2 |
| W requestKnowledgePageUpdate | knowledge_page_update_requests +1；knowledge_pages ~updated_at |
| W updateKnowledgePage | knowledge_page_versions +1；knowledge_pages ~sections_json,version,sourced_through,last_author,updated_at,covered_through_completed_at,covered_through_session_id,reviewed_through_revision,review_basis_json,source_marks_json |
| W deleteKnowledgePage | deletion_record +1；knowledge_page_deletion_audit +1；knowledge_page_update_requests -1；knowledge_page_versions -1；knowledge_pages -1 |
| W recordKnowledge | knowledge +1 ~status,updated_at,convention_confirmed_at,convention_withdrawal_json,change_seq,vv；knowledge_audit +2 |
| W requestKnowledgeCandidates | knowledge_candidate_requests +1 |
| W cancelKnowledgeCandidateRequest | knowledge_candidate_requests ~status,completed_at |
| W decideKnowledgeCandidate (accept) | knowledge +1；knowledge_audit +1；knowledge_candidates ~status,knowledge_id,decided_at,reviewed_by,vv |
| W updateKnowledge (archive convention) | knowledge ~status,updated_at,convention_confirmed_at,convention_withdrawal_json,change_seq,vv；knowledge_audit +1 |
| W updateKnowledge (edit convention body) | knowledge ~body,updated_at,change_seq,vv；knowledge_audit +1 |
| W updateKnowledge (restore old) | 沒有列改變 |
| W setKnowledgeConvention (withdraw) | knowledge ~convention_confirmed_at,convention_withdrawal_json,change_seq；knowledge_audit +1 |
| W keepKnowledgeFork | knowledge_audit +1 |
| W createMetadataBackfillRequest | metadata_backfill_requests +1 |
| W cancelMetadataBackfillRequest | metadata_backfill_requests ~status,completed_at,failure_reason |
| W createOutstandingCleanupRequest | outstanding_cleanup_request_items +3；outstanding_cleanup_requests +1 |
| W cancelOutstandingCleanupRequest | outstanding_cleanup_requests ~status,completed_at |
| W batchUpdateOutstandingItemStatus | outstanding_item_events +3；outstanding_items ~status×3,updated_at×3,vv×3 |
| W updateOutstandingItemStatus | outstanding_item_events +1；outstanding_items ~status,updated_at,vv |
| W createProject | projects +1 |
| W updateProject (pause) | projects ~status,updated_at |
| W updateProject (rename) | projects ~name,updated_at |
| W updateProjectLocation | project_location_audit +1；projects ~root_path,updated_at |
| W deleteProject | deletion_record +12；evidence -1；knowledge -5；knowledge_audit -8；knowledge_candidate_requests -1；knowledge_candidates -2；knowledge_feedback -1；knowledge_page_update_requests -1；knowledge_page_versions -1；knowledge_pages -1；outstanding_item_events -3；outstanding_items -3；project_deletion_audit +1；projects -1；session_decisions -3；session_diagrams -1；session_links -2；sessions -4；work_events -4 |
| W createReportSynthesisRequest | report_synthesis_requests +1 |
| W cancelReportSynthesisRequest | report_synthesis_requests ~status,completed_at,failure_reason |
| W retryReportSynthesisRequest | report_synthesis_requests +1 ~completed_at,failure_reason |
| W deleteReportSummary | report_summaries -1 |
| W updateReportPresentation | 沒有列改變 |
| W reviewSessionDecision (promoted) | session_decisions ~review_status,reviewed_at,knowledge_id,reviewed_by,vv |
| W reviewSessionDecision (rejected) | session_decisions ~review_status,reviewed_at,reviewed_by,vv |
| W updateSessionVerification | session_verification_updates +1；sessions ~verification_json,updated_at,content_updated_at,change_seq,content_seq,vv |
| W linkSession | session_links +1；sessions ~updated_at×2,change_seq×2 |
| W unlinkSession | session_links ~removed_at,changed_at,vv；sessions ~updated_at×2,change_seq×2 |
| W setSessionVoid | sessions ~voided_at,void_reason,updated_at,content_updated_at,change_seq,content_seq,vv；void_audit +1 |
| W setDiagramVoid | session_diagrams ~voided_at,void_reason,state_changed_at,vv；sessions ~updated_at,change_seq |
| W setEvidenceVoid | evidence ~voided_at,void_reason,state_changed_at,vv；sessions ~updated_at,change_seq；void_audit +1 |
| W deleteSession | cleared_refs +3；deletion_record +1；evidence -1；knowledge ~session_id,change_seq；knowledge_candidates ~session_id×2；knowledge_pages ~review_basis_json；outstanding_item_events -2；outstanding_items -2；session_decisions -3；session_deletion_audit +1；session_diagrams -1；session_links -2；sessions -1；void_audit -1；work_events -1 |
| W updateSessionTitle | sessions ~title,updated_at,content_updated_at,change_seq,content_seq,vv；work_events +1 |
| W saveSessionEdits (clear nextSteps, decisions) | outstanding_item_events +2；outstanding_items ~status×2,updated_at×2,retired_at×2,vv×2；session_decisions -3；session_summary_updates +1；sessions ~work_summary_json,updated_at,content_updated_at,change_seq,content_seq,vv |
| W updateSessionSummary | session_summary_updates +1；sessions ~summary,updated_at,content_updated_at,change_seq,content_seq,vv |
| W updateSessionWorkSummary | outstanding_item_events +2；outstanding_items ~status×2,updated_at×2,retired_at×2,vv×2；session_work_summary_updates +1；sessions ~work_summary_json,updated_at,content_updated_at,change_seq,content_seq,vv |

W 的「updateKnowledge (restore old)」沒有改變，因為有生效中的後繼，回 superseded_by_active；「updateReportPresentation」送回原狀態，所以沒有改變；「createBackup」只產生檔案。

## 主張分級

- 實測：H1、M1 到 M7、L1 到 L3 的重現；34 個 Agent 寫入與上表的網頁動作。
- 讀碼：原因所在的檔案與行；畫面文字（讀 zh-TW.json 與元件，沒有開瀏覽器）；15 個不改資料庫的分類。
- 推論：Agent 或人「會因此相信錯的事」。沒有跑模型，沒有量過多常發生。

## 反例嘗試

想推翻但沒推翻：
- H1：找過所有非虛擬表與網頁詳情的回應，都沒有舊摘要。整庫備份若剛好在中間做過仍可能有，未算在內。
- M1：換另一筆較晚的工作可以結，所以不是永久卡死，評為 M 而不是 H。
- M2：網頁知識頁本身有寫撤回原因，所以評為 M。
- M3：還原作廢可帶回自己的項目，所以評為 M。

原本懷疑、實測後不成立：
- 人推翻決定後，Agent 改來源來洗掉推翻：不會。
- 確認過的決定被換成不同的句子，確認跟過去：不會，另開一筆待確認（j2 D1b）。
- 撤銷 Agent 審查後，Agent 再送會蓋回：不會，回 skipped_reviewed。同一把鍵重送仍回第一次的 applied，契約有寫。
- 人標錯的證據，Agent 重附會復活：不會，回 evidence_voided。

## 參考資料對照

- 先前 WI 三份：找到「觸發說法要寫明」等知識，沒有涵蓋「連帶改變看不看得到」。
- prompt-receipt-nudges 第 6 點：已涵蓋 closed 的詞義與先拿掉再結案，本報告不重報，只補 M5、M7 與 L2 的缺口。
- card-decision-left-later L1、card-link-person-wins、card-resolved-by-link：同主題，未重報。
- advice-a5.md:83：H1 的相鄰情況。
- 依任務書不做前例研究。

## 沒走到的

- 沒有開瀏覽器；對話框是否在別處補了說明，只查了文字檔與元件。暫停專案的畫面文字沒有逐字核對。
- updateProjectGitSource 因資料夾不是 Git 而被拒，deleteBackup 的輸入格式沒送對，兩者沒有成功跑過。updateReportPresentation 只送了原狀態。
- 分段匯入（staged）沒有走，只走 /api/import；兩邊都改過的匯入衝突沒有走。
- 撤銷審查只走了決定，候選與知識沒走；整理提案與人同時寫、多行程並行沒走。
- 沒有量各情況在真實使用中多常發生。

## 能不能變成測試

可以。原型 proto.mjs 已跑：
```
登記 34 有實測 34
完整宣告 → []
少登記一個 → 未宣告操作 work_void_session
少寫連帶 → work_finalize_session 未宣告的連帶表 knowledge
```
最小做法：tests/helpers/mcp-write-entries.ts 已經有「每個寫入操作一筆輸入，少一筆就紅」（REGISTERED_WRITES 讀自伺服器本身）。在每筆加一欄 changes：動到的表 → 說在哪裡（契約的一句、回條的欄位，或 silent 加理由）。測試跑完比對前後，斷言：
- 實際動到的表 = changes 的鍵（多了或少了都紅）
- 指向契約的句子真的在契約裡，指向回條的欄位真的在 SHAPES 裡

網頁那側用同一個比對，清單由路由表（method 不是 GET）產生。
限制：表的層級抓得到「多動了一張表」，抓不到 H1（同一張 sessions 表裡蓋掉人的字）與 M1（什麼都沒動卻說做過）。這兩種要靠「三種順序」的情境測試，每個主題各一支。原型的 changes 由實測結果產生，只證明比對會紅，不證明宣告的內容正確。

設計結論：H 1 M 7
