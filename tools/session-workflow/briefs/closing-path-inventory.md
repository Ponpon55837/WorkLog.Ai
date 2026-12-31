# 盤點：已結案的未結項 → 結案工作 → 驗證結果（#745）

規則模型：無新規則（這是設計與審查的原文，規則由任務書與處置定）
例外：無

結論：資料夠用，也不必多查一趟資料庫，但「誰結的」現在有兩套選事件的規則。匯入後兩套會對同一筆說出不同的人，所以要先合成一份，再加結案工作。另外，既有規則會指向已作廢的工作，和本卡的不變式不合，需要主會話裁定。

基準：d4876f8f65ce3cfea4990a5358d7d61d0c417d2f
執行用的程式：w-nd 現有的 dist（12-31 02:34 建置）。該工作樹的 HEAD 是 0b956711c，也就是基準的前一個提交。兩者的差異只在 apps/mcp 三檔、文件與測試的文字；本報告讀的 storage、web、core 檔案相同。
重現腳本與輸出：exp/（run.mjs→out1.txt、imp.mjs→out2.txt、back.mjs→out3.txt、back2.mjs→out4.txt、cost.mjs→out5.txt、key.mjs、more.mjs；最後兩個沒有存輸出檔）。資料全是合成的。

## 1. 出口清單

搜尋範圍是 `packages/*/src` 與 `apps/*/src`，不含測試與文件。「事件」指 outstanding_item_events 裡讓它成為現在狀態的那一列。

| # | 出口（檔案:行） | 誰看得到 | 現在說什麼 | 資料來源 | 要加結案工作時多讀什麼 |
|---|---|---|---|---|---|
| E1 | `GET /api/outstanding-items`（routes/outstanding-items.ts:12；outstanding-item-service.ts list/page） | 網頁、桌面 | status 加 closedBy 分類，不說是哪一筆 | CLOSED_BY_SQL（:183） | 同一個事件的 actor，再用主鍵讀一次 sessions |
| E2 | `work_list_outstanding_items`（server.ts:1369、agentOutstandingItem :387） | Agent | 同上 | 同一服務的 walk | 同上，另占回應字數（第 5 節） |
| E3 | 單筆與批次改狀態的回應（outstanding-item-service.ts:820、:860） | 網頁 | 改完後的項目，含 closedBy | 同 E1 | 同 E1，欄位會自動跟著 |
| E4 | `closedBy` 篩選與全選 ids（:534、walk ids） | 網頁「隱藏來源更新時移除」 | 依分類過濾 | 同一段 SQL 放在 WHERE | 不必多讀；規則若改，過濾要一起變 |
| E5 | 工作詳情 `nextStepStatuses`（store.ts:2239、:869） | 網頁、桌面、複製出的 Markdown | 只有狀態字串；superseded 另寫「由後來的工作結案」；completed 不說誰結的 | CLOSED_BY_SQL | 型別是字串列舉，放不下工作，要改形狀 |
| E6 | 決定的 `followUp.parts[].closedBySession`（query/decision-follow-up.ts:103） | REST 的決定清單與工作詳情 | 編號加標題，沒有完成時間與驗證 | partsOf 選的事件 | 同一列 sessions 多取兩欄 |
| E7 | `work_list_decisions`（decision-list.ts:35） | Agent | 只留 open 與 unknown 的部分。做完的部分整個拿掉，所以 done 的結案工作看不到 | E6 | 不必多讀，是呈現時丟掉的 |
| E8 | `work_get_session`（session-agent-read-service.ts:233） | Agent | nextSteps 原文，**完全不說現在的狀態**（store.ts:2238 註解明寫；out5 實測 false） | sessionRecords | 要多讀整份 nextStepStatuses |
| E9 | 整理請求的已結案清單（OutstandingCleanupPanel.vue:366） | 網頁 | 判定、理由、現在是否又打開 | proposals | 整理沒有 actor，但有證據工作（第 2 節 W6） |
| E10 | `work_resolve_outstanding_items` 與 finalize 回條（batch-receipt.ts:161；outstanding-item-service.ts:1181） | Agent | resolved、alreadyApplied 的數量 | 「這筆工作以前結過」的事件，不看現在狀態 | 見反例 R3 |
| E11 | 匯出 JSON | 使用者、另一台電腦 | 事件原列，含 actor_session_id | 原表 | 不必 |

