# 各元件的動作（從原始碼抽出）

基準 `2f5c64f9`，路徑相對於 `apps/web/src/`。由 Vue 模板自動抽出，共 464 處；`ui/` 的基礎元件與 `UiShowcaseView` 不列。文字空白表示標籤由程式決定。

## App

`App.vue`

- 118　UiButton　重試　顯示條件：`errorMessage`

## GraphCanvas

`components/GraphCanvas.vue`

- 271　g　

## ActivityHeatmap

`components/domain/ActivityHeatmap.vue`

- 91　button　　顯示條件：`cell`

## AddProjectDialog

`components/domain/AddProjectDialog.vue`

- 61　UiTextInput　例如：Assistant Console
- 68　UiTextInput　/Users/you/project
- 69　UiButton　選擇資料夾
- 76　UiButton　取消
- 77　UiButton（primary）　加入專案

## AgentDecisionReviewBox

`components/domain/AgentDecisionReviewBox.vue`

- 161　AgentReviewFilter　
- 163　UiSelectionBar　選取清單中全部決策／選取此清單／決策批次操作　顯示條件：`filter === 'pending' && decisionsLoaded && decisions.length > 0`
- 176　UiButton（link）　清除選取　顯示條件：`filter === 'pending' && decisionsLoaded && decisions.length > 0`
- 179　UiButton（primary）　確認所選　顯示條件：`filter === 'pending' && decisionsLoaded && decisions.length > 0`
- 182　UiButton　拒絕所選　顯示條件：`filter === 'pending' && decisionsLoaded && decisions.length > 0`
- 221　UiCheckbox　　顯示條件：`filter === 'pending'`
- 250　UiButton（invisible）　開啟來源 Session
- 260　UiButton（primary）　確認　顯示條件：`filter === 'pending'`
- 269　UiButton　拒絕　顯示條件：`filter === 'pending'`
- 276　UiActionMenu（button）　更多　顯示條件：`filter === 'pending'`

## AgentHandoffNotice

`components/domain/AgentHandoffNotice.vue`

- 33　UiCommandBlock　　顯示條件：`command`
- 37　UiButton（danger）　　顯示條件：`cancelLabel || $slots.actions && cancelLabel`

## AgentKnowledgeReviewBox

`components/domain/AgentKnowledgeReviewBox.vue`

- 50　AgentReviewFilter　全部 Knowledge
- 104　UiButton（invisible）　載入更多 Knowledge　顯示條件：`reviewedKnowledgeLoaded && reviewedKnowledgeHasMore`

## AgentReadsBox

`components/domain/AgentReadsBox.vue`

- 88　ProjectFilterMenu（button）　全部專案／依專案篩選 Agent 讀取
- 95　UiSelect　依 Agent 篩選讀取
- 116　UiButton　重試　顯示條件：`statsError || !statsLoaded || toolStats.length > 0 && statsError`
- 160　UiButton　重試　顯示條件：`error`
- 198　button　開啟 Session {id}　顯示條件：`read.sessionIds.length > 0 || read.knowledgeIds.length > 0`
- 219　UiPagination　每頁 Agent 讀取筆數　顯示條件：`loaded && pageInfo && pageInfo.total > 0`

## AgentReviewFilter

`components/domain/AgentReviewFilter.vue`

- 17　UiSegmentedControl　審查來源

## AgentReviewRequestBox

`components/domain/AgentReviewRequestBox.vue`

- 134　UiButton　重試　顯示條件：`overviewError`
- 139　ProjectFilterMenu　篩選專案
- 143　UiButton（primary）　請 Agent 處理「{project}」（{count} 項）　顯示條件：`selectedProject`
- 160　UiButton（primary）　請 Agent 處理「{project}」（{count} 項）　顯示條件：`onlyProject`
- 184　UiButton（primary）　請 Agent 處理「{project}」／請 Agent 處理　顯示條件：`startableProjects.length > 1`
- 244　UiButton　取消「{project}」的請求／取消請求　顯示條件：`!selectedProject && openRequests.length > 0`
- 274　RouterLink　開啟知識頁 {title}／開啟頁面　顯示條件：`pageRows && page.link`

## AgentReviewVerdict

`components/domain/AgentReviewVerdict.vue`

- 23　UiButton　推翻

## ArchitectureDiagram

`components/domain/ArchitectureDiagram.vue`

- 262　UiButton　展開閱讀　顯示條件：`!interactive`
- 268　UiSelect　群組　顯示條件：`diagram && layout && interactive`
- 275　UiSelect　作者定義路徑　顯示條件：`diagram && layout && interactive && diagram.paths.length`
- 283　UiButton　節點資訊　顯示條件：`diagram && layout && interactive && !inspectorOpen`
- 286　UiButton　模組全貌　顯示條件：`diagram && layout && interactive && focusId`
- 288　UiIconButton　縮小　顯示條件：`diagram && layout && interactive`
- 291　UiIconButton　放大　顯示條件：`diagram && layout && interactive`
- 296　UiButton　原始尺寸　顯示條件：`diagram && layout && interactive`
- 297　UiButton　適合畫面　顯示條件：`diagram && layout && interactive`
- 307　button　模組全貌　顯示條件：`diagram && layout && interactive && diagram.groups.length`
- 310　button　　顯示條件：`diagram && layout && interactive && diagram.groups.length`
- 416　button　　顯示條件：`diagram && layout`
- 453　UiButton（link）　　顯示條件：`diagram && layout && interactive && path`
- 469　UiIconButton　收合節點資訊　顯示條件：`diagram && layout && interactive && inspectorOpen`
- 482　a　　顯示條件：`diagram && layout && interactive && inspectorOpen && selected && selected.source && source`
- 489　UiButton　查看直接關係　顯示條件：`diagram && layout && interactive && inspectorOpen && selected`
- 495　UiButton（link）　　顯示條件：`diagram && layout && interactive && inspectorOpen && selected && neighbors.length`
- 511　summary　檢視原始碼

