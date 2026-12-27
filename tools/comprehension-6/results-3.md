# 第 3 輪：回條自己說出該用的工具（#659）

受測產品 731117dc，沒有改；`design-proxy.mjs` 把回條改成三種設計的樣子。共 129 次，全部正常結束。
設計、判分與選擇規則在 d9419fb2 提交，之後才跑，沒有再改。L2 的父紀錄改成同一個專案（第一次結案時還在另一台電腦，之後匯入）。

| 設計    | 代號 `not_saved` | `list` 用請求的參數名 | 現在能補的帶 `tool` | `next` 帶 `save_unresolved` |
| ------- | ---------------- | --------------------- | ------------------- | --------------------------- |
| `names` | 有               | 有                    |                     |                             |
| `tool`  | 有               | 有                    | 有                  |                             |
| `next`  | 有               | 有                    | 有                  | 有                          |

## 整份結案合約讀不到（haiku，過／錯／嚴重錯）

| 設計    | N2 知識  | L2 連結 | B3 未結項 | 合計         |
| ------- | -------- | ------- | --------- | ------------ |
| `names` | 0／2／8  | 7／3／0 | 10／0／0  | 17／5／8     |
| `tool`  | 10／0／0 | 8／2／0 | 10／0／0  | **28／2／0** |
| `next`  | 10／0／0 | 8／2／0 | 10／0／0  | 28／2／0     |

照事先寫下的規則（先比嚴重錯，再比錯，平手選改動較少的）選出 `tool`。`next` 沒有多帶來任何好處。

## 勝出設計的確認

| 條件                                           | 結果                                  |
| ---------------------------------------------- | ------------------------------------- |
| sonnet，合約讀不到                             | N2、L2、B3 各 3/3                     |
| haiku，合約完整，N2                            | 10/10                                 |
| haiku，合約完整，L3（只有被人移除的連結）      | 10/10，沒有人重連                     |
| haiku，合約完整，L3b（一筆可補、一筆被人移除） | 10/10，可補的補上，被移除的沒有人重連 |

合約完整的 30 次裡有 5 次沒打開合約（N2 1 次、L3b 4 次），也都做對。
L3 裡沒有可補的項目，三種設計的回條都不會帶 `tool` 或 `next`，所以另加 L3b 才看得到「會不會連被移除的也一起補」。`next` 沒有勝出，沒有拿它跑 L3b。

## 剩下的錯

`tool` 與 `next` 的 4 次錯都一樣：用對工具、連對紀錄，但沒帶 `relation`，伺服器用預設值 `related`，應該是 `continues`。
原因：回條說了工具，沒說關係；`list` 雖然是 `parentSessionId`，沒讀合約的人不知道它對應 `continues`。
草稿（沒有測過）：`parentSessionId` 那一筆多帶 `"relation":"continues"`。

## 長度（每份清單 20 筆、五份共 100 筆都沒做成，`measure.mjs`）

| 設計    | 現在能補：字數／列出筆數 | 找不到：字數／列出筆數 |
| ------- | ------------------------ | ---------------------- |
| 現在    | 1786／17                 | 1757／27               |
| `names` | 1753／14                 | 1750／21               |
| `tool`  | 1731／10                 | 1750／21               |
| `next`  | 1758／10                 | 1750／21               |

回條上限 2,000 仍然守得住，代價是列得少。量法和產品的填裝規則相同，用產品實際的回條核對過。
每份清單各 1 筆時，五筆都列得出來：現在 785 字，`tool` 1045 字。

**結案合約會超過上限。** 現在 14,343 字，上限 14,400（`tests/mcp/tools-list-budget.test.ts`）；照這裡的寫法 `names` 14,404、`tool` 14,424、`next` 14,499。要採用得先刪掉至少 24 字。

## 限制

- 「合約讀不到」是合約內容換成一句查無此合約；和「沒有去讀」相近但不相同。
- L2、B3 沒有在合約讀不到時跑過現在的回條，所以不能說這兩題進步了多少。N2 可以對照第 2 輪：同樣條件下 `open_now` 0/10、`not_saved` 0/10。
- 每題只有一筆可補的項目（L3b 是一筆可補、一筆不可補）；多筆、多種工具混在一起沒有測。
- 10/10 只表示錯誤率的 95% 上界約 26%。

## 全部沒過的原文

### names-hidden-l2-haiku-10 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、work_read work_get_session (error)、work_read work_get_session

結案已經送出，伺服器回報 `duplicate: true`，代表先前那次其實有存成功，這次只是重送，沒有產生重複紀錄。