只讀待處理、不會說「已結案」的出口：context 與 related（related-pending.ts:225）、工作清單 openItems（pendingForSessions）、檔案歷史（file-history-service.ts:561、:725、:748）、報告（report-works-repository.ts:90）、線（thread-reads.ts:78）、提醒（attention-items.ts:154 起）、決定清單的 sessionOpenItemCount（session-decision-list.ts:144）、整理請求的 context。它們只要結案就不再列出，不受本卡影響。知識與知識頁沒有讀未結項狀態的地方。

### 命中分類
- `closedBy|closed_by|ClosedBy`：59 處。讀出：service 15（含 E1 到 E5）、decision-follow-up 1（E6）。REST 參數 2、schema 6、core 型別 4。網頁 23：api 2、CleanupPanel 1、ItemsBox 7、Reader 2、語系 6、store 4、status 1。同字首但不是結案者：finalize-first-write 2、membership 2、item-sets 2、transfer 2（closedByLeaving 等）。合計 16+12+23+8=59。
- `nextStepStatus|NextStepStatus|nextStepNote`：35 處，全是 E5：storage 4、core 3、網頁 28。
- `closedBySession|followUpSql|readFollowUp|followUpLevelSql`：13 處，全是 E6 與其篩選、計數。
- `followUp` 在 apps/web/src：**0 處**。網頁收到決定的後續狀態，但沒有畫出來。
- storage 內兩張表的名稱共 214 處：遷移與綱要 75、匯入匯出約 62、刪除 6、遮蔽與版本 5、其餘為上表讀取與第 2 節寫入，以及工具名稱字串（context-recall-service 5、context-pending-column 1）。逐檔計數來自 `git grep -c`；「約 62」是把 project-data-* 各檔相加，沒有逐行讀。

## 2. 寫入清單

moveItem（:404）是一般寫入的共同入口；整理審核自己寫一份相同規則（cleanup-service:918-957）。兩者都讓事件時間等於項目的 updated_at，而且至少比前一次多 1 毫秒。

| # | 寫入點 | source | actor_session_id | 備註 |
|---|---|---|---|---|
| W1 | finalize 帶 resolved／superseded（:1260） | agent | 結案工作 | 事件時間取該工作的 completedAt |
| W2 | work_resolve_outstanding_items（:1260） | agent | 結案工作，可以是來源自己（只限 completed） | 事件時間取呼叫當下 |
| W3 | Agent 改來源的 nextSteps（:958） | agent | **來源工作自己** | not_needed；放回時重開 |
| W4 | 使用者在網頁改工作內容（:958） | web | **來源工作自己**，但其實是人做的 | 不能把 actor 當成結案工作 |
| W5 | 網頁單筆或批次改狀態（:812、:856） | web | 空 | 含重開 |
| W6 | 整理審核 | agent | 空 | cleanup_proposal_id 有值；證據工作 0 到 10 筆在 proposal_evidence |
| W7 | 新增項目（:977）、遷移回填（migrations :1047、:1678）、匯入補列 | agent/web/migration | W7 新增＝來源；其餘空 | 只寫 pending，不會結案 |
| W8 | 匯入 | 照檔案 | 照檔案 | 事件一律加入；項目列依策略決定，因此兩者會分開 |
| W9 | 匯入後保留選擇（item-sets:364） | 無事件 | 無 | 只把 updated_at 往後推最小一格 |
| W10 | 永久刪除結案工作 | 無事件 | 留下編號，但工作已不在 | 來源被刪則項目與事件一起消失 |

