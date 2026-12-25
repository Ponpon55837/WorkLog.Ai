# 每頁的動作與資訊清單（重塑時的核對底稿）

基準：`2f5c64f963bdede52e8a00074f71c10a40d1add1`。用法：重塑後逐列打勾，每一列都要找得到，可以換位置或外觀，不能消失。

- **常用** 是推測，不是使用統計：高＝幾乎每次打開都會用；中＝每週會用；低＝偶爾或出事才用。
- 「重試」按鈕各頁都有，只在載入失敗時出現，統一列在「共用」。
- 每個元件的完整動作與行號在 [`actions-by-component.md`](actions-by-component.md)。
- 標「⚠」的是資料不完整、失敗或尚未確認的提示，重塑時必須保留。

## 0. 共用：每頁都有

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| S1 | 前往九個頁面，附未處理數量（數量可能標「至少」） | 左側欄；窄畫面由選單鈕打開 | `AppSidebar` | 高 |
| S2 | 打開命令選單：搜尋工作、知識、頁面，切主題與語言 | 頁首；`Ctrl`/`⌘`+`K` | `AppHeader`、`CommandPalette` | 高 |
| S3 | 切換介面語言 | 頁首 | `AppHeader` | 低 |
| S4 | 切換深淺色（使用者已決定拿掉） | 頁首 | `AppHeader` | 低 |
| S5 | 重新整理 | 頁首 | `AppHeader` | 中 |
| S6 | 回首頁（標誌）、跳至主要內容（鍵盤） | 頁首 | `AppHeader`、`AppShell` | 低 |
| S7 | 快捷鍵：`g` 接 `d s o r k g p u y` 換頁、`/` 跳到搜尋框 | 全域 | `useHotkeys` | 低 |
| S8 | 資訊：本機優先、授權閘門已啟用、程式與資料庫版本 | 頁首、側欄底 | `AppHeader`、`AppSidebar` | 低 |
| S9 | ⚠ 無法連線到 API、載入失敗與「重試」 | 內容上方或各區塊 | `App`、各區塊 | 出事才用 |
| S10 | 長清單自己捲動、分頁、每頁筆數 | 清單底部 | `VirtualList`、`UiPagination` | 中 |
| S11 | 面板：拖曳或方向鍵調寬度、雙擊還原、`Esc` 關閉 | 右側面板左緣 | `UiSidePanel` | 低 |
| S12 | 網址會記住分頁、篩選、搜尋與打開的紀錄 | 網址列 | 路由 | 中 |

## 1. 首頁 `/dashboard`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| D1 | 前往本週報告、全部 Sessions | 標題右側 | `DashboardView` | 中 |
| D2 | 首次使用四步驟：加入專案、設為記錄中、連接 Agent、第一筆工作；含查看狀態、複製安裝命令、複製 Agent 指令 | 最上方，還沒有記錄中專案或完成的工作時才有 | `FirstRunChecklist` | 只在開始時高 |
| D3 | 近 53 週熱度圖、總數、最忙的一天；點一天開當日報告，方向鍵移動 | 第一屏上方 | `ActivityHeatmap` | 低 |
| D4 | 需要處理清單：標題、來源、專案、時間、件數、原因 | 熱度圖下方；沒有項目時移到下面 | `AttentionBox`、`AttentionItemRow` | 高 |
| D5 | 篩選：顯示中或已延後／隱藏、專案、類型 | 清單右上 | `AttentionBox` | 中 |
| D6 | 前往處理 | 每列右側 | `AttentionItemRow` | 高 |
| D7 | 直接確認或拒絕 Agent 決策 | 決策類的列 | `AttentionItemRow` | 高 |
| D8 | 延後、隱藏、恢復提醒 | 每列的提醒設定 | `AttentionItemRow` | 中 |
| D9 | 展開同組前幾筆 | 分組列 | `AttentionBox` | 中 |
| D10 | ⚠ 只檢查了部分資料、某來源載入失敗、已延後筆數、合併為幾列；附「前往查看全部」 | 清單上方與下方 | `AttentionBox` | 出事才用 |
| D11 | 本週的循環：記錄、沉澱、修正 | 中段 | `DashboardCycle` | 低 |
| D12 | 四個數字：本週完成（含與上週比較、八週走勢、累計）、本週驗證分布、記錄中專案、待處理 | 中段 | `UiStatCard`、`VerificationBreakdown` | 中 |
| D13 | 點「待處理」數字捲到需要處理 | 數字卡 | `DashboardView` | 低 |
| D14 | 本週洞察一句話，連到本週報告、全部工作、專案報告、驗證結果 | 下段 | `DashboardInsights` | 低 |
| D15 | 最近完成的工作；點開詳情；查看全部 | 下段左 | `SessionRow` | 高 |
| D16 | 專案狀態：名稱、路徑、最後寫入、狀態；管理 | 下段右 | `DashboardView` | 低 |

