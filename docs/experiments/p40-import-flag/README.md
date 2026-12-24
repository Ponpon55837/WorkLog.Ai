# 匯入旗標：把「人說的狀態」和「這台顯示的狀態」分開

#659 第四階段開工前的證據，不改產品檔案。起始 SHA：`dd6e446199d196fe8db185cdc430e9c3cb598717`。資料全是合成的，暫存檔放在系統暫存區，結束時刪除。前三輪在 `../p40-version-trigger/`、`../p40-version-vector/`、`../p40-import-rule/`。

## 問題

匯入尾端的規則「有啟用中的取代者就封存舊的」會改 `status` 並配發版本，看起來像人改的，匯回時蓋掉真正的修改。上一輪用「擋列」（`causes`）處理，三台加全新取代者仍有 4 段缺口。這一輪從根因改：`status` 一格存了兩件事，把它們分開，尾端就不再寫內容。

```
own(x)     = status_overridden(x) ? 'active' : status(x)        內容欄、配發、比較、匯出都用它
held(x)    ⟺ own(x)='active' ∧ ∃ y：y 沿 supersedes_id 到得了 x、y 不在循環上、同專案、own(y)='active'
存的值     (status, status_overridden)(x) = held(x) ? ('archived',1) : (own(x),0)
合法狀態   CHECK (status_overridden = 0 OR status = 'archived')
待決清單   { x : status_overridden(x) = 1 }
```

## 結論

設計解決了它要解決的問題，但找到**兩個反例**，沒有加規則去補。

| 項 | 結論 |
| --- | --- |
| A | 真值不改，兩台與三台的全部窮舉「沒列出就消失」「先列出後消失」都是 0，上一輪的 4 段缺口消失。指定歷史 `blockedInTurn` 仍失敗（2／3 格）。 |
| B | 「有待決」一定要算列出。不算時兩台弄丟 8 與 82 段，三台各 158 段，和沒有規則一樣多。 |
| C | 每次匯入前後全表都等於公式。人回答之後有反例一（6 步）與反例二（3 步）。 |
| D | 12 個讀取都跟得上。一定要推進的是 `data_revision`；不推進時 2 個快取給舊答案。 |
| E | 寫入者要改 2 處加 1 個 trigger。`applyItemSets` 不配發版本；待辦的 `overruled` 會，屬同一類。 |
| F | 選存旗標：10 萬列的清單 2 ms，讀取時算是 160 ms。 |
| G | 約 6 個產品檔、130 行，不含測試。 |

## 執行

需要 Node 26.8 以上（量測用 26.15.1）。先 `pnpm install --frozen-lockfile && pnpm build`，再各自執行（4 核心、4 個 worker 的時間）：

```bash
cd docs/experiments/p40-import-flag
node run-rule.mjs                       # A：指定與隨機歷史，約 30 秒
node run-chains.mjs two                 # A、B：兩台窮舉，約 1 分鐘
node run-chains.mjs two items flag      # A：待辦；verdicts 是決策，各約 6 秒
node run-chains.mjs three replaced flag # A、B：三台窮舉，每次一組操作與一條規則，約 40 秒（brief 約 80 秒）
node run-answers.mjs answered           # C：人回答之後，約 25 秒；three 約 70 秒；twice（反例一）約 30 秒
node run-choose.mjs                     # C：匯入時選定，約 25 秒（反例二）
node run-tail.mjs                       # C：長鏈、循環、取代者離開，約 45 秒
node run-readers.mjs                    # D：約 2 秒
node run-writers.mjs                    # E：約 25 秒
node run-cost.mjs                       # F：10 萬列，約 15 秒
```

三台的操作是 `replaced`、`added`、`confirmed`，規則是 `none`、`brief`、`flag`、`"flag, silent"`。結束代碼 0 是全部成立，1 是有一項不成立，2 是腳本失敗。標成 `not met by the flag` 的項目成立時，表示**反例仍在**。

產品檔案由 module hook 在載入時改（`lab.mjs`），磁碟上不變；每處文字必須剛好出現一次，產品改了就會停下來。上一輪的真值、窮舉與情境直接載入，不複製。

## 做法

