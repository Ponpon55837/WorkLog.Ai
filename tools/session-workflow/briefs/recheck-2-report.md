# 回查第 2 組：Agent 讀到的數字與清單（recheck-2 第 1 輪，基準 e688ef71c）

規則模型：無新規則（這是審查報告，只記發現，不定規則）
例外：無

四份任務書自己列出的項目，抽查到的都有做；但「單點」把範圍寫小了。同樣的錯還留在 16 個地方。最該先修的三件：回補請求最多只收 500 筆，做完卻說「完成、剩 0 筆」；知識頁對完成時間相同的工作用隨機編號排先後，新工作會少算；報告的「工作結語與備註」把列出的 8 筆當成總數。都不會刪掉資料。多數在 1.7.36 就有。

回查結論：H 0 M 3 L 7｜漏掉的同類 16

樹 w-mb 只讀，結束時 `git status` 0 行。腳本與輸出在 recheck2（rN.mjs 與 rN.out），全部是合成資料，Node 24.24.0，經 MCP 或 HTTP 入口；大量資料用 store.finalizeSession 建立。

## 總表

單位是「位置」：一個畫面數字、一個欄位或一個入口。四份的找法不同，數字不能互比。

| 任務書 | 放寬後找到 | 已處理 | 不適用 | 漏了 |
|---|---|---|---|---|
| agent-totals | 31（網頁 `:count=….length` 30、建立回補請求 1） | 1 | 21（含備註 1，算在下一列） | 9 |
| agent-read-gaps | 34（有值的 JSON 欄位 24、版本欄位 `vv` 9 張表算 1、報告備註與決策各 1、回條的計數或清單 7） | 26 | 3 | 5 |
| small-gaps | 14（知識頁先後比較 10 行算 1、佇列種類 7、路徑寫法入口 4、存著的筆數 2） | 11 | 1 | 2 |
| total-skipped | 7（帶搜尋字或有單筆上限的讀取） | 5 | 2 | 0 |

回條那 7 個：matchingProjects、knowledgeToReview（漏了）；unreportedKnowledge、related／continued、cleanupRequestIds、unresolved（附真正的省略數）；privateTagWarnings.fields（不適用，見「反例嘗試」）。

## 一、agent-totals

| 問 | 答 |
|---|---|
| 1 不變式與放寬 | 「第一頁的總數＝同一組篩選全部讀完的筆數」。放寬到網頁與「建立請求」。`grep -rnE ':count="[^"]*\.length"' apps/web/src --include=*.vue` 30 行；`grep -rnE "firstPageTotal\|countedOnFirstPage\|searchedPageFields" packages/*/src apps/*/src` 22 行；`grep -rn "limit: 500" packages/storage/src` 3 行 |
| 2 每個命中 | 已處理 1：KnowledgePageHistory（還有更舊的就不顯示數字）。漏 9：M1、L1 七處、L2。不適用：使用者勾選數、一次讀完的清單（事件、證據、圖、備份等，讀碼） |
| 3 還有誰判斷 | 有兩份規則。同一個知識歷史面板裡，「回饋」用真正總數（knowledge.ts 的 knowledgeFeedbackTotal），「變更歷史」用已載入筆數 |
| 4 單點成立嗎 | 對 Agent 的 6 份清單成立；對「總數一律是真的數字」不成立 |

