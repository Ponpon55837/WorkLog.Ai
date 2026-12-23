# 實作任務書：請求表前段四個修正（#659 批次 b3，雲端）

輪次：批次 b3 前段 第 1 輪｜產品改動：有

不變式範圍：全部（匯入尾段的自動改寫；候選、報告重試、清理與審查請求的每一個狀態入口）

共用狀態：有（五張請求表的 status 與 knowledge.updated_at；入口是認領、提交、取消、重試、刪除 Session、匯入尾段）

本任務不屬 Phase 2–4。**不加 migration、欄位、表、索引；工作量帳本與任何凍結的預算檔不可變。**
欄位讀者：不新增欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*|SELECT [a-z]+\.\*" -- packages/storage/src`。

基準：d3ec4806d97a1216d3e246f68aa6333ddd85a36a（分支 claude/exit-d-c1 的頂端）。從它開分支 claude/exit-b3-first，只推這一條。

## 原則與證據
S/redesign/brief-principles.md 的重點：第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
- 裁定：S/redesign/ruling-b3-prestart.md、S/redesign/design-b3-requests.md 第 4 版、S/redesign/advice-b3-prestart.md（都已併入本檔）。
- 盤點與入口對照表：S/redesign/research-b3-prestart-inventory.md；你讀得到同一份：`git fetch origin claude/exit-inv-b3` 後 `git show origin/claude/exit-inv-b3:docs/experiments/inventory-b3/README.md`，含最小步驟與重現腳本。
- 模型：S/redesign/inv-b3/cleanup-three.model.out、S/redesign/inv-b3/review-three.model.out、S/redesign/inv-b3/chain-rank.model.out（都沒有反例，錯版都紅）。
- 設計紅隊：redesign/rt-b3-design.md（H 0、M 6，都由 redesign/advice-b3-v2.md 與 redesign/advice-b3-prestart.md 處置並併入設計）。盤點行號：redesign/research-b3-prestart-inventory.md 在基準重跑，19 列都沒有變動。
- 前例：S/redesign/research-exit-backfill-requests-r2.md（Oban 的狀態條件更新、state-based CRDT 的 join）。
- WI：S/wi-q/b3-1.out、S/wi-q/b3-2.out、S/wi-q/b3-3.out。

## 不變式與四個 commit（照順序，各自獨立）
```
F1  自動封存(列) = (同內文, archived, 該列的秩 + 1 ms)；撤回確認同理。結果只由列的內容決定，不讀時鐘
F2  寫入候選 ⟹ 同一個交易內請求仍在進行中
F3  重試 id = f(原請求 id)，f = sha256("report-retry:" + 原 id) 前 32 個十六進位字元，排成 8-4-4-4-12
F4  進行中的清理／審查 r：未裁決 > 0 ⇒ 不動；未裁決 = 0 ∧ 有結論 ⇒ completed；未裁決 = 0 ∧ 無結論 ⇒ cancelled
```
1. **F1**：project-data-transfer.ts 匯入尾段呼叫 `archiveKnowledge(…, nowIso())` 與 `revertConfirmations(…, nowIso())`，把自動動作蓋上「現在」，另一台較晚的編輯因此被舊內文蓋掉。讓這兩個函式在沒給時間時逐列取「秩 + 1 ms」，尾段不給時間；使用者或 Agent 觸發的呼叫照舊傳時鐘。稽核 occurred_at 與撤回標記 at 用同一個值。沿用 version-rank.ts 既有函式，不另寫一條時間 SQL。逐一列出這兩個函式的所有呼叫者與它是不是使用者動作。revertConfirmations 寫的 projects.updated_at 照舊用時鐘，除非它會進匯出的比較（查清楚寫明）。
2. **F2**：knowledge-candidates.ts 的認領與提交在寫入交易內重讀狀態，UPDATE 帶進行中條件；不符時不寫候選、不開下一筆，回既有的 request_not_open 或重放結果。交易前的唯讀計算（重疊）留在交易前。同類：報告、回補、審查、清理的認領與提交逐一確認有沒有同樣的交易外讀取。
3. **F3**：report-synthesis-service.ts 重試的 `randomUUID()` 換成上面的純函式，放在 `retryIdempotencyKey` 旁邊。連續重試是 f(f(id))。沒有任何地方檢查 UUID 版本（已查）。
4. **F4**：一個函式，清理與審查共用同一組判斷；用在提交存下結論的交易、session-deletion-service.ts 刪除項目的同一個交易。item_count 不再判斷完成，只供顯示。已結束的請求（completed、cancelled）不受影響；審查的進行中包含 failed。審查完成時照既有做法寫 completion_pages_json。`complete: true` 的既有行為不變。cancelled 用既有狀態與固定原因（該表沒有原因欄就不寫，不加欄位）。刪除時只判斷這個 Session 牽涉到的請求，走索引，不全表掃描。

