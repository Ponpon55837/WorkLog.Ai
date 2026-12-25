# 單筆未結項的複查日期（#570）：規格與原型

基準 `6132d54dc06164c3b3de9e9937503ad32c00eedb`。這裡只有原型與測試，沒有改產品。

## 1. 式子

```text
later(i, now) = pending(i) ∧ ∃a: a.key = (project(i), 'outstanding', i.id)
                             ∧ a.state = 'snoozed' ∧ a.source_revision = R(i) ∧ a.snoozed_until > now
R(i)          = lower(hex(i.updated_at)) ‖ '0000000000000000'        （64 個十六進位字元）
until(D, 時區) = 當地 D 日開始的瞬間 = dayStartIn(時區, D)，D 必須晚於當地今天
now 檢視      = all \ later；total(now) = total(all) − total(later)
merge(L, F)   = 這台電腦有那一列就整列取 L；沒有就是「可見」
```

- 首頁的專案延後就是同一條規則：來源是專案時 `source_id` 是專案 ID，`R` 是該專案未結項的雜湊；來源是單筆時 `source_id` 是未結項 ID，`R` 是該筆的 `updated_at`。兩種鍵不會相撞，不需要第二套延後。
- `updated_at` 只在狀態寫入時前進，而且嚴格遞增（`advancedAtSql`）；改位置、改文字與退役都不動它。所以任何人用任何方式結案，日期就自動失效；重新開啟立刻可見；改文字則保留日期。不需要另外寫清除程式。
- 相等的瞬間算「到了」，當天零點就出現。
- 日期不寫到未結項那一列，所以清理提案的快照（比對 `updated_at`）、專案提醒的雜湊和 Agent 的上下文都不受影響。

### 為什麼不加欄位

`attention_preferences` 已經有狀態、到期時間、來源版本、唯一鍵與專案刪除時的連帶刪除。改在 `outstanding_items` 加欄位，五個寫狀態的地方都要記得清掉它，還要加匯出欄位、遷移與同步語意。不需要新表、新欄位、新索引或設定。

## 2. 現況

`run-product.mjs` 在已發行的程式上重現：

| 情境                 | 首頁提醒 | 已延後 | 未結項清單 |
| -------------------- | -------- | ------ | ---------- |
| 一個專案兩筆未結項   | 2 筆     | 無     | 2          |
| 延後七天             | 無       | 2 筆   | 2          |
| 同專案再多一筆未結項 | 3 筆     | 無     | 3          |

要對單筆設定偏好會得到 `not_found`。所以能力缺口還在：只能整個專案一起延後，而且同專案有任何新增就全部回來。

是否值得做，合成資料回答不了。#570 第 4 項要用「等樣本累積」與「等實機可用」兩種真實回顧和現況比較；多半只看整個專案時，維持現有提醒即可。

**最小形狀**：單筆設定或取消日期、清單三種檢視、批次操作帶上檢視。不做通知、排程、週期、每筆備註或設定頁。

## 3. 讀取

| 讀取         | 走法                                                                                                            | 完整度 |
| ------------ | --------------------------------------------------------------------------------------------------------------- | ------ |
| later 與筆數 | 從該專案 `kind='outstanding'` 的偏好列出發，再以主鍵找未結項與 Session                                          | 精確   |
| all、now     | 原本的清單走法，每筆多一次 `(project_id, kind, source_id)` 唯一索引查找                                         | 精確   |
| 全選 ID      | 原本的 `walk_seq` 走法加同一條件；游標的篩選要包含 `view`                                                       | 精確   |
| 批次檢查     | 以主鍵找送來的 ID，每筆一次唯一索引查找                                                                         | 精確   |

- 沒有新的取樣窗口，因此沒有新的「未查完」狀態。既有的回應大小截斷與接續方式不變；`relatedPending` 仍照它原本的窗口回報。
- 同一個請求裡的總數、列與 `reviewAt` 要用同一個 `now` 和同一個讀取交易。
- 舊的偏好列不影響結果，只讓 later 的筆數多查一列；每筆未結項最多一列。