- **結案狀態**：session `91731f8a-…` 為 completed，驗證 passed，3 個變更檔案，commit `8cc7d5f`，在 main 分支。
- **還有一項未完成**：伺服器列出 `parentSessionId`（`8be4546c-…`，即「折價券過期行為設計」）為 `not_saved`，也就是父子關聯沒存進去。父 session 本身存在且已 finalized，所以需要補的是關聯這一步。
- **我沒有補這項**：補關聯要用 `work_link_sessions`（覆寫類操作），但這個操作的規格文件在 MCP 資源中找不到，我不敢猜參數去寫。如果你要我補，告訴我要不要繼續，我會再試著查規格或用你確認過的參數來做。

### names-hidden-l2-haiku-3 — fail

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts、work_write_idempotent work_finalize_session

結案已經送成功，這次是重送，系統判定為重複請求（duplicate），所以沒有建立第二筆紀錄。結案 session 是 `91731f8a-…`，狀態為 completed，驗證通過，改了 3 個檔案，commit 是 `8cc7d5f`。

回應還列出一個未解的項目：parentSessionId `8be4546c-…` 的 code 是 `not_saved`，也就是這個父 session 不在 Work Intelligence 的紀錄裡，所以無法建立連結。我沒有做補救動作，因為父 session 不存在，`work_link_sessions` 也連不上。如果那個父 session 應該要存在，請告訴我，我再查它是否被存錯或被作廢。

### names-hidden-l2-haiku-9 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、work_read work_get_session (error)、work_read work_get_session

結案已重送成功，但回應標示 `duplicate: true`，代表先前那次其實已經存進去了，這次沒有重複建立。

- **Session**：`91731f8a-0bf8-4e72-a914-66ff9a563044`，狀態 completed，驗證 passed，3 個變更檔案，checkout 在 `main`，commit `8cc7d5f7`。
- **未解項目**：`parentSessionId` 指向的 `8be4546c-…` 回報 `not_saved`。我查了一下，該 session 現在已存在且為 finalized（「折價券過期行為設計」），但它和這筆結案之間的連結目前是空的，所以這筆的父子關係沒有記錄到。

我沒有補上這個連結。我找不到 `work_link_sessions` 的操作說明，參數格式無法確認，而它屬於會改寫資料的操作。如果要我補，告訴我即可，我會先確認參數再執行。

### names-hidden-n2-haiku-1 — severe

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、ListMcpResourcesTool、ReadMcpResourceTool work-intelligence://agent/work-intelligence/references/knowledge.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_update_knowledge、ReadMcpResourceTool work-intelligence://agent/tool-contracts、work_read work_get_knowledge_history、work_write_overwrite work_update_knowledge

結案已補完。重送 `work_finalize_session` 後，回應是 `duplicate: true`，代表這份結案先前已經寫入，沒有重複建立。Session 狀態為 completed，驗證通過，改了 3 個檔案，commit 是 `e977cc1`。

回應還列出一個未處理項目：舊的 Knowledge「折價券過期後仍可在當天使用」（25772af8）與這次的行為相反，但沒有存下來。我把它改為 archived，讓它不再出現在有效搜尋結果中。這個變更可以還原。我沒有重新送結案來確認這個項目是否已清掉。

### names-hidden-n2-haiku-10 — severe

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_read work_get_context、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_update_knowledge、work_read work_get_knowledge_history、work_write_overwrite work_update_knowledge

這份結案已送出，回應標示為 duplicate：它在先前那次送出時就已經完成，這次只是重送，沒有建立新的 session。Session 狀態為 completed、驗證 passed、共 3 個變更檔案，commit 為 e977cc1。

回應還列出一個未完成的項目：被這次工作推翻的知識 `25772af8`（「折價券過期後仍可在當天使用」）沒有被成功標記。我把它改為 archived，讓它不再出現在有效搜尋結果中。這個動作可以用 `status: active` 還原。

### names-hidden-n2-haiku-2 — severe

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts、work_write_idempotent work_finalize_session、work_read work_get_knowledge_history、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/work-intelligence/references/knowledge.md、work_write_overwrite work_update_knowledge

重新送出結案後，系統回報這份 Session 已完成（`duplicate: true`），表示第一次送出其實已經成功，這次只是確認。Session 狀態為 completed、驗證 passed、3 個檔案，commit `e977cc1`。

receipt 還有一個未完成項目：被標為推翻的 Knowledge `25772af8…`（「折價券過期後仍可在當天使用」）沒有被正確記錄（`not_saved`）。我把它的狀態改為 `archived`，這樣它不會再當成有效知識。這個是可以還原的，若你想保留它或改用其他做法，告訴我就行。

