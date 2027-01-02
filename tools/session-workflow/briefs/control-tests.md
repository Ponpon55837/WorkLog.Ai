# 任務書：新的控制項都要有瀏覽器測試，證明操作後真的有作用（第四階段，#659，雲端）

輪次：control-tests 第 1 輪｜產品改動：無
不變式範圍：全部（這階段新增或改名的 211 個控制項，其中名單上的148 個）
共用狀態：無（不改產品）
先前 WI：S/wi-q/q-controls-ctx.out、S/wi-q/q-controls-rec.out（派工會話看，你不要讀）
不做前例研究：理由是 repo 已有大量 Playwright 測試與共用的起站、造資料函式，照它們寫。
Agent 看得到的回應：不變（不改產品）
規則模型：無新規則（只補測試與一支檢查程式）
例外：無

基準：c114f34f9a97e4e81ec1112df13e09ac9d6b31f8（claude/stored-decode，從它開）。分支：claude/control-tests（只推這個）。

## 白話
「關聯 → 常改的檔案」的「找檔名」打字沒反應好幾天沒人發現：後端有測、畫面照圖也對，沒有人測「打字之後清單真的變」。使用者要求做成程式擋下。
不變式：適用對象＝每個使用者可以操作的控制項｜時間點＝合併前｜正確答案＝至少一條瀏覽器測試操作它，並且看見操作造成的結果（送出的網址或內容、清單或文字改變、焦點、提示），只檢查「它存在」不算。

## 做什麼
1. 名單逐個處理，三選一：補測試；已有瀏覽器測試用別的方式操作到它（寫檔名與行號）；寫理由不測。同一種控制項用表格驅動，一份資料跑很多列，不要一個一支複製貼上；每個畫面一個 spec。
2. 測試裡用使用者看到的名字找控制項。失敗才出現的「重試」用攔截請求讓它失敗一次。
3. 操作後看到的東西不對，就是產品問題：**不改產品**，把測試標成預期失敗並寫明原因，列進回報「找到的問題」。已知的不用再報：找檔名沒作用；連點確認會落到下一筆；分岔「封存這條」連點；知識頁編輯框連點「刪除這一節」。
4. 檢查程式 `scripts/control-tests.mjs`：每個 .vue 裡有事件或 v-model 的元素，它的文字鍵（zh-TW 或 en-US 的內容）或 data-testid 要出現在 tests/e2e 的程式字串或比對式（註解不算；太寬的比對式不算：符合語系檔超過 20 句的）。給基準時只看新的。已有 eslint 規則或外掛做得到就用現成的，做不到才寫，並說明。附測試：種一個沒測的控制項要紅，只寫在註解要紅，補上測試要綠。接進既有的檢查指令；舊的控制項列成只減不增的名單。
5. 測試時間：整個 e2e 每個瀏覽器增加不超過 90 秒，量前後。

## 驗收（貼實際輸出）
### #659 驗收清單
- [ ] 名單全部有去處：補測試幾個、已有幾個、不測幾個與理由
- [ ] 抽 10 條新測試，把產品故意弄壞一次（例如不送那個條件）要紅，還原後綠
- [ ] 三個瀏覽器各連跑 5 次全綠；lint、typecheck、format:check；產品差異為空
- [ ] 找到的問題：怎麼重現、現在怎樣、應該怎樣
- [ ] e2e 前後時間

