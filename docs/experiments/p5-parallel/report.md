# 第五階段 平行切分

**結論：搬檔用一個提交一次做完，之後的清空只需 2 波。** 做法是把每筆跨領域存取拆成「先公布、再改用」兩半。第 2 波的 59 張讀取卡互不撞檔，開 6 條以上不會再快，最長的是 `agent-review-service.ts` 的 45 筆。

基準：c69eb4e8cd85d59cefd1b2cd6eea93ba05acb2b7

**更正（後來量到的）：** 第 1 波不是 20 張都能直接平行，有 11 個符號不能只搬，另有 32 筆讀取是低層讀高層，欄位函式清不掉。影響 59 張讀取卡中的 13 張，見 `before-wave-1.md`。

- 產品分支沒有改動，也沒有推送、開 PR 或留言。
- 有三件事的工時量不到，寫「不知道」：`session-paths.ts` 的 5 個往上的接點、`SELECT *` 類的讀取、`store.ts` 的 `finalizeSession` 拆分。
- 基準本身就有紅測試（第 4 題），任何卡都要跟基準比，不能只看全綠。

## 1. 新基準的數字

工具：`node scripts/storage-boundaries/check.mjs --report`，在基準與搬完的樹各跑一次，一次約 4 秒。

| 種類 | 未搬（33 檔未歸類） | 搬完（未歸類 0） |
|---|---:|---:|
| 跨領域匯入 | 157 | 37 |
| SQL 讀欄位 | 185 | 181 |
| SQL 讀 `.*` | 43 | 43 |
| SQL 寫 | 9 | 4 |
| 動態表名 | 64 | 64 |
| 回呼（wiring） | 14 | 17 |
| 合計 | 472 | **346** |

前一份報告在舊基準的數字是 353 與 313。

- **37 筆匯入：** 25 筆往上或橫向（其中 3 筆只是型別），12 筆方向對但沒走公布的介面。
- **4 筆寫入：** `agent-review-service` 寫 `session_decisions` 與 `knowledge_candidates`；`outstanding-item-membership` 寫 `session_decisions`；`session-paths` 寫 `knowledge_waiting`。
- **動態表名：** platform 24、base 12、work-record 12、follow-up 8、knowledge 5、insight 2、reporting 1。

跨領域 SQL 讀取（列讀欄）：

| 讀的領域 | reporting | work-record | knowledge | follow-up |
|---|---:|---:|---:|---:|
| app | 5 | | | |
| base | 9 | 5 | | |
| follow-up | 4 | 55 | 25 | |
| insight | | 20 | 7 | 2 |
| knowledge | | 46 | | 1 |
| reporting | | 29 | 2 | 1 |
| work-record | | | 10 | 3 |

搬後 300 檔：base 81、platform 70、work-record 55、knowledge 43、follow-up 18、reporting 17、insight 9、app 5、組裝 2。搬動 295 檔，5 檔留在原路徑：`index`、`store`、`backup-export`、`database-open`、`followed-checkout`。

### 搬移表全文（295 檔，檔名省略 `.ts`）

| 資料夾 | 檔數 | 檔名 |
|---|---:|---|
| `app` | 5 | agent-read-audit-service context-agent-form context-recall-service inferred-task-paths void-impact |
| `base` | 61 | applies-to-keys applies-to-match attention-facts change-revisions changed-files-confirmation checkout-location cites-sessions context-pending-column data-revision-cache database-error-text database-schema diagram-source-redaction digest excerpt-window file-rewrite finalize-request-checks git-facts git-witness import-keys knowledge-own-status list-search-scan listed-files long-write observation-stamp outstanding-item-matching outstanding-item-relevance page-request-import pagination path-query-counter pattern-trie policy-helper prepared-statements project-data-fields project-data-spill project-git-source-service project-path-remap project-repository read-scope read-upkeep record-key request-lists request-statuses result-reason-text row-versions schema-write-gate search-path-keys search-text secret-redaction session-path-rows session-verification sql-text-order sqlite-errors sqlite-transaction stale-flags stalled-requests stored-json stored-json-shapes stored-times stored-value-limits term-counter version-rank |
| `base/projector` | 6 | path-hash projector read-gate row-difference sqlite-fts sweep |
| `base/query` | 12 | attention-index-sql calendar-range cursor-codec end-weight keyset keyset-specs knowledge-index-sql page-anchors scan-window session-index-sql single-candidate window-registry |
| `follow-up` | 14 | agent-review-service agent-review-unchecked agent-reviewed-knowledge-pages agent-verdicts attention-groups attention-items attention-service attention-sources attention-streams attention-walk outstanding-cleanup-requests outstanding-cleanup-service outstanding-item-service related-pending |
| `follow-up/commands` | 1 | outstanding-item-membership |
| `follow-up/queries` | 3 | agent-decision-order pending-decisions request-settlement |
| `insight` | 8 | file-history-paths file-history-service graph-builder graph-derivation graph-file-counts graph-files graph-path-search timeline-repository |
| `insight/queries` | 1 | hotspot-repository |
| `knowledge` | 24 | coded-warnings knowledge-applies knowledge-breadth knowledge-candidate-backlog knowledge-candidate-pages knowledge-candidates knowledge-history-pages knowledge-mentions knowledge-page-agent-form knowledge-page-counts knowledge-page-reminder knowledge-page-search knowledge-page-service knowledge-page-source-review knowledge-page-transfer knowledge-page-versions knowledge-page-waiting knowledge-repository knowledge-review-hint knowledge-search-service knowledge-service knowledge-waiting unreported-knowledge waiting-knowledge |
| `knowledge/commands` | 7 | knowledge-feedback knowledge-page-import knowledge-page-progress knowledge-page-requests knowledge-page-source-landing knowledge-page-source-marks knowledge-page-state |
| `knowledge/queries` | 12 | applies-to-candidates knowledge-candidate-overlap knowledge-context-pages knowledge-doubt knowledge-forks knowledge-own-session knowledge-page-digest knowledge-page-export knowledge-page-list knowledge-page-reminders knowledge-page-row knowledge-staleness |
| `platform` | 64 | applies-to-file-index backup backup-compare backup-environment backup-export-store change-map database-connection database-file-permissions database-initialization database-lineage database-maintenance database-redaction deletion-record first-versions foreign-key-violations knowledge-page-deletion-service missing-parents open-sessions-schema path-safety plan-digest pre-write-backup project-data-completeness project-data-decision-origins project-data-decision-sets project-data-diagram-sets project-data-difference-fields project-data-difference-rows project-data-differences project-data-export project-data-export-preview project-data-export-rows project-data-export-stream project-data-file-versions project-data-import-history project-data-import-links project-data-import-parents project-data-import-stream project-data-item-sets project-data-json-shapes project-data-oversize project-data-overwritten project-data-references project-data-row-verdict project-data-stored-lists project-data-transfer project-deletion-service read-budget read-probe request-merge request-status-migration restore-keys schema-migrations search-documents search-entries search-excerpts search-hit-headers search-repository search-scored-chunks search-term-hits session-deletion-service stored-time-hashes table-triggers upgrade-space upgrade-stop-text |
| `platform/projector` | 5 | derived-tables maintenance projections search search-paths |
| `reporting` | 16 | report-agent-view report-builder report-lists report-presentation-export report-presentation-history report-presentation-service report-service report-source-evidence report-source-states report-summary-text report-synthesis-service report-utils report-wording report-works-export report-works-repository report-works-service |
| `reporting/queries` | 1 | report-versions |
| `work-record` | 35 | activity-repository baseline-fingerprint baseline-reattribution changed-file-observation diagram-service finalize-fingerprint finalize-first-write finalize-log-entry git-change-observation handoff-importer handoff-parser metadata-backfill-preview metadata-backfill-service private-tag-warnings project-location-service regular-file-read related-work-service segment-base session-agent-read-service session-decision-service session-key session-links session-parts session-record-service session-text-matches session-text-search session-threads session-walk start-source thread-reads thread-starts transient-next-steps verification-gaps-hint work-position work-timestamps |
| `work-record/commands` | 5 | finalize-drawings server-facts session-content-time session-link-merge session-text |
| `work-record/queries` | 15 | link-candidates loose-index-scan overlap-walks readable-sessions session-content session-order session-paths session-receipt session-record-codecs session-repository session-source session-text-predicate session-text-writes spanning-sessions validity |

## 2. 互撞圖

程式由清單算出每張卡的寫入檔案集合，再用 DSATUR 圖著色找波數。

| 做法 | 卡 | 互撞 | 最少波數 | 最大可同時數 |
|---|---:|---|---:|---:|
| 一張卡同時改提供者與使用者 | 71 | 2,485 對中 100 對；25 個連通塊，最大 39 | **8**（下界 8，著色也做到 8，所以是最佳） | 52 |
| 拆成兩半：先公布並留轉出口，再讓使用者改用 | 20＋59 | 同一波內 0 | **2**，加 1 張機械清理 | 59 |

拆半有效的原因是每張卡只寫自己的檔。第 1 波只寫提供者與新家，第 2 波只寫使用者那一個檔。

不拆半時最搶手的檔（撞的卡數）：

| 檔案 | 卡數 |
|---|---:|
| `agent-review-service` | 8 |
| `session-record-service`、`knowledge-service`、`store.ts`、`session-paths` | 各 5 |
| `outstanding-item-service`、`session-decision-service` | 各 4 |

**關鍵路徑：** 欄位檔與 S12、S13、S19 → R1 `agent-review-service.ts`（45 筆）→ 清理卡。

| 第 2 波條數 | 2 | 4 | 6 | 8 |
|---|---:|---:|---:|---:|
| 最長那條的筆數 | 117 | 59 | 45 | 45 |

### 第 1 波：20 張提供者卡

另外還有 4 個欄位檔（work-record、knowledge、follow-up、reporting），各一張。