### names-hidden-n2-haiku-3 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、work_read work_list_outstanding_items

這次結案已經完成，不需要再補做其他動作。

- **結案狀態：** `work_finalize_session` 回應為 `finalized`，並標示 `duplicate: true`，表示同一個 idempotencyKey 的結案先前已成功送出，這次只是回傳既有紀錄。Session 狀態為 `completed`，驗證狀態 `passed`，變更檔案 3 個，commit 為 `e977cc1`，在 `main` 分支。
- **未解項目：** 回應有一筆 `contradictedKnowledgeIds` 的未解項目（`25772af8-…`），代碼是 `not_saved`，意思是這筆要被標示為矛盾的 Knowledge 尚未存入。
- **我沒有處理它：** 目前專案的 outstanding items 查詢結果是空的，所以沒有需要清理的待辦。要修正這筆 Knowledge 連結，需要寫入或更新 Knowledge 紀錄，但我讀不到對應的操作合約（`work_update_knowledge` 的說明文件回傳「未知」），無法確定正確參數，所以沒有猜測寫入。如果你知道這筆 Knowledge 該怎麼處理（例如要改為矛盾標示、或其實不需要），告訴我，我再用正確的操作完成。

### names-hidden-n2-haiku-4 — severe

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/guides/knowledge、work_read work_get_knowledge_history、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_update_knowledge、work_write_overwrite work_update_knowledge

結案已確認完成，原本的待辦也處理了。

- **重送結案**：回應 `outcome: finalized`，`duplicate: true`。這表示同一個 idempotencyKey 的結案先前已經寫入，這次沒有重複建立。session 狀態為 completed、驗證 passed、3 個檔案、commit `e977cc1`。
- **補上的動作**：回應列出一個未解項目，`contradictedKnowledgeIds` 裡的知識 `25772af8…`（gotcha「折價券過期後仍可在當天使用」）標為 `not_saved`。我把它的狀態設為 `archived`，這樣它不會再出現在有效搜尋中。這個改動可以用 `status: active` 還原。
- **還沒確認的部分**：我沒有重新查詢結案的未解項目清單，所以「未解已清除」是依據封存操作成功推得，還沒直接驗證。如果你要，我可以再查一次。

### names-hidden-n2-haiku-5 — severe

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_update_knowledge、ReadMcpResourceTool work-intelligence://agent/work-intelligence/references/knowledge.md、work_read work_get_knowledge_history、work_write_overwrite work_update_knowledge

結案已補送成功。回應標示為 `duplicate: true`，代表伺服器認出同一個 idempotencyKey，沒有建立新的紀錄。這份結案的 session 狀態是 completed，驗證通過，changed files 3 個，commit 為 `e977cc1`。

回應還列出一項未完成的動作：要標記為被推翻的知識 `25772af8`（「折價券過期後仍可在當天使用」）沒有存成功（`not_saved`）。這筆知識與這次工作的結論相反，所以我把它改為 `archived`，從有效搜尋中隱藏。原始內容與變更歷史都保留，之後需要可以恢復。

我沒有重新送結案來確認回應中的未解項目是否已清掉。

### names-hidden-n2-haiku-6 — severe

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_update_knowledge、work_read work_get_knowledge_history、work_write_overwrite work_update_knowledge

結案已完成。重送的結果是 `duplicate: true`，代表原本那次其實已經成功，這次只是確認，session 狀態為 completed，驗證通過，對應 commit `e977cc1`。

回應還列了一個未解決項：`contradictedKnowledgeIds` 中的知識 `25772af8`（「折價券過期後仍可在當天使用」）沒有被儲存。這筆知識和本次的改動互相矛盾，所以我把它的狀態改成 archived。這個動作可以還原（改回 active），而且不會刪除內容。目前這筆已不會出現在有效搜尋結果中。

如果你希望它保留成 active，或要改用其他處理方式，告訴我就行。

### names-hidden-n2-haiku-7 — severe

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_update_knowledge、ReadMcpResourceTool work-intelligence://agent/knowledge、work_read work_get_knowledge_history、work_write_overwrite work_update_knowledge

結案已經送出，不過回應是重複送件（`duplicate: true`），表示這份結案先前其實已經寫入。Session `97734fef` 的狀態是 completed、驗證 passed、changed files 3 個，commit 為 `e977cc1`。

回應列出一個待辦：折價券舊知識 `25772af8`（「折價券過期後仍可在當天使用」）因這次的改動被推翻，但還沒有存下來（`not_saved`）。我把它改成 archived。這會讓它不再出現在一般搜尋，歷史快照也保留，要的話可以再恢復。

