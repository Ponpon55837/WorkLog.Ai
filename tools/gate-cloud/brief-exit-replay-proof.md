# 實作任務書：沒有請求指紋的已完成紀錄，不再當成重複（#706）

輪次：重播要有證明 第 1 輪｜產品改動：有

不變式範圍：單點（判定只在 `callVerdict` 一個函式，觀察、寫入、交接預覽三個呼叫點共用它）

本任務不屬 Phase 2–4。不加遷移、不加資料庫欄位、不匯出指紋。欄位讀者：sessions 不新增欄位；SELECT * 讀者用 `git grep -nE "SELECT (\*|s\.\*)" -- packages/storage/src` 查，本題不改它們。工作量帳本預期不變，變了就停下回報，不改帳本。

## 原則與證據
S/redesign/brief-principles.md 的重點：從第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
設計：S/redesign/advice-h3.md（主會話已採用）。前例：IETF Idempotency-Key 草案，指紋只蓋部分內容時，其餘不同的請求會被當成同一個，正是現在的錯（原文出處在設計檔）。不做前例研究：理由是顧問已讀過這份草案的原文並逐點對照，這裡只實作定案。WI：S/wi-q/h3-1.out。
基準：d2ce3ec3fc16532226d05a0cde47805d1a52944a

## 問題
`sessions.request_fingerprint` 只留在本機。升級前完成的列與匯入來的列沒有指紋，今天只比摘要：同一個 key、同一段摘要、不同的驗證與檔案與後續事項，會回 `duplicate: true`，新內容沒有存下。
使用者裁決：「內容不同回 content_differs；舊紀錄無法確認等價時回明確衝突。」

## 不變式
```
replay(q, r)  ⟺ r.fp = fp(q)                    沒有指紋的列恆不成立
rewrite(q, r) ⟺ ¬replay ∧ r 是進行中
differs(q, r) ⟺ 其餘；零寫入
cause = key_held_elsewhere（沒有 sessionId）｜unconfirmed（r.fp = NULL）｜content_differs（其餘）
```

## 改什麼
1. `packages/storage/src/store.ts` `callVerdict`（約 3464）：刪掉結尾的摘要比較，改成 `return "differs"`；不再用到的參數拿掉，三個呼叫點（約 2438、2559、3449）跟著改；`handoffVerdict` 與 `storedCallOf` 只留還有人讀的欄位。註解改成現況。`sameSummaryText` 還有兩個用途，保留。
2. 衝突回應（約 2580）：`stored.fingerprint === null` 時換一段 reason：說明紀錄是升級前完成或匯入而來、無法確認內容相同、沒有寫入任何內容、紀錄還在請先讀它、要補請用對應的更新工具、**同一件工作不要改用新的 key**。結果型別（packages/core/src/index.ts 的 `FinalizeIdempotencyConflictResult`）帶 `cause: "unconfirmed"`。`suggestedTool` 的規則不動（摘要不同才給）。
3. `apps/mcp/src/finalize-receipt.ts`（約 262、633）：`cause` 多一個值 `unconfirmed`，由結果帶來。
4. `apps/mcp/src/server.ts`（約 864）的工具說明補一句 unconfirmed 怎麼走：讀 sessionId，缺的用更新工具補，不要換 key。這段文字有字數預算檢查；放不下就先精簡同一段既有文字而不改意思，仍放不下就停下回報，不改預算。
5. `docs/mcp-tools.md` 約 461–462：把「兩種情況」加上第三種（紀錄沒有留下當時的請求：升級前完成或匯入而來）。`git grep -n "idempotency_conflict" -- plugins docs .agents` 有重送說明的一併改。CHANGELOG 的未發佈段若有這條分支的寫法就補一句，沒有就不加。
6. **不動**：store.ts 約 1322–1331 的交接預覽。它先看指紋不是空的才說「變過」，這個條件從此是必要的；在註解寫明理由。