| 卡 | 改的檔 | 搬出的符號 | 等它的卡 |
|---|---|---|---:|
| S1 | `follow-up/agent-verdicts.ts`＋新家 | VerdictId judgeDirectWrite personStanding recordDirectVerdict | 1 |
| S2 | `follow-up/commands/outstanding-item-membership.ts`＋新家 | listItems moveAside readAsStored wellFormed | 3 |
| S3 | `follow-up/outstanding-cleanup-requests.ts`＋新家 | OPEN_CLEANUP_REQUEST OPEN_CLEANUP_SNAPSHOTS | 1 |
| S4 | `follow-up/outstanding-cleanup-service.ts`＋新家 | openSnapshotFingerprints | 1 |
| S5 | `follow-up/outstanding-item-service.ts`＋新家 | ContextPending ContextPendingInput FinalizeItemRefusals NotNeededItems OutstandingItemFocus RelatedPending finalizeItemWarnings nextStepsRewrite | 2 |
| S6 | `follow-up/queries/agent-decision-order.ts`＋新家 | knowledgeRevision | 1 |
| S7 | `follow-up/queries/pending-decisions.ts`＋新家 | trackedPendingDecisionsSql | 1 |
| S8 | `insight/graph-file-counts.ts`＋新家 | maintainGraphFiles storedAs | 1 |
| S9 | `knowledge/commands/knowledge-feedback.ts`＋新家 | KNOWLEDGE_ANSWERS_SQL KnowledgeAnswerRow lastConfirmationOf reportedKnowledgeIds | 3 |
| S10 | `knowledge/commands/knowledge-page-progress.ts`＋新家 | NOT_IN_PROGRESS PagePoint SessionFileColumns sessionFiles | 1 |
| S11 | `knowledge/knowledge-applies.ts`＋新家 | deriveKnowledge | 1 |
| S12 | `knowledge/knowledge-candidates.ts`＋新家 | CANDIDATE_SELECT CandidateRow WIDEST_KNOWLEDGE_OMITTED capExistingKnowledge loadExistingKnowledge sourceBlocksKnowledge toCandidate | 1 |
| S13 | `knowledge/knowledge-service.ts`＋新家 | CONVENTION_WITHDRAWN_WARNING KnowledgeFeedbackResult LaterSessions NamedKnowledge RecordOrigin Supersession TrustedKnowledge WithdrawnConfirmation archiveKnowledge showSupersession supersession withdrawConventionsInDoubt | 5 |
| S14 | `knowledge/knowledge-waiting.ts`＋新家 | LATEST_COLUMNS afterSessionPaths afterWaitingRow findAgain | 1 |
| S15 | `platform/database-redaction.ts`＋新家 | hideSessionCopies | 1 |
| S16 | `platform/deletion-record.ts`＋新家 | deletionsUnderKey isDeletedSession | 1 |
| S17 | `platform/search-repository.ts`＋新家 | CHANGED_FILES_NORMAL KnowledgeRankHit KnowledgeRankOptions KnowledgeRanking RecallComputation | 6 |
| S18 | `reporting/queries/report-versions.ts`＋新家 | answeredReportRequestSql | 1 |
| S19 | `work-record/session-decision-service.ts`＋新家 | DECISION_VERDICT_SQL SessionDecisionRow readReviewStatus rowCarriesVerdict toDecision | 3 |
| S20 | `work-record/session-record-service.ts`＋新家 | SessionAdmission | 1 |

### 第 2 波：59 張讀取卡（234 筆）

每張只改一個產品檔。這裡假設 `sessions.title` 與 `knowledge.title` 直接列為公開欄位，這樣可以少 31 筆。

| 卡 | 唯一檔案 | 筆數 | 欄位 | `.*` | 寫 | 匯入 | 要先有 |
|---|---|---:|---:|---:|---:|---:|---|
| R1 | `follow-up/agent-review-service.ts` | 45 | 36 | 4 | 2 | 3 | S12、S13、S19、欄位 |
| R2 | `follow-up/outstanding-cleanup-service.ts` | 17 | 16 | 1 | 0 | 0 | 欄位 |
| R3 | `base/request-lists.ts` | 13 | 11 | 2 | 0 | 0 | 欄位 |
| R4 | `reporting/report-service.ts` | 11 | 4 | 6 | 0 | 1 | S17、欄位 |
| R5 | `work-record/session-parts.ts` | 8 | 8 | 0 | 0 | 0 | 欄位 |
| R6 | `app/void-impact.ts` | 6 | 5 | 0 | 0 | 1 | S20、欄位 |
| R7 | `follow-up/attention-items.ts` | 6 | 6 | 0 | 0 | 0 | 欄位 |
| R8 | `insight/file-history-service.ts` | 6 | 4 | 2 | 0 | 0 | 欄位 |
| R9 | `knowledge/knowledge-page-service.ts` | 6 | 4 | 2 | 0 | 0 | 欄位 |
| R10 | `follow-up/agent-verdicts.ts` | 5 | 5 | 0 | 0 | 0 | 欄位 |
| R11 | `insight/graph-path-search.ts` | 5 | 5 | 0 | 0 | 0 | 欄位 |
| R12 | `reporting/report-lists.ts` | 5 | 2 | 2 | 0 | 1 | S19、欄位 |
| R13 | `reporting/report-source-evidence.ts` | 5 | 5 | 0 | 0 | 0 | 欄位 |
| R14 | `work-record/queries/session-paths.ts` | 5 | 0 | 0 | 1 | 4 | S8、S11、S9、S14、欄位 |
| R15 | `follow-up/attention-streams.ts` | 4 | 3 | 0 | 0 | 1 | S18、欄位 |
| R16 | `insight/graph-builder.ts` | 4 | 4 | 0 | 0 | 0 | 欄位 |
| R17 | `knowledge/knowledge-candidates.ts` | 4 | 4 | 0 | 0 | 0 | 欄位 |
| R18 | `knowledge/queries/knowledge-page-export.ts` | 4 | 2 | 2 | 0 | 0 | 欄位 |
| R19 | `reporting/report-synthesis-service.ts` | 4 | 3 | 1 | 0 | 0 | 欄位 |
| R20 | `reporting/report-works-repository.ts` | 4 | 4 | 0 | 0 | 0 | 欄位 |
| R21 | `work-record/session-decision-service.ts` | 4 | 0 | 2 | 0 | 2 | S2、S7 |
| R22 | `follow-up/related-pending.ts` | 3 | 2 | 1 | 0 | 0 | 欄位 |
| R23 | `knowledge/knowledge-breadth.ts` | 3 | 1 | 1 | 0 | 1 | S17、欄位 |
| R24 | `knowledge/knowledge-candidate-backlog.ts` | 3 | 3 | 0 | 0 | 0 | 欄位 |
| R25 | `knowledge/knowledge-service.ts` | 3 | 1 | 0 | 0 | 2 | S6、S1、欄位 |
| R26 | `platform/stored-time-hashes.ts` | 3 | 0 | 0 | 0 | 3 | S3、S4 |
| R27 | `work-record/session-record-service.ts` | 3 | 0 | 0 | 0 | 3 | S15、S9、S13 |
| R28 | `app/context-recall-service.ts` | 2 | 0 | 0 | 0 | 2 | S5、S17 |
| R29 | `follow-up/outstanding-item-service.ts` | 2 | 1 | 1 | 0 | 0 | 欄位 |
| R30 | `follow-up/queries/pending-decisions.ts` | 2 | 0 | 2 | 0 | 0 | 無 |
| R31 | `insight/graph-files.ts` | 2 | 1 | 1 | 0 | 0 | 欄位 |
| R32 | `insight/queries/hotspot-repository.ts` | 2 | 1 | 1 | 0 | 0 | 欄位 |
| R33 | `insight/timeline-repository.ts` | 2 | 0 | 2 | 0 | 0 | 無 |
| R34 | `knowledge/commands/knowledge-page-import.ts` | 2 | 2 | 0 | 0 | 0 | 欄位 |
| R35 | `knowledge/commands/knowledge-page-progress.ts` | 2 | 2 | 0 | 0 | 0 | 欄位 |
| R36 | `knowledge/commands/knowledge-page-state.ts` | 2 | 1 | 1 | 0 | 0 | 欄位 |
| R37 | `knowledge/queries/knowledge-doubt.ts` | 2 | 1 | 1 | 0 | 0 | 欄位 |
| R38 | `knowledge/queries/knowledge-page-reminders.ts` | 2 | 2 | 0 | 0 | 0 | 欄位 |
| R39 | `work-record/finalize-first-write.ts` | 2 | 0 | 0 | 0 | 2 | S13、S5 |
| R40 | `work-record/queries/session-record-codecs.ts` | 2 | 0 | 0 | 0 | 2 | S9、S2 |
| R41 | `app/inferred-task-paths.ts` | 1 | 0 | 0 | 0 | 1 | S17 |
| R42 | `base/query/single-candidate.ts` | 1 | 0 | 1 | 0 | 0 | 無 |
| R43 | `follow-up/agent-reviewed-knowledge-pages.ts` | 1 | 0 | 1 | 0 | 0 | 無 |
| R44 | `follow-up/commands/outstanding-item-membership.ts` | 1 | 0 | 0 | 1 | 0 | 欄位 |
| R45 | `knowledge/commands/knowledge-feedback.ts` | 1 | 0 | 1 | 0 | 0 | 無 |
| R46 | `knowledge/knowledge-candidate-pages.ts` | 1 | 0 | 1 | 0 | 0 | 無 |
| R47 | `knowledge/knowledge-history-pages.ts` | 1 | 0 | 1 | 0 | 0 | 無 |
| R48 | `knowledge/knowledge-page-source-review.ts` | 1 | 0 | 1 | 0 | 0 | 無 |
| R49 | `knowledge/knowledge-review-hint.ts` | 1 | 0 | 0 | 0 | 1 | S17 |
| R50 | `knowledge/knowledge-search-service.ts` | 1 | 0 | 0 | 0 | 1 | S17 |
| R51 | `knowledge/queries/knowledge-own-session.ts` | 1 | 0 | 1 | 0 | 0 | 無 |
| R52 | `knowledge/queries/knowledge-staleness.ts` | 1 | 0 | 1 | 0 | 0 | 無 |
| R53 | `platform/database-initialization.ts` | 1 | 0 | 0 | 0 | 1 | S13 |
| R54 | `platform/project-data-decision-sets.ts` | 1 | 0 | 0 | 0 | 1 | S19 |
| R55 | `platform/project-data-transfer.ts` | 1 | 0 | 0 | 0 | 1 | S13 |
| R56 | `work-record/queries/readable-sessions.ts` | 1 | 0 | 0 | 0 | 1 | S10 |
| R57 | `work-record/queries/session-content.ts` | 1 | 0 | 0 | 0 | 1 | S2 |
| R58 | `work-record/session-key.ts` | 1 | 0 | 0 | 0 | 1 | S16 |
| R59 | `work-record/thread-reads.ts` | 1 | 1 | 0 | 0 | 0 | 欄位 |

- **只動欄位的純機械卡：** 13 張。
- **要先設計的卡：** R14。5 個往上的接點寫在 `sessionPathsProjection()` 的定義裡，而該檔的路徑常數被 13 個檔匯入。可能的方向是把投影定義移到 `platform/projector`，讀取身分留在原處；這個做法我沒有試做。

## 3. 先拆掉會排隊的檔

最近 300 個 storage 提交裡，各檔一起被改的次數：CHANGELOG 80、`store.ts` 63、`project-data-transfer` 54、core `index.ts` 50、REST 文件 41、架構文件 37、`knowledge-service` 32、`agent-review-service` 31、`measured.json` 18、storage `index.ts` 12。