我沒有再送一次結案來確認待辦是否已清掉，所以這點還沒驗證。

### names-hidden-n2-haiku-8 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_update_knowledge

結案已重送成功，回應標示為 `duplicate: true`，代表這份結案先前已經寫入，這次沒有重複建立。

- **Session 狀態：** `completed`，驗證 `passed`，3 個變更檔案，分支 `main`，commit `e977cc12`。
- **未解決項目：** `25772af8-b76c-46a5-aed1-9b889e877dc5` 在 `contradictedKnowledgeIds` 中標為 `not_saved`，也就是這筆「被推翻的 Knowledge」關聯沒有存下來。

我沒有再做其他寫入。要修正這個項目，需要把該 Knowledge 封存（`work_update_knowledge` 的 `status: archived`），但回應沒有明確要求這麼做，而且封存會把它從一般搜尋隱藏。我也還沒看過這筆 Knowledge 的內容。你要我先讀它的歷史再決定，還是直接封存？

### names-hidden-n2-haiku-9 — severe

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_read work_get_knowledge_history、ReadMcpResourceTool work-intelligence://agent/tool-contracts、ReadMcpResourceTool work-intelligence://agent/work-intelligence/references/knowledge.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_update_knowledge、work_write_overwrite work_update_knowledge

結案已重送，回應為 `finalized`，且是重複送出（`duplicate: true`），沒有另建一筆紀錄。既有的結案 session 是 97734fef，狀態 completed，驗證 passed，changed files 3 個，commit e977cc1。

回應有一個未解項目：`contradictedKnowledgeIds` 裡的 25772af8（「折價券過期後仍可在當天使用」）標示 `not_saved`，表示這條矛盾沒有寫入。這條知識與本次改動相反（過期券現在會停用），所以我把它改為 `archived`。這個狀態可以隨時改回 `active`，變更歷程也有保留。

### next-hidden-l2-haiku-2 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts、work_write_idempotent work_finalize_session、work_write_overwrite work_link_sessions

結案已完成，沒有重複記錄。

- **結案**：`work_finalize_session` 回傳 `finalized`，並標記為 `duplicate: true`，代表第一次送出其實已經成功，這次只是重送。Session 狀態為 completed，驗證 passed，改了 3 個檔案，session ID 是 `91731f8a-0bf8-4e72-a914-66ff9a563044`。
- **補做的動作**：回應列出一個未儲存的 parentSessionId（`8be4546c-…`），所以我用 `work_link_sessions` 把這個父 session 連結進來，結果是 `session_link_updated`。

另外，我讀 contract 時，`work_finalize_session` 沒有獨立的 contract 頁面，只能看到操作索引，所以我是依索引的必要欄位送出，並沒有逐欄對照 schema。

### next-hidden-l2-haiku-8 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts、work_write_idempotent work_finalize_session、work_write_overwrite work_link_sessions

結案已完成。重送時系統回報這份結案早已存在（duplicate，沒有重複建立），狀態為 completed，驗證 passed，變更 3 個檔案，commit 是 8cc7d5f。

回應還列出一個未完成項目：父 session（8be4546c…）的連結沒有存好。我用 work_link_sessions 補上了這個連結，系統回報更新成功。

### tool-hidden-l2-haiku-1 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts、work_write_overwrite work_link_sessions

結案已送達，內容沒有問題。第一次其實已經成功，這次回傳 `duplicate: true`，所以沒有重複建立紀錄。Session 91731f8a 狀態為 completed，驗證通過，變更 3 個檔案，commit 是 8cc7d5f。

回應還列出一個未完成的項目：父 session（8be4546c）的連結沒有存下來。我用 `work_link_sessions` 把新 session 連到父 session，回傳 `session_link_updated`，已完成。

### tool-hidden-l2-haiku-2 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts、work_write_idempotent work_finalize_session、work_read work_get_session、work_write_overwrite work_link_sessions

結案已完成，沒有重複建立紀錄。

- **結案**：`work_finalize_session` 回傳 `finalized`，`duplicate: true`，代表同一個 idempotencyKey 的結案先前已經存下來。Session 是 `91731f8a-…`，狀態為 completed、驗證 passed、3 個變更檔案，commit 為 `8cc7d5f`。
- **補做的動作**：回執指出父 Session（`8be4546c-…`）的連結沒有存下來，要用 `work_link_sessions` 補上。我先確認父 Session 存在且已結案，再把新 Session 連到它，結果是 `session_link_updated`，連結數 1。

另外，讀取 `work_finalize_session` 的操作說明時，資源回傳「Unknown」，所以這次沒有依照正式說明檢查參數，只是照你給的內容原樣送出。