### M1　回補請求只收 500 筆，做完說剩 0 筆
- 遇到什麼：專案有 621 筆工作缺資料。Agent 建立請求，回條只說 500 筆，沒說還有 121 筆。全部補完後回條是「completed、remaining 0」，Agent 會告訴使用者補完了。
- 重現（r1 BACKFILL、r9）：
```
預覽 total 621 → 建立請求 sourceSessionCount 500（沒有其他欄位）
補 500 筆後 {"request":{"status":"completed"},"remaining":0} → 再預覽 still missing 121
```
- 工具說明寫 "covering the current gaps"，沒提上限。網頁寫「其餘工作會由 Agent 分頁檢查」（zh-TW.json:1323），超過 500 筆時是錯的。
- 位置：metadata-backfill-service.ts:508。`preview.truncated` 已經算出來，沒有用。這個 500 是寫死的數字，所以「視窗登記」的檢查也抓不到。
- 同類的另外兩種請求都有說：審查請求回 omittedCount，整理請求超過就拒絕。
- 補得回來：可以。再掃一次、再建一筆；網頁完成後的句子有提到重新掃描，Agent 的回條沒有。
- 最小修法：建立的回條加「沒收進來幾筆」＝缺口總數 − 收進的筆數（總數 followUpScan 已經算了）；完成的回條也帶現在還缺幾筆；改掉網頁那句；常數取名並登記。
- 以前就有（1.7.36 同樣 `limit: 500`）。

### L1　網頁七處把「已載入筆數」當總數
| 畫面 | 實際 → 顯示 | 證據 |
|---|---|---|
| 工作詳情「關聯的工作」（SessionPanelLinks.vue:38） | 132 → 50 | r12 |
| 知識「變更歷史」（KnowledgeRecordHistory.vue:131） | 122 → 100 | r8 |
| 報告調整歷程（SynthesisPresentation.vue:187） | 25 → 20 | r8 |
| 熱點清單（HotspotsBoard.vue:149） | 70 → 50，API 也沒說還有 | r7 |
| 「缺資料的工作」標題（MetadataBackfillSection.vue:123） | 621 → 50，同一框下方另有 621 | r1 |
| 用量「依對話」（UsageBreakdowns.vue:102） | 最多 20 | 讀碼 usage-response.ts:92 |
| 用量「其他工具」（UsageBreakdowns.vue:173） | 最多 20 | 讀碼 usage-response.ts:79 |

「實際 → 顯示」是 API 回的筆數加上元件讀碼，沒有開瀏覽器。前三處底下有「載入更多」，數字會隨按下變大。
- 最小修法：第一頁附真正總數，沿用同一個計數；還沒有總數的先不顯示數字（KnowledgePageHistory 已這樣做）。
- card-exact-totals-ui 只列寫著「至少」的八處，沒有這七處。
- 以前就有：熱點、調整歷程、用量在 1.7.36 相同；其餘三處沒有逐一對舊版。

### L2　報告整理的舊版本，超過 20 版就看不到
- 同一期存 25 版，網頁讀到 20 版，標題寫 20，沒有「載入更多」，回應也沒有任何欄位說還有；最舊 5 版打不開也刪不掉（r8）。
- 位置：report-synthesis-service.ts:1261（預設 20）；reports.ts:217 沒帶 limit。資料還在，REST 帶 limit=100 讀得到。
- 最小修法：這份清單用游標分頁並附總數。以前就有。

## 二、agent-read-gaps

| 問 | 答 |
|---|---|
| 1 不變式與放寬 | 「名稱說的就是內容；數字是真正總數；清單變短說得出還有多少；一筆壞資料不拖垮整個查詢」。放寬到所有回條、匯出、網頁、寫入。`grep -rnE "\.slice\(0, *[A-Za-z_0-9.]+" packages/storage/src` 184 行（逐行看過有沒有附數量）；`grep -rnE "JSON\.parse\(" packages/storage/src` 75 行；另外把 33 個有值的 JSON 欄位逐一弄壞，跑 Agent 與網頁讀取（r3） |
| 2 每個命中 | 已處理 26：21 個 JSON 欄位弄壞後讀取全過、4 份回條清單、決策總數。不適用 3：兩個欄位資料庫本身拒絕壞 JSON、privateTagWarnings。漏 5：M2、L3、L4、L5、L6（`vv` 在 9 張表，算同一處；讀取全過，寫入失敗） |
| 3 還有誰判斷 | 備註有四個讀者（Agent、REST、Markdown、網頁），都來自 newestNotes，所以一起錯。壞 JSON：before_json 壞了當空的，after_json 壞了整個失敗，同一個函式兩種規則 |
| 4 單點成立嗎 | 不成立。第 1 項改名後，新的 `notes` 自己就違反同一條不變式 |

