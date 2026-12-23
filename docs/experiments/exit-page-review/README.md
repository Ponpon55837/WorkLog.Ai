# 知識頁「不漏給、不謊報讀過、會結束」：黑箱驗收素材

#659 知識頁批次。這一輪沒有改產品，基準是 `471ce8b419fd8b1fe65f69de6bdcf06a008e8739`。腳本只從外面看「哪些紀錄曾列給這一頁的讀者」，不讀任何進度欄位，也不假設內部公式。

```
K1  fresh(p) ⟹ ∀ 可見的同專案紀錄 x：x ∈ 列給過 ∪ 未讀歷史 ∪ 頁面引用 ∪ 確認不相關
K2  宣稱讀過 x ⟹ x ∈ 列給過；未讀歷史與確認不相關只以數量出現，數量正確且互斥
K3  沒有其他寫入時，讀 → 標記 在有限輪內到 fresh，標記過的不再給
K4  讀取後、標記前依據或進度被別人改過 ⟹ 進度不前進，而且有警告（或整個拒絕）
K5  同一份檔案第二次匯入零寫入；雙向匯入後兩台各自守 K1
K6  刪除後 K1–K3 仍成立，匯出沒有被刪的內容
```

## 先看這三件事

1. **照字面的 K1 看不見一種漏給。** B 的讀者讀過 x，寫的是 B 的內容；B 匯入後採用 A 的內容，A 的讀者沒看過 x。x 在「列給過」裡，fresh 就過關，但沒有人拿 x 對照過現在這份內容。這裡加了「K5 a reading counts only for its content」：證據綁內容，不是綁頁面。今天的產品這一項是紅的。
2. **維護紀錄與 K1、K2 字面衝突。** 結束紀錄時帶 `maintainedKnowledgePages`，那筆紀錄沒列給任何人就被確認，`checkedThrough` 還指向它。腳本把它分成獨立的兩項，等主會話裁決要不要列為例外。
3. **頁面只要有一段「資料不足」，就沒有任何紀錄能被判為確認不相關**，因為那一段沒有有效來源檔案。照定案做，這種頁面的無關紀錄仍會逐筆列出。

## 怎麼跑

先 `pnpm build`，在 repo 根目錄執行。資料全是合成的，資料庫放系統暫存區，結束時刪除。

| 指令（`node --no-warnings docs/experiments/exit-page-review/…`） | 證明什麼                                         | 今天                     | 時間     |
| ---------------------------------------------------------------- | ------------------------------------------------ | ------------------------ | -------- |
| `run-model.mjs`                                                  | 定案的行為能同時成立：參考模型在 4000 個順序全守 | 16 綠                    | 約 15 秒 |
| `run-mutants.mjs`                                                | 每個錯版都讓它破壞的性質變紅，未改的對照組全綠   | 13 綠                    | 約 20 秒 |
| `run-cases.mjs`                                                  | 固定案例 × 模型與產品                            | 122 綠 16 紅（模型全綠） | 約 6 秒  |
| `run-product-sequences.mjs`                                      | 產品跑同樣的隨機順序，每個壞掉的性質縮成最小反例 | 7 綠 9 紅                | 約 30 秒 |

- 結束碼：0 全綠，1 有紅，2 腳本自己失敗或超過 55 秒（印出卡在哪一步）。
- `--baseline`：紅的項目和 `baseline.json` 完全相同時 0，產品改了就 1 並列出差異。**實作完成後不加這個旗標，四個腳本都要 0**（〈需要裁決〉第 1–3 點的項目看裁決）。
- `--record` 重寫這個腳本的基準。`--seed N`、`--count N` 給隨機腳本；要跑更多就分批，例如 `--seed 41 --count 60`。
- `WI_PRODUCT_ROOT=<另一份已建置的 checkout>` 驗收別的工作目錄。
- 產品今天沒有「未讀歷史」「確認不相關」的數量欄位。名稱定案後只改 `product.mjs` 的 `COUNT_FIELDS`。

