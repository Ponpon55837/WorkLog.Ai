# 回查第 3 組：網頁清單與更新（recheck-3 第 1 輪）

規則模型：無新規則（這是審查報告，只記發現，不定規則）
例外：無

結論：五份任務書做了的部分沒有找到錯；放寬一層後找到 7 處同類沒處理，沒有會弄丟資料的。最該先修的三件都是「看起來確定其實不對」：待確認決策第 201 筆起看不到也沒說、常改的檔案把上限 50 說成「共 50 筆」、含非英文大寫的字搜尋一律回 0 筆。
回查結論：H 0 M 3 L 4｜漏掉的同類 7

基準樹 e688ef71c（只讀，結束時 `git status` 仍乾淨）。重現腳本：recheck3/r1.mjs 到 r5.mjs，全部合成資料，Node 26.15.1，走 REST 或 Agent 入口。
注意：基準樹不含 nav-no-count（`git merge-base --is-ancestor 0422ed9bc HEAD` 不成立），那一份看的是提交 ab1703fa2。

## 總表

| 任務書 | 放寬後看的搜尋（命中數） | 已處理 | 不適用 | 漏了 |
|---|---|---|---|---|
| web-approved-rest | 上限常數 31、寫死的 limit 20、`page.title` 13、`dateQuery()` 8、`busy`／useDialogSave 13 | 規則 100、審查 20、五份「載入更多」、日期、三個視窗 | 見各節 | 4（M1、M2、L3、L4） |
| live-refresh | useQuery 88、手動放進快取 17、迴圈讀取 8 | refresh 逐一走過快取裡的每個查詢（讀碼） | 見該節 | 1（L2） |
| list-inputs | 未結項條件 15、undetermined 23 | 全部同一個條件 | 見該節 | 0 |
| decision-list | SQL LOWER 與 JS includes 17 | 分詞同一份 | 見該節 | 2（M3、L1） |
| nav-no-count | 第幾筆共幾筆 13、UiCounter 8 | 導覽與「今天」 | 見該節 | 0（M2 也違反它第 6 點，不重複計） |

命中數是行數（含宣告與註解），不是問題數。沒逐一看完的寫在「未查」。

## 1 web-approved-rest
1. 不變式：每份清單看得到的筆數加「還有幾筆」等於真正總數。放寬到：待確認、Agent 已審、關聯頁、整理面板；預設頁標題的其他出口；其他視窗。
```
grep -rnE "(const|let) [A-Za-z_]*(LIMIT|Limit|MAX|SHOWN|BATCH|PAGE|preview|PREVIEW)[A-Za-z_]* ?= ?[0-9]+" apps/web/src   → 31
grep -rnE "limit: ?[0-9A-Za-z]" stores components composables views                                                    → 20
```
2. 命中：
   - 漏了：stores/session-decisions.ts:16 的 200（M1）、stores/hotspots.ts:39 的 50（M2）、整理面板兩份頁碼清單（L4）、刪除知識頁的標題（L3）。
   - 已處理：stores/knowledge.ts 規則、stores/every-page.ts 審查請求（讀到完）；時間軸與報告清單有續讀。
   - 不適用：報告的 8 筆預覽，template 另有「總數大於 8」的分支；作廢影響 50 筆另帶真正總數；匯入紀錄 10 筆帶 hasOlder；專案刪除紀錄沒有上限；工作 Markdown 的 20 個檔案會寫還有幾個；「今天完成」6 筆滿了會說明。
   - 視窗：其他視窗儲存中關閉鈕是停用的，存好自己關、失敗留著，結果和裁定相同，不算漏。
   - 日期：10 個 REST 路徑與 4 個 Agent 操作送 2026-02-31（r2.mjs）。9 個 REST 路徑回 400，3 個 Agent 操作說明日期不存在；`/api/usage/projects` 與 work_list_outstanding_items 沒有這個參數。
3. 兩份規則：待確認分頁的總數來自 `/api/knowledge/waiting`，列來自 `/api/session-decisions`（上限 200）。筆數一致（都是 262），列不完整，見 M1。
4. 「單點」不成立：第 2 項只列了三個檔，同一種寫死上限還在另外兩個 store。