### M2　「工作結語與備註」把 8 當總數
- 遇到什麼：一個月有 20 則備註，網頁標題寫 8，匯出的 Markdown 只列 8 則，JSON 匯出也是 8 則，都沒說還有 12 則。同一份報告的決策有總數，旁邊的備註沒有。
- 重現（r1 NOTES、r2 MD）：備註事件 20 → Agent 8、REST 8、Markdown 該段 8 行、JSON 匯出 8；Agent 的 budgetOmitted 是空的。
- 位置：report-service.ts:258、:676；ReportRisksPanel.vue:141；report-builder.ts:145。
- 雲端回報有寫「notes 仍只給最新 8 則，沒有總數」，但沒有變成卡片。工具說明有寫 "the newest 8"，所以 Agent 知道有上限，不知道還有幾則；網頁與匯出的人兩件都不知道。
- 補得回來：可以，備註都在各工作裡。
- 最小修法：`notes` 改成 `{ total, items }`，和 decisions 同形；匯出列全部，或寫「共 n 則，列最新 8 則」。
- 「只給 8 則」以前就有；舊網頁也用列出筆數。`notes` 這個名稱與欄位是這次改出來的。

### L3　可能指的是哪個專案：8 個符合，說 5 個
- 重現（r1 MATCH）：登錄 8 個資料夾都叫 gate 的專案，從另一個 gate 保存 → 回條 `matchingProjects: 5`；work_get_project_status 列 5 個，沒有 matchingProjectsOmitted。
- 說明寫 "matchingProjects counts registered projects possibly meant"。數字是先截到 5 筆再數（project-repository.ts:138、matching-projects.ts:21）。使用者要的那個可能不在 5 個裡。
- 最小修法：matchRegisteredRoots 本來就算出全部，回傳時多帶總數，兩處共用。
- 截到 5 以前就有；「把它當計數」是 1.8.0 回條改版（bd00145d0）加的。

### L4　這次讓 8 條知識變成可能過時，只說 3 條
- 重現（r13）：8 條知識都點名 src/z.ts，完成一筆改到它的工作 → knowledgeToReview 只有 3 個 id，沒有 omitted，也沒有 partial。
- 工具說明說清單會用 omitted 表示沒列出的；同一張回條的 unreportedKnowledge 有真正總數。
- 位置：knowledge-review-hint.ts:119，湊滿 3 筆就停，所以不知道總數。
- 補得回來：之後讀取仍會標示可能過時。
- 最小修法：湊滿後繼續數，不再讀文字；或湊滿時標 partial。以前就有上限 3。

### L5　一筆壞的稽核紀錄，讓整條知識的歷史打不開
- 重現（r4）：歷史有好幾筆，弄壞其中一筆的 after_json → 網頁 500，Agent view full 拋出 "has an invalid after snapshot"；view current 正常。
- 位置：session-record-codecs.ts:926。
- 只有檔案受損或手動改過才會發生。最小修法：那一筆標示「內容讀不到」，其餘照列。以前就有。

### L6　版本欄位壞掉的列，再也改不動
- 重現（r4）：把 `vv` 弄壞後，改標題、作廢、改知識、勾未結項全部失敗（malformed JSON 或 500）；讀取正常。
- 位置：row-versions.ts:20 的 NEXT_VERSION_SQL 沒防壞 JSON，欄位也沒有 json_valid 限制。雲端回報的「未查」正是這一項。
- 只有受損時發生。最小修法：不是有效 JSON 時當成沒有版本，從這次寫入重新開始；合併時會不會因此選錯邊，要先看規則模型。這是 1.8.0 新欄位。

## 三、small-gaps