- `held.mjs` 的 `settle(db, ids)` 是產品會跑的那一段：從寫過的列往下走到所有前代，再往上走到所有後代，標出循環，只寫值有變的列。成本 O(動到的鏈的列數)，每層一次查詢。
- `mismatches` 用另一段遞迴 SQL 對全表重算公式。每次匯入前後各比一次，所以走訪的錯不會自己遮住自己。
- 匯入：列照向量判定寫 `own`，旗標先寫 0，再對動到的列與它們原本的前代跑 `settle`。人改狀態後也跑一次。
- 配發 trigger 的 `status` 換成 `own`。`revertConfirmations` 不動。`keepLocalVerdict` 與 `overruled` 在實驗副本裡關掉。
- `flag, silent` 是同一個設計，但待決的列不算列出，用來回答 B。

## A. 換規則重跑

### 真值怎麼來

沿用上一輪的 `truth.mjs`，**一字未改，預設讀畫面顯示的狀態**。它只看操作與前後值，不讀向量、判定、trigger 或規則。

另外提供第二種讀法 `own`：只把 `status` 那一格改成讀 `own(x)`，其他不動。它問的是「人說的話有沒有丟」，預設讀法問的是「畫面有沒有無聲改變」。兩種都跑、都報告；`none` 與 `brief` 沒有旗標，`own` 等於 `status`，所以兩種真值下的紅燈完全相同，換讀法不是為了過關。

### 窮舉

最多 4 步。每格是「沒列出就消失／先列出、後來消失」的歷史數。

| | 兩台 replaced（792） | 兩台 added（1596） | 兩台 confirmed（1596） | 三台 replaced（7812） | 三台 added（3042） | 三台 confirmed（3042） |
| --- | --- | --- | --- | --- | --- | --- |
| `none` | 8／0 | 82／0 | 0／0 | 158／0 | 158／0 | 0／0 |
| `brief` | 4／4 | 41／35 | 0／0 | 79／79 | 79／79 | 0／0 |
| `flag` | 0／0 | 0／0 | 0／0 | 0／0 | 0／0 | 0／0 |
| `flag, silent` | 8／0 | 82／0 | 0／0 | 158／0 | 158／0 | 0／0 |
| `flag` 結束時仍待決 | 80 | 612 | 415 | 1580 | 790 | 474 |

- 所有格子都沒有兩個版本同時顯示啟用，全部會停，停下時各台相同或有待決。
- **`confirmed` 沒有鑑別力**：四種規則都是 0，沒有錯版會變紅。補跑了，但不能當成設計正確的證據。
- 待辦與決策（兩台各 798 段）：0／0，待決 326 與 24。

### 指定與隨機歷史

沒列出就消失的格數（兩台／三台，畫面真值）：

| 歷史 | `none` | `brief` | `flag` | `flag, silent` |
| --- | --- | --- | --- | --- |
| plainEdits、confirmationWithdrawn、citedSessionDeleted | 0／0 | 0／0 | 0／0 | 0／0 |
| replacedItemComesBack | 3／5 | 0／0 | 0／0 | 2／4 |
| editedAfterwards | 1／2 | 0／0 | 0／0 | 3／6 |
| verdictTakenBack | 9／15 | 9／15 | 0／0 | 0／0 |
| bothBroughtBack | 2／2 | 1／1 | 0／0 | 2／2 |
| blockedInTurn | 2／3 | 0／0 | **2／3** | 2／3 |

- `own` 真值下 `none`、`brief`、`flag` 三欄不變，`flag, silent` 除 `blockedInTurn` 外都是 0。
- `verdictTakenBack` 變 0 是因為拿掉了 `keepLocalVerdict`，不是旗標的功勞。
- `blockedInTurn` 見反例二。
- 隨機歷史兩台、三台各 12 段：`flag` 全是 0／0，`none` 兩台弄丟 1 段。

## B. 「有待決」算不算列出

一定要算，見上表的 `flag` 與 `flag, silent`。旗標不會減少需要人回答的問題，它只是讓問題留在那裡。

