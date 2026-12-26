# 任務：索引追平後，顯示「整理中」的畫面自己更新（#659 第二階段）（雲端）

輪次：p2-refresh 第 1 輪｜產品改動：有

不變式範圍：全部（每一個會回「整理中」的查詢、每一個開著的畫面）

共用狀態：有（每個投影回過幾次「整理中」，只在這個程序內計數、不存檔；每個連線已被告知到第幾次。入口：讀取出口、事件輪詢、新連線、連線關閉）

基準：分支 `claude/p2-stack`，完整 SHA 寫在派工訊息裡。
分支：claude/p2-refresh（從基準開，只推這個分支，不開 PR、不留言）。
S/ 開頭的檔案你讀不到，需要的都在本檔；模型 `p2-refresh-2.mjs`、`p2-refresh.mjs` 在同一個資料夾，先讀再跑。前例：S/redesign/research-p2-refresh-prior.md；盤點：S/redesign/research-projection-refresh-inventory.md；裁定：S/redesign/ruling-p2-refresh.md；先前紀錄：S/wi-q/q-p2refresh-ctx.out、S/wi-q/q-p2refresh-rec.out。

## 根因
一個查詢遇到索引還沒追上時會回「整理中」。追平之後沒有人告訴畫面，只有熱點的兩個地方自己每 2 秒重問，其他畫面要等下一次有人寫入才會更新。熱點那兩個計時器在索引永遠追不平時也會一直白問。

## 最終規格（設計紅隊改好的，全部照做）
### 式子
```
P[j]        這個資料庫連線因投影 j 回過 behind 或 rebuilding 的次數，只增不減
told[c][j]  連線 c 已被告知到的 P[j]；新連線是空的（當作 0）
追平 j      ⟺  j 現在的理由 ∉ {behind, rebuilding}
D(c)        = { j : told[c][j] < P[j] 且 j 追平 }
送 changed 給 c  ⟺  資料版本變了 ∨ D(c) ≠ ∅
之後        對 D(c) 的每個 j：told[c][j] = P[j]（因版本變動而送時也一樣）
```
邊界：沒有 P 時 D 是空集合、0 句 SQL；一個投影時等於原式；全部追平時每條連線送一次；P 是整數計數，不會溢位。

### 做法
1. **`read-gate.ts`**：抽出一個函式，由 `standing` 算出理由（`unreadableReason`，再來 `behind`、`skipped`），`projectionReadState` 與追平判斷共用。計數放在 `projectionReadState`，存成 `WeakMap<DatabaseSync, Map<ProjectionDefinition, number>>`。
2. **store** 對外兩個讀取：各投影的 P（不執行 SQL）；某投影是否追平（一句 SQL）。
3. **`server.ts`**：`eventClients` 由 `Set` 改成 `Map<ServerResponse, told>`；連線關閉時 told 自然消失。每次輪詢每個投影最多查一次，只查有連線 told < P 的。
4. **輪詢順序**：讀版本 → 算追平（自己的 `try`，失敗當作沒有追平）→ 送事件 → 更新 told 與 `lastChangeToken`。資料版本、稽核版本、追平三者不互相擋。只送給部分連線時不更新 `lastHeartbeatAt`。保活檢查每次都會走到。`pollDatabaseChanges` 依職責拆開。
5. **網頁 store**：刪兩個計時器、兩個 `RETRY_MS` 與相關 watch。`laterPending` 改成 `{ of: 發出請求時的第一頁, reason }`，只有 `of === first.value` 才顯示；`open()` 仍清空。兩個 store 在 `query.error` 有值時都不回傳 pending。
6. **`useAppRefresh.ts`**：`error` 時若 `source.readyState === EventSource.CLOSED`，丟掉它，5 秒後再 `connect()`（和伺服器的 `Retry-After: 5` 一致）；同時只有一個等待中的重連，停止或隱藏時清掉。重連成功時 `invalidate()` 一次，補上關閉期間漏掉的事件。離線提示只在第一次失敗時設定，重試不重複設定。
7. **文件**：`docs/architecture.md:47`、`docs/rest-api.md:407-408`。

## 入口對照表
| 入口 | 處置 |
|---|---|
| 相關 Session、熱點、熱點 Session、圖的路徑搜尋、報告與總覽週報 | 計數；查詢由 store 持有，收到 `changed` 自動重問 |
| 圖的總數 | 計數但答案精確，多一次重讀，接受 |
| Session 清單搜尋 | 不回「整理中」，不變 |
| REST 開工脈絡與搜尋（`insights.ts:120,134`） | 計入 `search`，不影響 `session_paths` |
| recall、檔案歷史 | 只有 MCP 程序，沒有畫面，不變 |
| 圖與熱點 Session 的「載入更多」 | 不自己重問；第一頁換新時整串重來 |
| 報告匯出、簡報 | 一次性輸出，不變 |

