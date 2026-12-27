# 任務書：MCP 寫入和直接呼叫走同一條路，索引才追得上（第三階段，#659，雲端）

輪次：mcp-outer 原型 第 1 輪｜產品改動：無（只推原型分支，不合併；獨立紅隊審過程式才收）
不變式範圍：全部（每一個 MCP 寫入工具；每一個追趕呼叫）
共用狀態：無（少一層交易，不新增狀態）
先前 WI：S/wi-q/q-outer-ctx.out、S/wi-q/q-outer-rec.out、S/wi-q/q-outer-kn.out
研究：S/redesign/research-mcp-outer.md；盤點：S/redesign/research-mcp-outer-inventory.md；顧問：S/redesign/advice-catchup-canon.md；裁定全在下面
Agent 看得到的回應：會變兩處（判定不再被退回；第 4 項兩個字詞），合併前由統籌照 S/redesign/agent-comprehension.md 找全新的 Agent 重測

基準：3a9c5e393bd91496e18e4f39170fa0c6052640f5（分支 claude/p3-agent-words）。
分支：claude/mcp-outer-proto（從基準開，只推這個）。S/ 開頭的檔案你讀不到，需要的都在本檔。

## 白話
Agent 送審查判定時，若別的程序剛存了 100 個檔，判定會一直被退回「索引沒跟上」，只能等約 2 秒的背景整理。服務裡明明寫了「先追上再判」，但 MCP 把整個寫入操作包在一層交易裡，追趕在交易裡會直接返回，不報錯也沒做。REST 和測試沒有這一層，所以測試抓不到。

## 式子
```
要追趕 ⇒ 在讀取的快照之前，而且在交易之外
MCP 的執行情境 = 直接呼叫的執行情境（不再有第二種）
版本閘：每個寫入交易一開始就在鎖內查，不需要外層再包一次
```

## 要做的事（一項一個提交）
1. **先查原子性，再改。** 列出每個 MCP 寫入工具：它呼叫幾個 store 方法、各自開幾個交易、中途失敗會留下什麼。有靠外層才原子的，把邊界放進 store 方法自己（REST 本來就缺，同時修好）。兩個以上修不乾淨就停下回報。
2. **`withCompatibleSchema` 不再開交易**（`packages/storage/src/store.ts`）：交易外比一次 MCP 編譯時的版本，執行操作，照舊把版本改變的錯誤轉成 `MCP_RESTART_REQUIRED`。紅測試：另一個連線存 100 個檔後，經 MCP 送判定要第一次就收；`work_request_agent_review` 同一情境要開得出請求。改前先跑紅。
3. **`catchUpForRead` 在交易內改成丟錯**（`projector/read-gate.ts:56`），唯讀照舊返回。跑全套，每個紅點把呼叫移到交易之前；外層讀者已經追過的就刪掉內層那次。超過 5 處就停下回報，不逐個加豁免。
4. **兩個字詞**：Agent 看到的 `knowledgePagesOmitted` 改名 `morePagesWaiting`（連同型別、說明、測試）；`agent-review.md` 裡 "a fresh idempotencyKey" 的 fresh 拿掉。兩份技能文件要同步。

不做：宣告投影的表、分派處追趕、追趕迴圈、改 50 毫秒的預算。大量積壓追不完仍然退回，確認退回的說明有寫可以重送，沒有就補一句。

## 每個追趕呼叫（顧問讀碼，請自己重跑指令核對）
指令：`git grep -nE "catchUp(ForRead|Staleness)?\(" -- packages apps`