使用者看得到的地方：**執行匯入、而且取代者在本機仍啟用的那一台**，匯入一完成就在待決清單，直到有人回答。另一台若取代者已封存，那裡的 O 是啟用的，不會列。所以介面沒有做待決清單，這個設計就等於沒有規則。

## C. 模型沒有的情況

`run-tail.mjs` 有 16 個情境：三代、取代者被封存（本機、經匯入）、來源作廢、刪除、循環、改取代對象、`merge` 只收新列、舊檔沒有版本、一檔 40 條鏈、同檔再匯。另有 600 次隨機改動，其中 282 次有循環。全部每次都等於公式。

- 同檔再匯：狀態、向量、`data_revision`、稽核都不變。
- 作廢取代者的來源 Session 不改變取代者的狀態，O 仍被蓋住，與現在的產品相同。
- `merge` 與 `newer-wins` 各 12 段選定情境：都會停、各台相同、沒有無聲消失。只答「N 留本機」時 O 仍待決（兩種模式）；`merge` 裡 O、N 都留本機也會留 1 筆待決，要用一般編輯回答。

### 反例一：兩台各答一次，所有版本都封存，沒有人知道

O 與取代它的 N 都已封存。

1. A 重新啟用 O，B 重新啟用 N。
2. A→B、B→A。兩台都是 N 啟用、O 待決。
3. A 說「不要 N」，封存 N。A 的 O 放行，畫面顯示 O 啟用。
4. B 說「不要 O」，封存 O。B 的 N 仍啟用。
5. 互相匯入：A 收下「O 封存」，B 收下「N 封存」。**兩台都沒有任何啟用的版本，也沒有任何一筆列出。**

6 步的 1,296 段裡有 16 段，5 步的 1,296 段裡 0 段。**同樣的歷史在 `none` 與 `causes` 都是 0 段，所以這是這個設計新帶來的。**

根因：封存 N 的人其實做了兩個決定，「不要 N」與「留 O」。後者只表現成旗標放行，而放行不配發版本，另一台收不到。每一個單獨的修改都有被套用，所以真值算不出錯；錯的是整條鏈的結果。

沒有補。可能的方向（未驗）：人的動作造成的放行算 O 的一次配發；或介面把 O 與 N 當成一題，一次寫兩列。

### 反例二：人選定的確認被尾端撤回

`run-choose.mjs`，操作 `confirmed`：A 撤回確認，B 確認，A→B 時 B 選「本機」。匯入尾端的 `revertConfirmations` 仍清掉 B 的 `last_confirmed_at`，而且沒有列出。選「檔案」有對稱的一段。各 1,392 段裡有 4 段，產品操作走得到。

根因和 `status` 相同：尾端還有**第二個寫內容欄的地方**。這個設計只分開了 `status`，`last_confirmed_at` 仍然一格存兩件事。`run-writers.mjs` 也看得到：旗標下 `replaced` 自己配發的版本從 53 降到 0，`confirmed` 仍是 15。上一輪的 `brief` 與 `causes` 靠擋列避開了 `blockedInTurn`，旗標沒有。

### 先列出、後來畫面仍變了

一人回答「N 留下」（封存待決的 O）時，畫面真值有 4／798 段（兩代）與 6／1,596 段（三代）「先列出後消失」；`own` 真值都是 0。這是人回答過後，答案傳到另一台，不是新的遺失。

## D. 誰要知道狀態變了

對同一個開著、快取已暖的 store 翻旗標，再和冷啟動的 store 比：

| 讀取 | 靠什麼知道 |
| --- | --- |
| 啟用清單、封存清單、慣例、字詞搜尋、Agent 搜尋 | 每次讀列上的 `status` |
| 圖、路徑、檔案歷史、context、recall | 同上 |
| 待處理、存疑清單（有快取） | `data_revision` |
| 報告、時間軸、每個 Session 的知識數 | 不讀 `status`，前後逐字相同 |

12 個讀取都是「顯示 → 蓋住時不顯示 → 放行後再顯示」，暖快取等於冷啟動。

翻兩列時：`data_revision` 33→35，`change_seq` 12→34，`search_dirty` 0→1；向量、`updated_at`、`audit_revision` 不變。