**「最後一個事件」不等於「現在狀態」的情況**（都已實測）
- merge（預設策略）：檔案裡的項目已結案，本機仍 pending。事件進來了，列沒有變（key.mjs；out3「same key」）。
- 兩台各自結案：本機那次較早且留下，後面有另一台較晚的事件（out2、out3）。
- newer-wins 且使用者選較早的一份：最後一個事件是 not_needed，現在是 completed（out4「local」）。

重開後再結不會分開：兩套規則都答最後結案的 B（out1 第 5 項）。

## 3. 已有的規則

| | closedBy（service :183） | closedBySession（decision-follow-up :26-37） |
|---|---|---|
| 選哪個事件 | to_status＝現在狀態，時間最晚、id 最大 | 同左，**再加 created_at ≤ 項目 updated_at** |
| 匯入後輸的一方較晚 | 選到輸的一方 | 選到現在狀態的那一方 |
| 結案工作作廢或刪除 | 照樣說 later_session | 狀態變 unknown、原因 voided |
| 作廢的工作 | 不涉及 | **仍附上編號與標題**；刪除的才不附 |
| 使用者在網頁改清單（W4） | user | 不附工作；狀態為 dropped |
| 整理審核 | cleanup_review | 不附工作 |
| 來源自己做完 | **later_session** | 附來源自己；自述完成 |
| 事件找不到 | 不附欄位 | unknown |

**能不能只留一份：能。** 選事件的部分只差一個上界，而有上界的才對。可以只留一個「讓它成為現在狀態的事件」片段：

> 結案事件 = 同一項目中，to_status = 現在狀態且 created_at ≤ updated_at 的事件裡，(created_at, id) 最大的那一個

它走 idx_outstanding_item_events_item，由新往舊找，遇到第一個符合的就停。closedBy 分類與結案工作都從這一列推出。決定的狀態分級（open、voided、replaced）是另一層，可以照舊。改了上界後，E1 到 E5 的 closedBy 與 `closedBy` 篩選在匯入過的資料上會變，這是修正。

## 4. 邊界（實際結果）

| 情況 | 清單 closedBy | 決定裡的答案 | 依據 |
|---|---|---|---|
| 結案工作作廢 | later_session | unknown／voided，仍指向該工作 | out1 #2 |
| 結案工作永久刪除 | later_session | unknown／voided，不附工作 | out1 #3 |
| 別的專案的工作來結 | 被擋：other_project，維持 pending | 同 | out1 #9 |
| 比來源早的工作來結 | 被擋：not_earlier | 同 | out1 #13 |
| 結案工作的驗證 failed、in_progress、not_run | 可以結案，completed／later_session | 未另測 | out1 #6 |
| 執行狀態「進行中」 | 試送 in_progress、blocked、failed，存下來都是 completed。finalize 過才能結案（讀碼 :1088） | 同 | out1 #6b |
| 自己結自己（completed） | later_session，畫面寫「由後來的工作結案」，**不對** | done，指向來源自己 | out1 #4 |
| 自己從清單拿掉 | source_session | unknown／dropped，指向來源自己 | out1 #7 |
| 網頁編輯拿掉 | user | unknown／dropped，不附工作 | out1 #7b |
| 同一刻多筆 | 單機不會發生（至少差 1 毫秒）。兩台匯入後可能同時刻，由隨機 id 決定；三台答案一致，但和本機原本的結案者可能不同 | 同 | out3「two sessions」：here 原為 A，匯入後答 B |
| 匯入後編號 | **不重配**：同一個 idempotency key 的兩筆工作以各自編號並存，actor 仍指對 | 同 | key.mjs |
| 專案編號不同、資料夾相同 | 項目與工作都歸到本機的專案，仍指對 | 同 | out3 末項 |
| 暫停或忽略的專案 | 指定專案時 skipped，全部專案時 0 筆，工作詳情沒有回傳 | skipped | out1 #10 |
| 來源工作作廢 | 不在清單 | 不在清單；詳情仍列狀態 | out1 #12 |
| 後面接三筆工作 | 各自指到真正結案的那筆 | 同（讀事件） | more.mjs |