## 名單（檔案:行 元件 文字鍵）
- domain/AttentionBox.vue:262 <UiButton> attention.readMore 「看完整說明」
- domain/AttentionBox.vue:287 <UiButton> common.clearFilters 「清除篩選」
- domain/AttentionDetail.vue:65 <UiButton> common.retry 「重試」
- domain/AttentionReader.vue:144 <UiButton> attention.stillHolds 「仍然成立」
- domain/AttentionReader.vue:151 <UiButton> attention.updateContent 「更新內容」
- domain/AttentionReader.vue:155 <UiButton> attention.markDone 「標記完成」
- domain/AttentionReader.vue:163 <UiButton> attention.restore 「恢復提醒」
- domain/AttentionReader.vue:168 <UiIconButton> knowledge.turnIntoKnowledge 「存成知識」
- domain/AttentionReader.vue:174 <UiIconButton> attention.snooze 「延後七天」
- domain/AttentionReader.vue:181 <UiActionMenu> attention.preferenceActions 「提醒設定」
- domain/CommandPalette.vue:282 <li> knowledge.sourcesNeedChecking 「來源要核對」
- domain/GraphListHead.vue:48 <UiSegmentedControl> graph.workGraphTabs 「工作圖譜分頁」
- domain/GraphListHead.vue:53 <UiButton> common.retry 「重試」
- domain/GraphMoreMenu.vue:18 <UiActionMenu> threads.moreActions 「更多操作」
- domain/GraphNodePanel.vue:105 <UiButton> graph.loadMoreData 「載入更多資料」
- domain/HotspotList.vue:20 <GraphRow> graph.failedRuns graph.noFailures graph.sessions graph.changeCount 「{count} 次沒通過」
- domain/HotspotsBoard.vue:137 <GraphListHead> graph.chooseHotspotProjectScope 「選擇常改檔案的專案範圍」
- domain/HotspotsBoard.vue:139 <UiTextInput> graph.findFileName 「找檔名」
- domain/HotspotsBoard.vue:149 <UiSelect> graph.chooseHotspotPeriod 「選擇常改檔案的期間」
- domain/HotspotsBoard.vue:150 <UiSegmentedControl> graph.hotspotGrouping 「常改檔案的彙總方式」
- domain/HotspotsBoard.vue:167 <UiButton> graph.clearSearch 「清除搜尋」
- domain/HotspotsBoard.vue:176 <HotspotList> graph.hotspotFileList 「常改的檔案清單」
- domain/ImportDifferenceField.vue:48 <UiButton> importDifferences.showPart importDifferences.showWhole 「只看不同處」
- domain/ImportDifferenceItem.vue:102 <UiButton> importDifferences.differenceActionOf 「{action}：{name}」
- domain/ImportDifferenceItem.vue:115 <UiSegmentedControl> importDifferences.chooseFor 「「{name}」要留哪一邊」
- domain/ImportDifferences.vue:123 <UiSelect> importDifferences.project 「只看專案」
- domain/ImportDifferences.vue:131 <UiSelect> importDifferences.kind 「只看種類」
- domain/ImportDifferences.vue:142 <UiSegmentedControl> importDifferences.bulkLabel 「整批選擇」
- domain/ImportDifferences.vue:155 <UiButton> importDifferences.dropPicks 「這 {count} 筆也照整批」
- domain/ImportDifferences.vue:164 <UiButton> projects.previewAgain 「重新預覽」
- domain/ImportDifferences.vue:170 <UiButton> common.retry 「重試」
- domain/ImportDifferences.vue:203 <UiButton> attention.loadMore 「載入更多」
- domain/ImportPutBack.vue:65 <UiCheckbox> importPutBack.putBack 「放回「{name}」」
- domain/ImportPutBack.vue:87 <UiButton> projects.previewAgain 「重新預覽」
- domain/KnowledgeCandidateRequests.vue:86 <UiActionMenu> knowledge.synthesizeCandidates knowledge.chooseAProjectToSynthesize 「整理候選」
- domain/KnowledgeCandidateRequests.vue:127 <UiButton> knowledge.candidateRequestStopLabel 「停止整理 {project}」
- domain/KnowledgeCandidateRequests.vue:171 <UiButton> knowledge.organizeProjectLabel 「整理 {project} 的候選」
- domain/KnowledgeEditorDialog.vue:96 <UiButton> knowledge.viewLatestVersion 「查看最新版」
- domain/KnowledgeEditorDialog.vue:97 <UiButton> knowledge.copyDraft 「複製草稿」
- domain/KnowledgeEditorDialog.vue:105 <UiButton> knowledge.restoreMyDraft 「還原我的草稿」
- domain/KnowledgeEditorDialog.vue:106 <UiButton> knowledge.copyDraft 「複製草稿」
- domain/KnowledgeEntries.vue:322 <UiSelect> knowledge.convention 「專案慣例」
- domain/KnowledgeEntries.vue:329 <UiIconButton> sessions.moreFilters 「更多篩選」
- domain/KnowledgeEntries.vue:336 <UiIconButton> common.clearFilters 「清除篩選」
- domain/KnowledgeEntries.vue:344 <form> knowledge.searchKnowledge knowledge.searchTitleBodyTagsOr 「搜尋 Knowledge」
- domain/KnowledgeEntries.vue:345 <UiTextInput> knowledge.searchKnowledge knowledge.searchTitleBodyTagsOr 「搜尋 Knowledge」
- domain/KnowledgeEntries.vue:371 <UiButton> common.retry 「重試」
- domain/KnowledgeEntries.vue:392 <UiButton> common.clearFilters 「清除篩選」
- domain/KnowledgeFork.vue:68 <UiButton> common.retry 「重試」
- domain/KnowledgeFork.vue:85 <UiButton> knowledge.fork.archiveNamed 「封存這條「{title}」」
- domain/KnowledgeFork.vue:100 <UiButton> knowledge.fork.keepAll 「都保留（{count} 條）」
- domain/KnowledgeHead.vue:18 <UiSegmentedControl> knowledge.workKnowledgeTabs 「工作知識分頁」
- domain/KnowledgePageReader.vue:255 <ReaderBackButton> knowledge.backToList 「回到清單」
- domain/KnowledgePageReader.vue:256 <UiButton> knowledge.pageRequestedReason 「正在等 Agent 更新。對 Agent 說知識頁清單上方提示裡的那句話即可。」
- domain/KnowledgePageReader.vue:268 <UiIconButton> knowledge.editedByHand 「手動編輯」
- domain/KnowledgePageReader.vue:274 <UiIconButton> knowledge.closeComparison knowledge.compareWithPrevious 「關閉比較」
- domain/KnowledgePageReader.vue:323 <UiButton> knowledge.backToCurrentVersion 「回到目前版本」
- domain/KnowledgePages.vue:226 <button> projects.noTrackedProjects 「沒有記錄中的專案」
- domain/KnowledgePages.vue:240 <ReaderBackButton> knowledge.backToList 「回到清單」
- domain/KnowledgePages.vue:249 <UiButton> knowledge.requestCreation 「要求建立」
- domain/KnowledgePending.vue:602 <UiButton> knowledge.clearSelection 「清除選取」
- domain/KnowledgePending.vue:605 <UiButton> knowledge.confirmSelected 「確認所選」
- domain/KnowledgePending.vue:608 <UiButton> knowledge.rejectSelected 「推翻所選」
- domain/KnowledgePending.vue:634 <UiBoxRow> knowledge.selectDecision 「選取決策：{text}」
- domain/KnowledgePending.vue:653 <UiCheckbox> knowledge.selectDecision 「選取決策：{text}」
- domain/KnowledgePending.vue:751 <UiIconButton> attention.snooze 「延後七天」
- domain/KnowledgePending.vue:803 <UiButton> knowledge.editAndAccept 「修改後接受」
- domain/KnowledgePending.vue:840 <UiIconButton> knowledge.turnIntoKnowledge 「存成知識」
- domain/KnowledgePending.vue:845 <UiIconButton> attention.snooze 「延後七天」
- domain/KnowledgeReader.vue:204 <ReaderBackButton> knowledge.backToList 「回到清單」
- domain/KnowledgeReader.vue:210 <UiIconButton> knowledge.stillValid 「確認仍有效」
- domain/KnowledgeReader.vue:283 <UiButton> knowledge.stillValid 「確認仍有效」
- domain/KnowledgeReader.vue:286 <UiButton> knowledge.updateContent 「更新內容」
- domain/KnowledgeReader.vue:299 <UiButton> knowledge.conventionReconfirm 「重新確認為專案慣例」
- domain/ManageList.vue:51 <ul> projects.projectList 「專案清單」
- domain/OutstandingItemsBox.vue:441 <UiIconButton> outstanding.selectItems 「批次選取」
- domain/OutstandingItemsBox.vue:450 <form> outstanding.searchItems outstanding.searchItemsPlaceholder 「搜尋未結項」
- domain/OutstandingItemsBox.vue:451 <UiTextInput> outstanding.searchItems outstanding.searchItemsPlaceholder 「搜尋未結項」
- domain/OutstandingReader.vue:65 <UiButton> outstanding.markDoneAction 「標記完成」
- domain/OutstandingReader.vue:68 <UiButton> outstanding.notNeededShort 「不再需要」
- domain/OutstandingReader.vue:86 <UiButton> outstanding.readWholeSession 「讀整次工作：{title}」
- domain/OutstandingReader.vue:98 <UiButton> outstanding.readWholeSession 「讀整次工作：{title}」
- domain/ProjectDetail.vue:80 <UiActionMenu> manage.projectActions 「{name}的其他操作」
- domain/ProjectDetail.vue:97 <UiButton> projects.relocate 「重新指定 {name} 的位置」
- domain/ProjectDetail.vue:112 <UiSegmentedControl> projects.updateTheTrackingStatusOf 「更新 {name} 的專案記錄狀態」
- domain/ProjectDetail.vue:133 <UiIconButton> projects.setGitSourceLabel 「設定「{name}」的 Git 來源」
- domain/ProjectDetail.vue:154 <UiIconButton> projects.setRepositoryUrlLabel 「設定 {name} 的儲存庫網址」
- domain/ProjectDetail.vue:202 <UiButton> projects.permanentlyDelete 「永久刪除 {name}」
- domain/ProjectExportSection.vue:120 <UiButton> common.retry 「重試」
- domain/ProjectExportSection.vue:137 <UiButton> common.retry 「重試」
- domain/ProjectExportSection.vue:143 <UiTextInput> projectExport.search 「搜尋專案」
- domain/ProjectExportSection.vue:150 <UiSelectionBar> projectExport.selectAllLabel projectExport.selectAll projectExport.chosenGroup projectExport.chosen 「全選專案」
- domain/ProjectExportSection.vue:204 <UiButton> common.retry 「重試」
- domain/ProjectExportSection.vue:217 <UiButton> projectExport.addLinked 「一起勾選「{name}」」
- domain/ProjectExportSection.vue:242 <UiButton> projectExport.chooseFirst 「請先勾選要匯出的專案。」
- domain/ReaderFrame.vue:37 <ReaderBackButton> knowledge.backToList 「回到清單」
- domain/RelationBranch.vue:28 <UiIconButton> session.growRelations 「「{title}」的關聯」
- domain/ReportCopyButton.vue:106 <UiActionMenu> reports.moreActions 「更多操作」
- domain/ReportOverviewPanel.vue:79 <SynthesisCard> reports.completedWork reports.comparisonPeriod reports.seeAllSessionsInRaw 「完成的工作」
- domain/ReportRisksPanel.vue:108 <UiButton> reports.decide 「去決定」
- domain/ReportSourceNotices.vue:21 <UiButton> presentation.openSources 「查看來源」
- domain/ReportTrendPanel.vue:114 <ReportStackBars> reports.lastEightPeriods 「最近八期」
- domain/SessionPanelActivity.vue:207 <UiButton> session.markWrongShort 「標示有誤」
- domain/SessionPanelHeader.vue:71 <UiActionMenu> session.moreActions 「更多操作」
- domain/SessionPanelLinks.vue:70 <UiIconButton> session.removeLink 「移除關聯」
- domain/SessionPanelLinks.vue:100 <UiButton> session.addLink 「新增關聯」
- domain/SynthesisBlock.vue:49 <button> reports.unlistedWork 「工作紀錄 {id}」
- domain/SynthesisCard.vue:215 <UiButton> reports.showCurrentVersion 「查看這一期目前的版本」
- domain/SynthesisCard.vue:324 <UiSegmentedControl> reports.reportVersion 「報告版本」
- domain/ThreadDetail.vue:65 <UiIconButton> threads.readWholeSession 「讀整次工作」
- domain/ThreadView.vue:144 <UiButton> threads.loadMore 「載入更多」
- domain/ThreadsBoard.vue:216 <GraphListHead> threads.chooseProject 「選擇脈絡專案範圍」
- domain/ThreadsBoard.vue:217 <UiTextInput> threads.searchPlaceholder threads.search 「找一件事」
- domain/ThreadsBoard.vue:230 <UiButton> common.retry 「重試」
- domain/ThreadsBoard.vue:242 <UiButton> threads.findConnection 「找兩筆怎麼連起來」
- domain/ThreadsBoard.vue:272 <UiButton> threads.loadMore 「載入更多」
- domain/ThreadsBoard.vue:290 <UiIconButton> threads.copyLink 「複製這條脈絡的連結」
- domain/ThreadsBoard.vue:296 <UiButton> common.retry 「重試」
- domain/ThreadsBoard.vue:322 <UiButton> threads.showAllOwed 「看全部 {count} 件」
- domain/ThreadsBoard.vue:325 <UiButton> threads.loadMore 「載入更多」
- domain/ThreadsBoard.vue:367 <UiIconButton> threads.copyLink 「複製這條脈絡的連結」
- domain/TimelineBoard.vue:156 <GraphListHead> graph.chooseTimelineProjectScope 「選擇時間軸專案範圍」
- domain/TimelineBoard.vue:158 <UiSelect> graph.chooseTimelinePeriod 「選擇時間軸期間」
- domain/TimelineBoard.vue:159 <UiSegmentedControl> graph.timelineView 「時間軸檢視方式」
- domain/TimelineBoard.vue:171 <UiButton> graph.loadOlderTimeline 「載入較早的紀錄」
- domain/TodayOverview.vue:104 <UiButton> common.retry 「重試」
- domain/TodayWeek.vue:61 <UiIconButton> dashboard.previousWeek 「前一週」
- domain/TodayWeek.vue:67 <UiIconButton> dashboard.nextWeek 「後一週」
- domain/UsageControls.vue:118 <UiCheckbox> common.allProjects 「全部專案」
- domain/UserDecisionReader.vue:77 <UiButton> outstanding.readWholeSession 「讀整次工作：{title}」
- domain/UserDecisionsBox.vue:181 <UiDateRangeMenu> outstanding.sourceSessionDate 「來源工作日期」
- domain/UserDecisionsBox.vue:193 <UiButton> common.retry 「重試」
- domain/UserDecisionsBox.vue:205 <UiButton> common.clearFilters 「清除篩選」
- layout/PageHeader.vue:29 <UiIconButton> layout.searchSessionsKnowledgeOrJump 「搜尋工作、知識或頁面」
- layout/ReaderFullButton.vue:14 <UiIconButton> session.exitFullPage session.fullPage 「回到清單（F）」
- layout/Workbench.vue:66 <button> layout.searchSessionsKnowledgeOrJump 「搜尋工作、知識或頁面」
- ui/UiLoadMore.vue:29 <UiButton> attention.loadMore 「載入更多」
- views/DashboardView.vue:431 <button> dashboard.openOverview 「本週統計、一年活動與專案狀態」
- views/DashboardView.vue:482 <UiButton> dashboard.openOverview 「本週統計、一年活動與專案狀態」
- views/ManageView.vue:195 <button> layout.skipToContent 「跳到內容」
- views/ManageView.vue:205 <UiIconButton> common.addProject 「加入專案」
- views/ReportsView.vue:210 <UiIconButton> reports.previousPeriod 「前一期」
- views/ReportsView.vue:216 <UiIconButton> reports.nextPeriod 「後一期」
- views/ReportsView.vue:263 <ReaderBackButton> reports.backToChapters 「回到章節清單」
- views/SessionsView.vue:435 <UiIconButton> sessions.moreFilters 「更多篩選」
- views/SystemStatusView.vue:193 <UiIconButton> manage.checkAgain 「重新檢查」
- views/UsageView.vue:194 <UsageControls> usage.scan 「重新掃描」
- views/UsageView.vue:204 <UiButton> usage.scan 「重新掃描」