## AttentionBox

`components/domain/AttentionBox.vue`

- 227　UiActionMenu　提醒顯示
- 235　ProjectFilterMenu　
- 236　UiActionMenu　類型
- 249　UiButton　重新整理　顯示條件：`actionError`
- 265　UiButton　重試　顯示條件：`error`
- 271　UiButton　重試
- 277　UiButton　前往工作知識查看全部／前往查看全部{source}　顯示條件：`partialCoverage && partialCoverage.source`
- 336　UiButton　收合／看前 {count} 筆　顯示條件：`entries.length`
- 347　UiButton　前往處理　顯示條件：`entries.length`
- 380　UiPagination　每頁待處理來源　顯示條件：`loaded && result && result.pageInfo.totalPages > 1`

## AttentionItemRow

`components/domain/AttentionItemRow.vue`

- 81　UiButton　確認　顯示條件：`canReview`
- 89　UiButton　拒絕　顯示條件：`canReview`
- 93　UiButton　恢復提醒　顯示條件：`view === 'suppressed' && item.preference`
- 100　UiActionMenu　提醒設定　顯示條件：`item.preference`
- 108　UiButton　前往處理

## BackupSection

`components/domain/BackupSection.vue`

- 315　UiIconButton　重新整理備份清單
- 322　UiButton　立即備份
- 365　UiIconButton（danger）　刪除備份 {fileName}
- 389　UiSelect　匯出範圍
- 392　UiSelect　匯出專案　顯示條件：`exportScope === 'project'`
- 399　UiButton　匯出 JSON
- 426　input　匯入檔
- 435　UiButton　選擇檔案
- 449　UiSelect　匯入範圍　顯示條件：`importProjects.length > 1`
- 452　UiSelect　合併策略
- 464　UiButton　重新預覽
- 499　UiButton　前往專案清單　顯示條件：`importResult`
- 533　UiButton　選擇 {name} 的新位置　顯示條件：`importPreview && previewSummary && item.folderStatus !== 'found'`
- 581　UiDisclosure　各類型明細　顯示條件：`importPreview && previewSummary && previewSummary.breakdown.length > 0`
- 653　UiButton（primary）　確認並匯入　顯示條件：`importPreview && previewSummary && importPreview.writesData`
- 668　UiButton　改用較新者優先　顯示條件：`importPreview && previewSummary && blockedByConflicts && canUseNewerWins`
- 671　UiButton　放棄這個檔案　顯示條件：`importPreview && previewSummary && blockedByConflicts`
- 681　UiButton　完成　顯示條件：`importPreview && previewSummary`
- 691　UiButton（primary）　匯出
- 700　UiDisclosure　進階：用指令還原／在新電腦安裝 Work Intelligence 並執行／。
- 714　UiCopyButton　複製還原指令／已複製還原指令。

## ChangedFileList

`components/domain/ChangedFileList.vue`

- 65　a　在編輯器開啟：{path}（{value}）／在編輯器開啟　顯示條件：`row.editorUrl`

## CommandPalette

`components/domain/CommandPalette.vue`

- 155　input　搜尋 Session、Knowledge 或頁面…　顯示條件：`open`
- 171　li　　顯示條件：`open`

## DashboardCycle

`components/domain/DashboardCycle.vue`

- 80　UiButton　重試　顯示條件：`knowledgeUnavailable`

## DashboardInsights

`components/domain/DashboardInsights.vue`

- 57　UiButton（invisible）　本週報告
- 68　UiButton　重試　顯示條件：`weekReportFailed`
- 78　UiButton　全部 Sessions　顯示條件：`!insight || insight.sessions === 0`
- 93　UiButton（invisible）　檢視專案報告　顯示條件：`insight.topProject`
- 99　UiButton（invisible）　檢視驗證結果

## DeleteProjectDialog

`components/domain/DeleteProjectDialog.vue`

- 61　UiTextInput　輸入專案名稱以確認　顯示條件：`project`
- 72　UiButton　取消
- 73　UiButton（danger）　永久刪除

## DiagramSource

`components/domain/DiagramSource.vue`

- 39　UiButton　展開閱讀　顯示條件：`!interactive`
- 45　UiButton　複製原始碼
- 46　UiButton　下載原始碼
- 49　summary　檢視原始碼

## FirstRunChecklist

`components/domain/FirstRunChecklist.vue`

- 41　UiButton　加入專案　顯示條件：`!hasProject`
- 51　UiButton　查看專案　顯示條件：`hasProject && !hasTrackedProject`
- 64　UiButton　查看連線狀態　顯示條件：`!agentConnected`
- 65　UiCopyButton　複製安裝命令　顯示條件：`!agentConnected && !desktopManaged`
- 82　UiCommandBlock　請整理這次完成的工作、變更檔案與驗證結果，並保存第一筆工作記錄。／已複製工作記錄指令。　顯示條件：`!hasSession`
- 86　UiButton　查看工作歷程　顯示條件：`!hasSession`