- **一定要推進：`data_revision`。** 拿掉它，待處理與存疑清單會給舊答案。產品既有的戳記 trigger 會做，不必新增。
- `search_dirty` 會被標到，但拿掉它沒有任何讀取不同，因為索引存的是字詞，狀態從列上讀。多重建一筆索引，不影響正確性。
- `change_seq` 也會動，副作用見 E。
- 知識頁服務不讀 knowledge 表（讀碼），沒有實測。

## E. 寫入者與讀者

### 寫 `knowledge.status` 的地方

| 地方 | 要做什麼 | 漏做時變紅的檢查 |
| --- | --- | --- |
| `updateKnowledge` 的 UPDATE | 有給 `status` 就把旗標清 0，之後跑 `settle` | `flag stays`：run-tail 1 個情境、run-writers；`imports only`：3 個情境 |
| 匯入的 `updateRow` | 旗標寫 0，之後跑 `settle` | `import keeps the flag`：CHECK 直接擋下 |
| 匯入的 `insertRow`、`recordKnowledge` 的 INSERT | 不必改，預設 0；匯入後跑 `settle` | `never`：15 個情境 |
| `archiveKnowledge` | 只封存 `own` 啟用的列；若決定要封存 held 的列，這裡要清旗標 | 沒有錯版，見要裁定的事 |
| migration 的 `archiveBehindSuperseding` | 它自己不必改，在加欄位之前跑。但它呼叫現行的 `archiveKnowledge`，所以那個函式若加上旗標欄，舊資料庫升級到這一步會找不到欄位 | 沒有錯版（讀碼） |

其他對 knowledge 的 UPDATE（撤回確認、慣例、刪除 Session、遮蔽、時間雜湊）都不碰 `status`（讀碼）。

### 必須改讀 `own` 的地方

- `updateKnowledge` 裡的 `current.status`。現在的網頁編輯表單每次都送 `status`，所以人只改內文，held 的列就會真的被封存，稽核只寫 `updated ["body"]`。實測：取代者封存後它不會回來；只在有改時才送就會回來。
- `archiveCreated`（推翻 Agent 的取代判定）。新列正被蓋住時它回答「沒變」，之後取代者一封存，被推翻的列又啟用。實測。
- `supersededKnowledge` 的 `CHAIN_COLUMNS`，見要裁定的事。
- 匯出兩處；匯入的本機列比較、計劃摘要、慣例撤回、取代計劃。

### 不必改的讀者

其他讀者問的都是「現在要不要顯示、採用這筆」。held 的列存成 `archived`，正是它們要的答案：搜尋、圖、路徑、檔案歷史、context、recall、存疑、候選重疊、提示、未回報知識、慣例、部分索引。這就是選擇存旗標、而不是存第三種狀態的理由。

### `applyItemSets`

實測移動 96 列，0 列改了狀態或版本，所以**不配發**。會配發的是計劃裡的 `overruled`（3 次；關掉後 0 次）：分歧時它替人把待辦定案。它和 `status` 是同一類根因，自動判斷寫進了人的那一格。同一條式子能否套用（`own` 是人說的，關閉是由所屬 Session 推出來的）只是推論，沒有實作。

### 其他副作用

- 翻旗標會動 `change_seq`，所以打開中的 Agent 判定清單會回 `knowledge_changed`，重讀後成功。
- held 的慣例不計入 5 筆上限，標記也保留；放行後可以有 6 筆啟用的慣例。

## F. 換成別的寫法

10 萬列、4,340 列 held、56,554 條鏈：

| 讀取 | 存旗標 | 讀取時算 | 倍數 |
| --- | --- | --- | --- |
| 啟用清單（含總數） | 2.1 ms | 157.0 ms | 73 |
| 封存清單（含總數） | 1.6 ms | 164.7 ms | 104 |
| 字詞搜尋 | 129.4 ms | 146.7 ms | 1.1 |

兩種寫法的列與總數相同。`settle` 一條鏈中位數 0.11 ms，2,000 代的鏈 56 ms，全部重算 624 ms。重跑時毫秒數會差約三成，倍數的量級不變。