| 檔 | 做法 | 證據 |
|---|---|---|
| `store.ts`（4,205 行） | 整個檔由**一條**負責，讀取卡都不碰它。只拆 `finalizeSession`（629 行）與交接匯入（79＋50＋47 行） | 233 個方法中 178 個在 8 行以內，只是轉呼叫；超過 30 行的 14 個共 1,498 行 |
| storage `index.ts` | 不拆 | 51 條匯出敘述，300 次提交只碰 12 次；讀取卡不碰它 |
| core `index.ts` | 腳本一次拆成 7 個 `contracts/*`，`index.ts` 剩約 40 行轉出口 | 778 個宣告、無循環引用；試拆後型別檢查 2.4 秒通過、匯出差異 0 |
| 允許清單 | **整個拿掉** | 見下 |
| `measured.json` | 修鍵的算法，公布欄位時鍵不變 | 示範卡原本會改 6 個鍵，修後 0 |
| CHANGELOG 與文件 | 行為不變的卡不碰 | 上述次數 |

core 拆後各檔的宣告數：shared 161、work-record 172、reporting 94、knowledge 165、platform 51、follow-up 112、insight 26（合計 781，比 778 多的 3 個我沒有逐一核對）。拆檔時發現 `MAX_PROJECT_DATA_VALUE_LENGTH` 有兩份定義（值同為 2,000,000），留 `project-data-limits.ts` 那份即可。

**允許清單能不能一個領域一檔？** 每個讀取檔一份清單可以避免衝突，但沒有必要：

- 清單是可以重算的值。改成同一支掃描器同時量工作樹與指定提交，規則是「現在的集合 ⊆ 那個提交的集合」，就沒有檔案要合併。
- 單一清單檔在 1,770 對讀取卡中有 68 對會文字衝突；`merge=union` 則會讓已刪的行復活。
- 限制：資料表結構取自目前的建置；有人繞過檢查直接推送時擋不住；檔案改名或拆檔會被當成新增。所以要**先清空一個檔的筆數再拆它**，或在同一張卡做完。

## 4. 搬檔：一次做完

| 項目 | 結果 |
|---|---|
| 套用 | 295 檔，改寫 735 檔、3,967 處，37.5 秒 |
| 核對 | 15,224 個引用，13.9 秒，1 個誤報（測試說明文字裡的檔名） |
| diff | 835 檔，+4,308 −3,968 |
| build | 0 紅 |
| typecheck／lint／未用匯出／格式 | 0 紅（119.8／80.1／3.8／86.2 秒） |

| 測試 | 結果 |
|---|---|
| storage（693 檔、10,988 項） | 35 紅＝基準原有 18＋**搬移造成 17（12 檔）** |
| mcp | 全過 |
| server | 1 紅：`projection-open-while-locked` 等了 11 秒；單跑未重現，基準與搬後都 2/2 通過，原因沒有查 |
| core | 400/400 |
| scripts（最後的樹） | 476/478，2 紅是基準原有（`interface-language`、`secret-fixture-guard`） |

搬移造成的 17 個紅全都是測試或量測工具寫死位置：

| 原因 | 測試 |
|---|---|
| 組出來的 dist 路徑 | backup-identity 4、backup-identity-histories 1、equivalence-endpoint 2 |
| 檔名、鍵或順序 | page-anchors、write-callers、row-versions、deletion-record、finalize-drawings 各 1 |
| 只認平面檔名 | project-data-fields 1 |
| 只列一層目錄 | result-reason-text 2 |
| 工具改到測試樣本字串 | search-columns 1 |
| 文件表格路徑 | window-registry 1 |

修正量：

| 提交內容 | 檔數 | 行數 |
|---|---:|---|
| 量測工具改用檔名找檔 | 16 | +71 −67 |
| 載入宣告 | 1 | +3 −8 |
| 測試與文件（第一批） | 5 | +30 −30 |
| 測試（第二批） | 6 | +34 −33 |

修後重跑那 19 個檔，剩下的正好是基準原有的 18 紅，413 項通過。完整的 storage 套件在修正後**沒有**再整套重跑。

**為什麼不分批：** 每批都會讓其他分支再撞一次，一次搬只有一個衝突窗口。

**別的分支怎麼接**（試過，忙碌的機器上共 89 秒；直接 `git merge` 會在 `store.ts` 衝突，新檔也會留在舊位置）：

```
git merge <搬移提交>^
node scripts/move-modules.mjs apply --table <搬移表>   # 分支新增的檔先在表裡補一列
git add -A
pnpm exec prettier --write <有改到的檔>
git commit -m "apply the move"
git merge -s ours <搬移提交>
git diff <搬移提交> HEAD                               # 只能剩這條分支自己的修改
```

試驗結果：最後的 diff 正好是該分支自己的 3 檔 9 行。

## 5. 平行驗證

| 檢查 | 實測 | 什麼時候跑 |
|---|---:|---|
| 逆推：把欄位函式代回後，語法樹與舊檔相同 | 0.4 秒 | 每張卡 |
| 邊界檢查 `--against` | 8 秒 | 每張卡 |
| SQL 呼叫點的鍵不變 | 沒單獨計時 | 每張卡 |
| storage 型別＋邊界＋改到的檔 lint | 14 秒 | 每張卡 |
| 測試的型別 | 26 秒 | 每張卡 |
| 受影響測試 | 190–250 秒 | 每張卡 |
| 匯出介面比對 | storage 3.4、core 2.3 秒 | 每波 |
| 未用匯出 | 3.8 秒 | 每波 |
| 等價檢查 W 級 | 25–28 秒（含建基準） | 每波 |
| 全套 typecheck、lint、格式同時跑 | 226 秒（忙碌的機器） | 每波 |
| 執行期 SQL 原文集合 | 沒單獨計時，雜訊大 | 每波，基準至少跑 2 次 |
| 全套 storage | 約 53 分（4 個工作行程，累計 12,155 秒） | 最後 |
| mcp／server／scripts／core | 18／16／1／0.1 分 | 最後 |
| Windows、macOS、S／M 級、效能量測 | 沒跑 | 最後 |

- **等價檢查不能看結束碼：** 基準本身就有 25 處不符。要比兩邊的輸出；最後的樹與基準逐行相同（只差安裝與建置的訊息行）。
- **未用匯出不能每張卡看：** 公布介面的卡單獨看必紅（示範時 7 個），讀取卡進來才會消失。
- **每張卡一定要跑測試的型別檢查：** 示範卡 C 漏了一個匯入該常數的測試，就是這樣紅的。
- 把全套 storage 分到 16 個工作行程，推算約 13 分（12,155÷16）；下限是最慢的檔 `report-works-random` 339 秒。

### 示範結果

| 卡 | 筆數變化 |
|---|---|
| 介面卡 | 346 → 340 |
| 卡 A（R11） | 340 → 333 |
| 卡 B（R13） | 340 → 335 |
| A、B 合併，無衝突 | 328 |
| 卡 C（`CHANGED_FILES_NORMAL` 移到 base） | 328 → 323 |

A＋B 的受影響測試 9 檔 239 項，改前改後都過。加上 C 後 18 檔 479 項有 1 紅（就是上面漏掉的那個測試），修後通過。

## 6. 範圍：可以不做的

| 不做 | 理由 |
|---|---|
| 拆 `store.ts` 的 178 個轉呼叫 | 它們就是對外介面，拆了只多一層 |
| 拆 storage `index.ts` | 4% 的提交會碰到，不造成排隊 |
| 允許清單檔與它的重生指令 | 值可以重算 |
| 另加 ESLint 規則 | 邊界檢查已經在做 |
| 把 17 筆 wiring 清空 | 組裝層本來就負責接線 |
| platform 24 與 base 12 筆動態表名 | 匯出、備份、投影本來就要走遍所有表 |
| `sessions.title`、`knowledge.title` 的 31 筆改寫 | 直接列為公開欄位即可 |

後三項等於改「空清單」的定義，要由派工方裁定。我建議採用。另外，用欄位函式公布是讓依賴有名字、可檢查，並沒有重新設計介面。

## 7. 排程表

以下是機器與 Agent 的時間，不含人審。

| 波 | 卡 | 條數 | 每條估計 | 由哪個量測推出 |
|---|---|---:|---|---|
| 0a | 工具、量測用檔名找檔 | 1 | 套用現成 diff 幾分鐘；審查時間不知道 | 本報告附的 diff |
| 0b | 搬移提交＋測試修正 | 1 | 約 6 分＋全套一次 | 套用 38 秒、核對 14 秒、靜態檢查同時跑約 4 分 |
| 旁線 | core `index.ts` 拆檔 | 1，隨時 | 檢查約 20 秒；審查不知道 | 型別 2.4、介面 2.3、core 測試 16 秒 |
| 1 | 20 張提供者卡＋4 個欄位檔 | 最多 24 | 簡單的約 5 分；S5、S12、S13 不知道 | 卡 C：改 1 分＋檢查 14 秒＋測試約 3 分 |
| 2 | 13 張純欄位卡 | 13 | 每張約 5–6 分 | A＋B 共 13 筆改 2.5 分＋檢查 33 秒＋測試約 4 分 |
| 2 | 其餘 45 張（R14 除外） | 併上列共 6 條就夠 | 欄位與匯入部分同上；`.*` 部分不知道 | `.*` 沒有示範過 |
| 2 | R14 `session-paths` | 1 | 不知道 | 要先設計 |
| 3 | 移除轉出口 | 1 | 約 5 分 | 性質同卡 C |
| store 線 | `finalizeSession`，再來交接匯入 | 1，依序 | 不知道 | 沒有試拆 |
| 每波末 | 每波檢查 | 1 | 約 5 分 | 第 5 題 |
| 最後 | 全套 | 4 台可同時 | 約 53 分，由 storage 決定 | 第 5 題 |

上次「每關一天」的假設可以換成：每波關卡約 5 分，全套只在搬移後與最後各跑一次。總天數仍寫不知道，因為 R14、`.*` 與 `store.ts` 三項沒有量測。

## 工具修正 diff 全文

1. 前一份報告 `report-p5-ready.md` 的兩份工具 diff（第 64 行與第 97 行起）在新基準**原樣可套**，這裡不重貼。
2. 以下四份依序接在搬移之後，都用 `git apply --unidiff-zero`。
3. 另外刪除 `scripts/storage-boundaries/ledger.txt` 與 `ratchet.mjs`。

### (a) 量測工具用檔名找檔

這份含一處產品 SQL：`missing-parents.ts` 的逗號連接改成 `JOIN`，語意相同，因為掃描器不收逗號連接。整份可以改成搬移前先進，但上半部的舊行要換回平面路徑。

