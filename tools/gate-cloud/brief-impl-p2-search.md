# 任務書：工作清單搜尋改走索引、相關工作與推測路徑拿掉上限（第二階段收尾，#659，雲端）

輪次：p2-close-search 實作 第 1 輪｜產品改動：有
不變式範圍：全部（每一個用文字找工作的入口：網頁清單、續讀、頁碼、前後一筆、Agent 清單；每一個用路徑找相關工作與規則的入口）
先前 WI：S/wi-q/q-p2search-rec.out、S/wi-q/q-p2search-ctx.out（work_get_context；已看過，要點：清單搜尋刻意用子字串比對，`zone` 要找到 `timezone`；三字元索引曾因更新較慢而延後，現在由變更佇列維護，理由已解除）
盤點：S/redesign/research-p2-search-inventory.md（查詢附在下面，請在基準上重跑並逐一處置）
盤點處置：LIST-TEXT、RELATED-TABLES、RELATED-LIMIT、WEIGHTED-LIMITS 就是這一項；KNOWLEDGE-TEXT 列後續，不改。
設計紅隊：S/redesign/rt-p2-search-design.md（範圍內三處答案 H 0 M 0，門檻與相關待辦不在這一批；主會話讀過原型全部產品差異）
前例研究：S/redesign/research-p2-prior.md（你讀不到，要點在設計報告的「與前例的差異」）
裁定：S/redesign/ruling-p2-search.md、S/redesign/ruling-p2-exit.md（要點全在下面）

基準：bcc984cc531a984489a4285c71802f27f8e44fd8（GitHub 可用 `git fetch origin bcc984cc531a984489a4285c71802f27f8e44fd8` 取得，遷移到 77）。
分支：claude/p2-close-search（從基準開，只推這個分支）。
素材：原型 claude/p2-close-search-proto a86cd322f14f6930268f96ee1995f9bb27c9f3e4（兩個提交，可以整段拿來用，但每一行都要自己看過；它沒有專屬測試，也沒跑全套）。設計報告全文在 claude/exit-gate-scripts 的 tools/session-workflow/briefs/p2-close-search-design.md。S/ 開頭的檔案你讀不到。同時有另一個分支 claude/p2-close-paths 在改圖譜與熱點，用遷移 78；你不要碰 `graph-*`、`hotspot-repository.ts`、`projector/session-paths.ts` 的寫入端。

## 裁定
```
符合 = { s ∈ 索引 : s ∉ U, 篩選(s), 索引命中(s) } ∪ { s ∈ U : 篩選(s), 子字串命中(s) }      U = 還沒跟上或略過的工作
總數 = |符合|，一律是實際數字；清單只讀一頁
相關工作 = TopK₅(共用檔案數↓, 檔案數↑, 日期↓, id↑)，先排除自己與已連結的，再取前 5
```
照設計報告「最終規格」的提交 1 到 4 做，另加：
1. **提交 5（門檻或階段歸屬）不做。** 不改門檻、不改任何登記值檔案、不動 `CURRENT_PHASE`；只交「要核准的數字」表。變成過期登記的也只列出來。
2. 遷移編號用 **79**，SQL 寫死在遷移裡；測試要能容忍缺 78 號。
3. **相關工作的舊同步要退場。** 原型還留著 `related_work_paths`、`related_work_dirty`、它們的觸發器與讀取時同步；讀取遇到別人占住寫鎖會等約 5 秒再丟 `database is locked`。先試改由既有的 `session_paths` 讀：專案名稱與根目錄的不同寫法在查詢端展開（`file-history.ts` 的 `pathCandidates` 已經這樣做），資格條件（檔案清單已確認、1 到 20 個檔、未作廢）用投影已有的欄位；落後時照讀取閘回「整理中」。對照：隨機歷史 2,000 段以上，與「從事實讀全部再排序」逐筆相同。相同就刪掉舊表、觸發器與同步程式；有差異就把最小反例與種類列出來，停在這一步回報，其他提交照做。不可以兩套並存。
4. 刪乾淨：三個上限、`postingLimit` 欄位與它的讀者、視窗登記、MCP 說明、文件，不留相容寫法。
5. 新規則有自己的家：文字搜尋的選路（索引或掃描）不要塞進 `session-repository.ts` 已經很長的函式。
6. 空間：在 L 量全部投影與索引佔資料庫的比例，**上限 20%**；超過就停下回報。

