# 八題重現（Phase 2 P2-0 第 1 步）

[#659](https://github.com/ponpon55837/worklog.ai/issues/659) 的素材。每題一份最小資料、手寫的正確答案、控制組與看起來修好的錯版。這裡不改產品，也不決定修法。

基底是 `e43dcda4`，結果如下：

| 題號 | 結果     | 契約（可以判定的一句）                                                                                   |
| ---- | -------- | -------------------------------------------------------------------------------------------------------- |
| #658 | 重現     | 檔案歷史的一頁，SQL 次數、傳回 Node 的列數、送回 SQLite 的 ID 數都不隨這個檔案的 Session 總數成長        |
| #637 | 重現 | 從一個檔案熱點能讀到它計入的每一筆 Session，總數等於成員數，沿用熱點的排除規則 |
| 637-directory | 重現 | 同一句用在目錄熱點：直接在這個目錄的檔案，每筆 Session 各一次。`--expect-fixed` 分開指定，所以獨立成一個案例 |
| #616 | 不能重現 | 預算內能走到的路徑一定找得到，不受中繼新舊影響；預算用完要標示未完成                                     |
| #571 | 重現     | 作廢一筆 Session 之前，讀得到現行版直接引用它的知識頁（附章節）與會因此失效的現行報告；沒查完不得說 0 |
| #567 | 重現 | 可呈現的報告要指出整理開始後有異動（更新、作廢後還原）的引用來源，以及引用它們的區塊；匯出的 Markdown 附上提示並保留原敘述 |
| #527 | 重現 | 只寫在 `verification.gaps` 的詞，`work_search`、`work_recall` 與 REST 搜尋（`store.search`）都找得到那筆 Session，且只列一次。Session 清單搜尋也要找得到，標示是 gaps |
| #638 | 重現     | 報告來源證據的搜尋，對期間內每筆 Session 的每個驗證、備註、收尾事件都比對，三個讀取入口的成員相同；沒搜尋字時每筆一個預覽並寫共幾筆 |
| #582 | 重現     | 命令選單的搜尋能以頁名、段落標題或正文找到已追蹤專案的現行知識頁，並指出命中的段落；5 頁、每頁 2 段，超過寫剩餘數 |

## 執行

先跑 `pnpm build`，腳本讀的是 `packages/storage/dist`。

```bash
node docs/experiments/p20-issue-repro/run.mjs
node docs/experiments/p20-issue-repro/run.mjs --expect-fixed 527   # 這一題必須全綠，可重複給
node docs/experiments/p20-issue-repro/run.mjs --seeds 120          # 換更多隨機資料，預設 25
node docs/experiments/p20-issue-repro/cases/527.mjs                # 只跑一題，第一個不符的斷言就是結束原因
```

`--expect-fixed 637` 只要求檔案熱點；目錄熱點要另外給 `--expect-fixed 637-directory`。

結束碼：0 符合預期；1 是指定已修的題目還紅、控制組變紅，或錯版沒被抓到；2 是素材本身有錯。

## 檔案

| 檔案           | 內容                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------ |
| `cases/*.mjs`  | 每題的契約、產品讀取（`read`）、真值、錯版與情境                                           |
| `world.mjs`    | 用公開的 store 方法寫入合成資料，記錄以名字稱呼                                            |
| `truth.mjs`    | 直接從事實列用迴圈算出答案，不呼叫產品的讀取、投影或搜尋索引                               |
| `harness.mjs`  | 把產品、真值與錯版各自和手寫答案比對；真值和手寫答案不同時算素材有錯                       |
| `random.mjs`   | 固定種子的隨機歷史。產品與真值不同時，刪到不能再刪，印出最短資料                           |
| `run.mjs`      | 跑全部並印出結果                                                                           |
| `checks.mjs`   | 開工前的三項核對，只印結果                                                                 |

產品多了新的讀取時，只改那一題的 `read`，讓它回傳相同形狀的答案。情境、真值與錯版不用動。

隨機比對另外知道每題在哪些資料上今天就該答對（例如熱點只有 5 筆以下）。在那個範圍內答案不同，會算成素材有錯，不算重現。#658 的成本只由兩種規模的情境判定，隨機比對只比它的答案。

## 既有測試

| 題號 | 已有                                                                                                                                                | 缺                                         |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| #658 | `docs/testing.md` 把檔案歷史的成長列為階段 2 待辦                                                                                                   | 首頁列數與 ID 數不成長的斷言               |
| #637 | 熱點測試的 “ranks files by Sessions that changed them, with failure counts and the newest five Sessions” | 計入的全部成員 |
| 637-directory | 熱點測試的 “groups by directory, filters by date, and limits the result” | 計入的全部成員 |
| #616 | `tests/redesign/fixed/issue-616.test.ts`；`tests/storage/graph-path.test.ts` 的 “finds the two-step path when the relay is among %i Sessions…”      | 無                                         |
| #571 | `knowledge-pages.test.ts` 的 “keeps cited-source review warnings through void and restore…”；`report-presentation-sources.test.ts` 的作廢後拒絕     | 作廢前的影響                               |
| #567 | `report-presentation.test.ts` 的 “gates paused projects, voided sources…”；`report-source-consistency.test.ts`                                      | 畫面與匯出的來源更新提示                             |
| #527 | `verification-gaps.test.ts` 的儲存與遮蔽                                                                                                            | 以缺口的字搜尋                             |
| #638 | `report-evidence-identity.test.ts` 的附件                                                                                                           | 同一 Session 後面的事件                    |
| #582 | `knowledge-pages.test.ts` 的 “returns only the sections matching a query…” 與 “matches CJK query terms…”，都要先指定頁面                            | 不指定頁面的搜尋                           |

## 涵蓋的入口

案例直接呼叫 store 的公開方法，沒有經過 HTTP、MCP 或畫面。並列入口是分兩次找的：第一版只看了讀到的程式，之後才逐題搜尋呼叫端，補上 #527 的 REST 搜尋、#637 的目錄熱點與 #567 的匯出。

| 題號 | 涵蓋的讀取 |
| --- | --- |
| #658 | `getFileHistory` 的首頁與續頁 |
| #637 | `getHotspots`，依檔案與依目錄 |
| #616 | `getGraphPath`，REST 與 MCP 共用 |
| #571 | Session 詳情與相關工作，再實際作廢來核對 |
| #567 | `getReportPresentation`、`exportReportPresentation`（中英文），以及知識頁的對照 |
| #527 | `searchForAgent`、`recall`、`search`、`listSessionsPage` |
| #638 | 報告頁、匯出與 Agent 讀取 |
| #582 | 命令選單用的兩個查詢，以及指定頁面的知識頁讀取 |

匯出的提示不看用字：和沒有提示的內容逐行比較，多出一行或某行多了字就算有提示。來源沒有更新時多出任何一行也會算錯，所以「無異動」之類的固定說明要先改 `cases/567.mjs` 的判定。

## 定稿的產品規則

真值與手寫答案照這一節。前一版列為未決的項目都已定案。

### #658 檔案歷史

- 明細（最近 N 筆、注意紀錄、摘要、每筆未結項數）：傳回 Node 的列數、送回 SQLite 的 ID 數、SQL 次數只隨頁大小。
- 統計（總數、各驗證狀態、廣泛變更、有決策、未結項數、首末日期）：在 SQLite 內算完，只回一列；內部步數可隨這個路徑的筆數線性成長，不可隨其他路徑成長（成長比 ≤ 筆數比）。續頁不跑統計。

`cases/658.mjs` 量的是明細那三個計數；統計的內部步數這裡沒有量。

### #637 熱點成員

`M = { s：有效 ∧ 專案已追蹤 ∧ file_count ≤ 20 ∧ 在期間內 ∧ 碰過這個檔案（目錄：直接底下的檔案） }`，每筆一次。清單 `L` 依 `(completed_at↓, walk_seq↓)`，預覽 `take(5, L)`，總數 `|M|`。目錄一起做，同一條式子。

### #571 作廢前的影響

- `預覽(X) 有答案 ⟺ 作廢(X) 會被接受`。
- `頁(X) = { p：同專案 ∧ version > 0 ∧ 現行段落引用 X }`，同頁一次、附章節。
- `報告(X) = { r：現行 ∧ 引用 X ∧ r 可呈現 }`。
- 查完才能說「N 份」（含 0）；沒查完（整理中、達工作量上限、讀取失敗）說「目前找到至少 N 份」加原因。素材以讓 `report_summaries` 的讀取失敗來造出「沒查完」。
- 已作廢再問：定稿要回作廢本身會回的結果、不列清單。素材只記錄今天的回應，不判定。

### #567 報告來源異動

- `T = request.started_at ?? request.requested_at`；`t(s) = s.content_updated_at ?? s.updated_at`。
- `異動(s) ⟺ t(s) ≥ T ∨ ∃ void_audit e：e.target = s ∧ e.occurred_at ≥ T`；`標(b) ⟺ b.sourceSessionIds ∩ 異動 ≠ ∅`。
- 只說「有異動」，不宣稱內容不同。作廢後還原要提示。只改關聯不算。
- 本機寫入的作廢與還原同時推進 `content_updated_at`，所以第二個條件在本機資料上被第一個涵蓋。

### #527 缺口命中

每條缺口是一個 chunk，欄位 `gaps`，權重同 `workSummary`。`gaps 命中 ⟹ matchedIn[0] = gaps ∧ excerpt 取自缺口`。Session 清單的文字搜尋（命令選單用）同樣要找得到。

### #638 報告來源證據

- `E_s` = 型別為 verification、note、closing 的事件。
- 有搜尋字：先比對再選，`filter(q, build(E_s 全部))`，比對看 `label、detail、reference、sessionTitle、projectName` 五欄。
- 沒搜尋字：`preview(s) = argmax(origin ≠ 'server', type = verification, occurred_at, id)`，`N_s = |E_s|`，`N_s > 1` 顯示「1／共 N 筆」。今天沒有讀取回傳 N，`cases/638.mjs` 的 `read` 暫用 `eventCount`，產品定名後改那一行。
- 匯入的列分不出原本是不是伺服器寫的。

### #582 命令選單搜知識頁

- 成員：已追蹤、`version > 0`；頁名含搜尋字，或頁內讀取（`focusedContext`）有段落。
- 段落分數是命中詞數，保留 `分數 ≥ max(1, ⌈最高分／2⌉)` 的段落。
- 排序 `(頁名命中↓, 最高段落分數↓, updated_at↓, id)`；5 頁、每頁 2 段（依頁內順序），超過寫「還有 N 頁／N 段」。
- 空頁不列；引用已作廢來源的頁照列、帶 `needsReview`（素材沒有這一例）。

## 開工前核對（`checks.mjs`，基底實跑）

```bash
node docs/experiments/p20-issue-repro/checks.mjs
```

1. **匯入保留原值**：匯入到空資料庫，Session 的 `started_at`、`updated_at`、`content_updated_at` 與已完成整理請求的 `requested_at`、`started_at` 都和來源相同。來源改內容後以 `newer-wins` 再匯入，更新的列也取來源的值。還在整理中（`processing`）的請求不匯出。
2. **已作廢再作廢**：回 `outcome: session_void_updated`、`duplicate: true`，`voided_at`、`content_updated_at` 與 `void_audit` 筆數都不變。還原沒作廢的 Session 相同。
3. **`focusedContext` 與真值**：固定種子 1–200 的隨機歷史（整詞查詢）471 次全部一致。指定探針 14 組有 4 組不同，最短的是：

   | 查詢 | 段落內文 | `focusedContext` | 子字串真值 |
   | --- | --- | --- | --- |
   | `qzx` | `qzxv` | 沒有 | 有 |
   | `2.1` | `v2.1` | 沒有 | 有 |
   | `青銅鐘` | `青銅與銅鐘` | 有 | 沒有 |
   | `fox` | `amberfox` | 沒有 | 有 |

   原因是產品比詞元（中文是二字組，英數 4 字以上才比字首），真值比子字串。定稿以 `focusedContext` 為成員定義，所以 `truth.mjs` 只在整詞查詢上可當真值；情境只用整詞。