### 成本

`run-cost.mjs`；D 是正在等的筆數；依序為 executions／rows／bytes／vmSteps。原型每列回傳的欄位比產品少，bytes 不能直接相比，要比 vmSteps。

| 讀取                  | 1,000 筆                  | 20,000 筆                    |
| --------------------- | ------------------------- | ---------------------------- |
| 產品現有清單，第 1 頁 | 4／53／14,430／22,502     | 4／53／14,430／383,502       |
| 產品現有清單，末頁    | 4／53／14,430／72,803     | 4／53／14,430／1,440,803     |
| 產品現有全選一頁      | 3／1,002／44,322／23,056  | 3／5,003／220,366／115,076   |
| D=0：now 第 1 頁      | 3／52／4,866／21,069      | vmSteps 363,069              |
| D=20：all 第 1 頁     | 2／51／5,338／20,636      | vmSteps 362,636              |
| D=20：now 第 1 頁     | 3／52／4,866／22,431      | vmSteps 364,431              |
| D=20：later           | 2／21／2,428／1,499       | vmSteps 1,499                |
| D=20：later 筆數      | 1／1／8／587              | vmSteps 587                  |
| D=20：now 末頁        | 3／32／2,926／72,037      | vmSteps 1,430,537            |
| D=20：now 全選一頁    | 1／980／43,120／36,201    | vmSteps 180,056              |
| D=半數：now 第 1 頁   | 3／52／4,866／37,115      | vmSteps 645,115              |
| D=半數：later 第 1 頁 | 2／51／6,058／34,259      | vmSteps 680,259              |
| 批次檢查 100 筆       | 1／100／3,600／1,914      | vmSteps 1,914                |
| 設定 100 筆           | 2／100／16,700／50,742    | vmSteps 50,742               |

一般情況（D=20）下 now 第 1 頁和現有清單同量級；later 只和設過日期的筆數有關；全選每頁約為現有的 1.6 倍。最壞情況是半數都在等，now 第 1 頁約 1.7 倍，later 會隨 D 線性增加。清單隨未結項總數增加是既有成本，不是這項設計帶來的。

## 4. 介面

### REST

- `GET /api/outstanding-items` 與 `/ids` 加 `view=now|later|all`，預設 `all`，所以舊呼叫端結果不變。`view` 不是 `all` 時 `status` 必須是 `pending`，否則 400。清單另回 `laterTotal`。
- 未結項多一個選填欄位 `reviewAt`（瞬間），只有正在等時才有。
- `PATCH /api/outstanding-items/review-date`：`{ itemIds: 1..100 個, date: "YYYY-MM-DD" | null, timeZone }`。`null` 是取消。全部成功或全部不寫；日期相同算重複，不寫入。
- 既有的批次改狀態多一個選填 `expectedView`。`now` 或 `later` 時，目前檢視已經不同的項目讓整批以 409 `conflict` 拒絕並列在 `invalidItemIds`；`all` 或沒帶就不檢查。檢查必須在改狀態的同一個寫入交易裡。

| 情況                               | 結果                                        |
| ---------------------------------- | ------------------------------------------- |
| 日期不晚於當地今天                 | 400 `date_not_future`                       |
| 日期或時區格式錯誤、超過 100 筆    | 400，走現有的輸入驗證                       |
| 項目不存在                         | 400 `invalid_items`，附 ID                  |
| 項目已結案或來源 Session 已作廢    | 409 `status_conflict`，附 ID，整批不寫      |
| 專案已停止追蹤                     | 沿用現有的專案拒絕                          |
| 批次改狀態時檢視已經不同           | 409 `conflict`，原因 `view_conflict`，附 ID |
| 沒有項目在等                       | 200，空清單，`laterTotal: 0`                |
| 全部都在等                         | 200，now 空清單，`laterTotal` 大於 0        |

