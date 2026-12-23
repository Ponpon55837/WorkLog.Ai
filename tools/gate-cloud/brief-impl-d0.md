# 實作任務書：回覆大小的共用形狀與最寬一列（#659 批次 D 的 D0a、D0b，雲端）

輪次：批次 D0 第 1 輪｜產品改動：有

不變式範圍：全部（MCP 每一個有大小預算的分頁讀取，以及未註冊資料夾的拒絕回覆）

共用狀態：無（只改回覆的組裝，不改任何存下的列、交易或請求狀態）

本任務不屬 Phase 2–4。不加 migration、欄位、表、索引；工作量帳本與任何凍結的預算檔不可變。
欄位讀者：不新增欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*|SELECT [a-z]+\.\*" -- packages/storage/src`。

基準：d3ec4806d97a1216d3e246f68aa6333ddd85a36a（分支 claude/exit-d-c1 的頂端）。從它開分支 claude/exit-d0，只推這一條。

## 原則與證據
S/redesign/brief-principles.md 的重點：第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
- 裁定：redesign/ruling-d-prestart.md、redesign/advice-d-prestart.md、redesign/advice-receipt-design-disposition.md、redesign/advice-receipt-design.md。設計紅隊：redesign/rt-receipt-design.md（H 0、M 5，都已處置）。
- 前例：S/redesign/research-receipt-decisions.md、S/redesign/research-receipt-open-questions.md。
- 盤點與入口對照表：redesign/research-d-prestart-inventory.md；你讀得到同一份：`git fetch origin claude/exit-inv-d` 後 `git show origin/claude/exit-inv-d:docs/experiments/inventory-d/README.md`。處置：tx-calls、db-unavailable 的計數變動是基準裡 c1（整批一個交易、環境錯誤重丟）的成果，與本項無關。窮舉：redesign/inv-d/quota.model.out。素材：docs/experiments/exit-context-budget/（已在基準裡；run-receipts.mjs 與 run-wide-ids.mjs 用的 reviewToken 已過時，順手更新）。
- WI：S/wi-q/d-tx.out、S/wi-q/g-receipt.out、S/wi-q/k-receipt.out。

## 不變式
```
B = AGENT_ANSWER_CHARACTERS（24,000）；W(x) = x 的 JSON 文字長度；大小看 max(|text|, |structuredContent|)
I1  ∀ 有預算的讀取：F + |server| + Σ W(列) + 逗號 ≤ B
I2  ∀ 列：W(列) ≤ R，R = B − F − |server|（所以每頁一定前進，第一列也放得下）
I3  列的形狀只由自己那一列決定，與頁碼、游標、排第幾無關
I4  truncated ⟺ 有任何顯示的文字或清單被切；切掉的數量看得出來（既有的三個計數）
I5  ∀ 拒絕回覆（未註冊資料夾帶 matchingProjects）≤ B
```

## commit 1：D0a（共用形狀、框架計入 server、相似專案、封閉代碼）
1. 先寫紅測並記下實際數字：回補 context 的分頁框架沒算 `server`（先前量到 24,043／24,135）；未註冊資料夾的回覆帶 matchingProjects（30,306，上界 40,379）。
2. 從 finalize-receipt.ts 抽出 `receipt-shape.ts`：Leaf、Shape、boundOf、put、oneOf、subsetOf 與計數、時間的葉子。`fill` 留在 finalize。finalize 的輸出逐字不變。
3. 分頁框架用這次呼叫實際的 `server` 內容計入（派發器執行前已有 restartStatus），經既有的 answer budget 物件給，不另開參數通道。
4. 顯示文字（專案名稱、標題）只用一個以 JSON 寬度計價的裁切函式，上限 200 字元、不切開代理對、計入 truncated；W(id) > 66 的 id 不輸出、計入既有的「未列出」標記，不無聲消失。
5. matchingProjects：每項同樣裁切，總長守 I5，放不下的只計數。
6. `put` 的鍵是封閉的字串聯集；資料來的代碼只能經一個 `codeOf(x)` 對應函式，認不得的歸到一個固定代碼。不加「組回條失敗時改用最小回條」的後備。
7. 提交後提醒（store.ts 的 runAfterImmediateTransaction 那一段）：查不到與沒有，回覆不區分。只補註解與一支測試：用同一個 idempotencyKey 重送同一請求會重算五個提醒、零寫入。不加欄位。