作廢的工作 Agent 仍讀得到，帶 voided 標記（out1 #2b）。所以「讀不到」只適用於已刪除；作廢的是「讀得到但不算數」。

驗證狀態要讀結案工作的現值：把 B 從 failed 更正為 passed 後，項目列沒有變（more.mjs）。抄一份就會過期。完成時間與結案時間也是兩件事：W2 的工作可能早就完成，之後才結案（out1 #5 的 B 完成日是 01-08，事件是 12-31）。

## 5. 成本

合成資料：600 筆工作、1,198 筆已完成項目，標題約 56 字元，Node 24.24.0（out5）。

| | 現在 | 多讀結案工作 |
|---|---|---|
| 查詢次數 | 一頁 1 次讀取加 1 次計數 | 併進現有子查詢則多 0 次；分開讀則每頁多 1 次 |
| 每列查找 | 事件索引 1 次 | 再加 sessions 主鍵 1 次 |
| 20 筆的時間中位數 | 0.64 ms | 分開讀約 +0.03 ms |
| 100 筆的時間中位數 | 0.99 ms | 分開讀約 +0.15 ms |
| 每列大小 | 約 525 字元 | +202 字元（編號、標題、完成時間、驗證） |

- 任務書寫 20 到 500 筆，實際 REST 一頁上限是 100：網址帶 500 會被 schema 拒絕（schema:662），直接呼叫服務則縮成 100。
- 時間是分開讀的那種寫法。併進子查詢的時間沒有量。
- Agent 一頁上限 24,000 字元，現在實得 63 筆。以同樣資料估算（估算器對現況答 64）：

| 放法 | 每頁筆數 | 差 |
|---|---|---|
| 每筆直接放 | 41 | 約少 36% |
| 放進該頁現有的 sessions 字典，項目只帶編號 | 52 | 約少 19% |

  這份資料裡，前一筆的結案工作就是下一筆的來源，對字典有利；結案工作分散時會更少。不會漏：總數仍是真實筆數，其餘由游標接著讀。pending 清單沒有結案工作，不受影響。

## 6. 畫面現況與可放的位置

| 畫面 | 現在 | 可放的位置 |
|---|---|---|
| 未結項清單（OutstandingItemsBox.vue:553） | later_session 或 source_session 才有標籤；使用者、整理審核、遷移不寫 | 該標籤，或第二行「專案 · 來源標題」旁 |
| 閱讀面板（OutstandingReader.vue:101） | 狀態下一行灰字，同一句話；下方「來源」有摘要與開啟按鈕 | 「來源」段旁另一段，沿用開啟工作的按鈕 |
| 工作詳情的後續事項（NextStepStatusLabel.vue） | 狀態標籤；只有 superseded 多一句「由後來的工作結案」；completed 沒有說誰結的 | 該句的位置 |
| 複製 Markdown（session-markdown.ts:23） | 與上同 | 同一句後面 |
| 決定區塊（SessionDecisions.vue） | 不顯示後續狀態（followUp 0 命中） | 目前沒有位置，要新增 |
| 桌面 | 與網頁同一份畫面；apps/desktop 除測試外沒有相關命中 | 同網頁 |

## 四問
- **根因**：根因是「讓它成為現在狀態的事件」沒有唯一的定義，不是少一個欄位。只加欄位會把匯入後的錯誤說得更具體。
- **同類**：已追 closedBy、nextStepStatus、closedBySession、actor_session_id 與兩張表的所有命中，並往上追到 REST、MCP、網頁。同類問題是 E10（依舊事件說已結案）與 E8（只給原文）。
- **公式**：可以，見第 3 節；一個索引查找，不必存新欄位。
- **測試**：沒有動任何測試或產品檔。