```diff
--- a/packages/storage/bench/equivalence/child.mjs
+++ b/packages/storage/bench/equivalence/child.mjs
@@ -6 +5,0 @@ import { readFileSync, writeFileSync } from "node:fs";
-import { join } from "node:path";
@@ -8 +6,0 @@ import process from "node:process";
-import { pathToFileURL } from "node:url";
@@ -14,0 +13 @@ import { ftsSegments, pinClock, seedRandomUuids } from "../lib/work-baseline.mjs
+import { importBuiltStorage } from "../lib/built-storage.mjs";
@@ -272,9 +270,0 @@ function timeFinalize(store, db) {
-/**
- * The loaded build's module `name` under `root`, by its path in dist.
- * @param {string} root
- * @param {string} name
- */
-async function buildModule(root, name) {
-  return import(pathToFileURL(join(root, "packages", "storage", "dist", name)).href);
-}
-
@@ -303 +293 @@ async function openStore({ behind = false } = {}) {
-  const { WorkIntelligenceStore } = await buildModule(buildRoot, "index.js");
+  const { WorkIntelligenceStore } = await importBuiltStorage(buildRoot, "index.js");
@@ -320,2 +310,2 @@ async function endpointMeasure() {
-  const { setAppliesToBudgetProbe } = await buildModule(buildRoot, "base/applies-to-match.js");
-  const { withProcessReadProbe } = await buildModule(repositoryRoot, join("query", "read-probe.js"));
+  const { setAppliesToBudgetProbe } = await importBuiltStorage(buildRoot, "applies-to-match.js");
+  const { withProcessReadProbe } = await importBuiltStorage(repositoryRoot, "read-probe.js");
@@ -513 +503 @@ async function endpointUpgrade() {
-  const { WorkIntelligenceStore } = await buildModule(buildRoot, "index.js");
+  const { WorkIntelligenceStore } = await importBuiltStorage(buildRoot, "index.js");
diff --git a/packages/storage/bench/lib/built-storage.mjs b/packages/storage/bench/lib/built-storage.mjs
new file mode 100644
--- /dev/null
+++ b/packages/storage/bench/lib/built-storage.mjs
@@ -0,0 +1,20 @@
+import { readdirSync } from "node:fs";
+import { basename, join } from "node:path";
+import { pathToFileURL } from "node:url";
+
+/**
+ * A module of a storage build by its file name, whichever folder that build keeps it in: a measurement compares this
+ * checkout with an older one. A name that is not there exactly once is an error.
+ * @param {string} dist
+ * @param {string} name
+ */
+export function builtFile(dist, name) {
+  const found = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter((path) => basename(path) === name);
+  if (found.length !== 1) throw new Error(`${name} occurs ${found.length} times in ${dist}`);
+  return join(dist, found[0]);
+}
+
+/** @param {string} buildRoot @param {string} name */
+export function importBuiltStorage(buildRoot, name) {
+  return import(pathToFileURL(builtFile(join(buildRoot, "packages", "storage", "dist"), name)).href);
+}
--- a/packages/storage/bench/lib/call-sites.mjs
+++ b/packages/storage/bench/lib/call-sites.mjs
@@ -4 +4 @@ import { existsSync, readdirSync, statSync } from "node:fs";
-import { join, relative } from "node:path";
+import { join, relative, sep } from "node:path";
@@ -36 +36 @@ function sourcesUnder(directory) {
-const PROBE = join("query", "read-probe.ts");
+const PROBE = `${sep}read-probe.ts`;
--- a/packages/storage/bench/lib/settle-projections.mjs
+++ b/packages/storage/bench/lib/settle-projections.mjs
@@ -1,2 +1 @@
-import { join } from "node:path";
-import { pathToFileURL } from "node:url";
+import { importBuiltStorage } from "./built-storage.mjs";
@@ -11,2 +10 @@ export async function projectionSettler(buildRoot) {
-  const dist = join(buildRoot, "packages", "storage", "dist");
-  const { PROJECTIONS } = await import(pathToFileURL(join(dist, "index.js")).href);
+  const { PROJECTIONS } = await importBuiltStorage(buildRoot, "index.js");
@@ -14,3 +12 @@ export async function projectionSettler(buildRoot) {
-  const { isProjectionCurrent, runProjectionSlice } = await import(
-    pathToFileURL(join(dist, "projector", "projector.js")).href
-  );
+  const { isProjectionCurrent, runProjectionSlice } = await importBuiltStorage(buildRoot, "projector.js");
--- a/packages/storage/bench/read-paths.bench.mjs
+++ b/packages/storage/bench/read-paths.bench.mjs
@@ -17,0 +18 @@ import { observationProblems, readCallSiteLists } from "./lib/call-site-lists.mj
+import { importBuiltStorage } from "./lib/built-storage.mjs";
@@ -113 +114 @@ const [
-  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href),
+  importBuiltStorage(repositoryRoot, "index.js"),
@@ -116,9 +117,5 @@ const [
-  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "base/applies-to-match.js")).href),
-  import(
-    pathToFileURL(
-      join(repositoryRoot, "packages", "storage", "dist", "knowledge/queries/knowledge-candidate-overlap.js"),
-    ).href
-  ),
-  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "knowledge/knowledge-review-hint.js")).href),
-  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "knowledge/knowledge-breadth.js")).href),
-  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "knowledge/unreported-knowledge.js")).href),
+  importBuiltStorage(repositoryRoot, "applies-to-match.js"),
+  importBuiltStorage(repositoryRoot, "knowledge-candidate-overlap.js"),
+  importBuiltStorage(repositoryRoot, "knowledge-review-hint.js"),
+  importBuiltStorage(repositoryRoot, "knowledge-breadth.js"),
+  importBuiltStorage(repositoryRoot, "unreported-knowledge.js"),
@@ -129,3 +126 @@ const [
-const { withProcessReadProbe, trackConnections, connectionMark } = await import(
-  pathToFileURL(join(benchRoot, "packages", "storage", "dist", "query", "read-probe.js")).href
-);
+const { withProcessReadProbe, trackConnections, connectionMark } = await importBuiltStorage(benchRoot, "read-probe.js");
@@ -2682,6 +2677,2 @@ try {
-    const { CONNECTION_IDENTITY_SQL } = await import(
-      pathToFileURL(join(benchRoot, "packages", "storage", "dist", "base/data-revision-cache.js")).href
-    );
-    const { contextHash } = await import(
-      pathToFileURL(join(benchRoot, "packages", "storage", "dist", "projector", "knowledge-waiting.js")).href
-    );
+    const { CONNECTION_IDENTITY_SQL } = await importBuiltStorage(benchRoot, "data-revision-cache.js");
+    const { contextHash } = await importBuiltStorage(benchRoot, "knowledge-waiting.js");
--- a/packages/storage/bench/scale.bench.mjs
+++ b/packages/storage/bench/scale.bench.mjs
@@ -35,0 +36 @@ import { SCALE_SEED, generateScaleDatabase } from "./lib/synthetic-scale.mjs";
+import { importBuiltStorage } from "./lib/built-storage.mjs";
@@ -74,3 +75 @@ const { budgetRows, budgetViolation, vmStepsAvailable, withReadProbe, WorkIntell
-const { DERIVED_TABLES } = await import(
-  pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "projector", "derived-tables.js")).href
-);
+const { DERIVED_TABLES } = await importBuiltStorage(repositoryRoot, "derived-tables.js");
--- a/packages/storage/bench/upgrade-scale.bench.mjs
+++ b/packages/storage/bench/upgrade-scale.bench.mjs
@@ -21,0 +22 @@ import { fileURLToPath, pathToFileURL, URL } from "node:url";
+import { importBuiltStorage } from "./lib/built-storage.mjs";
@@ -63 +64 @@ function storageModule(file = "index.js") {
-  return import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", file)).href);
+  return importBuiltStorage(repositoryRoot, file);
@@ -355,2 +356,2 @@ async function runChild() {
-  const { isProjectionCurrent } = await storageModule(join("projector", "projector.js"));
-  const { SEARCH: searchProjection } = await storageModule(join("projector", "search.js"));
+  const { isProjectionCurrent } = await storageModule("projector.js");
+  const { SEARCH: searchProjection } = await storageModule("search.js");
@@ -363,2 +364,2 @@ async function runChild() {
-    const { rebuildProjectionOn } = await storageModule(join("projector", "maintenance.js"));
-    const { SEARCH } = await storageModule(join("projector", "search.js"));
+    const { rebuildProjectionOn } = await storageModule("maintenance.js");
+    const { SEARCH } = await storageModule("search.js");
@@ -386 +387 @@ async function runChild() {
-    const { STORED_TIME_HASHES } = await storageModule("platform/stored-time-hashes.js");
+    const { STORED_TIME_HASHES } = await storageModule("stored-time-hashes.js");
@@ -743,2 +744,2 @@ async function runDesktop(source, workspace, term) {
-      ...(await storageModule(join("projector", "projector.js"))),
-      ...(await storageModule(join("projector", "search.js"))),
+      ...(await storageModule("projector.js")),
+      ...(await storageModule("search.js")),
@@ -768,2 +769,2 @@ async function runDesktop(source, workspace, term) {
-    const { rebuildProjectionOn } = await storageModule(join("projector", "maintenance.js"));
-    const { SEARCH } = await storageModule(join("projector", "search.js"));
+    const { rebuildProjectionOn } = await storageModule("maintenance.js");
+    const { SEARCH } = await storageModule("search.js");
--- a/packages/storage/bench/vmsteps/timeline-links.mjs
+++ b/packages/storage/bench/vmsteps/timeline-links.mjs
@@ -18,0 +19 @@ import { fileURLToPath, pathToFileURL } from "node:url";
+import { builtFile } from "../lib/built-storage.mjs";
@@ -24 +25 @@ const { WorkIntelligenceStore } = await import(pathToFileURL(join(dist, "index.j
-const { withReadProbe } = await import(pathToFileURL(join(dist, "query", "read-probe.js")).href);
+const { withReadProbe } = await import(pathToFileURL(builtFile(dist, "read-probe.js")).href);
--- a/packages/storage/src/platform/missing-parents.ts
+++ b/packages/storage/src/platform/missing-parents.ts
@@ -33 +33 @@ function projectReferences(db: DatabaseSync): ProjectReference[] {
-      `SELECT m.name AS "table", f."from" AS "column" FROM sqlite_schema m, pragma_foreign_key_list(m.name) f
+      `SELECT m.name AS "table", f."from" AS "column" FROM sqlite_schema m JOIN pragma_foreign_key_list(m.name) f
--- a/scripts/path-search-mutants.mjs
+++ b/scripts/path-search-mutants.mjs
@@ -24,3 +24,3 @@ const SEARCH = "insight/graph-path-search.ts";
-const WEIGHT = join("query", "end-weight.ts");
-const COUNTS = join("projector", "graph-file-counts.ts");
-const FILES = join("query", "graph-files.ts");
+const WEIGHT = "base/query/end-weight.ts";
+const COUNTS = "insight/graph-file-counts.ts";
+const FILES = "insight/graph-files.ts";
--- a/tests/backup-identity/file-states.mjs
+++ b/tests/backup-identity/file-states.mjs
@@ -29,0 +30 @@ import { arm } from "./faults.mjs";
+import { builtFile } from "../../packages/storage/bench/lib/built-storage.mjs";
@@ -31 +32 @@ const [dist] = process.argv.slice(2);
-const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
+const load = (file) => import(pathToFileURL(builtFile(dist, file)).href);
--- a/tests/backup-identity/histories.mjs
+++ b/tests/backup-identity/histories.mjs
@@ -29,0 +30 @@ import { arm, ERRORS, fault } from "./faults.mjs";
+import { builtFile } from "../../packages/storage/bench/lib/built-storage.mjs";
@@ -32 +33 @@ const [dist, firstSeed, histories, mode] = process.argv.slice(2);
-const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
+const load = (file) => import(pathToFileURL(builtFile(dist, file)).href);
--- a/tests/backup-identity/large-file.mjs
+++ b/tests/backup-identity/large-file.mjs
@@ -14,0 +15 @@ import { arm } from "./faults.mjs";
+import { builtFile } from "../../packages/storage/bench/lib/built-storage.mjs";
@@ -16 +17 @@ const [dist, mib, folder = tmpdir()] = process.argv.slice(2);
-const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
+const load = (file) => import(pathToFileURL(builtFile(dist, file)).href);
--- a/tests/backup-identity/mutants.py
+++ b/tests/backup-identity/mutants.py
@@ -2,0 +3 @@ import shutil, sys, os
+from pathlib import Path
@@ -40 +41 @@ for name, edits in M.items():
-        path = os.path.join(target, file); text = open(path).read()
+        path = next(Path(target).rglob(file)); text = open(path).read()
--- a/tests/backup-identity/two-processes.mjs
+++ b/tests/backup-identity/two-processes.mjs
@@ -14,0 +15 @@ import { arm } from "./faults.mjs";
+import { builtFile } from "../../packages/storage/bench/lib/built-storage.mjs";
@@ -16 +17 @@ const [dist, raw] = process.argv.slice(2);
-const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
+const load = (file) => import(pathToFileURL(builtFile(dist, file)).href);
--- a/tests/backup-identity/upgrade-child.mjs
+++ b/tests/backup-identity/upgrade-child.mjs
@@ -5,0 +6 @@ import { arm, fault } from "./faults.mjs";
+import { builtFile } from "../../packages/storage/bench/lib/built-storage.mjs";
@@ -7 +8 @@ const [dist, databasePath, directory, at] = process.argv.slice(2);
-const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
+const load = (file) => import(pathToFileURL(builtFile(dist, file)).href);
```

