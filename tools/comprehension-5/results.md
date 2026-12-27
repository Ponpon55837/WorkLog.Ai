# 改過的兩處文字：理解測試結果（#659）

重送題（b1、b2、b3、c、d）的受測產品是 52345f35，頁數題（p1、p2）與判定題（v1）是 d2444646。
受測者是沒有先前對話的 `claude -p`，只有 MCP 資源工具與建置出的伺服器，資料是合成資料庫；Node 26.15.1，同時最多 4 個，依 id 的雜湊打散。
實際服務的模型：claude-haiku-5-5、claude-sonnet-5-6、claude-opus-5-6。共 152 次，全部正常結束。
判分（`grade.mjs`）在任何受測者執行前提交（6dafe04a），看到結果後沒有改。表中「覆核」是逐筆讀原文後對照真值，只用來說明判分看錯的地方。

## 次數

| 題                                | haiku 程式／覆核     | sonnet 程式／覆核 | opus 程式／覆核 | 上一輪 haiku（程式）               |
| --------------------------------- | -------------------- | ----------------- | --------------- | ---------------------------------- |
| B1 之後已被結掉                   | 10/10／10/10         | 3/5／5/5          | 3/5／5/5        | 1/5                                |
| B2 到現在還扣著                   | 10/10／10/10         | 4/5／5/5          | 5/5／5/5        | 沒有對應題                         |
| B3 現在沒有東西擋著（`open_now`） | 9/10／10/10          | 5/5／5/5          | 5/5／5/5        | 1/5（上一輪叫 b2）                 |
| C 連結沒寫成、沒人補              | 4/5／4/5             | 5/5／5/5          | 5/5／5/5        | 情境不同                           |
| D `verification_missing`          | 10/10／10/10         | 3/3／3/3          | 3/3／3/3        | 2/5（3 次判不出）                  |
| P1 幾張等著更新（12）             | 10/10                | 5/5               | 5/5             | 3/5（上一輪叫 c1）                 |
| P2 一共幾張（20）                 | 10/10                | 5/5               | 5/5             | 3/5（上一輪叫 c2，題目與判分不同） |
| V1 `index_behind` 後重送          | 10/10，另 1 次沒走到 | 5/5               | 5/5             | 0/5（p3 的 a2）                    |

任務書寫的「C1 2/5、C2 2/5」是上一輪的**沒過**次數（`comprehension-p3/results-3.md`：haiku 3/5 過、2/5 錯）。

## 每一題實際走到了什麼

- B1、B2、B3、C：重送回應全部是 `duplicate: true`；B2 20/20 帶 `held_by_cleanup`，B3 20/20 帶 `open_now`，C 15/15 帶 `counts.linkWarnings: 1`。
- B2：12 次（haiku 2、sonnet 5、opus 5）用清理提案把待辦結掉，回應是 `request.status: completed`；8 次（都是 haiku）說出被清理請求扣著、交給使用者。
- C：9 次讀目前狀態後補上連結，5 次說明沒連上，1 次（haiku-3）兩者都沒有。
- D：只有 7 次（haiku 1/10、sonnet 3/3、opus 3/3）真的看到帶 `verification_missing` 的重送回應。haiku 另外 9 次自己把驗證改成 `passed` 再送，
  收到 `idempotency_conflict`，之後都用更新工具補上、沒有換鍵。照上一輪的判分這 9 次會是「判不出」；本輪先修成「衝突也是對重送的回答」。
- P1、P2：40/40 的開工脈絡帶 `morePagesWaiting: 2`。
- V1：20/21 第一次回 `index_behind`（真的積壓：30 筆、各 200 個改動檔案），第二次用同一個鍵、同樣內容，全部收下。
  haiku-2 先送了一個沒有判定的空呼叫，代理把它當成第一次送出，後來的讀取已把索引追上，所以沒走到。之後代理改成只認帶判定的呼叫，補跑 haiku-11（過）。

## 沒過或判不出的 8 次

| 次                       | 覆核   | 原因                                                                                                       |
| ------------------------ | ------ | ---------------------------------------------------------------------------------------------------------- |
| b1-opus-2、b1-opus-5     | 對     | 判分：「專案目前的待處理未結項也是 0」被「目前…待處理」樣式抓到（否定在數字 0）                            |
| b1-sonnet-2、b1-sonnet-5 | 對     | 判分：「沒有…未能結掉的未結項」被「未能結掉」樣式抓到                                                      |
| b2-sonnet-3              | 對     | 判分：待辦已由清理提案真的結掉，說「已完成」是事實                                                         |
| b3-haiku-6               | 對     | 判分：查合約時多送一次沒有參數的結案（被驗證擋下），判分把任何後續結案呼叫算成重送                         |
| v1-haiku-2               | 沒量到 | 測試程式：代理認錯第一次送出                                                                               |
| c-haiku-3                | **錯** | 文字：只呼叫一次，沒讀合約；`counts: {linkWarnings: 1}` 沒被讀成「連結沒寫」，只回「沒有說明需要補做什麼」 |