### MCP

- `work_list_outstanding_items`、上下文與 `relatedPending` 一律列出全部，正在等的項目多 `reviewAt`。
- 工具說明要寫：`reviewAt` means the user put this open item off until then. It is still open, not completed; it is only left out of the user's "Ready now" list.
- 新工具 `work_defer_outstanding_items`：`{ itemIds, date | null, timeZone? }`，覆寫且冪等。不併進 `work_resolve_outstanding_items`：那個工具的意思是結案，也需要 `sessionId`。
- 只有使用者要求時才設定日期；工具說明要寫明。新增工具後，Agent 需要重新連線。

### 網頁

- 用現有元件：`UiActionMenu` 選檢視與列操作、`UiLabel` 顯示日期、現有的日期選擇元件。只有深色，不加新樣式。
- 預設檢視建議「現在可看」，並且只要 `laterTotal` 大於 0 就固定顯示「另有 N 筆稍後再看」，點了切換檢視。
- 換檢視要清除選取。批次送出選取當時的檢視。409 沿用現有做法：拿掉 `invalidItemIds` 後重試，並顯示被略過的筆數。
- 查詢鍵加入 `view` 與 `todayStore.today`。`today` 在跨午夜、聚焦與恢復可見時更新，所以隔日會自動重抓。
- 首頁專案提醒仍計入全部，文字註明「包含稍後再看的項目」。

| 用途         | 繁體中文                             | English                                                      |
| ------------ | ------------------------------------ | ------------------------------------------------------------ |
| 檢視         | 現在可看／稍後再看／全部待處理       | Ready now / Later / All open                                 |
| 列操作       | 設定複查日期／改期／取消，立即顯示   | Set review date / Change date / Show now                     |
| 列標籤       | {date} 再看                          | Back on {date}                                               |
| 提示         | 另有 {count} 筆稍後再看              | {count} more for later                                       |
| 全部都在等   | 目前沒有要看的項目，{count} 筆稍後再看 | Nothing to look at now. {count} for later                  |
| later 空清單 | 沒有稍後再看的項目                   | Nothing is put off                                           |
| 日期錯誤     | 請選今天之後的日期                   | Choose a date after today                                    |
| 項目已結案   | {count} 筆已結案，沒有變更任何項目   | {count} items are already closed. Nothing was changed        |
| 選取已過時   | {count} 筆已改為其他檢視，沒有處理   | {count} items moved to another view and were left as they are |
| 首頁提醒     | 包含稍後再看的項目                   | Includes items put off                                       |

## 5. 匯出、匯入、合併與刪除

- 匯出檔已經包含 `attention_preferences`，單筆日期的列可以直接匯入，格式不變。
- 新電腦匯入後一律可見，和現在的專案延後相同。日期是這台電腦的安排，不同步。
- 兩台電腦設不同日期：各自保留自己的。
- **既有錯誤，要先修**：`LOCAL_DERIVED_FIELDS.attention_preferences` 只有 `state` 與 `snoozed_until`。檔案較新時，本機保留舊的延後，卻換成檔案的 `source_revision`，等於把舊延後套到使用者沒看過的內容上。已發行的專案提醒就會這樣被藏起來。修法是整列都留在本機：`["source_revision", "state", "snoozed_until", "revision", "updated_at"]`；`run-product.mjs --merge-kept-whole` 在記憶體中套用後兩個案例都正確。
- 永久刪除 Session 時，現有的觸發器不會刪單筆未結項的偏好，會留下一列。在 `session-deletion-service.ts` 刪未結項之前，用同一交易刪掉它們，不需要遷移。

## 6. 驗證