## 2. 工作歷程 `/sessions`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| W1 | 分頁：工作歷程、未結項（附數量） | 標題下 | `SessionsView` | 中 |
| W2 | 搜尋標題、摘要、事件 | 分頁下 | `SessionsView` | 高 |
| W3 | 篩選：專案、Agent、日期、是否含作廢 | 清單右上 | `ProjectFilterMenu`、`UiDateRangeMenu` | 中 |
| W4 | 看到與移除目前篩選、全部清除 | 清單上方 | `UiFilterChips` | 中 |
| W5 | 按日分組，附當日筆數與通過、失敗小計 | 清單 | `SessionsView` | 高 |
| W6 | 每列：時間、驗證狀態、標題、第一項成果、專案、分支（與來源）、Agent、新增知識數、檔案數、作廢、完成後更新時間 | 清單 | `SessionRow` | 高 |
| W7 | 搜尋時標出符合的字，並說明符合哪一欄 | 每列 | `SessionRow` | 中 |
| W8 | 點列打開詳情 | 每列 | `SessionRow` | 高 |
| W9 | ⚠ 有幾筆紀錄超過單筆搜尋上限而未搜尋 | 清單上方 | `SessionsView` | 出事才用 |

## 3. 工作詳情（右側面板，任何頁都能打開）

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| E1 | 上一筆、下一筆（`K`、`J`），目前位置與總數（⚠ 可能標「至少」） | 頁首、頁尾 | `SessionPanelHeader`、`SessionPanel` | 高 |
| E2 | 編輯工作：標題、五段摘要、驗證、遮蔽敏感字 | 頁首圖示 → 對話框 | `SessionSummaryEditorDialog` | 低 |
| E3 | 作廢（先列出受影響的知識頁與報告）；已作廢時還原或永久刪除 | 頁首圖示；提示列 | `RecordVoidDialog`、`SessionVoidImpact` | 低 |
| E4 | 複製連結、複製為 Markdown | 頁首圖示 | `SessionPanelHeader` | 中 |
| E5 | 驗證狀態、編號、專案、檔案數、是否作廢 | 頁首標籤 | `SessionPanelHeader` | 高 |
| E6 | 摘要；⚠ 已遮蔽幾處敏感資訊 | 內容最上方 | `SessionPanelSummary` | 高 |
| E7 | 專案與路徑、Agent 與模型、開始、完成、耗時、最後更新、執行狀態 | 摘要下 | `SessionPanelSummary` | 低 |
| E8 | 驗證摘要；⚠ 未驗證範圍，並說明是完成當時的範圍 | 摘要下 | `SessionPanelSummary` | 高 |
| E9 | 五段：成果、範圍、決策、驗證、狀態／未結項；⚠ 沒有五段摘要時說明 | 中段 | `WorkSummarySections` | 高 |
| E10 | 變更檔案，可在編輯器開啟；⚠ 不代表 Git 提交 | 收合區 | `ChangedFileList` | 高 |
| E11 | Git 分支、提交、來源連結 | 收合區 | `SessionPanelActivity` | 中 |
| E12 | 圖表：看圖、看原始碼、作廢、還原 | 收合區 | `SessionDiagram` | 低 |
| E13 | 圖表閱讀：放大、縮小、適合畫面、原始尺寸、模組全貌、選群組與路徑、節點資訊、直接關係、展開；複製與下載原始碼 | 全螢幕閱讀 | `ArchitectureDiagram`、`DiagramSource`、`SessionDiagramPanel` | 低 |
| E14 | 證據清單；標示錯誤、還原 | 收合區 | `SessionPanelActivity` | 中 |
| E15 | 決策與來源；⚠ 已不在摘要中的決策 | 收合區 | `SessionPanelActivity` | 中 |
| E16 | 產生的知識 | 收合區 | `SessionPanelActivity` | 中 |
| E17 | 關聯工作：新增（搜尋並選關係）、移除、打開、載入更多 | 收合區 | `SessionLinkDialog` | 低 |
| E18 | 可能相關的工作；⚠ 只是提示、可能不完整 | 收合區 | `RelatedWorkBox` | 低 |
| E19 | 事件、Handoff 快照、驗證修改紀錄、作廢紀錄 | 收合區 | `SessionPanelActivity` | 低 |
| E20 | 哪些 Agent 讀過這筆工作 | 最底 | `SessionAgentReads` | 低 |