## GraphHotspotsBox

`components/domain/GraphHotspotsBox.vue`

- 77　ProjectFilterMenu（button）　選擇熱點專案範圍
- 85　UiSelect　選擇熱點期間
- 86　UiSegmentedControl　熱點彙總方式

## GraphNodePanel

`components/domain/GraphNodePanel.vue`

- 117　UiButton　查看 Session 詳情　顯示條件：`node && node.sessionId`
- 120　UiButton　維護 Knowledge　顯示條件：`node && node.kind === 'knowledge'`
- 123　UiButton　管理專案　顯示條件：`node && node.kind === 'project'`
- 131　UiSelect　選擇要找出關聯的節點　顯示條件：`node`
- 132　UiButton　找出關聯　顯示條件：`node`
- 165　button　　顯示條件：`node`

## GraphTimelineBox

`components/domain/GraphTimelineBox.vue`

- 488　ProjectFilterMenu（button）　選擇時間軸專案範圍
- 496　UiSelect　選擇時間軸期間
- 497　UiSegmentedControl　時間軸檢視方式　顯示條件：`!narrow`
- 505　UiIconButton　縮小時間軸　顯示條件：`view === 'chart'`
- 511　UiIconButton　放大時間軸　顯示條件：`view === 'chart'`
- 517　UiIconButton　顯示整個期間　顯示條件：`view === 'chart'`
- 526　UiButton（invisible）　載入較早的紀錄　顯示條件：`timelineHasMore`
- 616　g　　顯示條件：`timeline`
- 646　g　　顯示條件：`timeline`
- 704　UiButton（link）　　顯示條件：`timeline && view === 'list' && entry.session`

## HandoffImportDialog

`components/domain/HandoffImportDialog.vue`

- 107　input　　顯示條件：`handoffImportPreview`
- 138　UiButton（invisible）　全選可匯入
- 144　UiButton（invisible）　清除選取
- 150　UiButton（primary）　匯入選取項目

## HotspotList

`components/domain/HotspotList.vue`

- 71　summary　最近 {length} 筆 Session
- 74　UiButton（link）　
- 82　UiButton（link）　查看這個熱點的工作紀錄　顯示條件：`showAllSessions`

## HotspotSessionsPanel

`components/domain/HotspotSessionsPanel.vue`

- 65　UiButton（link）　重試　顯示條件：`error`
- 76　UiButton（link）　　顯示條件：`sessions.length > 0`
- 85　UiButton　載入更多工作紀錄　顯示條件：`hasMore`

## KnowledgeCandidateEditorDialog

`components/domain/KnowledgeCandidateEditorDialog.vue`

- 46　UiTextInput　
- 49　UiSelect　類型
- 52　UiTextarea　
- 55　UiTextInput　
- 58　UiTextarea　
- 62　UiButton　取消
- 63　UiButton（primary）　接受並加入 Knowledge

## KnowledgeCandidatesBox

`components/domain/KnowledgeCandidatesBox.vue`

- 191　AgentReviewFilter　
- 192　UiActionMenu（button）　整理候選／選擇要整理的專案，會建立一份 Agent 請求；數字是值得整理的 Session。　顯示條件：`!isAgentView`
- 233　UiButton　停止整理 {project}／停止　顯示條件：`openRows.length`
- 252　UiButton　整理 {project} 的候選／整理　顯示條件：`backlogRows.length`
- 327　RouterLink　　顯示條件：`!isAgentView && candidate.overlaps?.length && overlap.type === 'knowledge' && overlap.titl`
- 342　UiButton（invisible）　來源 Session　顯示條件：`candidate.sessionId`
- 357　UiButton（primary）　接受　顯示條件：`!isAgentView`
- 360　UiButton　修改後接受　顯示條件：`!isAgentView`
- 363　UiButton　拒絕　顯示條件：`!isAgentView`
- 378　UiButton（invisible）　載入更多候選　顯示條件：`shownLoaded && shownHasMore`

## KnowledgeEditorDialog

`components/domain/KnowledgeEditorDialog.vue`

- 61　UiTextInput　例如：專案路徑一律只從中央 registry 讀取
- 70　UiSelect　類型
- 73　UiSelect　狀態
- 77　UiTextarea　
- 86　UiTextInput　
- 89　UiTextarea　
- 93　UiTextarea　
- 97　UiButton　取消
- 98　UiButton（primary）　完成來源連結／建立並連結 Knowledge／儲存變更

## KnowledgeHistoryPanel

`components/domain/KnowledgeHistoryPanel.vue`

- 71　UiDisclosure　確認與推翻／Session 套用後回報仍有效、回報已不成立，或在這裡手動確認的紀錄／已撤回　顯示條件：`!knowledgeHistoryLoading && knowledgeFeedback.length > 0`
- 93　UiButton（invisible）　　顯示條件：`!knowledgeHistoryLoading && knowledgeFeedback.length > 0 && entry.sessionId`
- 106　UiButton（invisible）　載入更早的確認紀錄　顯示條件：`!knowledgeHistoryLoading && knowledgeFeedback.length > 0 && knowledgeFeedbackHasMore`
- 161　UiButton（invisible）　載入更早的變更　顯示條件：`!knowledgeHistoryLoading && !knowledgeHistoryError && knowledgeHistoryHasMore`