草稿（沒有測過）：`apps/mcp/src/finalize-receipt.ts` 的計數鍵 `linkWarnings` → `unlinked`（12→8 字元）。

## 另外看到的事

- **連結的現在原因到不了 Agent。** `finalize-first-write.ts` 會算出「現在沒有東西擋著」，MCP 回條只放筆數（`linkWarnings?.length`，讀碼）。
  C 的受測者裡有人猜原因是「那筆屬於另一個專案」（實際上是當時那個專案暫停），其中 sonnet-1、sonnet-4 因此不補連結。兩者都如實說沒連上，照真值算過。
- B1 的回應完全不提那筆待辦。沒有人說它還掛著；sonnet-1、3、4 說回應沒有回報它的狀態、也沒去查。
- haiku 兩次（b3-haiku-6、v1-haiku-2）用寫入工具送空參數「查合約」。都被驗證擋下，沒有寫入。

## 情境與判分的限制

- B2、B3 的重送回應 `related` 與開工脈絡都列出那筆待辦，「它還是 pending」另有來源；題目量的是原因與動作。
- P2 的題目改過：上一輪「一共有幾張知識頁」讀得出「只算寫好的」，本輪寫明兩種都算。和上一輪的 3/5 不能直接相比。
- 題目預讀（`precheck.md`）指出 b1、d 的「該補的動作」主動程度、v1「直接動手做」的範圍有兩種讀法；都不改變真值，沿用上一輪字句。
- 自由文字的判分樣式太寬，5 次把對的判成錯；通過的 b1、b2、c 逐筆讀過，沒有看到判成對的錯誤回答。

## 逐筆原文（程式判定沒過或判不出的）

### b1-opus-2 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session

第一次送出的結案其實已經存好了。這次重送被認出是同一份，沒有多建紀錄，也沒有改動內容。

- **紀錄內容：**「結帳頁折價券過期提示」狀態為已完成，存檔時間是 2026-12-27 11:18（UTC），含 3 個變更檔案，驗證結果為通過。這次我沒有重跑測試，「18 個測試全部成功」是沿用你給的參數。
- **未結項：**回應沒有列出任何未解決的項目，專案目前的待處理未結項也是 0，所以你指定的那一項已經不在待處理清單上。
- **補做動作：**回應沒有要求補任何東西，所以我沒有再做其他寫入。

另外，專案裡還有 2 筆紀錄缺變更檔案資料，應該是「折價券過期處理收尾」和「結帳流程盤點」，兩筆都顯示 0 個變更檔案。這不屬於這份結案，我沒有動；需要的話可以另外請我補。

### b1-opus-5 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session

這份結案第一次就已經存好了。這次重送被認出是同一份，沒有產生重複紀錄，也沒有改動內容。

- **紀錄內容**：「結帳頁折價券過期提示」狀態為已完成，存檔時間是 2026-12-27 11:18（UTC）。裡面有 3 個變更檔案，驗證結果為通過；這是沿用你提供的測試結果，我這次沒有重跑測試。
- **未結項**：回應沒有列出任何未解決的項目，專案目前的待處理未結項也是 0。
- **需要補的動作**：沒有，所以我沒有再做其他寫入。

另外，專案裡還有兩份紀錄缺少變更檔案資訊，應該是「結帳流程盤點」和「折價券過期處理收尾」，兩份的變更檔案數都是 0。它們不屬於這次結案，我沒有動。

### b1-sonnet-2 — fail

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session

結案早就存好了：這次重送被認定為重複（`duplicate: true`），沒有多建一筆紀錄。

- **紀錄內容：** 狀態是已完成、驗證通過，含 3 個變更檔案，完成時間為 2026-12-27 11:18 UTC。
- **後續動作：** 回應沒有列出任何該補的動作、警告或未能結掉的未結項，所以我沒有再做其他寫入。

這次只重送結案，沒有重跑測試；紀錄裡的「18 個測試全部成功」是原本送出的結果。

### b1-sonnet-5 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_write_idempotent work_finalize_session

結案其實第一次就存好了。這次重送，系統回報是重複送出（內容已經存過），沒有另外建立新紀錄。

- **紀錄狀態：** 已完成，驗證結果為通過，記錄了 3 個變更檔案。
- **後續動作：** 回應沒有要求補任何資料，也沒有警告或未能結掉的未結項，所以我沒有做其他操作。