## 範圍外
改產品程式、改畫面、改語系檔；手機寬度；讀屏軟體。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。Node 26.15.1 從 nodejs.org 下載（核對 SHASUMS256.txt）。淺層複製先 `git fetch --unshallow`。長指令放背景。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只推自己的分支，一般推送，不改寫已推的提交。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。S/ 開頭的檔案你讀不到，需要的都在本檔。
- 提交說明英文一句話開頭，結尾兩行固定為 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交裡不寫模型名稱（執行環境若自動加了，提交前換掉）。
- 畫面與文字出現的資料一律是合成資料，不出現任何人的專案名稱、路徑或工作內容。


## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# test-guards 第二輪回報」：結論與最後提交完整 SHA；驗收輸出；「## 後端四問」（### 1 掃多少、### 2 誰來算、### 3 重來會怎樣、### 4 呼叫端知道多少）「## 四問」「## 同類」「## 規則層級」「## 主張分級」（實測／讀碼／前例／推論）「## 反例嘗試」「## 前例搜尋紀錄」「## 與前例的差異」「## 未查」「## 程式碼品質」。完成或卡住時用 send_message 通知派工會話一句話。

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

中途更正：派工會話送的訊息只會排隊，不會打斷你正在跑的回合。所以每次提交之後、每次要跑整套之前，都先呼叫一次 ReadNotifications，讀到更正就先照更正改，再往下做。報告開頭寫一行「任務書版本：<你最後照著做的任務書提交編號 40 碼>」。