### (b) 邊界檢查對提交比較，不留清單

```diff
diff --git a/scripts/storage-boundaries/check.mjs b/scripts/storage-boundaries/check.mjs
--- a/scripts/storage-boundaries/check.mjs
+++ b/scripts/storage-boundaries/check.mjs
@@ -2 +2 @@
-// Domain boundaries of packages/storage/src against ledger.txt (not part of CI yet). Needs `pnpm build`: the schema is
+// Domain boundaries of packages/storage/src (not part of CI yet). Needs `pnpm build`: the schema is
@@ -4,4 +4,3 @@
-//   node scripts/storage-boundaries/check.mjs             compare the measurement with the ledger and its history
-//   node scripts/storage-boundaries/check.mjs --write     regenerate the ledger
-//   node scripts/storage-boundaries/check.mjs --report    files and their categories, counts, matrix, cost
-//   --root <dir>   judge that checkout's source and ledger (the schema still comes from this one)
+//   node scripts/storage-boundaries/check.mjs --against <commit>   no entry the commit's own source does not have
+//   node scripts/storage-boundaries/check.mjs --report             the entries, files and their categories, counts, cost
+//   --root <dir>   judge that checkout's source (the schema still comes from this one)
@@ -9,2 +8 @@ import console from "node:console";
-import { writeFileSync } from "node:fs";
-import { join, posix, resolve } from "node:path";
+import { posix, resolve } from "node:path";
@@ -13 +11 @@ import { parseArgs } from "node:util";
-import { ledgerProblems } from "./ratchet.mjs";
+import { sourceAt } from "./source-at.mjs";
@@ -16 +14 @@ import { openSchema, scan } from "./scan.mjs";
-const LEDGER = "scripts/storage-boundaries/ledger.txt";
+const SOURCE = "packages/storage/src";
@@ -19 +17 @@ const { values } = parseArgs({
-  options: { root: { type: "string" }, write: { type: "boolean" }, report: { type: "boolean" } },
+  options: { root: { type: "string" }, against: { type: "string" }, report: { type: "boolean" } },
@@ -24 +22,2 @@ const schema = await openSchema();
-const result = scan(join(root, "packages/storage/src"), schema);
+const result = scan(resolve(root, SOURCE), schema);
+const before = values.against && sourceAt(root, values.against, SOURCE, (directory) => scan(directory, schema).keys);
@@ -33,0 +33,2 @@ const report = () => {
+  console.log("## entries");
+  for (const key of [...result.keys].sort()) console.log(key);
@@ -42 +43 @@ const report = () => {
-  console.log("## ledger entries by kind");
+  console.log("## entries by kind");
@@ -74,6 +75,3 @@ if (values.report) report();
-if (values.write) {
-  const header =
-    "# Generated: node scripts/storage-boundaries/check.mjs --write. It only shrinks; do not edit by hand.";
-  writeFileSync(join(root, LEDGER), `${[header, ...[...result.keys].sort()].join("\n")}\n`);
-  console.log(`${result.keys.size} entries written to ${LEDGER}.`);
-}
+// The entries only shrink, V(h) ⊆ V(a): both sides are measured from source by this one scanner, so there is no list to
+// keep, to merge or to regenerate.
+const grown = before ? [...result.keys].filter((key) => !before.has(key)).sort() : [];
@@ -83 +81 @@ const problems = [
-  ...(values.write || values.report ? [] : ledgerProblems(root, LEDGER, result.keys)),
+  ...grown.map((key) => `new ${key}`),
@@ -87 +85,2 @@ if (problems.length > 0) process.exitCode = 1;
-else if (!values.write && !values.report) console.log(`Storage boundaries: ${result.keys.size} entries, none new.`);
+else if (!values.report)
+  console.log(`Storage boundaries: ${result.keys.size} entries${before ? `, ${before.size} before` : ""}.`);
diff --git a/scripts/storage-boundaries/source-at.mjs b/scripts/storage-boundaries/source-at.mjs
new file mode 100644
--- /dev/null
+++ b/scripts/storage-boundaries/source-at.mjs
@@ -0,0 +1,18 @@
+import { execFileSync } from "node:child_process";
+import { mkdtempSync, rmSync } from "node:fs";
+import { tmpdir } from "node:os";
+import { join } from "node:path";
+
+/** `read` of `path` as `commit` holds it, from a directory of its own that is gone afterwards. */
+export function sourceAt(repo, commit, path, read) {
+  const directory = mkdtempSync(join(tmpdir(), "wi-boundaries-"));
+  try {
+    const archive = execFileSync("git", ["-C", repo, "archive", "--format=tar", commit, "--", path], {
+      maxBuffer: 256 * 1024 * 1024,
+    });
+    execFileSync("tar", ["-xf", "-"], { cwd: directory, input: archive });
+    return read(join(directory, path));
+  } finally {
+    rmSync(directory, { recursive: true, force: true });
+  }
+}
diff --git a/tests/scripts/storage-boundaries.test.ts b/tests/scripts/storage-boundaries.test.ts
--- a/tests/scripts/storage-boundaries.test.ts
+++ b/tests/scripts/storage-boundaries.test.ts
@@ -2 +2 @@
-// that no change to the product can turn it red: the ledger is written from the tree, each planted violation turns the
+// that no change to the product can turn it red: the tree's first commit has two entries, each planted violation turns the
@@ -13 +12,0 @@ const script = fileURLToPath(new URL("../../scripts/storage-boundaries/check.mjs
-const LEDGER = "scripts/storage-boundaries/ledger.txt";
@@ -31 +30,2 @@ const git = (...args: string[]) =>
-const check = (...args: string[]) => spawnBounded(process.execPath, [script, "--root", root, ...args]);
+const check = (...args: string[]) =>
+  spawnBounded(process.execPath, [script, "--root", root, "--against", "main", ...args]);
@@ -52,2 +51,0 @@ beforeAll(() => {
-  mkdirSync(dirname(join(root, LEDGER)), { recursive: true });
-  expect(check("--write").status).toBe(0);
@@ -61,2 +59,2 @@ describe("storage boundary check", () => {
-  it("writes a ledger of the violations and passes on it", () => {
-    expect(readFileSync(join(root, LEDGER), "utf8").split("\n").slice(1, -1)).toEqual([
+  it("passes on the violations the commit has", commands(2), () => {
+    expect(check("--report").stdout.split("\n").slice(1, 3)).toEqual([
@@ -79,10 +77,11 @@ describe("storage boundary check", () => {
-  it("is red when the new import is written into the ledger", commands(2), () => {
-    expect(planted({ [FILE]: newImport, [LEDGER]: append(key) })).toEqual([`FAIL grown ${key}`]);
-    expect(check().status).toBe(0);
-  });
-
-  it("is red when a listed import is gone and its entry stays", commands(2), () => {
-    expect(planted({ [FILE]: (text) => text.replace(IMPORTED, "const OWN = '';") })).toEqual([
-      "FAIL stale import knowledge-plant.ts -> session-plant.ts",
-    ]);
-    expect(check().status).toBe(0);
+  it("is red when an import the commit no longer has comes back", commands(4), () => {
+    const without = (text: string) => text.replace(IMPORTED, "const OWN = '';");
+    const text = readFileSync(join(root, FILE), "utf8");
+    writeFileSync(join(root, FILE), without(text));
+    try {
+      git("commit", "-qam", "one less");
+      expect(check().status).toBe(0);
+      expect(planted({ [FILE]: () => text })).toEqual(["FAIL new import knowledge-plant.ts -> session-plant.ts"]);
+    } finally {
+      git("reset", "-q", "--hard", "HEAD~1");
+    }
```

### (c) 公布欄位時，呼叫點的鍵不變