**選存旗標。** 除了快，讀取時算要改每一個讀者與部分索引，漏一處就顯示兩個版本。翻轉條件：清單不需要即時總數、資料量小兩個數量級，或不能替 knowledge 加欄位時，才改用讀取時算。

## G. 最小產品差異

行數是估計，不含測試；依據是 `lab.mjs` 的替換與 `held.mjs`，沒有實作過產品版本。版本表與向量判定是前幾輪的工作，不算在內。

| 檔 | 改什麼 | 約幾行 |
| --- | --- | --- |
| `packages/storage/src/schema-migrations.ts` | 加欄位與 CHECK；重建 `trg_stamp_knowledge_*`（欄位清單在 migration 時固定）；配發 trigger 用 `own` | 25 |
| `packages/storage/src/knowledge-service.ts` | `own` 的 SQL；`supersededKnowledge` 改成算 held 並寫旗標；`updateKnowledge` 清旗標、比較用 `own` | 55 |
| `packages/storage/src/project-data-transfer.ts` | 計劃與本機列讀 `own`；尾端改呼叫 `settle`；刪 `keepLocalVerdict` 與 `overruled` 的自動定案；預覽列出待決 | 35（另刪約 30） |
| `packages/storage/src/project-data-export.ts` | 匯出 `own`，兩處 | 5 |
| `packages/storage/src/agent-review-service.ts` | `archiveCreated` 讀 `own` | 3 |
| `apps/web/src/composables/useKnowledge.ts` | 有改才送 `status` | 5 |
| 待決清單的 API、MCP 與畫面 | 沒有估，B 證明它不能省 | — |

必測與會讓它變紅的錯版：

| 必測 | 錯版（變紅的證據） |
| --- | --- |
| 每次寫入後全表等於公式 | `never` 15 個情境；`written only` 15；`one step` 2；隨機 200 次紅 200、192、98 |
| 循環不蓋住別人 | `cycles count` 1 個情境，隨機 15 次 |
| 改取代對象時，舊的前代要重算 | `new link only` 1 個情境，隨機 122 次 |
| 本機封存取代者會放行 | `imports only` 3 個情境 |
| 人封存 held 的列就是真的封存 | `flag stays` |
| 啟用取代者照舊封存前代並配發 | `held before archived` |
| 匯出寫 `own` | `raw status in the file` |
| 翻旗標不配發 | `flips are versions` |
| 匯入的列旗標從 0 開始 | `import keeps the flag`，CHECK 擋下 |
| 待決要列出 | `flag, silent` 8、82、158 段 |
| 快取跟得上 | 拿掉 `data_revision`，2 個讀取給舊答案 |
| 三台收斂 | `none` 158、`brief` 79 段 |
| 只改內文不封存 held 的列；推翻判定要真的封存 | 現在的產品行為就是紅的 |

## 選擇與翻轉條件

與上一輪的 `causes` 相比，旗標把三台的 4 段缺口清掉、不用不動點、尾端不再為 `status` 配發版本；代價是反例一，那是 `causes` 沒有的。

- 若能先裁定反例一（放行要不要算人的決定）並驗證，選旗標。
- 若「所有版本都封存、沒人知道」比「三台有 4 段只問過一台」更不能接受，又不想再加一步，留在 `causes`。
- 不管選哪個，反例二都要另外處理：`last_confirmed_at` 是同一類問題。

## 未證明範圍

- 窮舉到 4 步。人回答之後的 6 步只窮舉了「先各改一次、互相匯入、再各改一次」兩種順序。三代的鏈只跑兩台。
- 三台沒有跑「回答之後」。
- 刪除單筆知識、循環、改取代對象在產品裡沒有對應的操作，是直接寫資料庫的。
- `blockedInTurn` 的撤回時間是直接寫資料庫的；反例二才是產品走得到的證據。
- 匯入預覽與計劃摘要沒有納入「哪些列會翻旗標」，預覽與實際結果的差別沒有測。
- 升級既有資料庫沒有測：現存的封存列分不出是人封存還是規則封存，一律當成人封存的（`own = archived`）。
- 還原備份、取回已刪資料、匯入途中中斷沒有測。
- 待決清單沒有介面；使用者會不會去回答，沒有證據。
- 成本只量了合成資料與這台機器。