## 2 live-refresh
1. 不變式：最後一次通知之後必有一次之後才開始、而且會完成的讀取。放寬到：不經查詢快取、自己迴圈翻頁的讀取。
```
grep -rnE "do \{|while \(|for \(;;\)" --include=*.ts apps/web/src/stores apps/web/src/composables   → 8
grep -rnE "setQueryData|placeAnswer" apps/web/src                                                    → 17
```
2. 命中：
   - 漏了：stores/attention.ts:161 snoozeSource（L2）。
   - 已處理：useCursorPages.ts:125（被拒就用新的第一頁重來）；工作詳情手動放進快取前先比版本（cached-records.ts `newest`）。
   - 不適用：outstanding-items.ts:162 依 id 走，寫入不會移動位置；threads.ts:279 被拒時會說明，不會默默少。
   - 已由交件者列在未查、還沒有卡：knowledge-pages.ts:235 的等待迴圈，見「未查」。
3. 同一份狀態：資料版本由資料庫觸發器寫，網頁只讀。沒有第二份規則。
4. 任務書沒寫單點。它的「不動：寫入路徑」仍成立。

## 3 list-inputs
1. 不變式：篩選列出的每一筆都符合條件，筆數等於真的筆數，算不出就說算不出。放寬到：所有算「還有未結項」的地方。
```
grep -rnE "status = .pending." packages/storage/src --include=*.ts | grep -E "\bi\."   → 15
grep -rnE "undetermined" packages/*/src apps/*/src                                      → 23
```
2. 命中：看過的都是「項目狀態為待處理」同一個條件，只差是否另查作廢與追蹤。r2.mjs 對一筆工作比對決定清單的未結項數與資料庫，都是 2。`undetermined` 在 storage 只有兩處算數（knowledge-undetermined.ts、knowledge-page-waiting.ts／reminders.ts），沒有固定值；AttentionFacts.vue 會顯示。漏了 0。
3. 合成資料裡，決定清單、它的 pendingCount、待確認分頁、今天、Agent 審查五處對待確認決策說的一樣，作廢的那筆都沒算（r3.mjs）。
4. 任務書沒寫單點。

## 4 decision-list
1. 不變式：列出的正好是符合條件的決定，總數等於全部讀完的筆數。放寬到：同一份分詞規則的其他清單，以及不走這份規則的搜尋。
```
grep -rnE "LOWER\(|toLowerCase\(\)\.includes" packages/storage/src --include=*.ts   → 17
```
2. 命中：漏了 M3（五份清單同一個根）與 L1（脈絡、報告證據）。不適用：知識頁搜尋與 work_recall 有自己的切詞，兩邊折疊相同；r2.mjs 的 recall 找得到同一個字。常改的檔案用路徑專用的折疊鍵。
3. 兩份規則：查詢字用 JS 折小寫，資料用 SQLite LOWER 折小寫，兩者只在英文字母一致。這就是 M3。
4. 任務書說「條件只寫一份」：分詞是一份，折大小寫不是。

## 5 nav-no-count（看 ab1703fa2）
1. 不變式：導覽只有圖示與名稱。放寬到：App 圖示角標，以及第 6 點「共 n 筆」要等於真正總數的其他閱讀區。
```
grep -rnE "attention\.position|:total=" --include=*.vue apps/web/src                         → 13
grep -rn "setBadge\|badgeCount\|setTitle(" apps/desktop packages/desktop-core/src            → 0
git grep -nE "layout.knowledgeCounted|badgeValues|nav-badges" ab1703fa2 -- apps tests .claude docs → 0
```
2. 命中：常改的檔案（M2）與 Agent 已審（M1 的後半）說的總數是已載入的筆數。未結項與知識條目用伺服器總數；知識頁一次讀完。
3. 「今天」的總數和清單底部同一個值，沒有第二份規則。
4. 「單點」對導覽數字成立；對第 6 點不成立，見 M2。

## 漏掉的