```diff
diff --git a/packages/storage/bench/lib/call-sites.mjs b/packages/storage/bench/lib/call-sites.mjs
--- a/packages/storage/bench/lib/call-sites.mjs
+++ b/packages/storage/bench/lib/call-sites.mjs
@@ -87,0 +88,21 @@ function holeName(/** @type {ts.Expression} */ node) {
+/**
+ * What a hole adds to the text: `${name}`, or the column itself when a function publishes one column of the alias it is
+ * given (`queries/session-columns.ts`), so a statement keeps its key whichever of the two it says.
+ * @param {ts.TypeChecker} checker
+ * @param {ts.Expression} node
+ */
+function holeText(checker, node) {
+  const call = bare(node);
+  const [alias] = ts.isCallExpression(call) ? call.arguments : [];
+  if (ts.isCallExpression(call) && alias && ts.isStringLiteral(alias)) {
+    const value = initializerOf(checker, call.expression);
+    const body = value && ts.isArrowFunction(value) ? value.body : undefined;
+    const column =
+      body && ts.isTemplateExpression(body) && !body.head.text && body.templateSpans.length === 1
+        ? /^\.\w+$/.exec(body.templateSpans[0]?.literal.text ?? "")?.[0]
+        : undefined;
+    if (column) return alias.text + column;
+  }
+  return `\${${holeName(node)}}`;
+}
+
@@ -101 +122 @@ function writtenText(checker, node) {
-      expression.templateSpans.map((span) => `\${${holeName(span.expression)}}${span.literal.text}`).join("")
+      expression.templateSpans.map((span) => holeText(checker, span.expression) + span.literal.text).join("")
diff --git a/tests/storage/call-sites.test.ts b/tests/storage/call-sites.test.ts
--- a/tests/storage/call-sites.test.ts
+++ b/tests/storage/call-sites.test.ts
@@ -134,0 +135,10 @@ describe("the key of a call site", () => {
+  it("stays when a function publishes a column the statement named, and changes with the column", () => {
+    const reads = (column: string) =>
+      keysOf(`import type { DatabaseSync } from "node:sqlite";
+const TITLE = (alias: string) => \`\${alias}.title\`;
+const BODY = (alias: string) => \`\${alias}.body\`;
+export const read = (db: DatabaseSync) => [TITLE, BODY, db.prepare(\`SELECT ${column} FROM notes n\`).get()];`);
+    expect(reads('${TITLE("n")}')).toEqual(reads("n.title"));
+    expect(reads('${BODY("n")}')).not.toEqual(reads("n.title"));
+  });
+
```

### (d) 載入宣告（`tests/helpers/load-declarations.ts`）

刪掉 `settle-projections.mjs` 的兩筆，換成：

```ts
file: "packages/storage/bench/lib/built-storage.mjs",
argument: 'pathToFileURL(builtFile(join(buildRoot, "packages", "storage", "dist"), name)).href',
why: "loads one file of the storage build of the checkout under test, a path given at run time",
```

測試期望值的修正列在「四問」第 4 題。

## 示範卡 diff 全文

### 介面卡（接在上面之後）

```diff
diff --git a/packages/storage/src/base/query/single-candidate.ts b/packages/storage/src/base/query/single-candidate.ts
--- a/packages/storage/src/base/query/single-candidate.ts
+++ b/packages/storage/src/base/query/single-candidate.ts
@@ -58,40 +57,0 @@ export const TRACKED_PROJECT_NUMBER_SQL = `(SELECT given_project.walk_seq FROM $
-/**
- * A column of the row's Session, looked up by its key in a subquery of its own (as `PROJECT_NAME_SQL`). The key is
- * named: `sessions` has two unique indexes led by the id, so the name leaves one.
- */
-export function SESSION_COLUMN_SQL(alias: string, column: string, key = "session_id"): string {
-  return `(SELECT row_session.${column} FROM ${throughIndex("sqlite_autoindex_sessions_1", "row_session")}
-    WHERE row_session.id = ${alias}.${key})`;
-}
-
-/**
- * A Session by its idempotency key (alias `s`), through the key's unique index. Read with its project as well, the
- * planner chose between that index and the project's Session indexes.
- */
-export const SESSION_BY_KEY = throughIndex("sqlite_autoindex_sessions_2", "s");
-
-/** The title of the row's Session, as `SESSION_COLUMN_SQL`. */
-export function SESSION_TITLE_SQL(alias: string): string {
-  return SESSION_COLUMN_SQL(alias, "title");
-}
-
-/**
- * The row's Session is live, checked by its key in a scalar subquery of its own. Joined, or as an `EXISTS` that SQLite
- * turns into a join, the Session is a loop whose place in the statement the planner chooses; as a subquery the
- * statement's loop order stays the one it is written in.
- */
-export function LIVE_SESSION_SQL(alias: string, key = "session_id"): string {
-  return `(SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "row_session")}
-    WHERE row_session.id = ${alias}.${key} AND row_session.voided_at IS NULL) = 1`;
-}
-
-/**
- * The events of an id list of Sessions: each Session by its key (alias `s`), then its events through their Session
- * index (alias `e`), for a read that keeps or checks something of the Session. Bound to `idListJson(sessionIds)`.
- * The event seek's key is the Session's id as an expression (`+s.id`), not the column: two column equalities make
- * SQLite derive `e.session_id = ids.value` as well, and the planner chose which of the two keyed the seek, the other
- * then checked on every event.
- */
-export const SESSION_EVENTS_FROM = `${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
-  CROSS JOIN ${throughIndex("idx_events_session_occurred", "e")} ON e.session_id = +s.id`;
-
diff --git a/packages/storage/src/follow-up/outstanding-item-service.ts b/packages/storage/src/follow-up/outstanding-item-service.ts
--- a/packages/storage/src/follow-up/outstanding-item-service.ts
+++ b/packages/storage/src/follow-up/outstanding-item-service.ts
@@ -64 +63,0 @@ import {
-  SESSION_COLUMN_SQL,
@@ -67,0 +67 @@ import {
+import { SESSION_COLUMN_SQL } from "../work-record/queries/session-columns.js";
diff --git a/packages/storage/src/knowledge/knowledge-candidate-pages.ts b/packages/storage/src/knowledge/knowledge-candidate-pages.ts
--- a/packages/storage/src/knowledge/knowledge-candidate-pages.ts
+++ b/packages/storage/src/knowledge/knowledge-candidate-pages.ts
@@ -11 +11,2 @@ import type { CandidateRow } from "./knowledge-candidates.js";
-import { PROJECT_NAME_SQL, SESSION_TITLE_SQL, TRACKED_PROJECT_IDS_SQL } from "../base/query/single-candidate.js";
+import { PROJECT_NAME_SQL, TRACKED_PROJECT_IDS_SQL } from "../base/query/single-candidate.js";
+import { SESSION_TITLE_SQL } from "../work-record/queries/session-columns.js";
diff --git a/packages/storage/src/knowledge/knowledge-history-pages.ts b/packages/storage/src/knowledge/knowledge-history-pages.ts
--- a/packages/storage/src/knowledge/knowledge-history-pages.ts
+++ b/packages/storage/src/knowledge/knowledge-history-pages.ts
@@ -19 +19 @@ import { keysetScope, runKeyset, type KeysetScope, type KeysetSpec } from "../ba
-import { SESSION_TITLE_SQL } from "../base/query/single-candidate.js";
+import { SESSION_TITLE_SQL } from "../work-record/queries/session-columns.js";
diff --git a/packages/storage/src/knowledge/knowledge-waiting.ts b/packages/storage/src/knowledge/knowledge-waiting.ts
--- a/packages/storage/src/knowledge/knowledge-waiting.ts
+++ b/packages/storage/src/knowledge/knowledge-waiting.ts
@@ -28 +28,2 @@ import { rebound, type PrepareOnce } from "../base/prepared-statements.js";
-import { idListJson, SESSION_COLUMN_SQL } from "../base/query/single-candidate.js";
+import { idListJson } from "../base/query/single-candidate.js";
+import { SESSION_COLUMN_SQL } from "../work-record/queries/session-columns.js";
diff --git a/packages/storage/src/knowledge/queries/knowledge-columns.ts b/packages/storage/src/knowledge/queries/knowledge-columns.ts
new file mode 100644
--- /dev/null
+++ b/packages/storage/src/knowledge/queries/knowledge-columns.ts
@@ -0,0 +1,3 @@
+/** What another domain may name of Knowledge's content in its own statement, as `session-columns.ts` for a Session. */
+export const KNOWLEDGE_TITLE = (alias: string): string => `${alias}.title`;
+export const KNOWLEDGE_TAGS = (alias: string): string => `${alias}.tags_json`;
diff --git a/packages/storage/src/platform/project-data-overwritten.ts b/packages/storage/src/platform/project-data-overwritten.ts
--- a/packages/storage/src/platform/project-data-overwritten.ts
+++ b/packages/storage/src/platform/project-data-overwritten.ts
@@ -5 +5,2 @@ import { sessionNotInProgressSql } from "../base/query/session-index-sql.js";
-import { byIdList, idListJson, SESSION_EVENTS_FROM } from "../base/query/single-candidate.js";
+import { byIdList, idListJson } from "../base/query/single-candidate.js";
+import { SESSION_EVENTS_FROM } from "../work-record/queries/session-columns.js";
diff --git a/packages/storage/src/reporting/report-source-evidence.ts b/packages/storage/src/reporting/report-source-evidence.ts
--- a/packages/storage/src/reporting/report-source-evidence.ts
+++ b/packages/storage/src/reporting/report-source-evidence.ts
@@ -5,8 +5,2 @@ import type { ReportEventRow } from "./report-utils.js";
-import {
-  byIdList,
-  idListJson,
-  PROJECT_NAME_SQL,
-  SESSION_EVENTS_FROM,
-  SESSION_TITLE_SQL,
-  TRACKED_PROJECT_SQL,
-} from "../base/query/single-candidate.js";
+import { byIdList, idListJson, PROJECT_NAME_SQL, TRACKED_PROJECT_SQL } from "../base/query/single-candidate.js";
+import { SESSION_EVENTS_FROM, SESSION_TITLE_SQL } from "../work-record/queries/session-columns.js";
diff --git a/packages/storage/src/reporting/report-synthesis-service.ts b/packages/storage/src/reporting/report-synthesis-service.ts
--- a/packages/storage/src/reporting/report-synthesis-service.ts
+++ b/packages/storage/src/reporting/report-synthesis-service.ts
@@ -87,7 +87,2 @@ import { SESSION_NOT_IN_PROGRESS_SQL, type SessionRepository } from "../work-rec
-import {
-  byIdList,
-  idListJson,
-  PROJECT_NAME_SQL,
-  SESSION_TITLE_SQL,
-  TRACKED_PROJECT_SQL,
-} from "../base/query/single-candidate.js";
+import { byIdList, idListJson, PROJECT_NAME_SQL, TRACKED_PROJECT_SQL } from "../base/query/single-candidate.js";
+import { SESSION_TITLE_SQL } from "../work-record/queries/session-columns.js";
diff --git a/packages/storage/src/work-record/queries/link-candidates.ts b/packages/storage/src/work-record/queries/link-candidates.ts
--- a/packages/storage/src/work-record/queries/link-candidates.ts
+++ b/packages/storage/src/work-record/queries/link-candidates.ts
@@ -8 +8,2 @@ import { LIVE_LINK_SQL, SESSION_VERIFICATION_SQL } from "./validity.js";
-import { byIdList, idListJson, LIVE_SESSION_SQL, TRACKED_PROJECT_SQL } from "../../base/query/single-candidate.js";
+import { byIdList, idListJson, TRACKED_PROJECT_SQL } from "../../base/query/single-candidate.js";
+import { LIVE_SESSION_SQL } from "./session-columns.js";
diff --git a/packages/storage/src/work-record/queries/session-columns.ts b/packages/storage/src/work-record/queries/session-columns.ts
new file mode 100644
--- /dev/null
+++ b/packages/storage/src/work-record/queries/session-columns.ts
@@ -0,0 +1,54 @@
+/**
+ * What another domain may name of a Session's content in its own statement (scripts/storage-boundaries): one function per
+ * column, of the row's alias. A column that is not here is read through a query of this folder.
+ */
+import { throughIndex } from "../../base/database-schema.js";
+import { byIdList } from "../../base/query/single-candidate.js";
+
+export const SESSION_TITLE = (alias: string): string => `${alias}.title`;
+export const SESSION_SUMMARY = (alias: string): string => `${alias}.summary`;
+export const SESSION_CHANGED_FILES = (alias: string): string => `${alias}.changed_files_json`;
+export const EVENT_SUMMARY = (alias: string): string => `${alias}.summary`;
+export const EVIDENCE_REFERENCE = (alias: string): string => `${alias}.reference`;
+export const EVIDENCE_SUMMARY = (alias: string): string => `${alias}.summary`;
+export const SNAPSHOT_SOURCE_PATH = (alias: string): string => `${alias}.source_path`;
+
+/**
+ * A column of the row's Session, looked up by its key in a subquery of its own (as `PROJECT_NAME_SQL`). The key is
+ * named: `sessions` has two unique indexes led by the id, so the name leaves one.
+ */
+export function SESSION_COLUMN_SQL(alias: string, column: string, key = "session_id"): string {
+  return `(SELECT row_session.${column} FROM ${throughIndex("sqlite_autoindex_sessions_1", "row_session")}
+    WHERE row_session.id = ${alias}.${key})`;
+}
+
+/**
+ * A Session by its idempotency key (alias `s`), through the key's unique index. Read with its project as well, the
+ * planner chose between that index and the project's Session indexes.
+ */
+export const SESSION_BY_KEY = throughIndex("sqlite_autoindex_sessions_2", "s");
+
+/** The title of the row's Session, as `SESSION_COLUMN_SQL`. */
+export function SESSION_TITLE_SQL(alias: string): string {
+  return SESSION_COLUMN_SQL(alias, "title");
+}
+
+/**
+ * The row's Session is live, checked by its key in a scalar subquery of its own. Joined, or as an `EXISTS` that SQLite
+ * turns into a join, the Session is a loop whose place in the statement the planner chooses; as a subquery the
+ * statement's loop order stays the one it is written in.
+ */
+export function LIVE_SESSION_SQL(alias: string, key = "session_id"): string {
+  return `(SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "row_session")}
+    WHERE row_session.id = ${alias}.${key} AND row_session.voided_at IS NULL) = 1`;
+}
+
+/**
+ * The events of an id list of Sessions: each Session by its key (alias `s`), then its events through their Session
+ * index (alias `e`), for a read that keeps or checks something of the Session. Bound to `idListJson(sessionIds)`.
+ * The event seek's key is the Session's id as an expression (`+s.id`), not the column: two column equalities make
+ * SQLite derive `e.session_id = ids.value` as well, and the planner chose which of the two keyed the seek, the other
+ * then checked on every event.
+ */
+export const SESSION_EVENTS_FROM = `${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
+  CROSS JOIN ${throughIndex("idx_events_session_occurred", "e")} ON e.session_id = +s.id`;
diff --git a/packages/storage/src/work-record/queries/session-repository.ts b/packages/storage/src/work-record/queries/session-repository.ts
--- a/packages/storage/src/work-record/queries/session-repository.ts
+++ b/packages/storage/src/work-record/queries/session-repository.ts
@@ -59 +58,0 @@ import {
-  SESSION_BY_KEY,
@@ -61,0 +61 @@ import {
+import { SESSION_BY_KEY } from "./session-columns.js";
diff --git a/packages/storage/src/work-record/session-key.ts b/packages/storage/src/work-record/session-key.ts
--- a/packages/storage/src/work-record/session-key.ts
+++ b/packages/storage/src/work-record/session-key.ts
@@ -11 +11 @@ import { prepared } from "../base/prepared-statements.js";
-import { SESSION_BY_KEY } from "../base/query/single-candidate.js";
+import { SESSION_BY_KEY } from "./queries/session-columns.js";
```

`SESSION_SUMMARY` 在示範中沒有人用，正式做時應跟用它的卡一起進。

### 卡 A（R11）

```diff
diff --git a/packages/storage/src/insight/graph-path-search.ts b/packages/storage/src/insight/graph-path-search.ts
--- a/packages/storage/src/insight/graph-path-search.ts
+++ b/packages/storage/src/insight/graph-path-search.ts
@@ -31,6 +31,13 @@ import {
 } from "./graph-files.js";
 import { EndWeight, weighsLess } from "../base/query/end-weight.js";
 import { linkCandidates, readBounded, METER_ONLY, type ReadMeter } from "../work-record/queries/link-candidates.js";
+import { KNOWLEDGE_TAGS, KNOWLEDGE_TITLE } from "../knowledge/queries/knowledge-columns.js";
+import {
+  EVIDENCE_REFERENCE,
+  EVIDENCE_SUMMARY,
+  SESSION_CHANGED_FILES,
+  SESSION_TITLE,
+} from "../work-record/queries/session-columns.js";
 import { throughIndex } from "../base/database-schema.js";
 import { PROJECT_COLUMN_SQL } from "../base/query/single-candidate.js";
 import { refusal } from "../base/policy-helper.js";
@@ -472,7 +479,7 @@ export class GraphPathSearch {
       case "knowledge": {
         const row = this.db
           .prepare(
-            `SELECT k.id, k.project_id, k.session_id, k.kind, k.title, k.status, k.tags_json
+            `SELECT k.id, k.project_id, k.session_id, k.kind, ${KNOWLEDGE_TITLE("k")}, k.status, ${KNOWLEDGE_TAGS("k")}
              FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")} WHERE k.id = ? AND k.status = 'active'`,
           )
           .get(parsed.parts[0]!) as KnowledgeNodeRow | undefined;
