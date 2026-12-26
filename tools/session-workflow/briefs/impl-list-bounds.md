# 任務書：工作清單有界讀取（第三階段卡 2，#659，雲端）

輪次：list-bounds 第 1 輪｜產品改動：有
不變式範圍：全部（工作清單的每一個條件，與每一個依顯示順序讀工作紀錄的地方；紅隊報告的條件表與「逐處處理」就是清單）
先前 WI：S/wi-q/issue-census-1226.out（已看過；先前決定：條件能進索引鍵就不要逐筆測試；跨專案清單排在第三階段）
前例研究：S/redesign/research-prior-art-gaps.md、S/redesign/research-p3-derived.md
盤點：S/redesign/research-list-bounds-inventory.md（七條查詢也附在「共用狀態」那一行下面，請在基準上重跑並逐一處置）
盤點處置：APPLIES-IN、PROJECT-WRITE、TRUST-CALC、TRUST-STORED、FEEDBACK-WRITE、FEEDBACK-LIVE、SESSION-WRITE、ATTN-CALC、ATTN-SOURCE-WRITE、PAGE-CALC、PAGE-WRITE、PAGE-HUMAN、RECEIPT、IMPORT-DYNAMIC 都和這一項無關（只讀工作清單），不影響。
設計紅隊：S/redesign/rt-list-bounds-design.md（修正後規格 H 0 M 0；主會話讀過原型的產品差異）
外部前例裁決 S/redesign/ruling-external-prior-art-659.md：同時間戳、預算截斷及續讀已覆蓋（tests/storage/keyset.test.ts）；缺：多分割合併後的續頁、兩頁之間匯入 → 本任務補。

基準：952eee9640766666e64f823497546cbed65083ec（GitHub 分支 claude/phase3-stack，遷移到 78）。
分支：claude/list-bounds（從基準開，只推這個分支）。
素材：紅隊報告全文在 claude/exit-gate-scripts 分支的 tools/session-workflow/briefs/list-bounds-redteam.md；原型在 claude/list-bounds-proto 的最後一個提交 e86de79cdf2b20dc236d001cac0e2ad0e362c29b（只看那一個提交；基準不同，逐檔核對，不要整包照搬）。S/ 開頭的檔案你讀不到。

## 裁定
```
W = c₀ + w_P·P + w_seek·(S + d) + w_t·S      P = 分割數；d = 頁碼位移；S = 檢查的候選列數
只有鍵條件：S = k + 1。有逐筆測試的續頁清單：S ≤ 2,000，之後回 work_budget 與續頁鍵
```
照紅隊報告的「最終規格」做：條件表、`sessionsInOrder`、遷移 80、提交切分。遷移 79 由另一個分支（時間統計）使用，你跳過這個號碼；它也會加寬 `idx_sessions_project_voided_completed`，把驗證狀態放在最後一欄，所以不要改這個索引。另加五點：
1. **逐筆測試不要付不必要的合併成本**：原型在小資料由 33,221 步變成 298,489 步。先找出每列約 147 步花在哪裡，再改。至少做到：單一專案走單一範圍、不經合併；多專案時比較「逐鍵合併」與「一次取一小批再合併」，挑少的。說明在驗證狀態進索引之後，那個測試能不能不回表。
2. **續頁可能是空頁**：網頁用頁碼清單，不受影響；受影響的是 Agent 的工作清單工具與 REST。工具說明與文件寫清楚「一頁可能少於要求、甚至是空的，有續頁鍵就繼續讀」。固定閱讀總量不可超過上限。
3. **遷移的 SQL 寫死在遷移裡**，不引用以後會變的定義；加測試：升級後的索引定義等於全新資料庫的定義。
4. **登記值不要動**：已知違規退役、允許清單與基準只附「要核准的數字」表（舊、新、原因）交回，允許清單的 3 個紅測試照實列出。
5. 報告列出頁碼深頁與驗證篩選加總數變慢的毫秒數，不只步數；近期決策零命中沒有上限這件事只量不改。

## 必測與量測（貼實際輸出）
- 紅隊的必測反例與 13 種錯版；隨機歷史 3,000 段以上（新種子），補上它沒涵蓋的：兩頁之間匯入、進行中、開始日、更新日、commit、同一 Agent 兩種寫法、暫停與恢復。真值是逐筆過濾再排序，差異 0。
- 分布不只「不合的排在前面」，也要有常見用法：1 個專案、5 個、200 個專案；只有一種 Agent；大部分紀錄都通過；大部分是待查；文字搜尋有命中但都很舊。每種都量修改前後的步數、列數、冷讀頁、毫秒。
- S、M、L 三級各一次；寫入一筆、作廢、恢復的步數；檔案大小；升級時間拆成備份與遷移兩段。
- 從 46、77、78 升級，和全新資料庫比對索引定義；升級中途被殺後重試。
- Node 26.15.1：build、typecheck、lint、format:check、未使用匯出、storage 全套、mcp、server；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 只交回和基準不同的案例；規模測試 S、M。
- 每個提交單獨 build、typecheck、lint、它改到的測試都過；測試先看到紅再修。

欄位讀者：用 `git grep -nE "idx_sessions_completed|idx_sessions_agent_client_project|displaySource" -- packages apps tests scripts` 列出並逐一處理。
共用狀態：無（只改索引與讀取，不新增欄位、資料表或跨連線的狀態）。屬 Phase 3。

```
L1（基準 43 處）git grep -n 'idx_sessions_completed\b' -- 'packages/*/src/*' tests packages/storage/bench
L2（基準 10 處）git grep -n 'idx_sessions_agent_client_project' -- 'packages/*/src/*' tests packages/storage/bench
L3（基準 22 處）git grep -n 'displaySource(\|countSource(\|buildFilter(' -- 'packages/*/src/*'
L4（基準 17 處）git grep -n 'listSessionsByCursor(\|listSessionsForAgent(\|listSessionsPage(\|getAdjacentSessions(' -- 'packages/*/src/*' 'apps/*/src/*'
L5（基準 22 處）git grep -n -E 'ORDER BY s\.completed_at' -- 'packages/storage/src/*'
L6（基準 41 處）git grep -n 'idx_sessions_project_voided_completed\|idx_sessions_project_completed_walk' -- 'packages/storage/src/*'
L7（基準 5 處）git grep -n 'SESSIONS_BY_COMPLETED' -- 'packages/storage/src/*'
```

## 原則與證據
照 S/redesign/brief-principles.md（全文附在最後；每個主張附指令與輸出）。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。長的測試分份平行。
- 只推 `claude/list-bounds`。不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案。
- 提交署名用兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交與檔案不寫模型名稱。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。

## 交回方式（全文：資料安全）
報告全文放在最後一則回覆。

## 輸出
最後一則回覆，繁體中文，標題「# 工作清單有界讀取 第一輪回報」：第一行寫結論與最後提交的完整 SHA；和紅隊規格不同的地方；量測表；要核准的數字表；改過的既有測試逐條說明；「## 四問」；「## 同類」（附指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。完成時用 send_message 通知派工的會話一句話。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