## 原則與證據（使用者的原則，主會話精簡；原文在 S/redesign/brief-evidence-rules.v1.md 與使用者訊息）
目標是把根基打對，避免後面花更高成本重修。
- 從第一性原理想：先找根因，不要一個反例一個反例地補，也不要疊床架屋（別的閘門已經在做的事不要再做一次）。
- 規則或界線的優先順序：能用數學式就用數學式（例如回收界線＝各投影存下的進度取最小值，一個查詢算完）；其次用已知演算法（heap、雙指標、keyset 分頁、單調佇列），commit 寫出演算法名稱和成本；最後才寫一般程式碼。
- 交回前自問四件事，報告裡要談到：是不是從根因處理？同類的地方有沒有一起找過（附搜尋指令，並追呼叫者）？能不能改成用資料不變式算出來的公式？有沒有為了過關去動測試？
- 主張要附證據：成本、讀取次數、方向這類說法，附上實際跑的指令和輸出位置。新增的測試或量測，要證明量到的不是空的，而且植入錯版會變紅。
- 同一處連續兩次修不好，就停下來回報「方向可能錯了」，附上考慮過的替代方案。
- 驗收：每個 commit 都要在自己的 SHA 上單獨通過；份數與每份 worker 數用 `bash S/accept-slots.sh` 決定（輸出「n w」，每份 vitest 帶 `--maxWorkers=w`），有其他 agent 同時在跑才加 `nice -n 10`。Node 用 S/nodes 的 24.24.0 與 26.15.1；讀取量基準在升級卡合入前仍用 26.14.0。
- 界線：不碰 S/real；不在主 repo、S/rd 做改狀態的 git 操作，也不新增 worktree；不寫入 /home/user/WorkLog.Ai；不手改帳本；不建立 session、trigger、排程，不 add_repo；被拒的操作不繞過，回報即可。
- 遇到工作環境的問題（檔案不見、權限不足、工具壞掉）就寫進報告，不要自己想辦法繞過。
- 驗 lockfile 或安裝一律用 CI 的 pnpm 11.16.0 加全新 store（本機 pnpm 12 會快取供應鏈驗證，看不出 minimumReleaseAge 擋下）。