### 必測反例
1. A 追平、B 一直沒追平：A 的畫面更新，之後輪詢 10 次不再通知。
2. 兩條連線，一條先被通知；第二條之後連上也會收到。
3. 答案在連線前產生。
4. 回 `behind` 後變 `newer_version`：通知一次，之後 0 句額外 SQL。
5. 一直追不平：輪詢 10 次 0 通知。
6. 每次輪詢之間都有稽核變動：追平後仍通知。
7. 追平檢查丟例外：`changed` 與保活照送。
8. 只通知一條連線時，另一條的保活不延後。
9. 第二頁 `behind`，再 `changed`：提示消失（第一頁完整、第二頁回 behind、之後全部完整，連送三次 `changed`）。
10. 重讀回 503：只顯示錯誤，不顯示「整理中」。
11. EventSource 進入 CLOSED：5 秒後重連並重讀一次；隱藏時不重連。
12. 沒回過「整理中」：1,000 次輪詢的 SQL 句數與基準相同。

### 錯版（植入後都要紅）
原模型 6 種（共用一個旗標、新連線從 P 開始、只重問已顯示的、沒追平就通知、看邊緣不看計數、第一條連線時歸零），另加：
7. 單一 P 加「都追平」。
8. 單一 P 加「任一追平」。
9. 用 `isProjectionCurrent` 當追平。
10. 保留稽核變動的提早 return。
11. `laterPending` 不綁第一頁。
12. CLOSED 後不重連。

「對沒追平的投影也更新 told」在模型裡沒有反例（300,000 個狀態，未走完），因為重問會再計數；不列為錯版。

### 會動到的檔案與會紅的既有測試
- 產品：`packages/storage/src/projector/read-gate.ts`、`packages/storage/src/store.ts`、`apps/server/src/server.ts`、`apps/web/src/composables/useAppRefresh.ts`、`apps/web/src/stores/hotspots.ts`、`apps/web/src/stores/hotspot-sessions.ts`、兩份文件。
- 必紅（測的就是被刪的計時器）：`tests/web/stores/hotspots-store.test.ts:51`「asks again every two seconds…」、`tests/web/stores/hotspot-sessions-store.test.ts:87`「asks again while the index is being built…」。改成收到 `changed` 才重問，並斷言沒有 `changed` 時不重問。
- 可能要補：`tests/web/composables/useAppRefresh.test.ts` 的 `EventSourceMock` 沒有 `readyState`，也沒有 `EventSource.CLOSED`。
- `tests/server/server.test.ts:419-600` 的 SSE 測試應全部不變。

模型：S/redesign/p2-refresh-2.model.out（兩個投影）；同資料夾另有 p2-refresh.mjs（單一投影，6 種錯版）。兩支都先跑一次。

## 為什麼這樣定（設計紅隊實測的反例，S/redesign/rt-p2-refresh-design.md）
- 計數只有一份時，兩個投影一快一慢會讓畫面永遠停住，或每次輪詢都白問；所以計數以投影為單位。
- 熱點 Session 清單的第二頁回過「更新中」後，連收三次 `changed` 提示都不消失（基準就有的錯）；這張卡一起修。
- 瀏覽器的 EventSource 收到 503 或 500 會永久關閉，不再重連；計時器刪掉後那個分頁就不會更新，所以要第 6 點。
- 規格第 6 點沒有做過原型：先做一個能重現「關閉後不再更新」的測試，再改。5 秒是伺服器回的 `Retry-After`；如果能直接沿用同一個常數就沿用，不要另寫一個數字。

## 要做的事
1. 照規格改，提交依 storage、server、web、文件分開。
2. 盤點每一個會收到 `completeness.state === "pending"` 的畫面與元件，寫明追平後會不會自己更新，並各補測試或說明為什麼共用一條就夠。同時查所有「載入更多」的清單有沒有和熱點 Session 同型的殘留狀態，找到就列出，只修會顯示「整理中」的。
3. 12 個必測反例與 12 種錯版逐一做，附紅綠。
4. 用真的瀏覽器（專案既有的端對端測試方式）跑一次：畫面顯示「整理中」→ 索引追平 → 不重新整理就更新。再實跑一次開發模式代理在 API 重啟時的行為，寫出它回什麼。

## 程式碼品質
一個函式一件事；同一件事一種寫法；重用既有的型別與判斷（`isIndexUnreadable`、`projectionStanding`）；刪掉不再使用的程式；註解只寫原因。跑整潔檢查並貼輸出，變差 0 項。

## 完成條件
- Node 26.15.1。`pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 都 0；`tests/server`、`apps/web` 的單元測試、`tests/storage` 裡和投影讀取有關的測試全過，紅的逐條說明是不是基準就有。
- 量一次：平常狀態下輪詢 1,000 次的 SQL 句數，改前改後相同。
- 只用合成資料，不連外部服務。提交署名只用 `Claude Code <noreply@anthropic.com>`，不寫模型名稱。

## 輸出
最後一則回覆是整份報告，標題「# 追平後自動更新 第一輪回報」：
完整 SHA、每一條完成條件的指令與輸出、畫面盤點表、12 種錯版紅綠、「## 四問」、「## 規則層級」、「## 主張分級」、「## 反例嘗試」、「## 未查」。先推分支再回報，然後用 send_message 通知派工會話一句話。

## 交回方式（全文：資料安全）
報告全文會由派工會話逐字讀，指令與輸出照貼。

## 原則與證據
每個主張附指令與輸出；沒有跑過的寫「未查」。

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
