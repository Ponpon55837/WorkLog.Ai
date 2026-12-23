# 實作任務書：D0 紅隊兩個 M 的修正（#659 批次 D，雲端）

輪次：批次 D0 第 2 輪｜產品改動：有

不變式範圍：全部（每一個用 AGENT_ANSWER_CHARACTERS 算頁的清單入口）

共用狀態：無（只改 MCP 讀取回覆的組裝，不改任何存下的列）

本任務不屬 Phase 2–4。不加 migration、欄位、表、索引；工作量帳本與任何凍結的預算檔不可變。
欄位讀者：不新增欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*|SELECT [a-z]+\.\*" -- packages/storage/src`。

基準：2c1120fa3638aef28c6fc1445fa210c2ec555d96（分支 claude/exit-d0-r2 的頂端）。從它開分支 claude/exit-d0-r3，只推這一條，只加一個 commit。

## 原則與證據
S/redesign/brief-principles.md 的重點：第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
- 研究與入口對照表：redesign/research-d0-row-cut.md。
- 前例：S/redesign/research-receipt-decisions.md（輸出端用省略加標記，不回頭限制既有資料）。紅隊：redesign/cloud/rt-d0.md。設計紅隊：redesign/rt-receipt-design.md。
- 盤點：redesign/research-d-prestart-inventory.md。處置：mcp-budget 9 變 11 是 D0 的成果；handoff-set、tx-calls、db-unavailable 的變動是 c1 的成果，都與本項無關。
- WI：S/wi-q/d-tx.out、S/wi-q/g-receipt.out、S/wi-q/k-receipt.out。

## 問題（主會話已對照程式確認）
- **M1**：不指定專案的 work_search_knowledge 在回覆開頭放所有追蹤中專案的完整紀錄（server.ts 的 knowledgeAnswer，`projects: result.projects`）。約 100 個專案時，知識本文被裁到幾乎空；106 個以上時回覆超過 24,000。每一列本來就有 projectId、projectName，這份清單是重複的。
- **M2**：列的文字裁法是手寫欄位清單（answer-rows.ts 的四個 `texts`），漏掉 idempotencyKey、review、projectRoot、verification 的其他鍵、doubt.sessionId／at；另外 work_list_sessions、compact 搜尋、清理請求、回補請求、報告請求五個清單根本沒有裁法。匯入檔帶進 3 萬字的值，單頁就超過 B。

## 不變式與公式
```
B = 24,000；W(x) = JSON 文字長度；R = B − F − 1
I1  F 不隨專案數成長：不指定專案時只給 projectCount
I2  W(列) ≤ R：清單取最長前綴（現行）；仍太寬才裁文字
    文字：對列裡每一個字串葉子（任何深度、任何鍵）取同一個寬度上限 L
    L = max{ L : 固定寬 + Σ min(wᵢ, L) ≤ R }        max-min 分配，寬度排序後一次掃描，O(n log n)
    葉子 i 裁到 min(wᵢ, L)（clipToJsonWidth）
I3  放得下的列原物件原樣回；被裁的列一定有標記
```
- `RowForm.texts` 四份手寫函式全部刪掉，由 fitRow 內一個遞迴走訪取代：任何欄位都不會漏，因為沒有清單可漏。`RowForm` 只剩清單前綴與「哪個頂層鍵被裁 → 哪個標記」（審查列要保留 titleTruncated、bodyTruncated、rationaleTruncated；其他一律 textTruncated）。
- 沒有裁法的五個入口全部接上同一個 fitRow。work_list_sessions 有 `weigh` 是 `exact` 下界的約定：確認裁過之後仍成立（不成立就讓 weigh 對裁過的列取較小值），並有測試。
- 短的字串（id、時間、狀態）只有在 L 小於它的寬度時才會被動到；寫一支測試證明一般資料與寫入上限內的最寬列不會動到它們。id 自己就 3 萬字時照同一規則裁，結尾是「…」且有標記。
- 已知限制，寫進註解與 docs：同一列有數千個字串或未知鍵時（只有手工改過的匯入檔才有），每個葉子的最小寬度加起來仍可能超過 R。不為它加後備。
- M1 只改 MCP 的回覆；storage 與 REST 的 `projects` 不動。先 `git grep` 確認 hook、Skill、plugins、測試有沒有讀它。

## L 級一起處理（只改文字）
- fitRow 註解的「longest prefix」改成準確說法：標記先預扣，最多少放一筆。matchingProjects 同。
- I3 註解寫清楚：同一次走訪內，請求與 server 狀態不變時，同一列在每頁相同。
- 審查首頁標題提早讓位維持現狀。

## 檔案範圍
packages/core/src/agent-answer.ts、apps/mcp/src/answer-rows.ts、server.ts（上面九個清單入口）、matching-projects.ts 的註解、packages/storage/src/digest.ts（只在必要時）、相關測試、docs/mcp-tools.md、CHANGELOG.md。另有工作階段同時在改寫入回條（D1）與兩個 context（D6），不要動它們的操作，不要改 `fittedBudget`、`fitRow` 的呼叫簽名。

## 測試與錯版
- 先寫紅：100、106、120 個追蹤中專案的不指定專案搜尋（完整與 compact）；紅隊 M2 表的 13 個匯入欄位各放 3 萬字，走過對應入口的每一頁，斷言 ≤ B 且有標記；修正後全綠。
- 既有 agent-answer-widest-row、fit-row 測試的斷言照舊成立；裁的先後順序由「依欄位」改成「由最寬的開始」而必須改的斷言，逐條回報理由。放得下的列逐字不變：用既有等價檢查與至少 300 列隨機資料新舊比對。
- 錯版各自變紅：L 多一；只走頂層字串；漏一個入口；標記拿掉；專案清單放回去。
- 測試的暫存目錄用 `realpathSync.native`。

## 停止條件
要放寬任何預算數字；工作量帳本有變動；規格和程式不合而要自己選方向；同一處修兩次不過 ⇒ 停下，寫清楚選項。

## 固定規則
- Node 26.15.1（nodejs.org 下載，核對 SHASUMS256.txt），`pnpm install --frozen-lockfile`、`pnpm build`；改到 packages 的執行碼後先重建 dist。
- 單一指令兩分鐘內，長的丟背景。跑 tests/mcp 全部、tests/core、`pnpm typecheck`、eslint、prettier、`node scripts/check-unused-exports.mjs`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`。完整套件由主會話另派。
- commit 用英文，寫式子、演算法名稱與成本、改前改後的數字、錯版，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 只推自己的分支；不開 PR、不留言、不寫 Work Intelligence、不改記憶筆記、不建其他工作階段或排程。記憶筆記裡的授權是給主會話的，對你不適用。只用合成資料，外部請求不含專案名稱或使用者資訊。

## 完成條件
最後一則回覆（繁體中文）標題「# 雲端實作結果 d0-r3」：40 位 SHA、改了什麼、刪了幾行、兩個 M 的改前改後數字、測試與錯版結果、帳本與等價輸出、改到的既有測試逐條理由；根因、公式與演算法成本；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用也要寫）；## 未查。