- 驗收腳本的並行度由主會話負責，不交給實作者判斷：每個 vitest 步驟執行前都用 `bash S/accept-slots.sh` 依當下負載算出 `--maxWorkers`（例如 `w() { bash S/accept-slots.sh | head -1 | cut -d" " -f2; }`，再寫 `--maxWorkers=$(w)`），不在排程時固定一個 w。主會話在負載下降時，要主動檢查正在跑的驗收並調整。（2026-12-18，U1 r9 在高負載時排程，固定 w=1 一路跑下去）

## 待查證：逐 commit 驗收分層（使用者已同意，查證通過才生效）
- 中間 commit：build、typecheck、lint、test:work 等工作量閘門、vitest --changed 受影響測試。
- head：兩 Node 全套。
- 生效條件：research-percommit.md 結論 + 重放第 6 輪 c2 失敗能被抓到。
- 2026-12-18 查證通過，自 mig67 起生效（research-percommit.md、replay-r6c2/result.md）：
  - 中間 commit：build、typecheck、lint/prettier/sfc/unused、work 閘門（test:work、cold、Scale S/M、read-budgets、check-work-baseline），`vitest run --changed <parent>`（storage 與 mcp，只用 Node 26.15.1），加固定 smoke 組 tests/storage/equivalence-endpoint.test.ts。
  - head commit：照舊全套，兩個 Node。
  - 固定 smoke 組只能加不能減；之後再遇到中間 commit 漏抓，把該斷言補進 smoke 組。