## KnowledgePageEditorDialog

`components/domain/KnowledgePageEditorDialog.vue`

- 390　UiButton　重新載入最新版／查看最新版　顯示條件：`conflictVersion !== null`
- 393　UiButton　複製草稿　顯示條件：`conflictVersion !== null`
- 399　UiButton　複製草稿　顯示條件：`unmatchedVersion !== null`
- 408　UiButton　還原我的草稿　顯示條件：`mergeNotice`
- 409　UiButton　複製草稿　顯示條件：`mergeNotice`
- 417　UiTextarea　　顯示條件：`copyFallback && canCopyDraft`
- 421　UiTextInput　
- 457　UiTextInput　
- 463　UiIconButton　移除段落 {value}
- 480　UiTextarea　
- 497　UiTextarea　
- 515　UiButton　新增段落
- 520　UiButton　取消
- 521　UiButton（primary）　有 {count} 處兩邊都改了，請逐一選擇後才能儲存。／儲存新版本

## KnowledgePageLatestValue

`components/domain/KnowledgePageLatestValue.vue`

- 17　UiButton　
- 18　UiButton　

## KnowledgePagePanel

`components/domain/KnowledgePagePanel.vue`

- 144　UiButton　正在等 Agent 更新。對 Agent 說知識頁清單上方提示裡的那句話即可。／已要求／要求 Agent 更新
- 155　UiButton　手動編輯
- 158　UiButton　關閉比較／與上一版比較　顯示條件：`previousVersionId && shown`
- 166　UiButton（danger）　刪除知識頁　顯示條件：`deletable`
- 186　UiButton　回到目前版本　顯示條件：`viewingOlder`
- 228　UiButton（invisible）　　顯示條件：`reviewSourcesForHeading(section.heading).length > 0`
- 253　button　第 {version} 版
- 272　UiButton　載入更早的版本　顯示條件：`hasOlderVersions && !versionsLoading`

## KnowledgePageRequestDialog

`components/domain/KnowledgePageRequestDialog.vue`

- 111　UiSelect　建立在哪個專案　顯示條件：`projects.length > 1`
- 114　UiTextInput　
- 117　UiTextInput　
- 120　UiTextarea　
- 124　UiButton　取消
- 125　UiButton（primary）　建立並要求撰寫

## KnowledgePageSources

`components/domain/KnowledgePageSources.vue`

- 20　UiDisclosure　來源（{count}）／來源 Session 已作廢或不存在／只顯示前 {count} 個來源
- 23　UiButton（invisible）　來源 Session 已作廢或不存在
- 35　UiButton（link）　只顯示前 {count} 個來源／顯示全部 {count} 個來源　顯示條件：`sessionIds.length > previewLimit`

## KnowledgePagesBox

`components/domain/KnowledgePagesBox.vue`

- 189　ProjectFilterMenu　篩選專案
- 190　UiActionMenu　狀態／篩選狀態
- 198　UiButton　沒有記錄中的專案／自訂知識頁
- 209　UiFilterChips　
- 247　UiBoxRow　來源需要核對／第 {version} 版／已要求更新
- 290　UiButton　查看　顯示條件：`isOpenable(row)`
- 293　UiButton（!row.page ? 'primary' : 'default'）　正在等 Agent 更新。對 Agent 說知識頁清單上方提示裡的那句話即可。

## KnowledgeRow

`components/domain/KnowledgeRow.vue`

- 151　UiButton（link）　重新確認為專案慣例　顯示條件：`conventionWithdrawalNote && conventionEligible && !conventionFull`
- 190　UiButton（link）　確認 {confirmed}・推翻 {contradicted}，查看來源 Session／確認 {confirmed}・推翻 {contradicted}　顯示條件：`item.evidence`
- 214　UiButton（link）　收合／展開詳情
- 226　UiActionMenu（button）　更多

## MetadataBackfillSection

`components/domain/MetadataBackfillSection.vue`

- 78　ProjectFilterMenu（button）　專案
- 100　UiButton　重新建立回補請求　顯示條件：`request && !metadataBackfillRequestIsActive && preview?.items.length`
- 108　UiButton（primary）　請 Agent 回補　顯示條件：`preview?.items.length`
- 121　UiButton　重新掃描／掃描 metadata 缺口
- 173　UiBoxRow　

## OutstandingCleanupPanel

`components/domain/OutstandingCleanupPanel.vue`

- 230　UiButton　整理未結項
- 244　UiButton　重試　顯示條件：`!projectId && pendingProjectsError`
- 256　UiButton（primary）　　顯示條件：`!projectId && onlyProject`
- 271　UiButton（primary）　整理 {project} 的未結項／選擇　顯示條件：`!projectId`
- 285　UiButton（invisible）　選擇其他專案　顯示條件：`canChangeProject`
- 304　UiButton（primary）　建立整理請求
- 336　UiBoxRow　　顯示條件：`!error`
- 355　UiPagination　整理請求每頁筆數　顯示條件：`requestsLoaded`
- 378　UiCheckbox　選取本頁所有已結案項目　顯示條件：`requestId && closedProposals.length`
- 394　UiButton　重新開啟所選　顯示條件：`requestId && closedProposals.length && selectedIds.length > 0`
- 418　UiCheckbox　選取已結案項目：{itemText}　顯示條件：`requestId && !proposalError && item.itemStatus !== 'pending'`
- 437　UiButton　來源 Session／開啟來源 Session：{text}　顯示條件：`requestId && !proposalError`
- 445　UiButton　證據 {value}／證據 {value}：{text}　顯示條件：`requestId && !proposalError`
- 455　UiButton　重新開啟／重新開啟：{text}　顯示條件：`requestId && !proposalError && item.itemStatus !== 'pending'`
- 471　UiPagination　每頁已結案項目數　顯示條件：`requestId`

