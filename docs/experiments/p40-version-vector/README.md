# 版本向量裝到產品 schema，匯入時該在哪一刻寫版本

#659 第四階段開工前的證據，不改產品檔案。起始 SHA：`15448ff6830aa0a82ffdbaa3660877bc7f65bbc1`。資料全是合成的，暫存檔放在系統暫存區，結束時刪除。上一輪的素材在 `../p40-version-trigger/`。

## 問題

兩台電腦以匯出檔互相匯入。每列的版本是向量 `vv = {作者: 次數}`，放在 `row_versions(tbl, id, vv)`，內容欄真的變了才由 trigger 配發。規則已定案，這裡只回答四件事：

- **A**：匯入寫完一列之後，同一個交易還會再寫哪些表的哪些欄，會不會改到內容。
- **B**：檔案的 `vv` 該在寫完那一列時就寫（甲），還是交易結束前才寫（乙）。
- **C**：向量 trigger 在產品 schema 上對不對、多花多少。
- **D**：升級前的列沒有版本，會不會無聲蓋掉。

## 結論

| 項 | 結論 |
| --- | --- |
| A | 會。後續寫入改到五張表內容欄的只有兩支：`archiveKnowledge`（`knowledge.status`）與 `revertConfirmation`（`knowledge.last_confirmed_at`、`review_json`；`last_confirmed_session_id` 也被點名，但沒看到值改變）。 |
| B | 選**甲，再加一次比較**：寫完一列就寫檔案的 `vv`；若寫進去的內容不是檔案那份，再替本機配發一次。乙會留下「版本相同、內容不同」，而且永遠不會被列出。 |
| C | 26 種列變動全對，8 個錯版全部變紅。改一列多 66 到 85 個 VM 步數、1 頁，和作者數無關。路徑要用 `json_quote`。 |
| D | 320 種組合與 248 段升級歷史都沒有無聲蓋掉。代價是升級後第一次修改的列幾乎都會被列成「順序未知」。 |

## 執行

需要 Node 26.8 以上（量測用 26.15.1）。先執行 `pnpm install --frozen-lockfile && pnpm build`，再各自執行：

```bash
node docs/experiments/p40-version-vector/run-writes.mjs       # A：逐欄植入與 15 個匯入測試，約 30 秒
node docs/experiments/p40-version-vector/run-writes.mjs all   # A：所有會匯入的 storage 測試，約 13 分鐘，重寫 follow-ups.tsv
node docs/experiments/p40-version-vector/run-moments.mjs      # B：約 25 秒
node docs/experiments/p40-version-vector/run-vectors.mjs      # C：列變動、錯版、作者路徑、每次操作的配發，約 4 秒
node docs/experiments/p40-version-vector/run-cost.mjs         # C：VM 步數與頁，約 12 秒
node docs/experiments/p40-version-vector/run-empty.mjs        # D：約 1 分鐘
```

結束代碼 0 是全部成立，1 是有一項不成立，2 是腳本失敗。腳本用 module hook 在載入時改 `dist/project-data-transfer.js` 的六處文字，磁碟上的檔案不變；每處文字必須剛好出現一次，產品改了就會停下來。

## 共用的定義

內容欄在 `content.mjs`，清單執行時從產品讀出：匯出的欄位 − `id`、`project_id` − 寫入時間 − 產品的 `LOCAL_DERIVED_FIELDS` − 由 Session 那一列代表的欄位（決策與待辦的 `position`、`retired_at`、`text`）。知識頁只有 `title`、`question`。`voided_at`、`reviewed_at`、`last_confirmed_at` 只比有沒有值。

## A. 匯入的後續寫入

### 做法

`recorder.mjs` 在匯入自己的連線上，替每張表的每一欄裝一個 TEMP trigger（`AFTER UPDATE OF 該欄`，值沒變也會觸發），另外加上新增與刪除。寫入者由 trigger 呼叫的 JavaScript 函式讀呼叫堆疊得到，不是讀程式碼。測試是儲存庫既有的 storage 測試，一個字都沒改，只用 vitest 的 setup 檔包住 `writePlanned`。

**怎麼證明沒有漏**，兩個方法：

1. 逐欄植入：在真正的匯入交易裡，每次多寫一欄。全部資料表 475 欄（五張表 92 欄）都被記到；沒有列的 35 張表先放一列假的。`outstanding_item_events` 由產品的 trigger 拒絕所有更新，所以不在內。
2. 不用 trigger 的對照：匯入前後各讀一次所有資料表，任何不同的格子都必須有紀錄。