## 主張分級
- 實測：第 4 節全部（「讀碼」標示的除外）、第 5 節的時間、大小、63 筆、第 2 節三種分開的情況、E8、R1 到 R4。
- 讀碼：出口與寫入清單、兩套規則的差異、畫面現況、暫停專案以外的權限檢查。
- 推論：41 與 52 筆（用實際項目重新裝填估算，不是改產品後量的）；合成一份後 closedBy 篩選會跟著修正。

## 反例嘗試
- **R1 同一筆，兩個出口說不同的人（成立）**：本機由工作 A 結案，另一台稍後由使用者結案，用預設 merge 匯入。清單說 user，決定說 Work Aclose；第三台也一樣（out3 第 1 項）。改用 newer-wins 時檔案那份勝出，兩邊一致（out4）。
- **R2 自己做完卻說是後來的工作（成立）**：out1 #4。core 的型別註解承認這個分類，但畫面文字對使用者不正確。加上結案工作後會出現「由後來的工作結案：來源自己」。
- **R3 回條說已結案，其實是待處理（成立，既有問題，不在本卡範圍）**：A 結案 → 重開 → B 結案 → 重開 → A 再結一次，得到 alreadyApplied 與 duplicate，項目仍是 pending（out1 #5b2）。原因是 transitionedByActorSession 只看以前結過，不看現在狀態。
- **R4 既有規則指向作廢的工作（成立）**：out1 #2。
- **不成立**：匯入後編號重配、跨專案結案、單機同一刻兩個事件、重開後指回第一次的結案者，都沒有做出錯誤。
- 與前例研究相比沒有不合；「驗證讀來源現在的值」由 more.mjs 支持。

## 要主會話裁定
1. 作廢的結案工作：沿用現在的「指向它並標明已作廢」，或不指向。#745 寫「照既有規則」與「不指到讀不到的工作」，兩句對作廢的情況可能得出不同做法。
2. 整理審核結案：沒有單一結案工作，只有 0 到 10 筆證據。照實說「整理審核」，或另列證據。
3. E8：Agent 讀來源工作時看不到後續事項已結案。#745 的第一項只寫「未結項的讀取回應」，是否包含這裡。

## 未查
- 併進子查詢的時間與讀取量帳本；只量了分開讀。
- 大量資料（數萬筆以上）、Node 26、真實資料。
- 整理審核加匯入、暫停後匯入、三台以上輪流匯入。
- 實際開網頁或桌面看畫面，只讀程式。
- inv 區塊的指令已在 w-nd 的 HEAD 逐列跑過；沒有跑 inv-refresh.sh，因為它會另寫一個檔案。

```inv
I1	59	git grep -nE 'closedBy|closed_by|ClosedBy' HEAD -- ':(glob)packages/*/src/**' ':(glob)apps/*/src/**'
I2	35	git grep -nE 'nextStepStatus|NextStepStatus|nextStepNote' HEAD -- ':(glob)packages/*/src/**' ':(glob)apps/*/src/**'
I3	13	git grep -nE 'closedBySession|followUpSql|readFollowUp|followUpLevelSql' HEAD -- ':(glob)packages/*/src/**' ':(glob)apps/*/src/**'
I4	19	git grep -n 'actor_session_id' HEAD -- ':(glob)packages/*/src/**' ':(glob)apps/*/src/**'
I5	14	git grep -nE 'UPDATE outstanding_items|INTO outstanding_items|INTO outstanding_item_events' HEAD -- ':(glob)packages/*/src/**' ':(glob)apps/*/src/**'
I6	214	git grep -nE 'outstanding_items|outstanding_item_events' HEAD -- ':(glob)packages/storage/src/**'
I7	10	git grep -nE 'moveItem\(|appendEvent\(|insertEvent\.run' HEAD -- ':(glob)packages/storage/src/**'
I8	0	git grep -n 'followUp' HEAD -- ':(glob)apps/web/src/**'
```