## OutstandingItemsBox

`components/domain/OutstandingItemsBox.vue`

- 301　ProjectFilterMenu　篩選專案
- 302　UiActionMenu　狀態／篩選未結項狀態
- 310　UiActionMenu　結案方式／篩選未結項結案方式　顯示條件：`status === 'not_needed'`
- 319　UiDateRangeMenu　來源 Session 日期
- 324　UiFilterChips　
- 326　UiSelectionBar　選取本頁全部未結項／選取本頁／批次操作　顯示條件：`status === 'pending' && items.length > 0`
- 339　UiButton（link）　選取全部 {count} 筆　顯示條件：`status === 'pending' && items.length > 0 && canSelectAllMatching`
- 348　UiButton（link）　清除選取　顯示條件：`status === 'pending' && items.length > 0`
- 351　UiButton　批次標記完成　顯示條件：`status === 'pending' && items.length > 0`
- 354　UiButton　批次不再需要　顯示條件：`status === 'pending' && items.length > 0`
- 362　UiButton　重試　顯示條件：`error`
- 379　UiButton　清除篩選　顯示條件：`loaded && !error && items.length === 0 && hasFilters`
- 380　UiButton　返回工作歷程　顯示條件：`loaded && !error && items.length === 0`
- 397　UiCheckbox　選取未結項：{text}　顯示條件：`!error && items.length > 0`
- 417　UiButton（link）　{sourceSessionTitle} · 開啟來源 Session　顯示條件：`!error && items.length > 0`
- 435　UiButton　標記完成／標記完成：{text}　顯示條件：`!error && items.length > 0 && item.status === 'pending'`
- 445　UiButton　標記不再需要／標記不再需要：{text}　顯示條件：`!error && items.length > 0 && item.status === 'pending'`
- 456　UiButton　重新開啟／重新開啟：{text}　顯示條件：`!error && items.length > 0`
- 474　UiPagination　未結項每頁筆數

## ProjectDeletionAuditSection

`components/domain/ProjectDeletionAuditSection.vue`

- 45　UiButton　重試　顯示條件：`error`

## ProjectFilterMenu

`components/domain/ProjectFilterMenu.vue`

- 39　UiActionMenu（variant）　

## ProjectGitSourceDialog

`components/domain/ProjectGitSourceDialog.vue`

- 136　UiTextInput　/Users/you/project　顯示條件：`source`
- 137　UiButton　選擇資料夾　顯示條件：`source`
- 143　UiButton　使用這個資料夾　顯示條件：`source`
- 144　UiButton　解除指定　顯示條件：`source && source.checkoutRoot !== undefined`
- 151　UiCheckbox　跟隨 worktree　顯示條件：`source`
- 165　UiButton　關閉

## ProjectRepositoryDialog

`components/domain/ProjectRepositoryDialog.vue`

- 60　UiTextInput　
- 64　UiButton　取消
- 65　UiButton（primary）　儲存

## RecordVoidDialog

`components/domain/RecordVoidDialog.vue`

- 54　UiTextarea　
- 58　UiButton　取消
- 59　UiButton（danger）　

## RelatedWorkBox

`components/domain/RelatedWorkBox.vue`

- 36　UiDisclosure　可能相關／共同修改檔案的查閱提示，不代表依賴或已建立關聯。／無法載入可能相關的工作。
- 41　UiButton　重試　顯示條件：`error`
- 50　UiButton（invisible）　

## ReportBlockEditor

`components/domain/ReportBlockEditor.vue`

- 179　UiButton　查看 {length} 個來源 Session　顯示條件：`target && original?.sourceSessionIds.length`
- 187　UiTextInput　段落標題　顯示條件：`target`
- 190　UiTextarea　　顯示條件：`target`
- 193　UiButton　載入最新內容以比較　顯示條件：`target && conflict`
- 201　UiButton　取消
- 202　UiButton　還原原始段落
- 205　UiButton（primary）　將草稿套用至此最新版本　顯示條件：`latest`
- 208　UiButton（primary）　儲存變更

## ReportCopyButton

`components/domain/ReportCopyButton.vue`

- 97　UiButton　
- 103　UiButton　重試　顯示條件：`error`
- 108　UiTextarea　報告 Markdown 預覽　顯示條件：`content`
- 111　UiButton　取消
- 112　UiButton　下載 Markdown　顯示條件：`content`
- 115　UiButton（primary）　　顯示條件：`content`

## ReportEvidencePanel

`components/domain/ReportEvidencePanel.vue`

- 53　UiActionMenu　類型／篩選 Evidence 類型
- 84　UiBoxRow　
- 102　UiPagination　報告來源證據每頁筆數

## ReportOverviewPanel

`components/domain/ReportOverviewPanel.vue`