### M1 待確認決策第 201 筆起看不到，畫面沒說
- 使用者遇到：待確認有 262 個決策，清單只有最新 200 個，沒有「載入更多」，也沒有「還有 62 筆」。閱讀區寫的總數含全部，往下走到第 200 個決策就跳到別的群組。「Agent 已處理」更糟：閱讀區的總數就是已載入的筆數，第 201 筆起在這個畫面沒有辦法讀到。
- 重現（r1.mjs、r4.mjs）：
```
status=pending&limit=200        → items 200，pendingCount 262，total 262，completeness partial
status=agent_reviewed&limit=200 → items 200，total 224，completeness partial（224 筆經 Agent 審查入口送出）
```
- 位置（讀碼）：stores/session-decisions.ts:16；KnowledgePending.vue:431 的 more() 對 decisions 回 undefined；:217 agentView 用 entries.length（候選與知識還有後續頁時也一樣少算）；:470 只有網址指名的決策找不到時才提到只載入幾筆。
- 補得回來：可以。待確認的處理掉前面的就會補上；已審的可由 Agent 或 REST 讀。
- 最小修法：用現有 useCursorPages 續讀（後端 decision-list 已有游標與總數），標題寫真正總數；agentView 的總數改用三份伺服器總數相加；刪掉 200 常數與使用說明第 226 行「一次最多顯示 200 筆」。
- 來源：200 筆上限 1.7.36 就有（v1.7.36 待確認的標題有真正筆數）；後端續讀是這次做好的，網頁沒接。

### M2 常改的檔案把上限說成總數
- 使用者遇到：改過 120 個檔案，清單標題的數字是 50，閱讀區寫「第 1 筆，共 50 筆」，走到底就停，沒有說還有 70 個。
- 重現（r3.mjs）：24 筆工作、120 個檔案。
```
/api/insights/hotspots?groupBy=file&limit=50  → 50 筆，completeness complete，沒有 total
同上 limit=100                                → 100 筆，completeness 也沒有說還有
```
- 位置：HotspotsBoard.vue:78 與標題的 UiCounter 都用 hotspots.length；stores/hotspots.ts:39。後端只回前 limit 筆，卻標 complete，所以直接讀 REST 的人也看不出來。
- 補得回來：可以，用檔名搜尋或縮小期間。
- 最小修法：回應加 total（排名時已經算過全部路徑，數一次即可；成本要量），標題與「共 n 筆」用它；要不要續讀另外決定。只改字不改數字不符合使用者 12-26 的裁定（ruling-web-lists.md 8d、8e）。
- 來源：標題的 50 在 1.7.36 就有；「共 50 筆」是新介面加的。

### M3 含非英文大寫的字，照原文貼上也搜尋不到
- 使用者或 Agent 遇到：工作標題是「Исправить Überlauf ÄNDERUNG」，把「Исправить」整個貼進搜尋，回 0 筆而且沒有任何提示。Agent 會據此說沒有這筆工作。
- 重現（r2.mjs；r3.mjs 是對照）：
```
工作 Исправить／исправить／ÄNDERUNG／Überlauf／überlauf → 全部 0
決定 ВЫБРАТЬ、Öl → 0（REST 與 Agent 都是）；未結項 ПРОВЕРИТЬ、Ölstand → 0；知識 ПРАВИЛО、Ärger → 0
對照：標題本來就全小寫的「исправить überlauf」→ 1；「MiXeD Ascii」搜 mixed、MIXED → 1
對照：脈絡、報告證據、work_recall 用同一個字 → 找得到
```
- 原因：core 的 parseListSearchTerms 用 JS toLowerCase，資料端用 SQLite LOWER，後者只折英文字母（knowledge-repository.ts:490 的註解自己寫了）。所以資料裡只要有非英文大寫，查詢字永遠對不上。
- 影響：中文與英文沒有事；德、法、俄、希臘等文字會中。文件只說「不分英文大小寫」，沒說原樣貼上也找不到。
- 補得回來：資料沒壞，修好就找得到。
- 最小修法：兩邊用同一個折疊。小改是查詢字也只折 A 到 Z，原樣貼上就找得到，不必重建索引；網頁標色（highlight.ts、session-match.ts）要跟著。要做到真的不分大小寫，得在寫入索引時用同一個函式，並重建 session_text。測試：同一字串存入再搜尋必須命中，字母表含非英文大寫。
- 來源：工作與知識 1.7.36 就有；決定與未結項的搜尋是這次新加的，照抄同一個寫法。

### L1 脈絡與報告證據的搜尋不拆詞
- 使用者遇到：「login page」找得到，「page login」、多一個空格或加引號就 0 筆；同一句在工作歷程都有 1 筆。
- 重現（r1.mjs）：脈絡 1／0／0／0，工作歷程 1／1／1／1；報告證據「login page」1、「page login」0。
- 位置：session-threads.ts:521、567；report-source-evidence.ts:150。REST 文件寫明脈絡是子字串，所以是規則不一致，不是違反文件。
- 最小修法：兩處改用 parseListSearchTerms，每個字詞都要在。來源：證據 1.7.36 就有；脈絡是 1.8.0 新的。