**錯版**：拿掉一欄的 trigger，對照要指出那一格。能換成別的值的 376 欄全部被指出；在真正的測試上拿掉 `knowledge.status`，也會指出。

### 結果

154 個測試檔、3,407 次匯入，沒有任何一格漏記（3 次匯入期間有另一條連線寫入，不做對照）。涵蓋的形狀：新增 1,728、更新 573、跳過 2,515、保留本機 872、衝突 359、合併或取代 107、對應到別的路徑或專案 1,696、含已刪資料 198（同一次匯入可以有好幾種）。

會寫到五張表的（計劃裡的那一次寫入不算；全部 46 行 列在 `follow-ups.tsv`）：

| 時刻 | 寫入者 | 表 | 欄位（寫入次數／值有變） | 改到的內容欄 | 匯入數 |
| --- | --- | --- | --- | --- | --- |
| 列之後 | `archiveKnowledge` | knowledge | change_seq 18/18, convention_confirmed_at 18/2, convention_withdrawal_json 18/2, status 18/18, updated_at 18/18 | status | 18 |
| 列之後 | `revertConfirmations` → `revertConfirmation` | knowledge | change_seq 10/10, convention_confirmed_at 10/2, convention_withdrawal_json 10/2, last_confirmed_at 10/10, last_confirmed_session_id 10/0, review_json 10/2, updated_at 10/10 | last_confirmed_at, review_json, (last_confirmed_session_id) | 10 |
| 列之後 | `settle` | knowledge_pages | checked_through_session_id 271/8, covered_through_completed_at 271/53, covered_through_session_id 271/48, review_basis_json 336/332, reviewed_through_revision 336/225 | 無 | 283 |
| 列之後 | `syncPageVersionCounters` | knowledge_pages | version 380/19 | 無 | 327 |
| 不在計劃 | `archiveKnowledge` | knowledge | change_seq 20/20, convention_confirmed_at 20/4, convention_withdrawal_json 20/4, status 20/20, updated_at 20/20 | status | 18 |
| 不在計劃 | `revertConfirmations` → `revertConfirmation` | knowledge | change_seq 6/6, convention_confirmed_at 6/2, convention_withdrawal_json 6/2, last_confirmed_at 6/6, last_confirmed_session_id 6/0, review_json 6/2, updated_at 6/6 | last_confirmed_at, review_json, (last_confirmed_session_id) | 6 |
| 不在計劃 | `syncPageVersionCounters` | knowledge_pages | version 18/18 | 無 | 18 |
| 不在計劃 | `applyItemSets` → `applyMembership` | outstanding_items | position 101/101, retired_at 101/20, text 101/10 | 無 | 52 |
| 不在計劃 | `applyItemSets` → `applyMembership` → `moveAside` | outstanding_items | position 101/101 | 無 | 52 |
| 不在計劃 | `applyDecisionSets` | session_decisions | 刪除 8 | 無 | 6 |
| 不在計劃 | `applyDecisionSets` → `applyMembership` | session_decisions | position 27/27, retired_at 27/27, text 27/0 | 無 | 17 |
| 不在計劃 | `applyDecisionSets` → `applyMembership` → `moveAside` | session_decisions | position 27/27 | 無 | 17 |
| 列之前 | `applyItemSets` → `applyMembership` | outstanding_items | position 92/92, retired_at 92/84, text 92/22 | 無 | 74 |
| 列之前 | `applyItemSets` → `applyMembership` → `moveAside` | outstanding_items | position 92/92 | 無 | 74 |
| 列之前 | `applyDecisionSets` → `applyMembership` | session_decisions | position 14/14, retired_at 14/2, text 14/3 | 無 | 8 |
| 列之前 | `applyDecisionSets` → `applyMembership` → `moveAside` | session_decisions | position 14/14 | 無 | 8 |

「列之前」是同一個交易裡，計劃寫那一列以前的寫入。「不在計劃」是計劃沒有要寫的列。

## B. 寫版本的時刻

### 做法

`versions.mjs` 把規則接到產品的匯入：由規則取代時間來決定新舊，其他全部照產品跑。比較四種：

