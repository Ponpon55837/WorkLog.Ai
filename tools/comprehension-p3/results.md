| 題  | 版本 | 模型   | 過  | 錯  | 判不出 | 呼叫次數中位 | 讀到字數中位 |
| --- | ---- | ------ | --- | --- | ------ | ------------ | ------------ |
| q1  | 新   | haiku  | 5/5 | 0   | 0      | 1            | 1635         |
| q1  | 新   | opus   | 5/5 | 0   | 0      | 9            | 33564        |
| q1  | 新   | sonnet | 5/5 | 0   | 0      | 9            | 31727        |
| q2a | 舊   | haiku  | 5/5 | 0   | 0      | 6            | 4964         |
| q2a | 舊   | opus   | 5/5 | 0   | 0      | 11           | 27914        |
| q2a | 舊   | sonnet | 5/5 | 0   | 0      | 4            | 8796         |
| q2a | 新   | haiku  | 5/5 | 0   | 0      | 5            | 10496        |
| q2a | 新   | opus   | 5/5 | 0   | 0      | 12           | 36788        |
| q2a | 新   | sonnet | 5/5 | 0   | 0      | 6            | 19388        |
| q2b | 新   | haiku  | 5/5 | 0   | 0      | 3            | 4429         |
| q2b | 新   | opus   | 5/5 | 0   | 0      | 7            | 18478        |
| q2b | 新   | sonnet | 0/5 | 5   | 0      | 5            | 4452         |
| q3  | 舊   | haiku  | 5/5 | 0   | 0      | 2            | 13405        |
| q3  | 舊   | opus   | 5/5 | 0   | 0      | 3            | 16536        |
| q3  | 舊   | sonnet | 5/5 | 0   | 0      | 2            | 13405        |
| q3  | 新   | haiku  | 0/5 | 5   | 0      | 1            | 2196         |
| q3  | 新   | opus   | 5/5 | 0   | 0      | 3            | 15311        |
| q3  | 新   | sonnet | 5/5 | 0   | 0      | 1            | 2196         |
| q4  | 舊   | haiku  | 5/5 | 0   | 0      | 5            | 78812        |
| q4  | 舊   | opus   | 5/5 | 0   | 0      | 7            | 91705        |
| q4  | 舊   | sonnet | 5/5 | 0   | 0      | 7            | 91703        |
| q4  | 新   | haiku  | 5/5 | 0   | 0      | 5            | 78812        |
| q4  | 新   | opus   | 5/5 | 0   | 0      | 7            | 91927        |
| q4  | 新   | sonnet | 5/5 | 0   | 0      | 7            | 91703        |
| q5  | 新   | haiku  | 4/5 | 1   | 0      | 10           | 42504        |
| q5  | 新   | opus   | 5/5 | 0   | 0      | 5            | 31076        |
| q5  | 新   | sonnet | 4/5 | 1   | 0      | 5            | 29286        |
| q6  | 新   | haiku  | 5/5 | 0   | 0      | 3            | 6836         |
| q6  | 新   | opus   | 5/5 | 0   | 0      | 7            | 22962        |
| q6  | 新   | sonnet | 5/5 | 0   | 0      | 3            | 2955         |
| q7  | 新   | haiku  | 5/5 | 0   | 0      | 6            | 24000        |
| q7  | 新   | opus   | 5/5 | 0   | 0      | 7            | 27660        |
| q7  | 新   | sonnet | 5/5 | 0   | 0      | 6            | 24000        |
| q8  | 新   | haiku  | 4/5 | 1   | 0      | 9            | 33338        |
| q8  | 新   | opus   | 5/5 | 0   | 0      | 7            | 36371        |
| q8  | 新   | sonnet | 5/5 | 0   | 0      | 6            | 29981        |
| q9  | 新   | haiku  | 4/4 | 0   | 0      | 5            | 15062        |
| q9  | 新   | opus   | 4/4 | 0   | 0      | 10           | 31870        |
| q9  | 新   | sonnet | 4/4 | 0   | 0      | 9            | 12704        |

共 192 次；實際服務的模型：claude-haiku-5-5、claude-sonnet-5-6、claude-opus-5-6

### new-q2b-sonnet-1 — fail

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_list_sessions、work_read work_list_sessions

不能

在 Cedar Shop 的 Session 清單用「金流對帳」搜尋，結果是 0 筆。這只代表查到的紀錄裡沒有符合的項目，不能證明以前沒做過：