| 檔案                                       | 內容                                               |
| ------------------------------------------ | -------------------------------------------------- |
| `truth.mjs`                                | 相關性、K1、K2 的純函式，不匯入產品                |
| `model.mjs`                                | 用集合寫的參考頁面服務；`RULES` 是錯版要替換的決定 |
| `sequences.mjs`                            | 產生順序、記帳、每一步後檢查、縮小；模型與產品共用 |
| `product.mjs`                              | 產品的兩台機器：頁面操作走 MCP，其餘走正式 store   |
| `cases.mjs`                                | 固定案例的步驟                                     |
| `report.mjs`、`baseline.json`、`run-*.mjs` | 結束碼、看門狗、基準、四個入口                     |

隨機順序涵蓋：同毫秒完成、補登、事後補檔案、連結增減、引用被取代或拿掉、作廢與復原、刪除、兩台交錯匯入（bundle 與串流、`merge` 與 `newer-wins`）、兩個 Agent 交錯讀寫。每個操作都由種子決定，識別碼也是，所以同一個種子每次結果相同。

## 判定方式

相關性，`F(S)` 是一組紀錄的檔案聯集，`V` 是頁面仍有效的來源：

```
相關(x)     ⟺ files(x) ∩ F(V) ≠ ∅ ∨ ∃ v ∈ V：x 與 v 有連結
有根據(p)   ⟺ ∀ 段落 s ∃ v ∈ s 的有效來源：files(v) ≠ ∅
確認不相關  ⟺ ¬相關 ∧ files(x) 已知 ∧ 有根據(p) ∧ 每個來源都有效且有檔案清單
部分有根據  ⟺ 前三項成立，但有來源作廢、刪除或缺檔案清單
無法判定    ⟺ 其餘
```

成本是 O(來源 + 檔案 + 連結 + 紀錄數)。「部分有根據」的漏給另列一項，因為定案文字兩種讀法都說得通。

證據是集合，兩台相同內容合併取聯集。聯集滿足交換、結合、冪等，所以匯入次序與次數都不影響結果；兩個進度取最大值也滿足這三條，但它把最大值以前沒列過的紀錄一起算成讀過，這正是第一個錯版。

縮小用 delta debugging：留下的順序拿掉任何一步，反例就不見。前提不成立的步驟什麼都不做，所以任何子序列都是合法順序。

## 今天的產品哪裡是紅的

| 性質                  | 最小反例                                                                        | 根因                                           |
| --------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------- |
| K1                    | v1 只引用 s0 → s1 完成 → 網頁編輯 → fresh                                       | 網頁編輯把進度設成儲存時間，等於全部看過       |
| K1                    | v1 → 標記帶從沒列過的 s1、不帶憑證 → fresh                                      | 進度是一個點，標記接受任何已完成的紀錄         |
| K1                    | v1 → 補登一筆沒有檔案清單的較早紀錄 → fresh                                     | 晚到的只給「確定相關」的，無法判定的不提       |
| K1                    | B 有較早的 s1 → 匯入 A 的頁面 → fresh                                           | 新到的頁面把本機所有紀錄當成看過               |
| K1                    | 兩台同內容；A 有沒列過的紀錄，B 讀到更後面 → B 匯入 A → fresh                   | 兩台進度取較遠的                               |
| K1（部分有根據）      | 一段引用有檔案的 s0 與沒清單的 s1 → 匯入到有較早紀錄的 B → fresh                | 新到的頁面把本機所有紀錄當成看過；取決於裁決 3 |
| K2 只能說讀過列給過的 | v1 → 標記帶從沒列過的 s1 → `checkedThrough` 是 s1                               | 同第 2 列                                      |
| K2 確認不相關只計數   | v1 引用 `harbor.ts` → s1 只改別的檔案 → 讀取把 s1 列為新資料                    | 產品沒有「確認不相關」                         |
| K2 數量               | 70 筆後建第一版，讀到 60 筆 → 頁面沒說另外 10 筆                                | 沒有欄位                                       |
| K4 不前進             | v1 引用 s0、s1 → s2 → 讀 → 刪除 s1 → 帶舊憑證更新一段 → s2 不再列出             | 憑證只綁頁面版本，不綁來源狀態                 |
| K4 警告               | v1 引用 s0 → 讀 → s0 的檔案被改 → 帶舊憑證標記 → 成功且沒有警告                 | 同上                                           |
| K4 內容可存           | 甲讀 → 乙讀並標記到更後面 → 甲更新一段 → 整個拒絕（`invalid_cursor`），內容沒存 | 進度倒退被當成錯誤，不是「不前進」             |
| K5 證據綁內容         | B 讀過並標記 s1 → A 改了內容 → B 採用 A 的內容 → fresh                          | 進度不記得是對哪份內容讀的                     |
| K1、K2（維護紀錄）    | v1 → 結束紀錄時說維護了這一頁 → fresh，`checkedThrough` 是它                    | 刻意的現有行為，取決於裁決 2                   |