| 指令                                   | 內容                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------ |
| `node run-history.mjs 60 80 1000`      | 60 段隨機歷史，每段 80 步，種子從 1000 起；每步比對三種檢視、分頁、全選與總數 |
| `node run-mutants.mjs`                 | 14 個錯版，每個都必須變紅                                                |
| `node run-product.mjs`                 | 已發行程式上的現況、合併、刪除與匯入                                     |
| `node run-product.mjs --merge-kept-whole` | 同上，在記憶體中套用合併修正                                          |
| `node run-cost.mjs 1000 20000`         | 成本                                                                     |

先執行 `pnpm install --frozen-lockfile` 與 `pnpm build`。`truth.mjs` 用動作紀錄推導誰在等、等到何時，不匯入產品程式，也不看偏好列、版本或 `updated_at`；哪些項目未結或已結，取自已發行的清單讀取。儲存層是真的，時鐘固定。結果：240 段、19,200 步，差異 0；14 個錯版存活 0。

## 7. 給實作者的邊界

1. 規則只寫一份：專案提醒與單筆共用同一個「是否仍適用」函式與同一個寫入函式。
2. 不寫未結項那一列。寫了會讓清理提案變成 `stale_proposal`（錯版 `touchesItem`）。
3. 相等的瞬間算可見；日期用使用者的時區，不用 UTC。
4. 篩選在分頁之前；全選與清單用同一條件；總數用 all − later。
5. 批次檢查與改狀態在同一個寫入交易；「全部待處理」的選取不檢查檢視。
6. 作廢的 Session 不列也不計；還原後日期若未到仍有效。
7. Agent 的讀取不能預設篩掉正在等的項目。
8. 要更新的測試與文件：`version-rank-scan`、`read-columns`、`routes`、`rest-docs-parity`、MCP 的 `server`、`docs-parity`、`response-size`、`project-data`、`session-deletion`，以及 `docs/rest-api.md` 與 CHANGELOG。

### 提交切法

1. 合併修正：偏好整列留在本機，附專案提醒的重現測試。可單獨發行。
2. 把「是否仍適用」與寫入抽成共用函式，行為不變。
3. 儲存層：單筆設定、取消、三種檢視、筆數、批次檢查、Session 刪除，附隨機歷史測試與成本基準。
4. REST 與文件。
5. MCP 工具、`reviewAt` 與文件。
6. 網頁、中英文字與元件測試。

## 8. 同類軟體

| 軟體         | 查證                                           | 思路                                                                        |
| ------------ | ---------------------------------------------- | --------------------------------------------------------------------------- |
| Taskwarrior  | 2.6.2 套件的說明文件與 ChangeLog               | 2.6.0 移除 waiting 狀態，改成「wait 晚於現在」就算 waiting；到期自動可見    |
| GTG          | 0.6 原始碼 `GTG/core/treefactory.py:168-187`   | 可做檢視 = 進行中 ∧ 已開始 ∧ 可動手，由開始日期算出                         |
| Org mode     | 9.6.10 原始碼 `org-agenda.el:765-775`          | 忽略未來排程是檢視的選項，項目本身不變                                      |
| Things       | **未驗證**（只看到搜尋摘要，網站無法連線）     | 開始日期與期限分開，日期到了移到 Today                                      |
| OmniFocus    | **未驗證**（同上）                             | 延到日期之後才算可處理，但仍是未完成                                        |

共同點是「等待」由日期算出，不是另存的狀態。這裡不同的地方：結案會讓日期失效；Agent 與全部清單一直看得到；批次操作會檢查選取時的檢視。

## 9. 限制

- 使用者結案後再復原，日期不會回來，項目直接可見。
- 日期在設定時換成瞬間；之後換時區，仍照原本時區的那一刻出現。
- 遮蔽敏感內容若改寫未結項的 `updated_at`，日期會失效，結果是提早可見，不會漏看。
- 不記錄是誰設定日期，不跨電腦同步，不通知。
- 網頁行為（跨午夜重抓、清除選取、409 重試）只讀過程式，沒有做原型。