- 2026-12-18 使用者同意「甲」：驗收一次只跑一份、給滿核心。accept-slots.sh 第三版改用即時可執行數（/proc/loadavg R，9 次取樣中位數）取代落後的 1 分鐘平均；輸出固定 n=1。根因：本機 storage 全套 w=1 要 27 分鐘，CI 同一指令 4 核 3 分鐘。機器空下來後實測給滿核心的時間，再決定要不要「乙」（交給 CI）。
- 固定 smoke 組（中間 commit 必跑，只能加不能減）：tests/storage/equivalence-endpoint.test.ts、tests/server/plugin.test.ts、tests/server/plugin-bundle.test.ts（12-19 加：改 skill 不在 import 圖上，`vitest --changed` 選不到）。test:work 用 S/node26-14/node-v26.14.0-linux-x64（帳本基準），不是 S/nodes。
- 查外部文件：這個環境只能連允許清單上的網站，被擋時會顯示 ENOTFOUND，不要重試，改讀 GitHub 上的文件原始檔（raw.githubusercontent.com），例如 git → git/git 的 Documentation/、Kubernetes → kubernetes/website、etcd → etcd-io/website。沒有實際讀到的來源不能列成前例，憑記憶寫的標「推論」。SQLite 官方文件 www.sqlite.org 用 `curl` 讀得到（12-22 實測），WebFetch 工具仍會失敗。