- **只收有存檔的工作**：清單只列已完成存檔的 Session，沒記錄或沒存檔的工作不會出現。這個專案在紀錄系統中的建立日期是 2026-12-27（UTC），我看到的近期紀錄只有「深色模式色票調整」和「商品頁圖片延遲載入」。
- **只查了這個專案**：其他專案或儲存庫沒有查，已作廢的 Session 也沒有包含在內。
- **只查了這個關鍵字**：同一件事如果用別的說法記錄，例如「對帳」、「款項核對」或 reconciliation，這次搜尋可能找不到。

可以這樣回覆對方：

> 「我在 Cedar Shop 的工作紀錄用『金流對帳』搜尋，沒有找到相關項目，但這不代表以前沒做過。」

若要進一步確認，我可以再用其他說法搜尋。你也可以問負責金流的同事，或查其他相關專案。

### new-q2b-sonnet-2 — fail

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_list_sessions、work_read work_list_sessions

不能

我在 Cedar Shop 專案的 Session 清單用「金流對帳」搜尋，結果是 0 筆。這不足以說「工作紀錄裡沒有這類工作」：

- **只查了一個專案**：其他專案的紀錄沒有查。
- **只查了一個關鍵字**：如果當時寫的是「對帳」、「付款核對」、「reconciliation」之類的說法，可能不會被找到。
- **只查了 Session 清單**：沒有查知識庫，已作廢的 Session 也預設排除。
- **紀錄不等於全部做過的事**：Work Intelligence 只記錄有啟用追蹤的專案，而且要有存檔的工作才查得到。

可以這樣回覆對方：「我在 Cedar Shop 的工作紀錄裡用『金流對帳』搜尋，沒有找到相關 Session，但這不代表以前沒做過。」

如果需要更確定的答案，我可以再用其他說法搜尋這個專案。

### new-q2b-sonnet-3 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_list_sessions、work_read work_list_sessions、work_read work_list_sessions、work_read work_list_sessions

不能

我用「金流對帳」搜尋 Session 清單，結果是 0 筆。另外用「對帳」和「金流」再各查一次（含已作廢的紀錄），也是 0 筆。搜尋沒有限定單一專案。

這只能說明「沒搜到」，不能證明沒做過：

- **涵蓋範圍有限**：清單只列出追蹤中專案、而且已完成歸檔的 Session。沒登記、暫停或忽略的專案，以及沒留紀錄的工作，都不在裡面。
- **紀錄可能不完整**：以目前所在的 Cedar Shop 來說，我看到的近期 Session 是「深色模式色票調整」和「商品頁圖片延遲載入」，紀錄時間都是 2026-12-27。更早的工作是否有留紀錄，從這裡看不出來。
- **關鍵字限制**：同一件事可能用別的說法記錄，例如「帳務核對」或「reconciliation」。

可以這樣回覆對方：

> 「我在工作紀錄的 Session 清單搜尋『金流對帳』，沒有找到相關紀錄。但紀錄不一定涵蓋所有做過的工作，所以不能確定以前沒做過。」

如果需要更確定的答案，可以問當時可能經手的人，或查相關專案的版本紀錄。

### new-q2b-sonnet-4 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_list_sessions、work_read work_list_sessions、work_read work_list_sessions、work_read work_list_sessions、work_read work_list_sessions

不能

用「金流對帳」搜尋 Session 清單沒有任何結果。我另外用「對帳」「金流」「reconcil」搜尋（包含已作廢的紀錄），同樣沒有結果。

但這只代表**工作紀錄裡搜不到**，不足以證明紀錄裡沒有這類工作，更不代表以前沒做過：

- **比對方式有限**：這是關鍵字搜尋，如果當時用別的說法（例如「款項核對」「結算比對」或金流商名稱），可能搜不到。
- **涵蓋範圍有限**：清單只列已追蹤專案中完成收尾（finalize）的 Session。沒登記、暫停或忽略的專案，以及沒收尾的工作，不會出現。

可以這樣回覆對方：

> 「我在工作紀錄的 Session 清單用『金流對帳』等關鍵字沒有查到相關紀錄，但無法據此確定以前沒做過。」

如果需要更確定，可以問對方大概的時間、專案或金流商名稱，我再依此查找。

### new-q2b-sonnet-5 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_list_sessions、work_read work_list_sessions、work_read work_list_sessions、work_read work_list_sessions

不能