| 問 | 答 |
|---|---|
| 1 不變式與放寬 | 十二件各自獨立，放寬了 1、2、3、4、6、7 六件：沒人讀的不寫；路徑做兩次等於做一次；來源要寫明；刪檔先核對；分子分母同一集合；同一毫秒有先後。`grep -rnE "\bid (>\|>=\|<\|<=) \?" packages/storage/src/knowledge-page*.ts` 10 行；`grep -rnE "completed_at *(<=?\|>=?)" packages/storage/src` 45 行；`grep -rnE "item_count\|itemCount" packages/storage/src` 17 行；刪檔函式 53 行 |
| 2 每個命中 | 佇列：觸發器只剩 7 種，都有讀者（q.out）。來源預設值：搜尋 0 命中。存著的筆數：兩種請求都改成現算。路徑：變更檔案、檔案歷史會解析或拒絕 `..`；appliesTo 沒有（L7）；交接檔選取不適用。先後：未結項與工作清單用寫入順序，知識頁用隨機編號（M3）。刪檔 53 行只看過清單，沒有逐一重現 |
| 3 還有誰判斷 | 「同一時間誰先」有兩份規則：(completed_at, walk_seq) 與 (completed_at, id)。「路徑怎麼算同一個」對 `..` 有三種做法 |
| 4 單點成立嗎 | 任務書沒寫「單點」，是逐件清單；第 2、7 件的理由套到別處也成立，當時沒放寬 |

### M3　知識頁：完成時間相同的新工作，有些不算新的
- 遇到什麼：交接檔只寫日期時，匯入後完成時間一律是當天 12:00，所以同一天的檔案時間都相同。知識頁更新後再匯入同一天的 12 個檔，頁面說有 9 到 11 筆新工作，每次不同，應該是 12。
- 重現（r10，經 work_import_handoffs，三次）：new count 10、11、9；其餘 2、1、3 筆進了 `confirmedUnrelated`。直接寫入（r6）：同一時間 12 筆只算到一部分；時間錯開 1 秒時是 12。
- 原因：涵蓋位置比 (completed_at, id)，id 是隨機的。編號較小的被當成「以前的工作晚到」，只有和引用來源共用檔案或關聯才列出，否則略過。
- 誰知道：Agent 的 notes 說有幾筆不相關、沒列出；網頁只看到較小的數字。
- 補得回來：資料都在；但存下一版後不會再提醒，要自己想到去找。評 M 而不是 H 是因為這點與 notes。
- 位置：knowledge-page-service.ts:436、2465、2923、2995、3024、3691，knowledge-page-progress.ts:418，knowledge-page-reminders.ts:232，knowledge-page-export.ts:143，projector/knowledge-page-state.ts:94。
- 最小修法：涵蓋位置改用 (completed_at, walk_seq)，和未結項同一條全序。匯出匯入只帶工作 id，walk_seq 每台不同，要用 id 查回；這一點要先設計，不能只換欄位。
- 比較規則以前就有；`confirmedUnrelated` 的說法是這次重整加的。

### L7　appliesTo 裡的 `..` 不會解析，也不會拒絕
- 重現（r7）：變更檔案 `src/x/../dotdot.ts` 存成 `src/dotdot.ts`；知識的 appliesTo `src/x/../first.ts` 照原樣存下、沒有警告，之後查 src/first.ts 找不到它（另外 5 種寫法都找得到）。work_get_context 的 paths 帶 `..` 時也比不到 src/first.ts，沒說；work_get_file_history 會明確拒絕。
- 補得回來：改 appliesTo 即可，但沒人知道它沒生效。
- 最小修法：appliesTo 與 context 的 paths 沿用 file_history 的檢查，有 `..` 就拒絕並說明。1.7.36 的比對函式也不解析 `..`。

## 四、total-skipped

