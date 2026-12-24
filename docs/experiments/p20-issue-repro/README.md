# 八題重現（Phase 2 P2-0 第 1 步）

[#659](https://github.com/ponpon55837/worklog.ai/issues/659) 的素材。每題一份最小資料、手寫的正確答案、控制組與看起來修好的錯版。這裡不改產品，也不決定修法。

基底是 `8f4dd2ff`，結果如下：

| 題號 | 結果     | 契約（可以判定的一句）                                                                                   |
| ---- | -------- | -------------------------------------------------------------------------------------------------------- |
| #658 | 重現     | 檔案歷史的一頁，SQL 次數、傳回 Node 的列數、送回 SQLite 的 ID 數都不隨這個檔案的 Session 總數成長        |
| #637 | 重現 | 從一個檔案熱點能讀到它計入的每一筆 Session，總數等於成員數，沿用熱點的排除規則 |
| 637-directory | 重現 | 同一句用在目錄熱點：直接在這個目錄的檔案，每筆 Session 各一次。題目首版只談檔案，所以獨立成一個案例 |
| #616 | 不能重現 | 預算內能走到的路徑一定找得到，不受中繼新舊影響；預算用完要標示未完成                                     |
| #571 | 重現     | 作廢一筆 Session 之前，讀得到現行版直接引用它的知識頁（附章節）與會因此失效的現行報告                    |
| #567 | 重現 | 可呈現的報告要指出整理開始後內容有更新的引用來源，以及引用它們的區塊；匯出的 Markdown 附上提示並保留原敘述 |
| #527 | 重現 | 只寫在 `verification.gaps` 的詞，`work_search`、`work_recall` 與 REST 搜尋（`store.search`）都找得到那筆 Session，且只列一次 |
| #638 | 重現     | 報告來源證據的搜尋，對期間內每筆 Session 的每個驗證、備註、收尾事件都比對，三個讀取入口的成員相同        |
| #582 | 重現     | 命令選單的搜尋能以頁名、段落標題或正文找到已追蹤專案的現行知識頁，並指出命中的段落                       |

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
| #527 | `searchForAgent`、`recall`、`search` |
| #638 | 報告頁、匯出與 Agent 讀取 |
| #582 | 命令選單用的兩個查詢，以及指定頁面的知識頁讀取 |

匯出的提示不看用字：和沒有提示的內容逐行比較，多出一行或某行多了字就算有提示。來源沒有更新時多出任何一行也會算錯，所以「無異動」之類的固定說明要先改 `cases/567.mjs` 的判定。

## 還沒決定的產品規則

這些不判定，情境也避開它們：

- #658：為了算出正確總數，SQLite 內部掃描的列數可不可以隨歷史成長。
- #637：完成時間相同時的順序、入口的形式，以及目錄熱點要不要一起做。
- #571：清單的筆數上限、沒有檢查完整時的說法，以及已經作廢的 Session 再問一次該答什麼。
- #567：來源作廢後又恢復、只改標題或檔案算不算更新；舊報告沒有起算時間時怎麼說。匯出要附提示是題目寫明的，還沒決定的是用字與位置。
- #527：缺口的命中要併入驗證段落，還是另外標示來源。
- #638：沒有搜尋字時，預覽取每筆 Session 的哪些事件。
- #582：頁數與段落數的上限、排序、只有標題還沒有內容的頁，以及引用已作廢來源的頁要不要列。