今天就綠的：K3 兩項、K5 重複匯入零寫入、K6、未讀歷史不算新資料、單獨讀取不移動進度、230 筆同時待審能列完且不重給。

**根因只有一個**：進度存成「看到哪一筆」的一個點，拿它回答「哪些列給過」。點表達不了中間的洞，所以網頁編輯、標記、匯入、維護確認各自補一條規則，每一條都可能把洞算成看過。

## 錯版

| 錯版                           | 變紅的性質（500 個順序中）              |
| ------------------------------ | --------------------------------------- |
| 匯入取兩個進度的最大值         | K1 205、K5 重複匯入 304                 |
| 無法判定當成不相關             | K1 482                                  |
| 未讀歷史算成讀過               | **只有** K2 數量 46                     |
| 越過的永不重看                 | K1 75                                   |
| 重看但標記不留下               | K3 會結束 317、K3 不重給 286            |
| 舊憑證照樣前進                 | K4 不前進 68、K4 警告 310               |
| 匯入把沒列過的本機紀錄算成已審 | K1 228                                  |
| 標記接受沒列過的紀錄           | K1 119、K4 不前進 67                    |
| 一段有一個好來源就算不相關     | K1（部分有根據）106                     |
| 舊憑證不前進也不說             | K4 警告 310                             |
| 採用對方內容時保留舊內容的證據 | **只有**加上的「K5 證據綁內容」25       |
| 讀取就算標記                   | **只有**加上的「單獨讀取不移動進度」497 |

K1–K6 原文分不出最後兩個錯版，所以各加了一項，仍是黑箱。未讀歷史那一個只能從數量看出來：產品一定要把兩個數量回傳給 Agent，否則就需要內部觀測點（列出未讀歷史的識別碼）。

## 需要裁決

每一點都附最小順序；這裡沒有改任何定案。