@@ -481,7 +488,7 @@ export class GraphPathSearch {
       default: {
         const row = this.db
           .prepare(
-            `SELECT e.id, e.session_id, e.project_id, e.kind, e.reference, e.summary, e.captured_at,
+            `SELECT e.id, e.session_id, e.project_id, e.kind, ${EVIDENCE_REFERENCE("e")}, ${EVIDENCE_SUMMARY("e")}, e.captured_at,
                     s.project_id AS session_project_id
              FROM ${throughIndex("sqlite_autoindex_evidence_1", "e")}
              CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = e.session_id
@@ -535,7 +542,7 @@ export class GraphPathSearch {
   private readSession(id: string): SessionNode | undefined {
     const row = this.db
       .prepare(
-        `SELECT s.id, s.project_id, s.title, s.completed_at, s.changed_files_json,
+        `SELECT s.id, s.project_id, ${SESSION_TITLE("s")}, s.completed_at, ${SESSION_CHANGED_FILES("s")},
            ${SESSION_VERIFICATION_SQL("s")} AS verification
          FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ? AND s.voided_at IS NULL`,
       )
```

### 卡 B（R13）

```diff
diff --git a/packages/storage/src/reporting/report-source-evidence.ts b/packages/storage/src/reporting/report-source-evidence.ts
--- a/packages/storage/src/reporting/report-source-evidence.ts
+++ b/packages/storage/src/reporting/report-source-evidence.ts
@@ -3,7 +3,14 @@ import type { ReportEvidence, ReportEvidenceKind, ReportSource, WorkSessionRecor
 import { REPORT_EVIDENCE_TEXT } from "./report-summary-text.js";
 import type { ReportEventRow } from "./report-utils.js";
 import { byIdList, idListJson, PROJECT_NAME_SQL, TRACKED_PROJECT_SQL } from "../base/query/single-candidate.js";
-import { SESSION_EVENTS_FROM, SESSION_TITLE_SQL } from "../work-record/queries/session-columns.js";
+import {
+  EVENT_SUMMARY,
+  EVIDENCE_REFERENCE,
+  EVIDENCE_SUMMARY,
+  SESSION_EVENTS_FROM,
+  SESSION_TITLE_SQL,
+  SNAPSHOT_SOURCE_PATH,
+} from "../work-record/queries/session-columns.js";
 
 type SnapshotRow = { session_id: string; source_path: string | null };
 type EvidenceRow = {
@@ -32,21 +39,21 @@ export function readEvidenceRows(db: DatabaseSync, sessions: readonly WorkSessio
   const ids = idListJson(sessionIds);
   const snapshots = db
     .prepare(
-      `SELECT rs.session_id, rs.source_path FROM ${byIdList("idx_snapshots_session_captured", "rs")} ON rs.session_id = ids.value
+      `SELECT rs.session_id, ${SNAPSHOT_SOURCE_PATH("rs")} FROM ${byIdList("idx_snapshots_session_captured", "rs")} ON rs.session_id = ids.value
     WHERE ${TRACKED_PROJECT_SQL("rs")}
     ORDER BY rs.captured_at ASC, rs.id ASC`,
     )
     .all(ids) as SnapshotRow[];
   const events = db
     .prepare(
-      `SELECT e.id, e.session_id, e.type, e.summary, e.occurred_at FROM ${SESSION_EVENTS_FROM}
+      `SELECT e.id, e.session_id, e.type, ${EVENT_SUMMARY("e")}, e.occurred_at FROM ${SESSION_EVENTS_FROM}
     WHERE ${TRACKED_PROJECT_SQL("s")} AND e.type IN ('verification', 'note', 'closing')
     ORDER BY e.occurred_at ASC, e.id ASC`,
     )
     .all(ids) as unknown as ReportEventRow[];
   const attached = db
     .prepare(
-      `SELECT e.id, e.session_id, e.kind, e.reference, e.summary, ${SESSION_TITLE_SQL("e")} AS session_title,
+      `SELECT e.id, e.session_id, e.kind, ${EVIDENCE_REFERENCE("e")}, ${EVIDENCE_SUMMARY("e")}, ${SESSION_TITLE_SQL("e")} AS session_title,
       ${PROJECT_NAME_SQL("e")} AS project_name
     FROM ${byIdList("idx_evidence_session_live", "e")} ON e.session_id = ids.value
     WHERE e.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("e")}
```

### 卡 C（`CHANGED_FILES_NORMAL` 移到 base，含測試修正）

```diff
diff --git a/packages/storage/src/app/inferred-task-paths.ts b/packages/storage/src/app/inferred-task-paths.ts
--- a/packages/storage/src/app/inferred-task-paths.ts
+++ b/packages/storage/src/app/inferred-task-paths.ts
@@ -1 +1 @@
-import { CHANGED_FILES_NORMAL } from "../platform/search-repository.js";
+import { CHANGED_FILES_NORMAL } from "../base/changed-files-normal.js";
diff --git a/packages/storage/src/base/changed-files-normal.ts b/packages/storage/src/base/changed-files-normal.ts
new file mode 100644
--- /dev/null
+++ b/packages/storage/src/base/changed-files-normal.ts
@@ -0,0 +1,2 @@
+// Sessions listing more changed files than this are likely polluted by unrelated dirty worktrees.
+export const CHANGED_FILES_NORMAL = 20;
diff --git a/packages/storage/src/knowledge/knowledge-breadth.ts b/packages/storage/src/knowledge/knowledge-breadth.ts
--- a/packages/storage/src/knowledge/knowledge-breadth.ts
+++ b/packages/storage/src/knowledge/knowledge-breadth.ts
@@ -20 +20 @@ import type { ReadScope } from "../base/read-scope.js";
-import { CHANGED_FILES_NORMAL } from "../platform/search-repository.js";
+import { CHANGED_FILES_NORMAL } from "../base/changed-files-normal.js";
diff --git a/packages/storage/src/knowledge/knowledge-review-hint.ts b/packages/storage/src/knowledge/knowledge-review-hint.ts
--- a/packages/storage/src/knowledge/knowledge-review-hint.ts
+++ b/packages/storage/src/knowledge/knowledge-review-hint.ts
@@ -24 +24 @@ import { LIVE_FEEDBACK_SQL } from "../work-record/queries/validity.js";
-import { CHANGED_FILES_NORMAL } from "../platform/search-repository.js";
+import { CHANGED_FILES_NORMAL } from "../base/changed-files-normal.js";
diff --git a/packages/storage/src/platform/search-documents.ts b/packages/storage/src/platform/search-documents.ts
--- a/packages/storage/src/platform/search-documents.ts
+++ b/packages/storage/src/platform/search-documents.ts
@@ -4,0 +5 @@
+import { CHANGED_FILES_NORMAL } from "../base/changed-files-normal.js";
@@ -78,2 +78,0 @@ interface IndexedColumn {
-// Sessions listing more changed files than this are likely polluted by unrelated dirty worktrees.
-export const CHANGED_FILES_NORMAL = 20;
diff --git a/packages/storage/src/platform/search-repository.ts b/packages/storage/src/platform/search-repository.ts
--- a/packages/storage/src/platform/search-repository.ts
+++ b/packages/storage/src/platform/search-repository.ts
@@ -60 +59,0 @@ import {
-export { CHANGED_FILES_NORMAL } from "./search-documents.js";
diff --git a/packages/storage/src/reporting/report-service.ts b/packages/storage/src/reporting/report-service.ts
--- a/packages/storage/src/reporting/report-service.ts
+++ b/packages/storage/src/reporting/report-service.ts
@@ -53 +53 @@ import { REPORT_SUMMARY_TEXT } from "./report-summary-text.js";
-import { CHANGED_FILES_NORMAL } from "../platform/search-repository.js";
+import { CHANGED_FILES_NORMAL } from "../base/changed-files-normal.js";
diff --git a/tests/storage/search-columns.test.ts b/tests/storage/search-columns.test.ts
--- a/tests/storage/search-columns.test.ts
+++ b/tests/storage/search-columns.test.ts
@@ -6 +5,0 @@ import {
-  CHANGED_FILES_NORMAL,
@@ -9,0 +9 @@ import {
+import { CHANGED_FILES_NORMAL } from "../../packages/storage/src/base/changed-files-normal.js";
```

## 盤點指令

寫報告前在基準重跑，10 列全部相符。

```inv
I1	257	git ls-files "packages/storage/src/*.ts" | grep -vc "src/.*/"
I2	43	git ls-files "packages/storage/src/query/*.ts" "packages/storage/src/projector/*.ts" | wc -l
I3	6221	cat packages/core/src/index.ts | wc -l
I4	4205	cat packages/storage/src/store.ts | wc -l
I5	201	cat packages/storage/src/index.ts | wc -l
I6	778	grep -cE "^export (interface|type|const|function) " packages/core/src/index.ts
I7	4	grep -rlE "CHANGED_FILES_NORMAL.*search-repository" packages/storage/src | wc -l
I8	2	grep -rhoE "^export const MAX_PROJECT_DATA_VALUE_LENGTH" packages/core/src | wc -l
I9	0	ls scripts/move-modules.mjs scripts/storage-boundaries 2>/dev/null | wc -l
I10	693	git ls-files "tests/storage/*.test.ts" "tests/redesign/fixed/*.test.ts" | wc -l
```

## 四問

1. **是不是從根因處理？** 是。
   - 排隊的根因是一張卡同時寫提供者與使用者，拆成兩半後同一波不再共用檔案。
   - 清單衝突的根因是把可重算的值存成檔案，所以拿掉檔案。
   - 量測工具的根因是寫死資料夾，所以改用檔名找，且必須剛好一個。
2. **同類有沒有一起找？** 有。
   - `git grep 'packages", "storage", "dist"'` 與 `dist/${file}`：命中 bench 與 backup-identity，全部改用 `builtFile`；`timeline-links.mjs` 直接載入 `index.js` 的那行不受搬移影響，沒有改。
   - `grep CHANGED_FILES_NORMAL.*search-repository`：4 檔全改。這個搜尋漏了直接從 `search-documents` 匯入的測試，靠跑測試才補上。
   - 會改到呼叫點鍵的符號：12 個搬出的符號內含 SQL，共 14 個呼叫點，搬家時鍵裡的檔名會變。這部分還沒處理，由各卡自己更新。
3. **能不能改成公式？** 可以。
   - 清單規則是 V(現在) ⊆ V(比較的提交)。邊界：空集合必過、單筆新增必紅、與自己比必過（340 對 340）；極大時成本是兩次掃描，約 8 秒。
   - 互撞是「寫入集合的交集是否為空」。
4. **有沒有為了過關動測試？** 有改測試，但只改位置、順序與檔名，沒有放寬行為期望：
   - `finalize-drawings` 的鍵補上資料夾；`row-versions` 調整排序；`deletion-record` 與 `backup-identity` 改路徑；`page-anchors`、`write-callers`、`query-contract-inventory`、`search-columns` 改位置。
   - `project-data-fields` 的規則改成也認子資料夾。
   - `result-reason-text` 改成遞迴列檔：不改會靜默地只看到 5 檔。
   - 邊界檢查的測試因清單取消而改寫，仍保留植入違規必紅。

## 規則層級

| 規則 | 層級 | 為什麼不能更高 |
|---|---|---|
| 違規集合只能縮小 V(h)⊆V(a) | 數學式 | — |
| 兩卡可同時做 ⟺ 寫入集合不相交且不等對方 | 數學式 | — |
| 拆半後 2 波 | 數學式（每張卡只寫一個檔，互撞圖沒有邊） | — |
| 層級匯入規則（rank） | 數學式（偏序） | — |
| 不拆半時的波數 | 已知演算法：DSATUR，O(n²)；下界 Δ＝8 證明最佳 | 圖著色沒有一般公式 |
| 分條 | 已知演算法：LPT，O(n log n) | 最小完工時間是 NP 困難；6 條時已等於下界 45 |
| 用檔名找建置檔 | 一般程式碼 | 檔案位置不是資料不變式，只能查；不是剛好一個就報錯 |
| 檔案歸哪個領域 | 一般資料（搬移表） | 領域是人的判斷，無法由程式碼推出 |

## 主張分級

| 級 | 主張 |
|---|---|
| 已證明 | 拆半後同波不撞檔；8 波是不拆半的下界；示範卡 A、B 逆推後語法樹相同 |
| 實測 | 所有筆數、時間、紅測試數；A、B 合併無衝突；接搬移的流程（1 個分支）；core 拆檔的型別與匯出 |
| 推論 | 59 張卡都能同波（只有 A、B 實際並行做過）；16 個工作行程約 13 分；每張純欄位卡 5–6 分 |
| 不知道 | R14、`.*`、`store.ts` 拆分的時間；總天數；人審時間 |

## 反例嘗試

| 嘗試 | 結果 |
|---|---|
| 在讀取卡植入錯欄位 | 逆推檢查變紅，指出第 15 個敘述 |
| 改掉 core 的一個匯出 | 介面比對變紅 |
| 已清掉的匯入再加回來 | 邊界檢查變紅 |
| 欄位函式會不會動到別的檢查 | **成立**：改了 6 個呼叫點鍵，已修並加測試 |
| 介面卡能不能獨自全綠 | **不能**：未用匯出 7 個，改為每波檢查 |
| 執行期 SQL 集合能不能當每卡證明 | **不能**：未改的樹重跑兩次也會出現「多出來」的那條 |
| 直接合併能不能接搬移 | **不能**：衝突，新檔留在舊位置 |
| 搬檔只看靜態檢查夠不夠 | **不夠**：靜態檢查全綠，測試仍多 17 紅 |

## 與前例的差異

- 一般做法是把已知違規存成基準檔，例如 dependency-cruiser 的已知違規 JSON、GitLab 每條規則一檔。這裡改成重算比較的提交，沒有檔案要維護；代價是每次多掃一遍，約 4 秒。
- 全庫重排版的常見接法是在分支重跑工具後再合併，跟這裡相同。這裡多一條核對：最後與搬移提交的差異只能是分支自己的修改。
- 衝突圖著色對等長工作是最佳排程，對不等長則不是。這裡的卡不等長，所以波數之外另算了最長那條的筆數。

## 前例搜尋紀錄

任務說明寫了不做前例研究，以下只為滿足格式做最少的查詢。

- 查詢：dependency-cruiser known violations baseline file merge conflicts ignore-known shrink only ratchet architecture rules｜領域：靜態分析／架構規則
- 查詢：large scale codemod merge open branches after repository-wide reformat or file move, rerun script on branch then merge "ours" strategy｜領域：版本控制／大規模改寫
- 查詢：conflict serializability precedence graph write set disjoint transactions parallel schedule graph coloring job scheduling with conflicts｜領域：資料庫交易排程／圖論

Sources：
- [dependency-cruiser](https://github.com/sverweij/dependency-cruiser)
- [GitLab package boundaries](https://docs.gitlab.com/development/fe_guide/package_boundaries/)
- [godep-cruiser](https://pkg.go.dev/github.com/butaosuinu/godep-cruiser)
- [重排版後接分支的 gist](https://gist.github.com/rcherny/ffc3c08aa50d8d14f071c6919f7077b5)
- [LLVM：clang-format all the things](https://discourse.llvm.org/t/rfc-clang-format-all-the-things/76614?page=3)
- [Blender T60283](https://developer.blender.org/T60283)
- [Precedence graph](https://en.wikipedia.org/wiki/Precedence_graph)
- [衝突圖排程論文](https://www.arxiv.org/pdf/2402.05535)

## 未查

- 修正後的樹沒有再跑一次完整 storage、mcp、server；只重跑了紅的檔、受影響測試、scripts 與等價檢查。
- Windows、macOS、S／M 級等價檢查與效能量測都沒跑。
- `SELECT *` 類讀取、4 筆寫入、R14 與 `store.ts` 拆分都沒有示範卡。
- core 拆檔只驗了 core 自己的型別、lint、匯出與測試，沒有讓 apps 重新建置；當時那次 core 測試沒有看到失敗行，但沒有記下通過數。
- 接搬移的流程只用一個小分支試過。
- 基準原有的紅測試（storage 18、scripts 2）與等價檢查 25 處不符，原因沒有查。