## 4. 未結項 `/sessions/outstanding`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| O1 | 篩選：專案、狀態、結案方式、來源日期；移除與清除 | 清單右上 | `OutstandingItemsBox` | 中 |
| O2 | 每列：內容、來源工作（可打開）、專案、時間、狀態、結案理由 | 清單 | `OutstandingItemsBox` | 高 |
| O3 | 標記完成、不再需要、重新開啟 | 每列右側 | `OutstandingItemsBox` | 高 |
| O4 | 勾選、選本頁、選全部符合的、批次完成、批次不再需要、清除選取 | 清單上方 | `UiSelectionBar` | 中 |
| O5 | 整理未結項：選專案、建立請求、複製給 Agent 的話、取消、看請求進度 | 右側面板 | `OutstandingCleanupPanel` | 低 |
| O6 | 檢查 Agent 結案的項目：理由、來源、證據；逐項或批次重新開啟 | 同一面板 | `OutstandingCleanupPanel` | 低 |

## 5. 知識 `/knowledge`

### 5.1 待確認決策 `/knowledge/decisions`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| K1 | 四個分頁與數量：決策、候選、知識、知識頁 | 標題下 | `KnowledgeView` | 高 |
| K2 | 切換「待確認」與「由 Agent 處理」 | 清單右上 | `AgentReviewFilter` | 中 |
| K3 | 每列：決策、專案、時間、來源工作（可打開）；⚠ 已不在摘要中 | 清單 | `AgentDecisionReviewBox` | 高 |
| K4 | 確認、拒絕、更多（存成知識） | 每列右側 | `AgentDecisionReviewBox` | 高 |
| K5 | 勾選與批次確認、拒絕 | 清單上方 | `UiSelectionBar` | 中 |
| K6 | Agent 的處理結果與理由；推翻 | 「由 Agent 處理」 | `AgentReviewVerdict` | 中 |
| K7 | 請 Agent 處理某專案：建立請求、複製那句話、取消、看進度與受影響的知識頁；⚠ 超過上限未納入 | 右欄 | `AgentReviewRequestBox`、`AgentHandoffNotice` | 中 |

### 5.2 候選 `/knowledge/candidates`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| K8 | 每列：內容、類型、依據、適用路徑、提出時間；⚠ 相似紀錄與相似度，由你決定 | 清單 | `KnowledgeCandidatesBox` | 中 |
| K9 | 接受、修改後接受、拒絕、開來源工作、開相似的知識 | 每列 | `KnowledgeCandidatesBox`、`KnowledgeCandidateEditorDialog` | 中 |
| K10 | 請 Agent 整理候選：選專案、停止、還有幾筆值得整理 | 清單右上與提示 | `KnowledgeCandidatesBox` | 低 |