| 位置 | 方法 | 經 MCP 寫入工具（現在在交易裡） | 經 MCP 讀取工具 | REST／直接 | 處置 |
|---|---|---|---|---|---|
| `agent-review-service.ts:685,688` | `submit` | 是，實測全拒（查因回報） | — | 交易外 | 甲修好 |
| `agent-review-service.ts:898` | `open` | 是，實測回 unchecked | — | 交易外 | 甲修好 |
| `knowledge-service.ts:1324` | `listing` | 是，凡是寫入工具組的 context 走到它（推論） | 交易外 | 交易外 | 甲修好 |
| `knowledge-staleness.ts:105` | `readStaleness` | 同上（推論） | 交易外 | 交易外 | 甲修好 |
| `knowledge-context-pages.ts:70,103` | `digests`、`texts` | 是，context 類寫入工具（推論） | 交易外 | 交易外 | 甲修好 |
| `knowledge-page-list.ts:295` | `reading` | 同上（推論） | 交易外 | 交易外 | 甲修好 |
| `search-repository.ts:426` | `readIndex` | context 類寫入工具若搜尋就是（推論） | 交易外 | 交易外 | 甲修好 |
| `store.ts:1710` | `getReportSources` | 是，`work_get_report_synthesis_context`（讀碼，未測） | — | 交易外 | 甲修好 |
| `knowledge-review-hint.ts:139` | `findKnowledgeToReview` | 否：finalize 用 `runAfterImmediateTransaction` 延到提交後 | — | 交易外 | 不動 |
| `knowledge-service.ts` `trustedOnceCommitted` | 寫入後補上落後標記 | 否：同樣延到提交後 | — | 交易外 | 不動 |
| `attention-service.ts:330` | `updatePreference` | MCP 沒有這個工具 | — | 交易外 | 不動 |
| `store.ts:1652,2420,2436,3508,3537`、`file-history-service.ts:256`、`graph-builder.ts:371,427`、`related-work-service.ts:106`、`knowledge-service.ts:1077`、`knowledge-page-service.ts:1216,1221,1285` | 各讀取方法 | 否 | 交易外（`server.ts:917` 讀取工具不包交易） | 交易外 | 不動 |


## 前例
- [SQLite 交易](https://www.sqlite.org/lang_transaction.html)：BEGIN IMMEDIATE 期間別的連線不能寫，所以外層越短越好。
- 本專案的 `runAfterImmediateTransaction`：交易裡不能做的事延到提交後，本題是同一個道理的前半段。
- 再自己補一個不同領域的，附網址與差異。

## 驗收（貼實際輸出）
### #659 驗收清單
- [ ] 每個寫入工具的原子性表；`docs/experiments/exit-nested-write/run-flows.mjs` 結果不變；`batch-atomicity` 兩個檔、`schema-write-gate`、`outstanding-items` 原樣通過
- [ ] 兩條紅測試轉綠；1×100、1×1000、40×1000 三種積壓，改前改後第幾次成功
- [ ] 另一個程序持續存檔時，`work_get_agent_review_context` 與 `work_get_report_synthesis_context` 握寫入鎖的時間，新舊交替量
- [ ] 錯版至少 6 個全部變紅（包回外層、靜默返回、版本不查、錯誤不轉換、原子邊界拿掉、只追一個投影）
- [ ] build、typecheck、lint、format:check、未使用匯出、整潔關卡；storage、server、mcp、desktop-core 全套跑到結束，和基準比紅

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。Node 26.15.1 從 nodejs.org 下載（核對 SHASUMS256.txt）。淺層複製先 `git fetch --unshallow`。先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。長指令放背景。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只推自己的分支，一般推送，不改寫已推的提交。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。S/ 開頭的檔案你讀不到，需要的都在本檔。
- 提交說明英文一句話開頭，結尾兩行固定為 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交裡不寫模型名稱（執行環境若自動加了，提交前換掉）。
- 登記檔（各種 baseline、known-violations）的數值不改；會變的列成表交回，由使用者核准。

## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# MCP 寫入不包外層交易 原型回報」：結論與最後提交完整 SHA；驗收輸出；「## 四問」「## 同類」「## 規則層級」「## 主張分級」（實測／讀碼／前例／推論）「## 反例嘗試」「## 前例搜尋紀錄」「## 與前例的差異」「## 未查」「## 程式碼品質」。完成或卡住時用 send_message 通知派工會話一句話。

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