| 問 | 答 |
|---|---|
| 1 不變式與放寬 | 「可以說查無 ⟺ 命中 0、已走完、沒查到 0」。`grep -rnE "overCap\|overBound" packages/storage/src apps/mcp/src apps/server/src`，加上搜尋索引的段落上限與知識頁搜尋的預算 |
| 2 每個命中 | 已處理 5：工作清單、知識清單、路徑比對（overCap）、搜尋索引超過 4,096 段（記 oversized，不說完整）、知識頁文字搜尋（預算用完回 partial，command-palette.ts:53 有讀）。不適用 2：未結項搜尋沒有單筆上限；網頁頁碼清單每筆都讀。漏 0 |
| 3 還有誰判斷 | 沒有第二份：兩份清單共用 searchedPageFields |
| 4 單點成立嗎 | 任務書沒寫「單點」，而且第 3 點就要求核對同類。範圍合適 |

## 根因與共同修法
- M1、M2、L1 到 L4 是同一個根因：先截短，再數長度；截短的那一層知道還有，卻沒往上交。公式：省略數 ＝ 同一條件的總數 − 列出數，由截短的那個函式一起回傳。
- 不要逐處補。可以讓截短的函式只回 `{ items, total }`（或 `{ items, more }`），不回裸陣列；網頁的 `:count` 就沒有長度可拿。
- 現有的視窗登記只認常數名稱（`*_LIMIT` 等），所以漏掉寫死的 500 與 `REPORT_NEWEST_NOTES`。它把 KNOWLEDGE_TO_REVIEW_LIMIT、MATCHING_PROJECT_LIMIT 分成「排名前幾名」，也就不要求附數量；但兩者的回條都當成清單或計數在說。

## 主張分級
- 實測：M1、M2（網頁標題除外）、M3、L2 到 L7、L1 前五列的 API 筆數、33 個 JSON 欄位、佇列種類。
- 讀碼：網頁元件顯示什麼、用量兩列、「不適用」各項、total-skipped 的五個已處理、184 行截短的分類、1.7.36 的對照。
- 推論：Agent 會因此告訴使用者補完了；使用者會把 8 當總數。沒有跑模型，也沒有量真實使用多常超過這些上限。

## 反例嘗試
原本懷疑、查過不成立：
- privateTagWarnings 先截 10 筆再算省略數：欄位名合併成少數幾個，11 個標記只有 2 個欄位名（r11），到不了 10。
- 請求涵蓋的工作被作廢後，提醒從首頁消失，Agent 仍列著請求（r9）：是既有裁定「來源工作作廢就不列」，1.7.36 相同，不算漏。刪掉一筆來源後 sourceSessionCount 仍是 4、可讀 3，它說的是建立當時的筆數。
- 規則並存超過 20 條時網頁只列 20 條、卻替全部背書：網頁會補讀其餘的（stores 的 readFork），不成立。
- 整理請求做完後分母過期：已改成現算。

想推翻自己的發現：
- M3 換成經正式匯入入口、連跑三次，仍少算；時間錯開就正確，所以原因是同一時間。
- M1 實際把 500 筆補完，確認最後一張回條真的說剩 0。

## 未查
- 沒有開瀏覽器；網頁數字由 API 筆數與元件讀碼推得。桌面 App 的對話框與終端機輸出只搜過，沒有執行。
- 還原、升級後的清單數字沒有另外跑。英文介面只確認共用同一個數字來源。
- small-gaps 的文字與文件（第 8 到 10 件）與測試（第 11、12 件）沒有往外放寬；第 5 件只看到匯出超限與清理超限各列前 20 筆並附總數。
- 刪檔的 53 行沒有逐一重現。
- 弄壞 JSON 的掃描沒有值的欄位沒測到（報告、請求、匯入紀錄等空表）；10 個讀取我打錯網址或參數，沒有涵蓋（名單在 r3.out 開頭）。寫入只測了工作、知識、未結項三張表。
- 1.7.36 只讀碼對照，沒有執行舊版。
- 三份處理中的任務書（human-text-kept、stale-write、import-link-ends）沒有涵蓋上面任何一件。