- 94　UiButton（invisible）　在原始紀錄查看全部 {length} 個 Session　顯示條件：`report.sessions.length > happeningLimit`

## ReportPeriodBreakdown

`components/domain/ReportPeriodBreakdown.vue`

- 111　UiButton（invisible）　在原始紀錄查看全部 {length} 個 Session　顯示條件：`!unit && report.sessions.length > dayLimit`

## ReportRawRecordsPanel

`components/domain/ReportRawRecordsPanel.vue`

- 50　UiPagination　報告原始工作紀錄每頁筆數

## ReportRisksPanel

`components/domain/ReportRisksPanel.vue`

- 43　UiBoxRow　{length} 筆來源 Session
- 97　UiBoxRow　待確認／{sessionTitle} · 開啟來源 Session
- 128　UiBoxRow　

## ReportWorkPanel

`components/domain/ReportWorkPanel.vue`

- 154　UiBoxRow　　顯示條件：`spanningCount > 0`

## SessionAgentReads

`components/domain/SessionAgentReads.vue`

- 13　UiDisclosure　Agent 讀取／Agent 曾透過 MCP 被提供這筆 Session／未知用戶端　顯示條件：`sessionReads && sessionReads.total > 0`

## SessionDiagramPanel

`components/domain/SessionDiagramPanel.vue`

- 41　UiButton　返回工作記錄

## SessionLinkDialog

`components/domain/SessionLinkDialog.vue`

- 49　UiTextInput　搜尋要關聯的 Session／搜尋標題、摘要或事件
- 67　input　
- 75　UiSelect　關係
- 79　UiButton　取消
- 80　UiButton（primary）　建立關聯

## SessionPanelActivity

`components/domain/SessionPanelActivity.vue`

- 156　UiDisclosure　Changed files
- 159　UiDisclosure　Git／來源　顯示條件：`hasGit`
- 168　a　　顯示條件：`hasGit && session.commitSha && commitLink`
- 181　UiDisclosure　圖表／已作廢／還原圖表　顯示條件：`detail.diagrams.length`
- 199　UiIconButton　還原圖表　顯示條件：`detail.diagrams.length && item.voided`
- 207　UiIconButton　作廢圖表　顯示條件：`detail.diagrams.length`
- 230　UiDisclosure　Evidence／{voidedEvidenceCount} 筆已標示錯誤／Session Evidence 清單　顯示條件：`detail.evidence.length`
- 264　UiIconButton　還原 Evidence　顯示條件：`detail.evidence.length && item.voided`
- 272　UiIconButton　標示 Evidence 為錯誤　顯示條件：`detail.evidence.length`
- 290　UiDisclosure　決策與來源／Session 決策與來源清單　顯示條件：`liveDecisions.length`
- 311　UiDisclosure　已不在 Session 摘要中的決策／摘要改寫後已不含這些決策，你或 Agent 做過的審核結果保留在這裡。／已不在 Session 摘要中的決策清單　顯示條件：`retiredDecisions.length`
- 338　UiDisclosure　Knowledge／Session Knowledge 清單　顯示條件：`detail.knowledge.length`
- 361　UiDisclosure　關聯 Session／關聯 Session 清單／已作廢
- 382　UiIconButton　移除關聯
- 390　RouterLink　
- 401　UiButton（invisible）　載入更多關聯 Session　顯示條件：`linksHaveMore`
- 411　UiButton　新增關聯
- 414　UiDisclosure　Events／Session Events 清單
- 433　UiDisclosure　Handoff 快照　顯示條件：`detail.rawSnapshots.length`
- 436　UiDisclosure　Verification 修改紀錄／Verification 修改紀錄清單／：{summary}　顯示條件：`detail.verificationHistory.length`
- 465　UiDisclosure　作廢紀錄／Session 作廢紀錄清單／未填原因　顯示條件：`detail.voidHistory.length`

## SessionPanelHeader

`components/domain/SessionPanelHeader.vue`

- 41　UiIconButton　上一筆 (K)
- 48　UiIconButton　下一筆 (J)
- 55　UiIconButton　編輯 Session
- 56　UiIconButton　作廢 Session　顯示條件：`!session.voided`
- 63　UiIconButton　複製連結
- 64　UiIconButton　複製為 Markdown

## SessionPanelSummary

`components/domain/SessionPanelSummary.vue`

- 66　UiButton　還原　顯示條件：`session.voided`
- 69　UiButton（danger）　永久刪除　顯示條件：`session.voided`
- 99　summary　開始與最後更新　顯示條件：`compact`

## SessionRow

`components/domain/SessionRow.vue`

- 55　UiBoxRow　最後更新 {value}／更新於 {value}／新增 {count} 則 Knowledge

## SessionSummaryEditorDialog

`components/domain/SessionSummaryEditorDialog.vue`

- 76　UiTextInput　標題
- 79　UiTextarea　
- 86　UiTextarea　
- 90　UiSelect　Verification 狀態
- 96　UiTextarea　
- 99　UiTextarea　　顯示條件：`gapsEditable`
- 110　UiCheckbox　遮蔽「{field}」中的 {text}　顯示條件：`sessionEditorPrivateBlocks.length > 0`
- 121　UiButton　取消
- 122　UiButton（primary）　儲存變更

## SessionVoidImpact

`components/domain/SessionVoidImpact.vue`