### 5.3 知識 `/knowledge/list`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| K11 | 搜尋標題、內容、標籤、參考 | 分頁下 | `KnowledgeView` | 高 |
| K12 | 篩選：是否由 Agent 處理、專案、類型、專案慣例、狀態；移除與清除 | 清單上方 | `KnowledgeView` | 中 |
| K13 | 每列：標題、類型、第一行內容、專案、更新、確認有效時間、是否為專案慣例 | 清單 | `KnowledgeRow` | 高 |
| K14 | ⚠ 可能過時與原因、有工作回報不成立、這次沒完成過時檢查 | 每列 | `KnowledgeRow` | 高 |
| K15 | 確認與推翻次數；點開看是哪些工作 | 每列 | `KnowledgeRow` → `KnowledgeHistoryPanel` | 中 |
| K16 | 展開全文、標籤、適用路徑 | 每列 | `KnowledgeRow` | 高 |
| K17 | 更多：編輯、確認仍有效、設為或取消專案慣例、變更歷史、封存或恢復 | 每列的選單 | `KnowledgeRow`、`KnowledgeEditorDialog` | 中 |
| K18 | 更多：查看來源工作、查看造成過時的工作 | 每列的選單 | `KnowledgeRow` | 高，但藏得深 |
| K19 | 變更歷史：確認與推翻紀錄、每次變更前後；載入更早 | 右側面板 | `KnowledgeHistoryPanel` | 低 |
| K20 | 類型分布 | 右欄 | `KnowledgeKindOverview` | 低 |
| K21 | ⚠ 未搜尋的筆數、未完成過時檢查的筆數 | 清單上方 | `KnowledgeView` | 出事才用 |
| K22 | 由 Agent 處理過的知識：結果、理由、被誰取代、推翻 | 切換後的清單 | `AgentKnowledgeReviewBox`、`AgentReviewVerdict` | 中 |

### 5.4 知識頁 `/knowledge/pages`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| K23 | 篩選專案、狀態 | 清單右上 | `KnowledgePagesBox` | 中 |
| K24 | 每列：頁名、專案、版本、更新與檢查位置；⚠ 有新資料、來源需要核對、快到上限 | 清單 | `KnowledgePagesBox` | 高 |
| K25 | 查看、要求更新（或建立） | 每列右側 | `KnowledgePagesBox` | 高 |
| K26 | 自訂知識頁：選專案、頁名、段落、說明 | 對話框 | `KnowledgePageRequestDialog` | 低 |
| K27 | 閱讀全文，每段附來源工作（可打開） | 右側面板 | `KnowledgePagePanel`、`KnowledgePageSources` | 高 |
| K28 | 要求更新、手動編輯、與上一版比較、刪除 | 面板頁首 | `KnowledgePagePanel`、`KnowledgePageDiff` | 中 |
| K29 | 版本紀錄：看舊版、回到目前版、載入更早 | 面板底 | `KnowledgePagePanel` | 低 |
| K30 | 編輯：改標題與段落、新增與移除段落、儲存成新版 | 對話框 | `KnowledgePageEditorDialog` | 低 |
| K31 | ⚠ 編輯衝突：看最新版、留我的或用最新的、複製或還原草稿 | 對話框 | `KnowledgePageLatestValue` | 出事才用 |
| K32 | ⚠ 字數接近或超過上限 | 面板與對話框 | `KnowledgePageLimitNotice` | 出事才用 |

## 6. 工作圖譜 `/graph`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| G1 | 分頁：關係圖、時間軸、熱點 | 標題下 | `GraphView` | 中 |
| G2 | 關係圖：搜尋節點、選專案、選類型、更新、載入更多、清除搜尋 | 工具列 | `GraphView` | 中 |
| G3 | 顯示設定：顯示量、載入上限、是否顯示推導關係 | 展開區 | `GraphView` | 低 |
| G4 | 節點與關係數、圖例；⚠ 只載入部分、畫面省略幾個節點 | 圖上下 | `GraphView` | 低 |
| G5 | 點節點看內容：來源專案、關係數、關聯紀錄 | 圖與側面板 | `GraphCanvas`、`GraphNodePanel` | 中 |
| G6 | 從節點打開工作、知識、專案；找出兩點關聯 | 側面板 | `GraphNodePanel` | 中 |
| G7 | 時間軸：選專案、期間、圖或清單、縮放、顯示整段、點一天放大、點工作打開、載入較早；⚠ 只顯示最新部分 | 分頁內容 | `GraphTimelineBox` | 低 |
| G8 | 熱點：選專案、期間、依檔案或目錄 | 清單右上 | `GraphHotspotsBox` | 中 |
| G9 | 熱點每列：路徑、修改次數、失敗與未執行數、比例長條、最後修改、最近 5 筆工作 | 清單 | `HotspotList` | 中 |
| G10 | 打開某檔案的全部工作（狀態、日期），載入更多 | 右側面板 | `HotspotSessionsPanel` | 高 |