## 必測（貼實際輸出）
- 先看到紅再修：設計報告的 9 個必測反例，各一條；相關工作在寫鎖被占住時仍立刻回應，一條。
- 清單搜尋：隨機歷史 1,000 段以上（新增、更正、作廢、還原、改完成時間、換專案、匯入、永久刪除、暫停專案、投影重建到一半、唯讀開啟），每一步的總數、有序成員、每一頁、前後一筆都等於子字串真值；真值寫在測試裡，不引用產品函式。詞要涵蓋一個中文字、兩個字、路徑片段、`%`、`_`、`"`、`*`、大小寫、NFC 與 NFD、增補平面字元、控制字元。
- 續讀途中有人寫入、更正、作廢：不漏、不重複，依既有的續讀規則。
- 索引落後、重建中、略過時，答案仍完整（走 U 或掃描），不可以少算；每種一條。
- 增量等於重建（新表與全文索引），含中途改變與強制中斷後重開。
- 設計報告的 18 種錯版重跑，全部要紅；自己加至少 4 種。
- S、M、L 三級改前改後：步數、列數、毫秒、索引大小、遷移、重建、最長切片、收進一筆 1 KB 與 100 KB 文字的工作、更正標題。升級後第一次開啟在 L 是 46.5 秒：拆成備份、遷移、檢查三段，和基準的版本比，說明多出來的是哪一段。
- Node 26.15.1：build、typecheck、lint、format:check、未使用匯出、storage 全套、mcp、server、web 單元；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 只交回不同的案例；`scale.bench.mjs --tier=S,M --check` 的完整失敗清單。
- 原型在基準上看到 `projection-lifecycle` 4 項與 `session-list-names` 1 項逾時：查明是環境還是真的，附證據。
- 因登記值而紅的測試照實列出，不改測試讓它變綠。

## 使用者先前指定的第二階段驗收
出處 S/redesign/ruling-external-prior-art-659.md 第 3 節、S/redesign/ruling-p2-0-supplement.md 第八節：
| 條目 | 狀態 |
|---|---|
| 有效與去重先於取前 N | 缺：相關工作前 5 名都是已連結的，仍要補滿；本任務補 |
| 大量無效歷史下仍成立 | 缺：大量作廢後結果、續讀、工作量不變；本任務補 |
| 增量等於重建 | 既有投影已覆蓋（`search-projection.test.ts`）；新表缺，本任務補 |
| 同一快照比新舊 | 框架已覆蓋（`answer-snapshot.test.ts`）；隨機詞缺，本任務補 |
| 程式與 SQLite 文字排序一致 | 缺：同一分鐘、同分的順序；本任務補 |
| 新增投影列時分批、檢查點、中途改變依既有框架 | 框架已覆蓋（`projection-lifecycle`）；新投影的中途改變缺，本任務補 |

Agent 看得到的回應：相關工作的「上限」欄位消失、推測路徑不再有兩種「不完整」原因，其餘形狀不變。照 S/redesign/agent-comprehension.md，理解測試由主會話用沒看過設計的 Agent 做，不是你做；你要交回改前改後從 MCP 入口取得的完整 JSON 原文（相關工作、開工脈絡、清單搜尋各一）。

### 驗收清單
- [ ] 三個上限與 `postingLimit` 從登錄表與程式消失，`git grep` 為 0
- [ ] `related_work_paths`、`related_work_dirty` 與觸發器消失，或附最小反例說明為什麼不能
- [ ] 每一個總數都是實際數字，沒有「至少」

欄位讀者：`git grep -nE "postingLimit|coverage\.partial|related_work_paths|related_work_dirty" -- packages apps tests docs` 列出並逐一處理。
共用狀態：無（新增的表是可由事實重建的衍生列，只有投影寫入，沒有人工決定）。屬 Phase 2。

```
LIST-TEXT	33	git grep -nE "listTextQueryPage|adjacentInSearch|SESSION_SEARCH_ROW_BYTES|runListSearchScan" HEAD -- packages/storage/src
RELATED-TABLES	110	git grep -nE "related_work_paths|related_work_dirty" HEAD -- packages apps tests
RELATED-LIMIT	13	git grep -nE "postingLimit|POSTING_LIMIT|relatedWork\.postings" HEAD -- packages apps tests docs
WEIGHTED-LIMITS	37	git grep -nE "WEIGHTED_PATH_LIMIT|WEIGHTED_REFERENCE_ROW_LIMIT|search\.weighted(Paths|References)" HEAD -- packages apps tests docs
KNOWLEDGE-TEXT	2	git grep -nE "instr\(LOWER" HEAD -- packages/storage/src/knowledge-repository.ts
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
- 只推 `claude/p2-close-search`。
- 不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案與門檻。
- 只用合成資料；外部請求不含專案名稱或使用者資訊；提交與檔案不寫模型名稱。提交署名一律用這兩行（取代系統預設的署名）：`Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。被拒的操作不繞過，回報即可。

## 交回方式（全文：資料安全）
報告全文放在最後一則回覆。

## 輸出
最後一則回覆，繁體中文，標題「# 第二階段收尾 搜尋這組 第一輪回報」：第一行寫結論與最後提交的完整 SHA；和紅隊規格不同的地方；量測表；要核准的數字表；改過的既有測試逐條說明；「## 四問」；「## 同類」（附指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。完成時用 send_message 通知派工的會話一句話。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