### L2 待確認分頁按「稍後提醒」，寫入夾在翻頁中間就失敗
- 使用者遇到：同一專案同一種提醒超過 50 則、要延後的那則排在後面、剛好又有寫入時，出現載入失敗。再按一次通常會好。
- 重現（r5.mjs，逐字搬 snoozeSource 的迴圈走 REST，82 則）：沒有寫入，第 2 頁找到；兩頁之間寫一筆，得到 `invalid_cursor data_changed`，這支函式會丟出 attention.loadFailed。
- 補得回來：可以，什麼都沒寫入。最小修法：被拒就從第一頁重找，次數設上限；或讓端點能直接用來源編號找一則。來源：這次的新介面。

### L3 英文介面刪除預設知識頁，確認視窗仍是中文標題
- 使用者遇到：頁面標題是英文，按刪除後，不能復原的確認視窗與完成通知寫「架構與慣例」。
- 位置（讀碼，沒有開瀏覽器）：stores/knowledge-pages.ts:316、332 直接用 page.title；其他顯示處用 knowledgePageTitle。KnowledgePageRequestDialog.vue:52 的通知也直接用，但那是使用者自己填的標題，不算。
- 編輯視窗用存下的中文標題是刻意的（knowledge-page-words.ts 註解），不算漏。
- 最小修法：兩處套 knowledgePageTitle(page.title, page.slug)。來源：第 3 項漏掉的出口。

### L4 整理未結項的兩份清單還是頁碼
- 任務書乙批點名 OutstandingCleanupPanel 兩處，也說頁碼那一套最後要整套刪除；現在兩份仍用 UiPagination（:357、:470），client.ts 的 pageInfo 也還在。回報沒提到這兩處沒做。
- 筆數是真的，選「全部」超過 100 筆時會說，所以沒有東西默默不見。
- 最小修法：換成 GrowingListFoot 後刪掉頁碼元件；若決定保留，把裁定寫下來。來源：這次沒做完。

## 四問
- 根因：M1、M2 是「已載入的筆數」被當成總數；M3 是同一件事有兩個折疊函式。
- 同類：搜尋指令在各節，都附命中數。
- 公式：顯示的總數＝伺服器對同一條件的計數；折疊要滿足 fold(查詢)＝fold(資料)，用同一個函式。
- 動測試：沒有，這輪不改產品與測試。

## 主張分級
- 實測：M1 與 M2 的 REST 數字、M3、L1、L2 的端點行為、日期 14 條、五個讀者的 262。
- 讀碼：M1 與 M2 畫面怎麼顯示、L3、L4、各節「不適用」的判斷。都沒有開瀏覽器確認。
- 推論：L2 在真實使用中多常發生；M3 影響多少使用者；M2 加 total 的成本。

## 反例嘗試
- 懷疑待確認決策在各處筆數不同：262 五處一致，不成立。
- 懷疑還沒做的未結項有第二種算法：看過的條件相同，不成立。
- 懷疑 M3 只是索引還沒跟上：啟動索引整理並等常改的檔案回報完成後再搜，仍是 0；決定清單根本不走索引，也是 0。
- 懷疑手動放進快取的舊詳情會蓋掉新的：有版本比較，不成立。
- 常改的檔案第一次只得到 3 筆，是因為合成的每筆工作改了 30 個檔案；改成每筆 5 個檔案後重做才採用。

## 未查
- knowledge-pages.ts:235：寫入不停時，從搜尋打開知識頁可能一直等不到結束。交件者自己列過，沒有卡；我只讀碼，沒有重現。建議開卡。
- Agent 已審的候選與知識兩群：只讀碼確認閱讀區總數用已載入筆數，沒有造出超過一頁的資料。
- 88 個 useQuery 與 107 個直接呼叫沒有逐一讀，只看了迴圈翻頁與手動放進快取的。
- 匯入交接檔預覽、補資料預覽的截斷提示，只看到有條件分支，沒核對文字與數字。
- 還原、升級、桌面 App 沒有實際跑；桌面只搜過角標。
- nav-no-count 只看提交內容，沒有在合併後的樹上看過。
- 三張已在處理的任務書（human-text-kept、stale-write、import-link-ends）涵蓋的，沒有重找。