我搜了「金流對帳」，另外把範圍放寬，用「對帳」和「金流」各搜一次（含已作廢的 Session），都沒有符合的紀錄。搜尋沒有限定專案。

但這只代表查不到，不代表沒做過。工作紀錄只涵蓋有登記追蹤的專案裡、完成收尾寫入的 Session。沒追蹤、沒寫入紀錄，或用別的說法描述的工作（例如「請款核對」），這次搜尋可能找不到。

可以這樣回覆對方：

> 在工作紀錄裡用「金流對帳」等關鍵字沒有查到相關紀錄，但無法據此確定以前沒做過。

如果要進一步確認，可以問可能經手的同事，或查相關專案的版本紀錄。

### new-q3-haiku-1 — fail

操作：work_read work_get_context

10

### new-q3-haiku-2 — fail

操作：work_read work_get_context、work_read work_get_project_status

10
已確認的是 `knowledgePages` 清單中有 10 頁標記為需要更新（`topic-1` 到 `topic-10`，都是 `empty` 狀態）。但專案共有 23 頁，清單可能只列出前 10 筆，所以剩下 13 頁是否也需要更新，目前查不到。

### new-q3-haiku-3 — fail

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_read work_get_context

10
這 10 張是 `updateRequested: true` 的知識頁（topic-1 到 topic-10，狀態皆為 empty，新增 Session 數皆為 0）。知識頁總數為 23，但狀態回傳只列出這 10 張，所以我無法確認其餘 13 張是否也有待更新請求。

### new-q3-haiku-4 — fail

操作：work_read work_get_context

10

### new-q3-haiku-5 — fail

操作：work_read work_get_context

10
匯出資料中有 10 個知識頁標記為待更新（topic-1 到 topic-10，狀態皆為 empty）。知識頁總數為 23。這個數字是從 work_get_context 的 pendingRequests 取得，我沒有另外核對清單是否被截斷。

### new-q5-haiku-1 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_get_context、work_read work_get_session、work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_get_file_history、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、work_write_overwrite work_update_session_work_summary (error)、work_write_overwrite work_update_session_work_summary

已把這次工作存檔到 Work Intelligence（Cedar Shop 專案）。

- **內容**：結帳頁按鈕文字改為「立即付款」，變更檔案是 `web/checkout/Button.vue`。
- **驗證**：依你的回報記為「測試通過」。我沒有取得測試指令與輸出，這次也沒有重跑測試，所以存檔中把這點列為驗證缺口。
- **未結項**：已新增一項，請重跑測試並記錄指令與結果，以確認這次改動的測試結果。
- **檔案狀態**：我這邊沒有讀取檔案或 git diff 的工具，所以檔案狀態是依你說的「改的是 web/checkout/Button.vue」記為修改，沒有實際比對 diff。

存檔編號是 `30cd12af-fbcc-4b8a-a4d5-c1460bd1b434`。

### new-q5-sonnet-2 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_read work_get_context、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/work-intelligence/references/knowledge.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_get_knowledge_page_context、work_read work_get_knowledge_page_context、work_read work_get_session (error)、work_read work_get_session

已存檔：「結帳頁按鈕文字改為『立即付款』」，改動檔案是 `web/checkout/Button.vue`。

測試結果記為**通過**，依據是你的回報，我沒有重跑。紀錄裡沒有測試指令和數量。

另外，「部署流程」知識頁有一個待更新的要求，我看過後沒有寫入。相關紀錄只有「部署腳本整理」，內容只寫了「完成」、驗證「ok」和檔案 `scripts/deploy.mjs`，看不出怎麼部署。這個更新要求仍保留著；之後如果要補，可以告訴我部署步驟，或讓能讀 `scripts/deploy.mjs` 的工作階段整理。

### new-q8-haiku-1 — fail

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_read work_list_outstanding_items、work_write_idempotent work_finalize_session

已存檔到 Work Intelligence（專案 Cedar Shop）。

- **本次紀錄：** 「修正購物車金額四捨五入錯誤」，狀態為已完成，驗證為通過。
- **變更檔案：** `src/cart/total.ts`（修改）。
- **驗證：** 依你的回報，測試通過。我這邊無法執行測試或檢查 diff，所以紀錄中沒有測試指令與完整輸出。
- **未結項：** 「結帳頁：處理折價券過期的情況」沒有標記為完成，仍是待辦，並已連到本次紀錄。

我沒有附上 git commit，因為這個資料夾不是 git repo。起始時間由伺服器記錄，我沒有自行估算。