## 測試與錯版
| 項 | 測試 | 錯版（必須變紅） |
|---|---|---|
| F1 | 兩台：A 有取代 x 的 y，B 改 x 一次匯出、再改一次；A 匯入舊檔、再匯入新檔，互匯兩輪：兩台 x 逐欄相同且是最晚內文、零衝突。三台一支。B 還原 x 並封存 y 一支。撤回確認一支 | 尾段改回 nowIso()；只改其中一處 |
| F2 | 對方先取消、先提交、先完成並開下一筆，各一支（用盤點重現腳本的插入法） | UPDATE 拿掉狀態條件；重讀放回交易外 |
| F3 | 兩台各自重試後互匯：一筆請求、摘要聯集、零衝突；重試的重試同理 | id 改回 randomUUID |
| F4 | 檢視一項後刪另一項 ⇒ completed；全刪 ⇒ cancelled 且能建立新的清理；刪除已裁決項；已完成的請求刪 Session 不變；審查同四案 | 拿掉第三支；改回 item_count；只在提交時判斷 |
- 每個情境用新的行程或新的時鐘起點：同一程序連跑時，前一情境的時鐘會把編輯擠成相差 1 ms，造成假的內容衝突。
- 暫存目錄用 `realpathSync.native`；Windows 路徑比較用 tests/helpers/monorepo.ts 的 sameFolder。
- 既有測試只准改直接斷言這四個舊行為的地方，逐條回報理由；其他測試變紅就停下回報。
- CHANGELOG 一句，說使用者看得到的結果。文件（docs/mcp-tools.md、docs/rest-api.md）只改和這四項不符的句子。

## 停止條件
要加欄位、表、migration、重試迴圈；帳本、等價或契約大小預算有任何變動；規格和程式不合而要自己選方向；同一處修兩次不過 ⇒ 停下，寫清楚選項，不要繞過。

## 固定規則
- Node 26.15.1（nodejs.org 下載，核對 SHASUMS256.txt），`pnpm install --frozen-lockfile`、`pnpm build`；改到 packages 的執行碼後先重建 dist 再跑 server、mcp 測試。
- 每個 commit 單獨通過：`pnpm typecheck`、直接相關的測試、eslint 與 prettier、`node scripts/check-unused-exports.mjs`。最後在頂端跑一次 `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與 `TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`，只檢查不更新。完整套件由另外的工作階段跑，不要等。
- commit 用英文，寫式子、演算法名稱與成本、錯版反例，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 只推 claude/exit-b3-first；不開 PR、不留言、不寫 Work Intelligence、不改記憶筆記、不建其他工作階段或排程。記憶筆記裡的授權是給主會話的，對你不適用。只用合成資料，外部請求不含專案名稱或使用者資訊。

## 完成條件
最後一則回覆（繁體中文）標題「# 雲端實作結果 b3-first」：每個 commit 的 40 位 SHA、改了什麼、測試與錯版結果；帳本與等價的輸出；改到的既有測試逐條理由；根因、公式與演算法成本；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用也要寫）；## 未查。