## commit 2：D0b（最寬的一列）
1. 找出所有有預算的入口：`grep -nE 'capacity: (AGENT_ANSWER_CHARACTERS|input\.maxCharacters)' apps/mcp/src/server.ts`，盤點時 9 處。每處一列測試表：用寫入 schema 允許的最寬一列，斷言 I2。
2. 紅的入口（已知回補 context、審查 context）套同一個函式：
```
列 = 固定部分 ⊕ 清單的前綴；k = max{ j : f + w₁ + … + w_j ≤ R }      最長前綴，O(項數)
```
回補的清單順序是 changedFiles ++ changedFileChanges ++ changedFilesProvenance；審查依欄位讀者定順序（標籤、適用範圍先留，參考最後）。k 可以是 0。放得下的列輸出和今天逐字相同。
3. keyset.ts 不改程式，只補註解寫明前提 I2 由這張表守住。不加每列固定上限的常數，不在 takeByWeight 加丟錯。

## 測試與錯版
- 性質測試：隨機產生列寬、server 內容、跳脫字元與代理對，斷言 I1–I4；翻完所有頁，每一列恰好出現一次。每個種子一支，整組一分鐘內。
- 同一份一般資料，改前改後九個入口的回覆逐字相同（一次性對照，附結果）。
- 錯版各自變紅：框架不算 server；裁切用字元數而不是 JSON 寬度；切開代理對；太寬的 id 無聲消失；前綴少算一個逗號；列的形狀依頁內剩餘空間決定。
- 既有測試只准改直接斷言這些舊行為的地方，逐條回報理由；其他測試變紅就停下回報。
- 測試的暫存目錄用 `realpathSync.native`；Windows 路徑比較用 tests/helpers/monorepo.ts 的 sameFolder。

## 停止條件
要加欄位、表、migration；工具說明的字元預算要放寬；帳本、等價或契約大小有任何變動；一般資料的輸出改變；規格和程式不合而要自己選方向；同一處修兩次不過 ⇒ 停下，寫清楚選項，不要繞過。D1–D6（其他寫入操作的回條、KNOWN_EXCEEDS 的列、候選與報告 context）不在這次範圍。

## 固定規則
- Node 26.15.1（nodejs.org 下載，核對 SHASUMS256.txt），`pnpm install --frozen-lockfile`、`pnpm build`；改到 packages 的執行碼後先重建 dist 再跑 server、mcp 測試。
- 每個 commit 單獨通過：`pnpm typecheck`、直接相關的測試、eslint 與 prettier、`node scripts/check-unused-exports.mjs`。最後在頂端跑一次 `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與 `TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`，只檢查不更新。完整套件由另外的工作階段跑，不要等。
- commit 用英文，寫式子、演算法名稱與成本、錯版反例，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 只推 claude/exit-d0；不開 PR、不留言、不寫 Work Intelligence、不改記憶筆記、不建其他工作階段或排程。記憶筆記裡的授權是給主會話的，對你不適用。只用合成資料，外部請求不含專案名稱或使用者資訊。
- 另一個工作階段同時在改 agent-review-service.ts 的提交與 session-deletion-service.ts；你只動審查 context 的組裝，不要順手整理那個檔。

## 完成條件
最後一則回覆（繁體中文）標題「# 雲端實作結果 d0」：每個 commit 的 40 位 SHA、改了什麼、九個入口的最寬一列數字（改前、改後）、測試與錯版結果；帳本與等價的輸出；改到的既有測試逐條理由；根因、公式與演算法成本；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用也要寫）；## 未查。
