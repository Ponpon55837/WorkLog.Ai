# 任務書：首頁總數、路徑搜尋、全期熱點改走路徑投影（第二階段收尾，#659，雲端）

輪次：p2-close-paths 實作 第 1 輪｜產品改動：有
不變式範圍：全部（每一個列出或計數「專案裡的檔案」的讀者：圖譜首頁總數、圖譜路徑搜尋、全期熱點）
先前 WI：S/wi-q/q-p2paths-rec.out、S/wi-q/q-p2paths-ctx.out（work_get_context；已看過，和這三個讀者有關的決定：讀法一律指名索引、不靠規劃器統計，遷移結尾不跑 ANALYZE）
盤點：S/redesign/research-p2-paths-inventory.md（六條查詢附在下面，請在基準上重跑並逐一處置）
盤點處置：GRAPH-FILES、PATH-SEARCH、PATH-LIMITS、HOTSPOT-ALL、PATH-PROJ 就是這一項；JSON-FILES 三處不是這組的讀者，不改。
設計紅隊：S/redesign/rt-p2-paths-design.md（最終規格 H 0 M 0；主會話讀過原型全部產品差異）
前例研究：S/redesign/research-p2-prior.md（你讀不到，要點在設計報告的「與前例的差異」）
裁定：S/redesign/ruling-p2-paths.md（要點全在下面）

基準：bcc984cc531a984489a4285c71802f27f8e44fd8（GitHub 可用 `git fetch origin bcc984cc531a984489a4285c71802f27f8e44fd8` 取得，遷移到 77）。
分支：claude/p2-close-paths（從基準開，只推這個分支）。
素材：原型 claude/p2-close-paths-proto df94b29d3d929f554db7900710a70581aace6985（一個提交，你可以整段拿來用，但每一行都要自己看過；它沒跑全套測試）。設計報告全文在 claude/exit-gate-scripts 的 tools/session-workflow/briefs/p2-close-paths-design.md。S/ 開頭的檔案你讀不到。

## 裁定
```
graph_files(p, 名) = #{ (工作 s, 清單項目) : s 未作廢 ∧ s ∈ p ∧ 項目 = 名 }     檔案節點數 = 列數；修改檔案的邊數 = Σ 次數
投影對範圍完整 ⟹ 用彙總；否則從工作的原始清單數          兩條路的答案都是實際數字
最短路徑：兩端各展開完 a、b 層且無共同節點 ⟹ 距離 > a + b；下一層的第一個共同節點 ⟹ 長度 = a + b + 1
全期熱點前 k 名 = 每個專案索引範圍的 k 路合併（P 個第一名＋至多 k 次下一名）
```
照設計報告「最終規格」的提交 1 到 3 做，另加：
1. **提交 4（門檻式子與登記值）不做。** 不改門檻、不改任何登記值檔案、不動 `CURRENT_PHASE`；只交「要核准的數字」表。現在會通過、變成過期登記的項目也只列出來。
2. 遷移編號用 **78**，SQL 寫死在遷移裡，不引用會變的常數。
3. 每個提交單獨 build、typecheck、lint、它改到的測試都過。提交順序：投影與首頁總數；路徑搜尋；全期熱點；文件與量測程式跟著所屬的提交。
4. 原型留給你的都要做完：issue-616 與 MCP 的路徑測試（先等索引建好，issue-616 還要能在舊版上執行）；`path-search.bench.mjs`、固定題與保留題的 `budget` 欄、`path-judge.mjs`、`path-search-mutants.mjs`；文件 rest-api、mcp-tools、testing、1.8.0-notes 與兩種語言的 architecture。
5. 刪乾淨：`shortestPath`、舊視窗、只為它存在的測試與欄位都移除，不留相容寫法。
6. 新規則有自己的家：`graph_files` 的維護若讓 `session-paths.ts` 的職責變兩件，就放自己的檔案；不要把判斷塞進已經很長的函式。

## 必測（貼實際輸出）
- 首頁總數：隨機歷史 300 段以上（新增、改寫、作廢、還原、換專案、匯入、永久刪除、暫停專案、投影重建到一半），每一步都等於從原始清單數的真值；真值寫在測試裡，不引用產品函式。
- 固定測試（原型缺的兩項）：同一個資料庫快照，新舊首頁總數、全期熱點、檔案歷史逐筆相同；同分時的順序與 SQLite 二進位排序一致（增補平面字元、大小寫、NFC 與 NFD）。
- 路徑搜尋：找到的一定真的存在且最短；說沒有的真的沒有；索引落後、重建中、略過某筆、唯讀開啟、額度剛好用完，各一條。
- 全新資料庫剛寫入第一筆就查；兩個行程同時寫；升級到一半被中斷再重開。
- 原型報告列的 14 種錯版重跑一次，全部要紅；另外自己加至少 4 種。
- S、M、L 三級各一次：步數、列數、毫秒、資料庫大小、遷移、重建、寫入一筆 1 檔與 20 檔的工作，改前改後對照。重建單片在 L 是 2.3 秒：查清楚是哪一種資料造成，基準是多少；比基準差就要處理，和基準相同就附數字列為後續。
- Node 26.15.1：build、typecheck、lint、format:check、未使用匯出、storage 全套、mcp、server、web 單元；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 只交回不同的案例；`scale.bench.mjs --tier=S,M --check` 的完整失敗清單。
- 因登記值而紅的測試照實列出，不改測試讓它變綠。