- 51　UiDisclosure　查看清單／、／清單各只列出 50 筆。　顯示條件：`listed > 0`
- 54　RouterLink　　顯示條件：`listed > 0`
- 62　RouterLink　　顯示條件：`listed > 0`

## SynthesisBlock

`components/domain/SynthesisBlock.vue`

- 28　button　查看 {length} 個來源 Session　顯示條件：`block.sourceSessionIds.length`

## SynthesisCard

`components/domain/SynthesisCard.vue`

- 127　UiButton　顯示 {zone} 版本　顯示條件：`showBanner && otherZoneSummary`
- 131　UiButton（primary）　請 Agent 整理這份報告　顯示條件：`showBanner`
- 169　UiButton（primary）　重試這次整理　顯示條件：`reportSynthesisLoaded && !reportSynthesisError && (!summary || isActive || canRetry) && ca`
- 178　UiButton（primary）　重新產生這份報告的整理／請 Agent 整理這份報告　顯示條件：`reportSynthesisLoaded && !reportSynthesisError && (!summary || isActive || canRetry) && !i`
- 219　UiButton　重新產生　顯示條件：`summary && !isActive && !canRetry`
- 230　UiDisclosure　歷史版本／報表整理歷史版本清單／移除版本 {title}　顯示條件：`summary && history.length > 1`
- 251　button　　顯示條件：`summary && history.length > 1`
- 260　UiIconButton（danger）　移除版本 {title}　顯示條件：`summary && history.length > 1`

## SynthesisPresentation

`components/domain/SynthesisPresentation.vue`

- 140　UiButton　重試　顯示條件：`error || actionError`
- 152　UiButton　　顯示條件：`data && executiveIsLong`
- 165　UiButton　查看來源　顯示條件：`notice.reason !== 'missing'`
- 171　ReportCopyButton　　顯示條件：`data`
- 173　UiButton　還原全部段落　顯示條件：`data && modified`
- 175　UiDisclosure　已隱藏 {count} 個段落／還原 {title}　顯示條件：`state.hidden.length`
- 177　UiButton　還原 {title}　顯示條件：`state.hidden.length`
- 193　UiActionMenu　段落操作　顯示條件：`data && !saving`
- 204　UiIconButton　編輯 {title}　顯示條件：`data`
- 213　UiDisclosure　人工呈現紀錄／呈現版本 {revision}／載入更早的版本　顯示條件：`history.length`
- 220　UiButton（invisible）　載入更早的版本　顯示條件：`history.length && historyHasMore`

## UsageControls

`components/domain/UsageControls.vue`

- 117　UiButton　重試　顯示條件：`projectsError`
- 129　UiCheckbox　全部專案　顯示條件：`projects.length > 0`
- 142　UiButton　取消整組／選取整組　顯示條件：`row.kind === 'group'`
- 156　UiCheckbox　
- 194　UiSegmentedControl　期間
- 203　UiTextInput　開始　顯示條件：`controls.range === 'custom'`
- 211　UiTextInput　結束　顯示條件：`controls.range === 'custom'`
- 222　UiDisclosure　進階：手動加入資料夾／除了偵測到的來源，最多可再加入 {max} 個要掃描的絕對路徑資料夾。它們只留在此頁，不會出現在結果或複製的文字中。／資料夾絕對路徑
- 225　UiTextInput　資料夾絕對路徑
- 233　UiIconButton　
- 235　UiButton　加入資料夾
- 245　UiButton（primary）　掃描用量

## AppHeader

`components/layout/AppHeader.vue`

- 35　button　開啟主選單
- 44　RouterLink　Work Intelligence 首頁
- 52　button　搜尋 Session、Knowledge 或跳至頁面…
- 64　UiActionMenu（button）　介面語言
- 77　UiIconButton　
- 83　UiIconButton　重新整理

## AppShell

`components/layout/AppShell.vue`

- 35　a　跳至主要內容

## AppSidebar

`components/layout/AppSidebar.vue`

- 26　div　　顯示條件：`open`
- 31　RouterLink　

## DashboardView

`views/DashboardView.vue`

- 127　UiButton　本週報告
- 128　UiButton　全部 Sessions
- 151　UiButton　重試　顯示條件：`activityError`
- 155　ActivityHeatmap　
- 199　UiStatCard　待處理／無法取得／載入中
- 225　UiButton（invisible）　查看全部
- 237　UiButton　前往專案　顯示條件：`dashboardLoaded && recentSessions.length === 0`
- 261　UiButton（invisible）　管理

## GraphView

`views/GraphView.vue`

- 179　UiUnderlineNav　工作圖譜分頁
- 198　UiButton　重試　顯示條件：`initialDataFailed`
- 204　UiButton　重試　顯示條件：`graphError`
- 211　UiTextInput　搜尋節點名稱…／搜尋 Graph 節點
- 221　ProjectFilterMenu（button）　選擇 Graph 專案範圍
- 230　UiSelect　選擇 Graph 節點類型
- 236　UiButton　顯示設定
- 245　UiButton　更新圖譜
- 246　UiButton（invisible）　載入更多資料　顯示條件：`graphCanLoadMore`
- 255　UiSelect　選擇 Graph 畫面預覽量　顯示條件：`settingsOpen`
- 261　UiSelect　選擇 Graph 資料載入上限　顯示條件：`settingsOpen`
- 268　input　　顯示條件：`settingsOpen`
- 318　UiButton　清除搜尋　顯示條件：`graphSearch.trim() && graphVisual.nodes.length === 0`
- 321　GraphCanvas　　顯示條件：`graph`