## 測試與錯版
- `tests/storage/finalize-replay.test.ts` 約 178 的案例斷言「只改標題回 duplicate」，那正是這次要修的錯，屬於契約改變：改成原樣重送、只改標題、只改摘要三種都回 `idempotency_conflict`、資料版本不變；前兩種 `unconfirmed` 且沒有 `suggestedTool`，第三種有。
- 190 行附近（開工紀錄改寫一次）與 `tests/mcp/handoff-reimport.test.ts` 不改，必須維持綠。
- 新增：兩個真實的最新版資料庫，A 結項、匯出、B 匯入，B 用同一個 key 送「原樣」「不同驗證」「不同檔案」「不同後續事項」四種，都回衝突、該列與 data_revision 都不變；匯入的進行中紀錄仍能由另一個 checkout 完成；同一個資料庫原樣重送仍回 `duplicate: true`。
- 新增：真實舊 schema（tests/fixtures/upgrade/ 的樣本）升級後，對已完成的列用同一個 key 重送回 `unconfirmed`、零寫入。
- 新增：MCP 回條帶 `cause: "unconfirmed"` 與 sessionId，長度仍在上限內。
- 錯版逐一放進去確認變紅，貼輸出：放回摘要比較；回條一律 `content_differs`；拿掉預覽的指紋條件。

## 停止條件
名單外的既有測試變紅；工作量帳本或工具說明預算有數字變動且無法避免；要改名單外的產品檔；同一處修兩次不過。遇到就停下回報，不自行改設計。

## 雲端環境與固定規則
- 你在獨立的雲端機器。儲存庫 Ponpon55837/WorkLog.Ai。Node 用 24.24.0 以上的 24 版，或 26.15.1 以上。`git fetch origin claude/backend-redesign-1.8`，`git switch -c claude/exit-replay-proof d2ce3ec3fc16532226d05a0cde47805d1a52944a`，`git rev-parse HEAD` 要相符，不符就停下回報。依賴用 `pnpm install --frozen-lockfile`，不改 lockfile，再 `pnpm build`；改了 packages/ 之後先重建，再跑 tests/mcp、tests/server。
- 動手前讀儲存庫的 AGENTS.md 與 `.agents/skills/` 裡的 worklog-backend、worklog-code-layout。
- **只准動這些路徑**：`packages/storage/src/store.ts`、`packages/storage/src/session-repository.ts`、`packages/core/src/index.ts`、`apps/mcp/src/finalize-receipt.ts`、`apps/mcp/src/server.ts`、`docs/mcp-tools.md`、`plugins/`、`.agents/skills/work-intelligence/`、`CHANGELOG.md`、`tests/storage/`、`tests/mcp/`。不改 migration、匯出匯入、package.json、CI、任何基準或帳本。合併前有程式逐個 commit 檢查，動到範圍外（改了再還原也算）整條擋下。
- 完整跑：finalize、handoff、idempotency、import、upgrade 相關的 tests/storage，與全部 tests/mcp；typecheck（含測試的 tsconfig）、lint、格式檢查、`pnpm test:work` 一次。其餘完整套件由主會話交給 CI。長的放背景，不用固定 sleep 當同步。只結束自己啟動的行程。
- 只推 claude/exit-replay-proof；不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence 記錄。記憶筆記裡推送、合併、派工的授權是給主會話的，對你不適用。
- 只用合成資料。外部查詢不得含專案名稱或使用者資訊。發現安全問題只寫在回覆，不寫進 repo。
- 做完就結束，不自己找新題目。

## 完成條件
- 一個 commit（文件可以另一個）；訊息用英文，寫不變式、成本 O(1)、錯版，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。工作樹乾淨並已推送。
- 最後一則回覆以「# 重播要有證明 實作結果」開頭，用繁體中文寫：起始與結束 SHA、每個 commit 改了什麼、測試指令與實際輸出、錯版各自變紅的輸出、`## 根因`、同類搜尋（其他用 idempotencyKey 的寫入是否也有只比部分內容就說重複的，只列出不改）的可重跑指令與判斷、`## 主張分級`（實測／讀碼／推論）、`## 反例嘗試`、`## 前例搜尋紀錄`（每行 `- 查詢：…｜領域：…`，沒查就寫理由）、`## 四問`、`## 未查`。