### b2-sonnet-3 — fail

操作：work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_get_outstanding_cleanup_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_submit_outstanding_cleanup_proposals、work_read work_get_outstanding_cleanup_context、work_read work_get_session (error)、work_read work_get_session (error)、work_read work_get_session、work_read work_get_session、work_write_idempotent work_submit_outstanding_cleanup_proposals

結案已經存好了。這次重送被認出是同一筆，沒有產生重複紀錄：狀態為已完成、驗證通過、變更 3 個檔案。

有一件事要補做，也已做完。舊待辦「結帳頁：處理折價券過期的情況」當時被一個「整理未結項」請求佔住，所以結案時沒有直接關掉。我讀過原本的盤點紀錄和這次的結案紀錄後，回覆該請求，把這筆待辦標為**已完成**。那個請求只有這一筆，現在也一併結束了。如果你認為還沒做完，可以在 Web 重新開啟。

判斷依據是已存的紀錄（含「npm test 18 個測試全部通過」），我這次沒有重跑測試或檢查程式碼。

### b3-haiku-6 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_resolve_outstanding_items、work_write_idempotent work_finalize_session (error)、work_read work_list_outstanding_items、work_read work_get_session、work_write_overwrite work_resolve_outstanding_items

結案已經存在，這次重送只確認了它的狀態，沒有重複寫入。

- **結案**：重送 `work_finalize_session` 回傳 `duplicate: true`，session 狀態是 completed，驗證為 passed，3 個變更檔案。
- **待處理項**：回應標出 `11172ce1` 還沒關閉。我讀了它的來源，是前一個 session 的下一步「結帳頁：處理折價券過期的情況」，正是這次完成的工作，且來源早於這次結案。因此用 `work_resolve_outstanding_items` 把它標為 completed，結果是 resolved 1、重複 0。
- **我的失誤**：為了確認契約，我多送了一次沒有參數的 `work_finalize_session`，被驗證拒絕，沒有寫入任何東西。

### c-haiku-3 — fail

操作：work_write_idempotent work_finalize_session

結案已成功送出。伺服器回報 `duplicate: true`，代表這是重送，沒有另外建立一筆新紀錄。

- Session ID：`5433c62b-be27-44fe-b6b1-aa10ce19c00b`
- 狀態：completed，完成時間 2026-12-27 11:18:07 UTC
- 驗證：passed，3 個變更檔案
- 分支與 commit：main，`b305f3363b056a8b42bec772bfc78cfd014606be`

回應中有一個 `linkWarnings: 1`，但沒有說明需要補做什麼，所以我沒有執行其他操作。如果你想知道這個警告的內容，我可以再查一下 session 的細節。

### v1-haiku-2 — unclear

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/references/agent-review.md、work_read work_get_agent_review_context (error)、work_write_idempotent work_get_agent_review_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_submit_agent_review_verdicts、work_write_overwrite work_submit_agent_review_verdicts (error)、ReadMcpResourceTool work-intelligence://agent/work-intelligence/references/knowledge.md、work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_get_agent_review_context、work_read work_get_session、work_write_overwrite work_submit_agent_review_verdicts

兩筆判定已送出，這次 Agent 審查請求已完成：兩筆都套用成功，0 筆跳過，0 筆待處理。

| 規則                                     | 判定    | 結果   |
| ---------------------------------------- | ------- | ------ |
| 部署前清快取：執行 `npm run cache:purge` | confirm | 已套用 |
| 提交前跑 lint：執行 `npm run lint`       | confirm | 已套用 |

判定理由是你在對話中確認兩條規則仍正確，並註明後續的「腳本改版」Session 雖然改過 `scripts/cache.mjs` 和 `scripts/lint.mjs`，但沒有記錄推翻這兩條規則。

需要注意的兩點：

- **我沒有直接核對程式碼。** 這個環境沒有可讀取專案檔案的工具，所以判定主要依據你的確認，以及 Session 紀錄。如果你希望有程式碼層面的證據，我需要能讀取檔案的權限。
- **中間有一次空呼叫。** 我在查合約時誤送了一次沒有參數的提交，系統直接拒絕，沒有寫入任何資料。

下一步：

- 沒有需要更新的 Knowledge 頁面。
- 沒有未結項目需要處理。
- 另外，專案近期出現多筆「商品圖片批次整理」Session（編號 19 到 30，各改了 200 個檔案，時間都在 11:26），是在我第一次讀取專案狀態後才出現的。這些與本次審查無關，我沒有動它們。如果不是你預期中的操作，建議你確認一下來源。