## 7. 工作報告 `/reports`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| R1 | 選日、週、月、季、年、自訂；選日期 | 標題下 | `ReportsView` | 高 |
| R2 | 選專案 | 同列 | `ProjectFilterMenu` | 中 |
| R3 | 複製基本報告：預覽、複製、下載 | 同列 → 對話框 | `ReportCopyButton` | 高 |
| R4 | 匯出 Markdown、JSON | 同列 | `ReportsView` | 低 |
| R5 | 六個分頁：總覽、工作、趨勢、風險、原始紀錄、證據 | 下一列 | `ReportsView` | 中 |
| R6 | ⚠ 報告或比較期間超過 200 筆，只涵蓋部分 | 內容上方 | `ReportsView` | 出事才用 |
| R7 | 總覽：AI 整理的標題、摘要、段落與來源數 | 總覽 | `SynthesisCard`、`SynthesisPresentation`、`SynthesisBlock` | 高 |
| R8 | 請 Agent 整理、重試、重新產生、取消；⚠ 舊版仍保留、時區不同 | 總覽 | `SynthesisCard` | 中 |
| R9 | 複製目前整理版 | 總覽 | `ReportCopyButton` | 高 |
| R10 | 段落：置頂、隱藏、還原、編輯文字；還原全部 | 總覽 | `SynthesisPresentation`、`ReportBlockEditor` | 低 |
| R11 | ⚠ 編輯衝突：載入最新比較、套用草稿 | 編輯區 | `ReportBlockEditor` | 出事才用 |
| R12 | 整理的歷史版本、人工修改紀錄；移除版本 | 收合區 | `SynthesisCard`、`SynthesisPresentation` | 低 |
| R13 | 看某段的來源工作 | 每段 | `SynthesisBlock` | 高 |
| R14 | 數字與上期比較、驗證分布 | 總覽 | `ReportOverviewPanel` | 中 |
| R15 | 期間分布、最忙的一段、專案占比、當日工作、查看全部 | 總覽 | `ReportPeriodBreakdown` | 低 |
| R16 | 工作：主要完成事項、驗證狀態、跨期工作；點開詳情 | 分頁 | `ReportWorkPanel` | 中 |
| R17 | 趨勢：每期工作與事件數（圖與表）、專案分布 | 分頁 | `ReportTrendPanel` | 低 |
| R18 | 風險：資料型風險、待確認決策、決策事件；點開來源 | 分頁 | `ReportRisksPanel` | 中 |
| R19 | 原始紀錄；點開詳情 | 分頁 | `ReportRawRecordsPanel` | 低 |
| R20 | 證據：搜尋、依類型篩選、點開來源 | 分頁 | `ReportEvidencePanel` | 低 |

## 8. 用量 `/usage`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| U1 | 選專案、全部、整組共用資料夾 | 左欄 | `UsageControls` | 中 |
| U2 | 選 7 天、30 天、自訂起訖 | 左欄 | `UsageControls` | 中 |
| U3 | 手動加入或移除資料夾 | 左欄收合區 | `UsageControls` | 低 |
| U4 | 掃描用量 | 左欄底 | `UsageControls` | 高 |
| U5 | 複製給 Agent：預覽、複製 | 標題右側 → 對話框 | `UsageView` | 低 |
| U6 | 主要用量、輪次、對話、工具呼叫、本產品占比、快取 | 主區上方 | `UsageSummary` | 高 |
| U7 | 五小時區段：剩餘時間、比例、每分鐘用量 | 主區右上 | `UsageBlockCard` | 中 |
| U8 | 共用資料夾的對話；⚠ 是否計入總計 | 主區 | `UsageShared` | 低 |
| U9 | 每日趨勢、用量組成 | 主區 | `UsageTrend`、`UsageComposition` | 中 |
| U10 | 依模型、對話、本產品操作、其他工具細分 | 主區下方 | `UsageBreakdowns` | 低 |
| U11 | ⚠ 部分專案或對話無法完整讀取 | 主區上方 | `UsageView` | 出事才用 |