| 名稱 | 檔案的 `vv` 何時寫 |
| --- | --- |
| 甲 | 寫完那一列馬上寫；之後的寫入由 trigger 判斷 |
| 乙 | 所有寫入結束後才寫 |
| 甲 + 比較 | 同甲；寫進去的內容若不是 `vv` 代表的那份，再加一次本機的次數。只差在被清空的引用不算 |
| 產品的時間 | 現在的產品，用來對照 |

**真值**（`history.mjs`）：每次人為修改是一個節點，父節點是當時那台電腦看到的修改。節點由修改前後逐列比較得到，不讀 `vv`、次數、作者或 trigger。A 的節點全是 B 的祖先，才算 B 較新。匯入自己改的列不是任何人的修改，另外記成「匯入改的」。

**歷史**：隨機 96 段（每種 24 段：6 個種子 × 2 或 3 台 × 兩組操作，各 16 步，一半的種子讓 B 的時鐘慢 2 小時，也會匯入舊檔案），以及 6 段指定的短歷史。最後所有電腦互相匯入，直到一整輪沒有任何寫入。

### 結果

隨機歷史（2 台／3 台）：

| | 最多幾輪停 | 版本相同但內容不同 | 沒列出就蓋掉 | 沒列出的分歧 | 假分歧 | 列出的列 |
| --- | --- | --- | --- | --- | --- | --- |
| 甲 | 1／2 | 0／0 | 0／0 | 0／0 | 0／0 | 12／36 |
| 乙 | 2／2 | 0／0 | 0／0 | 0／0 | 0／0 | 12／36 |
| 甲 + 比較 | 1／2 | 0／0 | 0／0 | 0／0 | 0／0 | 12／36 |
| 產品的時間 | 1／1 | 不適用 | 11／26 | 4／10 | 3／7 | 1／2 |

三種向量做法停下時，沒列出的列逐欄相同，只有知識頁的 `covered_through_session_id`、`covered_through_completed_at` 不同。規則不替檢查進度配發，所以這是預期的。

**隨機歷史分不出甲和乙**，要靠指定的短歷史：

| 歷史 | 甲 | 乙 | 甲 + 比較 |
| --- | --- | --- | --- |
| 被取代的項目又啟用 | 1 輪後相同 | **版本相同、內容不同**（2 台 1 列，3 台 2 列） | 1 輪後相同 |
| 同上，之後 A 再改一次 | 列出，算假分歧（2 台 2 次，3 台 4 次） | **版本相同、內容不同**（1／2 列） | 同甲 |
| 收回判定，且沒有時間（人造的舊資料） | **版本相同、內容不同**（1／2 列） | **版本相同、內容不同**（1／2 列） | 1 輪後相同 |
| 兩邊改同一列 | 列出 | 列出 | 列出 |
| 收回確認，之後又匯入舊檔案 | 相同 | 相同 | 相同 |
| 對方已刪除引用的 Session | 只差被清空的引用 | 同左 | 同左 |

### 最小反例

乙（`replacedItemComesBack`）：

1. A 新增項目 N 取代 O，產品封存 O。B 匯入。
2. A 封存 N、重新啟用 O，`O.vv = {A:3}`。同時 B 改了 N 的內文。
3. B 匯入 A 的檔案：O 套用成啟用；N 分歧，保留本機的啟用。N 仍取代 O，所以 `archiveKnowledge` 又把 O 封存。
4. 乙把 `{A:3}` 寫在封存後的 O 上。A 是 `{A:3}` 啟用，B 是 `{A:3}` 封存，互相匯入都判定「相同」，永遠不會停在一致，也不會被列出。
5. 甲在第 3 步先寫 `{A:3}`，封存時 trigger 配發，成為 `{A:3, B:1}`，A 下次匯入就會套用。

甲（`verdictTakenBack`）：計劃把檔案的列改過才寫（`keepLocalVerdict` 留下本機的判定），所以 `vv` 代表的內容不是實際寫進去的內容，之後也沒有別的寫入能觸發配發。產品現在收回判定時會寫時間，migration 75 也補了舊資料，所以這個反例要用人造的列。同一類還有「檔案引用的項目這裡沒有，改用本機的引用」（`project-data-transfer.ts` 的 `chosenCitations`），那條只讀過程式碼，沒有跑出反例。

### 建議與翻轉條件

選甲 + 比較。公式：

```
寫入後的內容 = 檔案的內容（只差被清空的引用也算相同） ⟹ vv := 檔案.vv
否則                                               ⟹ vv := 檔案.vv，再 vv[本機] + 1
之後的寫入                                          ⟹ 由 trigger 判斷
```