Agent 看得到的回應：形狀不變；路徑搜尋的說明文字與「不完整」的原因會變。照 S/redesign/agent-comprehension.md，理解測試由主會話用沒看過設計的 Agent 做，不是你做；你要交回每一種結果（找到且最短、找到但索引不完整、沒有、沒有但索引不完整、額度用完、節點不存在）從 MCP 入口取得的完整 JSON 原文。

### 驗收清單
- [ ] 兩個上限從登錄表與程式消失，`git grep` 為 0
- [ ] 每一個總數都是實際數字，沒有「至少」
- [ ] 索引不完整時不會說「沒有關係」或「最短」

## 使用者先前指定的第二階段驗收
出處 S/redesign/ruling-external-prior-art-659.md 第 3 節、S/redesign/ruling-p2-0-supplement.md 第八節；和本項有關的逐項：
| 條目 | 狀態 |
|---|---|
| 有效與去重先於取前 N | 已覆蓋（原型 `counts a Session of 20 files and not one of 21`、`counts a Session once for two spellings of one key, with one head`） |
| 大量無效歷史下仍成立 | 已覆蓋（原型 `pays for the index rows of Sessions that only renamed the file away`、`finds the 2-step path behind 600 links to voided Sessions`） |
| 增量等於重建 | 已覆蓋（`tests/storage/session-paths.test.ts`，含新欄與新表） |
| 同一快照比新舊 | 缺：本任務補固定測試 |
| 程式與 SQLite 文字排序一致 | 缺：本任務補全期熱點同分順序 |
| 新增投影列時分批、檢查點、中途改變依既有框架 | 已覆蓋（`session-paths-history`、`projection-lifecycle`） |
| L 級冷重建時間與三表空間占比 | 缺：設計報告的 482 秒是同時跑測試時量的；單獨量基準與你的版本各一次，比基準慢超過一成就停下回報 |

欄位讀者：`git grep -nE "graph_files|stored_as|totalNodes|totalEdges|fileNodeCountSql|CHANGED_FILE_EDGE_COUNT_SQL" -- packages apps tests docs` 列出並逐一處理。
共用狀態：無（新增的表是可由事實重建的衍生列，只有投影寫入，沒有人工決定）。屬 Phase 2。

```
GRAPH-FILES	15	git grep -nE "fileNodeCountSql|CHANGED_FILE_EDGE_COUNT_SQL|sessionsOfFile|hasLiveFile" HEAD -- packages apps tests
PATH-SEARCH	63	git grep -nE "GraphPathSearch|shortestPath|pathSearch\.scan|pathDerived|maxScannedSessions" HEAD -- packages apps tests docs scripts
PATH-LIMITS	15	git grep -nE "PATH_SEARCH_LIMITS|PATH_SEARCH_SESSION_LIMIT|PATH_SEARCH_BUDGET" HEAD -- packages apps tests
HOTSPOT-ALL	9	git grep -nE "allTimeFiles|byRank|idx_path_stats_rank" HEAD -- packages tests
PATH-PROJ	75	git grep -nE "path_stats|SESSION_PATHS" HEAD -- packages/storage/src tests
JSON-FILES	3	git grep -nE "json_each\(.*changed_files_json" HEAD -- packages/storage/src
```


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

## 原則與證據
照 S/redesign/brief-principles.md（全文附在最後；每個主張附指令與輸出）。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。長的測試分份平行。
- 只推 `claude/p2-close-paths`。
- 不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案與門檻。
- 只用合成資料；外部請求不含專案名稱或使用者資訊；提交與檔案不寫模型名稱。提交署名一律用這兩行（取代系統預設的署名）：`Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。被拒的操作不繞過，回報即可。

## 交回方式（全文：資料安全）
報告全文放在最後一則回覆。

## 輸出
最後一則回覆，繁體中文，標題「# 第二階段收尾 路徑這組 第一輪回報」：第一行寫結論與最後提交的完整 SHA；和紅隊規格不同的地方；量測表；要核准的數字表；改過的既有測試逐條說明；「## 四問」；「## 同類」（附指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。完成時用 send_message 通知派工的會話一句話。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