1. **證據綁內容還是綁頁面。** 見上面第一件事。「採用對方內容時從第一筆無法證明已審閱的重新提供」要求綁內容，K1 原文只要求綁頁面。
2. **維護紀錄是不是例外。** v1 → 結束一筆帶 `maintainedKnowledgePages` 的紀錄。例外的話，K1 右邊要加「維護這一頁的紀錄」，`checkedThrough` 也不該說它讀過。
3. **部分有根據算哪一態。** 一段引用 s0（有檔案）和 s1（沒清單），x 和 s0 無關。「每一段都有有效來源檔案」說確認不相關；「來源缺檔案清單」說無法判定。腳本照「可降低優先度，不得算成已審閱」，要求仍要列出。
4. **資料不足的段落。** 見上面第三件事。
5. **未讀歷史是哪一台的歷史。** A 建第一版 → B 有一筆更早、A 沒有的紀錄 → B 匯入頁面。A 的讀者當時不可能看見它，所以腳本要求 B 列出，不算未讀歷史。
6. **第一版引用了沒列給讀者的舊紀錄，後來拿掉引用。** 它同時是引用與未讀歷史，拿掉後可以是未讀（只計數）或重新列出。腳本兩種都接受。
7. **「被別人改過」是比值還是比事件。** 讀 → 別人把 s0 作廢又復原 → 標記。依據和讀到的一樣，腳本不當成改過。另外，同一個 Agent 先更新一段再用同一張憑證標記，內容是自己改的，腳本不要求警告；產品要分得出來就得認得是誰改的，否則多跑一輪。
8. **內容可存與版本衝突。** 讀 → 網頁編輯 → 帶舊憑證整頁儲存。現在回 `version_conflict`，內容不存，避免蓋掉別人的內容。腳本接受拒絕或警告；只有版本沒變、純粹進度被推進時，才要求內容要存下來。
9. **沒有讀過就寫的第一版**（不帶憑證或由網頁寫）沒有「讀到最近一段」，哪些是未讀歷史沒有定義。腳本把當時存在的都當成未讀，但不檢查數量。
10. **兩個數量重疊時算哪邊。** 未讀歷史也可以是確認不相關。腳本接受任一邊，只要不重複計。
11. **已知的空檔案清單**（紀錄確定沒改檔案）不等於缺清單。腳本把這種紀錄當成可判定；引用它的段落則沒有來源檔案。

## 會衝突的既有測試

做法：先讀斷言，再在暫存副本把四個違反定案的行為各關掉一個，跑 25 個碰到頁面進度的測試檔，看誰變紅。四個開關是：不帶憑證標記從沒列過的紀錄、維護紀錄自動確認、網頁編輯推進進度、匯入取較遠的進度。副本沒有進 repo。「實測」是這樣變紅的，「讀碼」是沒有變紅、只從斷言判斷的。

**一定會紅**（斷言本身就是定案禁止的結果）

| 檔案（`tests/`）                                | 測試                                                                                              | 衝突         | 依據 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------ | ---- |
| `storage/knowledge-page-review-token.test.ts`   | keeps Web manual edits covering every Session finished before the edit                            | K1，網頁編輯 | 實測 |
| `storage/knowledge-page-review-token.test.ts`   | keeps the review cursor when an older legal token saves after a check                             | 標記沒列過的 | 實測 |
| `storage/knowledge-pages.test.ts`               | checks irrelevant Sessions without changing page versions or clearing a C1 source warning         | 標記沒列過的 | 實測 |
| `storage/knowledge-pages.test.ts`               | keeps the checked cursor and an open update request through a section update                      | 標記沒列過的 | 實測 |
| `storage/knowledge-page-maintenance.test.ts`    | K01: a check through a middle Session leaves the page untouched and later Sessions new            | 標記沒列過的 | 實測 |
| `storage/knowledge-page-maintenance.test.ts`    | K04: a check after void and restore keeps the source review warning                               | 標記沒列過的 | 實測 |
| `storage/knowledge-page-maintenance.test.ts`    | K09 … returns the stored page without writing anything                                            | 標記沒列過的 | 實測 |
| `storage/knowledge-page-save-flow.test.ts`      | does not move the cursor backwards                                                                | 標記沒列過的 | 實測 |
| `storage/retrieval-quality.test.ts`             | treats later Sessions as new data that an Agent can check without creating a new page version     | 標記沒列過的 | 實測 |
| `mcp/knowledge-page-receipts.test.ts`           | returns the page state without its sections                                                       | 標記沒列過的 | 實測 |
| `storage/knowledge-page-sql-text-order.test.ts` | counts new Sessions from a position inside a run of one completion time as SQL does（4 個）       | 標記沒列過的 | 讀碼 |
| `e2e/work-intelligence.spec.ts`                 | shows and filters new Knowledge page data separately from a required rewrite                      | 標記沒列過的 | 讀碼 |
| `storage/knowledge-page-sql-text-order.test.ts` | merges an imported checked cursor of the same completion time by SQL's order（2 個）              | 匯入取最大值 | 實測 |
| `storage/project-data-transfer.test.ts`         | advances the local cursor from an export that checked further, with no conflict, under newer-wins | 匯入取最大值 | 實測 |
| `storage/project-data-transfer.test.ts`         | converges both ways: each machine ends on the later cursor                                        | 匯入取最大值 | 實測 |