## 9. 專案 `/projects`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| P1 | 加入專案：名稱、資料夾（可挑選） | 標題右側 → 對話框 | `AddProjectDialog` | 低，但第一次必用 |
| P2 | 五個分頁：清單、回補、匯入、備份、刪除紀錄 | 標題下 | `ProjectsView` | 低 |
| P3 | 「預設拒絕」說明，可關閉 | 清單上方 | `ProjectsView` | 低 |
| P4 | 每列：名稱、路徑、狀態、說明、最後寫入；⚠ 不在這台電腦、無法確認資料夾、沒有可讀取的 Git | 清單 | `ProjectsView` | 中 |
| P5 | 改狀態：未註冊、記錄中、暫停 | 每列 | `ProjectsView` | 中 |
| P6 | 重新指定位置 | 每列 | `ProjectsView` | 低 |
| P7 | 設定 Git 來源：資料夾、跟隨 worktree、解除 | 每列圖示 → 對話框 | `ProjectGitSourceDialog` | 低 |
| P8 | 設定儲存庫網址；點網址打開 | 每列圖示 → 對話框 | `ProjectRepositoryDialog` | 低 |
| P9 | 永久刪除：輸入名稱確認；⚠ 備份仍保留資料，連到備份 | 每列圖示 → 對話框 | `DeleteProjectDialog` | 低 |
| P10 | 回補：選專案、掃描缺口、請 Agent 回補、重建、取消、點開工作；⚠ 不自行猜測 | 分頁 | `MetadataBackfillSection` | 低 |
| P11 | 匯入舊紀錄：預覽、全選、清除、匯入 | 分頁 → 對話框 | `HandoffImportDialog` | 低 |
| P12 | 備份：立即備份、重新整理、刪除備份 | 分頁 | `BackupSection` | 中 |
| P13 | 匯出 JSON（全部或單一專案）、匯出資料庫 | 分頁 | `BackupSection` | 低 |
| P14 | 匯入：選檔、範圍、合併策略、預覽、指定新位置、確認、改用較新者、放棄；⚠ 衝突與明細 | 分頁 | `BackupSection` | 低 |
| P15 | 用指令還原的步驟，可複製 | 分頁收合區 | `BackupSection` | 低 |
| P16 | 刪除紀錄：時間、編號、各類筆數 | 分頁 | `ProjectDeletionAuditSection` | 低 |

## 10. 系統狀態 `/system-status`

| 編號 | 動作或資訊 | 位置 | 元件 | 常用 |
|---|---|---|---|---|
| Y1 | 重新整理狀態 | 標題右側 | `SystemStatusView` | 中 |
| Y2 | 版本、資料庫大小、備份數、即時連線數 | 上方 | `SystemStatusView` | 低 |
| Y3 | 外觀主題（拿掉淺色後一併移除） | 個人偏好 | `SystemStatusView` | 低 |
| Y4 | 介面語言、用哪個編輯器開檔 | 個人偏好 | `SystemStatusView` | 低 |
| Y5 | 桌面 App：位址、改連接埠、設定 Agent | 只在桌面 App 內 | `SystemStatusView` | 低 |
| Y6 | Agent 連線：每個 Agent 的安裝狀態、可複製的指令 | 中段 | `SystemStatusView` | 中 |
| Y7 | 登入自動啟動、服務、資料庫與備份位置、維護資訊、MCP 連線 | 右欄 | `SystemStatusView` | 低 |
| Y8 | ⚠ 資料庫引擎版本有損毀風險、MCP 需要重連、磁碟類型不安全、多個路徑指向同一資料庫、升級暫停 | 上方或對應區塊 | `SystemStatusView` | 出事才用，不能漏 |
| Y9 | Agent 讀取紀錄：依專案與 Agent 篩選、各工具耗時與大小、打開被讀的工作 | 最底 | `AgentReadsBox` | 低 |