- 「被清空的引用不算」不能省：錯版把它算成修改，A 的筆記就失去它引用的 Session。
- 若匯入不再改動檔案的列（沒有 `keepLocalVerdict` 與引用替換），比較可以拿掉，剩下甲。
- 若匯入也不再有後續寫入改到內容欄（A 的兩支移出匯入），甲與乙相同，選乙只剩少一次 trigger 的差別。
- 若使用者不能接受「自動封存之後 A 又改了同一列」被列成分歧，要改的是讓自動封存不算修改；那需要另外的規則，乙做不到。

### 另外發現

規則判定保留並列出的列，仍可能被後續寫入改掉：隨機歷史 2 台 3 次、3 台 6 次，全部是 `knowledge` 的列；逐步追過的 3 次都是 `archiveKnowledge`，其餘沒有逐一追。列表說「保留本機」，實際上狀態已經變了。

## C. 向量 trigger

### 列變動與錯版

上一輪的 41 個語句（依上一輪的內容定義是 26 種列變動，依這次的定義是 16 種），加上每張表各一次匯入與匯入後的本機寫入，`recursive_triggers` 開與關都對：配發次數、既有戳記、計數器與搜尋標記都和沒裝的資料庫相同。產品的 `deleteSession` 清空 4 列，沒有配發。真值是寫入前後在 JavaScript 逐欄比較，以及同一組寫入在沒裝的資料庫上的結果。

| 錯版 | 變紅的條件 |
| --- | --- |
| 用 `<>` 而不是 `IS NOT` | 配發 |
| 清空引用算修改 | 刪除 |
| 確認變成 NULL 一律算清空 | 配發 |
| 向量放在列上，既有 trigger 不認得 | 戳記 |
| 匯入後留著 trigger 給的向量 | 匯入 |
| 先寫向量再寫列 | 匯入 |
| 匯入後旗標沒關 | 配發 |
| 不用 trigger，有一個寫入沒經過寫入函式 | 配發 |

上一輪的「匯入忘了設旗標」在另一張表的設計裡沒有對應，換成「先寫向量再寫列」。

### 成本

S 規模（5,000 筆 Session，87.5 MB）。格子是相對於基準多出的 VM 步數（每列）與頁數（每筆交易）：

| 寫入 | 基準 | 上一輪的另一張表 | 1 位作者 | 2 位 | 5 位 | 20 位 |
| --- | --- | --- | --- | --- | --- | --- |
| Session 改內容 | 436, 5 | +57, +1 | +72, +1 | +72, +1 | +72, +1 | +72, +1 |
| Knowledge 改內容 | 305, 3 | +57, +1 | +72, +1 | +72, +1 | +72, +1 | +72, +1 |
| 決策改內容 | 70, 2 | +72, +1 | +85, +1 | +85, +1 | +85, +1 | +85, +1 |
| 待辦改內容 | 114, 6 | +60, +1 | +69, +1 | +69, +1 | +69, +1 | +69, +1 |
| 知識頁改內容 | 79, 2 | +54, +1 | +66, +1 | +66, +1 | +66, +1 | +66, +1 |
| Session 只改時間 | 751, 5 | +0, +0 | +0, +0 | +0, +0 | +0, +0 | +0, +0 |
| 一個語句改 1,000 筆待辦 | 109, 117 | +60, +15 | +69, +28 | +69, +43 | +69, +84 | +69, +296 |
| 新增 300 筆 Knowledge | 638, 184 | +38, +7 | +33, +13 | +33, +14 | +33, +13 | +33, +14 |
| 匯入 300 筆新 Knowledge | 638, 215 | +72, +8 | +60, +16 | +60, +19 | +60, +29 | +60, +104 |
| 匯入覆寫 300 筆 | 303, 29 | +94, +4 | +102, +7 | +102, +11 | +102, +21 | +102, +81 |
| 刪 200 筆 Session（級聯） | 5497, 1352 | +15, +7 | +15, +12 | +15, +17 | +15, +33 | +15, +125 |
| 檔案大小（MB） | 87.5 | +0.29 | +0.67 | +1.07 | +2.28 | +9.52 |

步數不隨作者數變，頁數與檔案大小會。代號用 36 字元的 UUID；較短的代號會等比例縮小。錯版：trigger 不設條件，只改時間也會多 126 步與 1 頁。VM 步數不含 JSON 函式內部的時間。