## 測試分級（使用者 2027-01-02）
寫測試前先選最便宜、又真的抓得到錯的那一級，由上往下選，選到就停：
1. 型別：讓錯的寫法編譯不過。
2. 程式掃描（lint、scripts/）：結構、命名、清單有沒有漏。
3. 單元：純函式的輸入與輸出，不開資料庫、不啟動行程。
4. 單一資料庫：要靠 SQL、交易、索引才看得到的行為。
5. 跨行程或整條流程：鎖、斷線重送、當掉再開、MCP 與 REST 的接線。
6. 瀏覽器：只有畫面才看得到的。
報告列出每條新測試在哪一級，第 4 級以上要寫「為什麼上一級抓不到」。同一件事不在兩級各測一次。建立一次能共用的資料就共用；能平行就平行；等待的空檔拿來做別的。

## 整套測試在哪裡跑（2027-01-02）
自己的機器只跑：改到的檔、同根因的檔、新加的檔。整套（全部 storage、MCP、server、web、三個系統、兩個 Node）交給 GitHub 多台分片跑：推上後告訴派工會話完整提交編號，由它啟動並把紅的交回。等的時候繼續寫報告、清查同類、量成本，不要空等。

## 先用設定，再寫程式（使用者 2027-01-02）
要擋一種錯或做一件重複的事：先查現成工具有沒有設定（TypeScript、ESLint、Vitest、Playwright、GitHub），再查已有的規則或外掛，都做不到才寫腳本。新腳本要寫一句「為什麼設定做不到」。

註解：使用者 01-02「儘量不要有沒用的註解 我們都有wi紀錄了」。預設不寫。只有「拿掉後下一個人很可能改壞」才留一兩行（平台怪癖、外部規定的值、順序／安全／併發的不變式、看起來像錯其實是故意的取捨）。原因、歷史、日期、議題編號、審查經過寫在回報，不寫在程式裡。產品註解總行數只減不增，合併時由程式比對；要加一行就先刪一行沒用的。