**維護紀錄不是例外時一定會紅，是例外就不會**（裁決 2，都是實測）

- `storage/knowledge-pages.test.ts`：does not count the Session that maintained a page as that page's new data
- `storage/knowledge-pages.test.ts`：acknowledges the maintaining Session only when no unseen Session comes before it
- `storage/knowledge-page-save-flow.test.ts`：does not let an earlier start record hide the maintaining Session from acknowledgement

**可能會紅**（讀碼；行為不衝突，看實作怎麼存、憑證是否變成必填）

- 直接讀寫進度欄位：`storage/knowledge-page-full-read-position.test.ts` 用 `raw()`、`position()` 的測試；`storage/knowledge-page-sql-text-order.test.ts` 的 keeps every Session a full read left out after the position, and converges；`storage/project-data-transfer.test.ts` 的 marking a page checked moves the cursor but not updated_at 與 never moves the local cursor backwards；`storage/knowledge-pages.test.ts` 的 travels with portable exports、saves nothing for identical sections that need no review、imports into another machine with newer-wins and no conflict after a no-op save。
- 讀過之後不帶憑證標記：`storage/knowledge-pages.test.ts` 的 reviews a written page with only its new Sessions and changed sources；`storage/knowledge-page-maintenance.test.ts` 的 K07；`storage/knowledge-page-save-flow.test.ts` 的 accepts a token whose point is the page's checked cursor 與 stays a duplicate when the cursor is already past the replayed one；`storage/knowledge-page-review-only.test.ts` 的 returns only the sections new Sessions map to；`mcp/server.test.ts` 的 lets an Agent rewrite a standing Knowledge page；`tests/helpers/knowledge-page-fixture.ts` 的 `seedSectionedPage`。
- 自己先存一次再用同一張憑證推進（裁決 7）：`storage/knowledge-page-save-flow.test.ts` 的 applies checkedThroughSessionId that a first call without it left out。
- 沒讀過就寫的第一版（裁決 9）：`storage/knowledge-page-review-token.test.ts` 的 keeps a brand-new page uncovered when it is first saved without a token。
- 頁面隨檔案到新機器：`storage/knowledge-page-late-sessions.test.ts` 的 treats a page that arrives with the file as having seen the Sessions that arrive with it。證據有跟著匯出就不紅。同檔的 never exports the local receipt order or reviewed revision 只擋欄位名稱。

重找一次：

```
git grep -nE 'markKnowledgePageChecked\(|"work_mark_knowledge_page_checked"|checkedThroughSessionId:' -- tests
git grep -nE 'maintainedKnowledgePages|updateKnowledgePage\(' -- tests
git grep -nE 'checked_through_session_id|covered_through_|reviewed_through_revision' -- tests
```

## 前例

- **IMAP CONDSTORE／QRESYNC**（RFC 7162）：借 `UNCHANGEDSINCE`，條件式寫入，依據變了就不套用並回報哪些沒套用。不借用單一 MODSEQ 當「看過」的證明：它說的是改到哪，不是給過誰。
- **Gerrit**：借「已審」旗標綁 patch set，換了版本就不算，並重新請人注意。不借每檔每人一列的儲存量，也不借 attention set 的啟發式規則。
- **Matrix read receipts**：借「顯示過才能送回條」。不借「到這一則為止」加上取較前面的那個，那就是第一個錯版。
- **版本向量**：借 join 與 dotted version vector 的 dot，能表達中間的洞。不借每台取最大值，它只在沒有洞時正確。

## 沒有涵蓋

- 網頁介面與 HTTP 路由；頁面標題修改；多個頁面互相影響；超過兩台機器。
- 讀取的字數上限只在 230 筆案例間接碰到。
- 模型不是設計建議，它每次都掃全部紀錄；產品的成本要另外驗。