### 作者名稱的 JSON 路徑

`'$.' || json_quote(replica)` 對 13 種名稱全對，包含引號、點、中括號、反斜線、空字串、換行與中文。`'$.' || replica` 錯 4 種：`a.b` 變成巢狀物件、`a[0]` 變成陣列，`""` 與 `a"."b` 被拒絕。`'$."' || replica || '"'` 也錯 4 種：`a"b`、`a\` 被拒絕，`a\b`、`a"."b` 寫到別的鍵，沒有錯誤。

### 一次操作配發幾次

21 個產品操作裡，有 2 個會讓同一列配發超過一次：`updateSessionMetadata` 5 次、`saveSessionEdits` 4 次。`finalizeSession` 每列 1 次；`saveKnowledgePage` 沒有改標題，0 次。多配幾次不會造成假分歧，因為向量只看次數夠不夠大，不看是不是剛好多 1；上一輪 `prev = 前一版` 才有這個問題。

## D. 空向量

### 做法與結果

**窮舉**：五張表 × 檔案的 4 種向量 × 本機的 4 種向量（空、`{A:1}`、`{B:1}`、`{A:1,B:1}`）× 內容同或不同 × 時間哪邊較新，共 320 種，全部走產品的匯入。檢查三件事，不引用規則：一邊空且內容不同時，本機內容不變而且被列出；內容相同時，不列出，向量是逐項最大值。全部成立。

**歷史**：升級前 8 種（各最多改一次、交換一次）× 升級後 31 種（最多兩步，含匯入升級前做的檔案），真值同 B：

| 舊列的起始向量 | 歷史 | 蓋掉、漏掉、無聲分歧 | 結束時有列出的列 | 其中一邊其實看過另一邊 |
| --- | --- | --- | --- | --- |
| 空（任務書的規則） | 248 | 0 | 196 | 113 |
| 候選：以內容雜湊當作者 | 248 | 0 | 132 | 49 |
| 錯版：空的當一般向量比較 | 93 | 22、18、44 | 6 | 0 |

- **錯版的最小反例**：升級前 A 改了一次，升級後什麼都沒做。兩邊都是空的，被當成「版本相同」，保留本機，沒有列出。320 種組合裡它蓋掉 30 種、漏列 70 種。
- **規則的代價**：兩邊本來相同，升級後 A 改一次，`{A:1}` 對 `{}`，內容不同，所以被列出。每一列升級後的第一次修改都會這樣，直到兩邊內容再次相同。
- **候選**：升級時給每列 `{"h:內容雜湊": 1}`。兩邊相同的列從同一個向量開始，第一次修改就能套用；不同的列互不包含，會被列出。這不在任務書的規則內，要由主會話裁定。

## 限制

- A 的清單只包含這些測試走得到的寫入。植入證明記錄器不會漏記，不能證明測試走遍所有分支。寫入後又在 savepoint 裡還原的不會留下紀錄。
- 重錄時 2,558 個測試有 78 個失敗，分布在 17 個測試檔（備份、還原、名稱鎖、升級指紋、5,000 筆語句計數等）。同樣這 17 個檔用產品原本的設定重跑，354 個測試全部通過，所以失敗來自裝了記錄器，不是產品。原因只查到兩個：`pre-write-backup-lock` 要替換 `node:fs`，而 setup 檔已先載入產品模組（推論）；語句計數測試把記錄器自己的語句也算進去（錯誤訊息指名）。其餘沒有逐一查原因；這些失敗的測試裡若有匯入，斷言之後的部分沒有錄到。
- B 的隨機歷史只有 24 段一種做法，沒有分出甲和乙；乙的反例是針對 A 的清單寫出來的。歷史裡沒有永久刪除專案、專案對應到別的路徑、兩邊各自建立同一筆資料。
- B、D 一律用 `newer-wins`，沒有跑預設的 `merge`，也沒有跑串流匯入。
- 內容相同的列，向量在交易最後才合併；若同一次匯入的後續寫入又改了那一列，就不合併。那種情況只會多列出，但沒有另外量。
- 列出之後怎麼解決（選哪一邊、解決後配發什麼）任務書沒有定，這裡也沒有做。
- 成本是合成資料、單一規模。沒有量實際時間。
- 甲的步數沒有把「比較」要讀的那一列算進去。