## KnowledgeView

`views/KnowledgeView.vue`

- 394　UiUnderlineNav　工作知識分頁　顯示條件：`!tabPending`
- 402　UiTextInput　搜尋 Knowledge／搜尋標題、內容、標籤或參考　顯示條件：`tab === 'list' && !isAgentView`
- 410　UiButton　清除篩選　顯示條件：`tab === 'list' && !isAgentView && hasFilters`
- 417　UiButton　重試　顯示條件：`knowledgeError && tab === 'list'`
- 489　AgentReviewFilter　全部 Knowledge
- 490　ProjectFilterMenu　篩選專案
- 491　UiActionMenu　類型／篩選類型
- 499　UiActionMenu　專案慣例
- 507　UiActionMenu　狀態／篩選狀態
- 518　UiFilterChips　
- 531　UiButton　清除篩選　顯示條件：`knowledgeLoaded && knowledgeItems.length === 0 && hasFilters`
- 556　UiPagination　Knowledge 每頁筆數　顯示條件：`knowledgeLoaded`

## ProjectsView

`views/ProjectsView.vue`

- 183　UiButton（primary）　加入專案
- 188　UiUnderlineNav　專案管理分頁
- 211　RouterLink　前往資料備份管理　顯示條件：`projectDeletionNotice`
- 245　UiButton（primary）　加入專案　顯示條件：`tab === 'registry' && projectsLoaded && projects.length === 0`
- 272　a　　顯示條件：`tab === 'registry' && projects.length > 0 && project.repositoryUrl`
- 314　UiSelect　更新 {name} 的專案記錄狀態　顯示條件：`tab === 'registry' && projects.length > 0`
- 322　UiButton　重新指定 {name} 的位置／重新指定位置　顯示條件：`tab === 'registry' && projects.length > 0 && project.folderStatus === 'missing'`
- 330　UiButton　設定「{name}」的 Git 來源　顯示條件：`tab === 'registry' && projects.length > 0`
- 338　UiButton　設定 {name} 的儲存庫網址　顯示條件：`tab === 'registry' && projects.length > 0`
- 345　UiButton（danger）　永久刪除 {name}　顯示條件：`tab === 'registry' && projects.length > 0`
- 406　UiButton　前往專案清單　顯示條件：`projectsLoaded && trackedProjects.length === 0`
- 427　UiButton　預覽 handoff　顯示條件：`trackedProjects.length > 0`

## ReportsView

`views/ReportsView.vue`

- 59　UiSegmentedControl　選擇報表區間
- 62　UiDateRangeMenu（button）　自訂期間　顯示條件：`reportPeriod === 'custom'`
- 69　UiDateRangeMenu（button）　選擇報告日期
- 77　ProjectFilterMenu（button）　專案範圍
- 84　ReportCopyButton　
- 85　UiActionMenu（button）　匯出
- 122　UiUnderlineNav　工作報告內容分頁　顯示條件：`report`
- 124　UiTextInput　搜尋來源證據／搜尋 Session、來源或證據內容　顯示條件：`report && tab === 'evidence'`

## SessionsView

`views/SessionsView.vue`

- 300　UiUnderlineNav　工作歷程分頁
- 302　UiTextInput　搜尋工作歷程／搜尋標題、摘要或事件　顯示條件：`tab === 'sessions'`
- 317　UiButton　重試　顯示條件：`sessionsError && tab === 'sessions'`
- 342　ProjectFilterMenu　篩選專案　顯示條件：`tab === 'sessions'`
- 343　UiActionMenu　Agent／篩選 Agent　顯示條件：`tab === 'sessions' && agentOptions.length > 0`
- 352　UiDateRangeMenu　　顯示條件：`tab === 'sessions'`
- 353　UiActionMenu　作廢／已作廢的 Session　顯示條件：`tab === 'sessions'`
- 364　UiFilterChips　　顯示條件：`tab === 'sessions'`
- 375　UiButton　清除篩選　顯示條件：`tab === 'sessions' && sessionsLoaded && sessions.length === 0 && hasSessionFilters`
- 401　UiPagination　工作歷程每頁筆數　顯示條件：`tab === 'sessions' && sessionsLoaded && sessionPageInfo.total > 0`

## SystemStatusView

`views/SystemStatusView.vue`

- 134　UiButton　重新整理狀態
- 143　UiButton　重試　顯示條件：`error`
- 201　UiSegmentedControl　外觀主題　顯示條件：`status`
- 204　UiSegmentedControl　介面語言　顯示條件：`status`
- 212　UiSelect　用編輯器開啟檔案　顯示條件：`status`
- 227　UiButton　在桌面 App 變更連接埠　顯示條件：`status && status.desktop?.managed`
- 256　UiButton　在桌面 App 設定 Agent　顯示條件：`status && status.desktop?.managed`
- 275　UiCopyButton　複製指令　顯示條件：`status && agentIssueCount > 0`

## UsageView

`views/UsageView.vue`

- 95　UiButton　複製給 Agent
- 109　UiButton　重試　顯示條件：`scanError`
- 170　UiTextarea　給 Agent 的文字
- 178　UiButton　關閉
- 179　UiButton（primary）　複製給 Agent
