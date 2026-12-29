# 第四階段主幹：提交切法與預計

寫的時候基準是 a000a3ac，還沒有改產品；升級編號已改成裁定後的 95、96（94 留給頁面請求）。數字的來源各自標明；標「預計」的沒有在這個基準上量過。

## 規則的式子

```
own(k)   = status_overridden ? 'active' : status
held(k)  ⟺ own(k)='active' ∧ ∃ 後代 y（沿 supersedes_id、不在循環、同專案）: own(y)='active'
存(k)    = held(k) ? ('archived',1) : (own(k),0)

x ≤ y    ⟺ ∀ 作者 a: x[a] ≤ y[a]                     x ⊔ y = 每個作者取大
同內容              → 不寫內容，vv := vv本 ⊔ vv檔
vv檔 = {} 或 vv本 = {} → 順序未知，保留本機並列出
vv本 < vv檔          → 取檔案（列和向量）
vv檔 < vv本          → 保留
其餘（分歧，或向量相同） → 保留本機並列出
回答                → 內容取選的那邊，vv := (vv本 ⊔ vv檔) 再加本機一次，寫題目的每一列

看過(e)  = 回報帶的憑證 = 現在 N(k) 的憑證 ? N(k) : ∅
待複查(k) ⟺ ∃ d ∈ N(k): ∀ 有效確認 e（別的 Session 或人）: d ∉ 看過(e) ∧ ¬(e 是升級前的 ∧ time(e) ≥ time(d))
```

最後一條和任務書的字面不同，原因在「和已裁定規則衝突的地方」。

## 提交

每個提交都能單獨建置、測試通過；只有整串合起來才發布。第 5 到第 7 個之間，向量已經存了但匯入還沒用它，這個中間狀態不可以發布。

| # | 內容 | 會動的檔（`packages/storage/src/`，另有標明） | 刪掉 | 必測 |
| --- | --- | --- | --- | --- |
| 1 | 只拆函式，行為不變。後面要改、而且分支已超過 15 的：`makePlan` 131、`planKnowledgePage` 65、`planItemSets` 34、`planExistingRow` 33、`stampedTableSql` 17、`supersededKnowledge` 17 | `project-data-transfer`、`project-data-item-sets`、`schema-migrations`、`knowledge-service` | 無 | 全部 `import-*`、`exchange-histories`、`stamp-events`；產生的 trigger 文字逐字相同 |
| 2 | 旗標。升級 95：`knowledge.status_overridden` 與 CHECK，舊列全 0。`own` 只定義一次（SQL 與記憶體各一種寫法，測試核對兩者相同）。匯入尾端只寫 (`archived`,1)，不改 `updated_at`、不寫稽核。人取代或封存就清旗標、真的封存 | `schema-migrations`、`database-schema`、`knowledge-service`、`knowledge-forks`、`project-data-transfer`、`project-data-export`、`project-data-fields`、core `project-data-columns`、server `cli-core`（若列欄位） | `archiveKnowledge` 沒有 `now` 的那條路，和它用的 `rankSuccessor("knowledge")` | `knowledge-forks*`、`import-supersede-plan`、`import-tail-and-restore`、`text-column-coverage`、升級測試 |
| 3 | 編輯表單有改才送 `status` | web `stores/knowledge-editor.ts`、`composables/useKnowledge.ts` | 無 | 編輯一筆推導封存的知識、只改標題：狀態不變 |
| 4 | 兩台裁決相反。`opposedGroups` 已在基準；改讀 `own`，並且擋整組（含這組的回報與後代） | `knowledge-forks`、`project-data-transfer` | 無 | `knowledge-forks-random` 加「沒回答前本機不變」 |
| 5 | 向量的存放。升級 96：`change_revisions.author`（64 bit 隨機，11 個字）、九張表加 `vv`；由 `stampedTableSql` 產生的 trigger 加一，條件由欄位表算出。`session_decisions`、`session_diagrams` 現在沒有 stamp，這時變成有。還原（`stamp()` 同一句）與放回換作者。匯出帶 `vv`；匯入照抄或合併，但還用時間比 | `schema-migrations`、`database-schema`、`backup`、`deletion-record`、`project-data-fields`、`project-data-export`、`project-data-transfer`、`session-content-time`、`session-record-codecs`、core 與 schema 的欄位清單 | 無 | `stamp-events`（九張）、`read-columns`、`project-data-coverage`、`restore-*`、`project-deletion`；新的來源掃描：除了產生器、升級、匯入以外，沒有任何地方寫 `vv` |
| 6 | 匯入用向量判斷八張表（關聯除外）。結果分五種：取檔案、保留、相同、**順序未知**、**分歧**；加上**被擋**，三種都有自己的代碼。計劃摘要用向量當本機版本 | `project-data-transfer`、`project-data-item-sets`、`project-data-decision-sets`、`version-rank`、core 的衝突類別 | `compareVoidState`、`versionStanding`、`keepLocalVerdict`、`overruled`、`planKnowledgePage` 裡的時間比較、`compareVersions` 對這八張表 | `exchange-histories` 改成以編輯歷史當真值、`project-data-void-order`、`import-version-first`、`import-plan-equals-writes`、`plan-digest`、`knowledge-page-import-*`、三台隨機歷史 |
| 7 | 關聯先比向量；分歧或順序未知、而兩邊都是人的決定就列出；其餘用 `mergeLink` | `session-link-merge`、`project-data-transfer` | `linkDisposition` 裡比時間的那段 | `session-link-*`，含「回答過的關聯，再匯舊檔不翻回去」 |
| 8 | 回答。匯入的輸入多一欄 `answers`（表、ID、選哪邊），進計劃摘要；寫題目的每一列 | `project-data-transfer`、`project-data-import-stream`、core、schema、server 路由與文件 | 無 | 兩台各自回答不同邊再互匯，最後相同；重匯同一份沒有變更 |
| 9 | 看過的憑證。讀知識時附憑證，回報時帶回；`seen_json` 也記 Session 的回報 | `knowledge-feedback`、`context-recall-service`、`knowledge-service`、`agent-review-service`、schema、mcp 的說明與回條 | 對新回報比時間的那段 SQL（舊回報 NULL 仍用） | `knowledge-feedback-*`，加「沒看過卻被結清＝0」 |
| 10 | 登記值、CHANGELOG、說明文件 | `bench/*`、`docs/`、`CHANGELOG` | 無 | `test:work`、Scale S／M／L |

順序的理由：旗標（2–4）先做，因為向量的加一條件要看 `own`；若先有向量，推導出來的封存會被算成一次修改（錯版 `the derived archive is a version` 和 `the shown status is the content` 就是這個，都會紅）。9 不依賴 5–8，可以提前。`vv` 是 stamp，所以 `trg_stamp_*_alone` 規定「stamp 要單獨寫」，匯入更新一列要兩句：先寫內容、再寫向量；而第一句會讓 trigger 加一，第二句蓋掉。新增的列也一樣。第二句一張表一句寫完。

### 會變的登記項目

- `packages/storage/bench/work-baseline.json`：每次寫入的步數；`scale-derived-storage.json`：九張表變大；`scale-answer-costs.json`、`scale-known-violations.json`：知識的讀取多一個憑證；`equivalence/expected-differences.json`；`call-sites/ledger.json`。
- `tests/storage`：`answer-cost-register`、`ledger`、`version-rank-scan`、`version-rank`、`read-columns`、`stamp-events`、`project-data-coverage`、`text-column-coverage`、`import-supersede-plan`、`knowledge-forks-random`（後兩個直接提到要刪或要改的函式）。
- 升級固定資料：不用加。固定資料只收已發布的版本（31–46），95、96 之前的狀態用測試裡的「退回一個升級」做。
- 期望值會變的測試要逐條寫理由：「較晚的直接贏」變成「列出」，是規則變了，不是為了過關。

## 成本

| 項目 | 數字 | 來源 |
| --- | --- | --- |
| 改標題，一句 UPDATE | 771 → 1,036 步（+265） | 量過，`vector-write-cost.out` |
| 只改 `updated_at` | 1,133 → 1,229（+96） | 同上 |
| 複查決策 | 168 → 317（+149） | 同上 |
| 未結項狀態 | 245 → 375（+130） | 同上 |
| 收尾一個新的 Session | 3,523 → 約 3,680（約 +155，+4%） | 同上，資料庫只有兩個 Session；M 級整次收尾是 378 萬步 |
| 升級後第一次互匯：內容相同的列合併向量 | 1 萬列 0.02 秒，10 萬列 0.19 秒；`data_revision` 不動 | 同上，記憶體資料庫，磁碟沒量 |
| M 級匯入時間 | −3% 到 +5%（平均） | p40-refresh 的原型，舊基準，版本另開一處傳；**這個基準上沒量** |
| M 級匯入記憶體高點 | +5%（平均），+6%（中位數） | 同上 |
| 匯出檔大小 | 約 +1.5% | 同上 |

寫入多的步數是每列固定的，不看總筆數：trigger 只碰 `NEW.rowid` 一列和只有一列的作者。改標題那一句是 +34%，但一次「改標題」還包含別的句子，p40-refresh 量到整次 2,262 → 2,593 步（+15%），毫秒沒有差別。

預計匯入時間 +5%、記憶體 +6%，上限是 +15%、+10%。做法：

1. 比較不另外查。`existingRowsById` 本來就整列讀進來，`vv` 只是多一欄；整份檔案的讀取次數不變。
2. 先比字串：兩邊 `vv` 相同就不解析（重匯同一份時全部走這條）。作者代號在同一次匯入裡共用同一個字串，不讓每列各留一份。
3. 內容相同的列在計劃時算好聯集，只有聯集和本機不同才寫，一張表一句 `UPDATE … FROM json_each`。
4. 計劃完成就放掉本機的列。

提交 5 和 6 完成時各量一次 M 級，超過上限就停下回報，不往下做。

## 後端四問

1. **掃多少？** 比較零次額外讀取（預計，提交 6 用語句計數的測試鎖住）。寫入每列多固定 96 到 265 步。最小反例：若逐列用 `SELECT vv WHERE id=?`，十萬列的檔案就多十萬次查詢。
2. **誰來算？** 加一只有一處：`stampedTableSql` 產生的 trigger，條件由欄位表算出。第二個能寫 `vv` 的只有匯入（照抄、聯集、回答），和升級的起點。用來源掃描的測試鎖住。最小反例：某個服務忘了加一，另一台的檔案就被當成較新而蓋掉；用 trigger 就沒有「忘了」。
3. **重來會怎樣？**
   - 同一份重匯：模型每次匯入都立刻再匯一次，變更 0。
   - 兩台同時寫：各自加自己的作者，互不包含，列出。
   - 升級中斷：升級在一個交易裡，要嘛沒有 `vv` 欄，要嘛全部是 {這台:1}。96 本身沒有實作，「未查詢」；用現成的中斷測試補。
   - 還原後再匯：還原換了作者，所以之後的修改和另一台手上的舊修改不會同號。最短反例（不換作者）：`A 改 → B 匯入 A → A 還原 → A 改兩次 → A 匯入 B`，B 的那份無聲消失。
4. **呼叫端知道多少？** 三種分開：`order_unknown`（檔案或本機沒有向量）、`diverged`（兩邊都改過）、`blocked`（整組被擋：裁決相反，或本機規則會改掉檔案的列）。名稱是建議。模型裡三種原因分開記，檢查也分開。

## 證據與圖表要不要改用向量

要。`state_changed_at` 不再拿來比先後，欄位留著給畫面與舊版程式讀。理由：

- 它只記作廢狀態，不記更正內容；更正過的摘要要靠別的規則猜。
- 兩台各用自己的時鐘，時鐘差了就會選錯而且不列出。
- 留著就有兩套比法：同一個 Session 的標題用向量、證據用時間。

#536 的答案不變：舊檔的證據「作廢」、本機已還原時，保留本機。差別只在舊格式的檔案沒有向量，會多列一筆「順序未知」。

## 「只新增」匯入關聯，結果隨順序不同

原因在 `linkDisposition`：「只新增」只在兩邊時間相同時才取檔案，時間不同就保留先到的那一份，並在預覽列為「匯入資料較新」。先匯 A 再匯 B 留下 A，反過來留下 B。

窮舉一對 Session 的 36 種關聯兩兩相配（1,260 個有序配對，用產品的 `linkDisposition` 跑，見 `link-only-new.out`）：第二筆是看過第一筆才寫的時候，「只新增」有 864 對隨順序不同，「較新者優先」0 對；兩筆各寫各的時候，「只新增」912 對、「較新者優先」504 對（兩邊都是人的決定，列出並各留各的）。**隨順序不同的每一對，預覽都有說。** 先前的「1,040 段裡 5 段」是隨機歷史的比例，我在基準裡找不到那支程式，沒有重現那個分母。

使用者會不會遇到：要同時符合三件事才會——選「只新增」、匯入兩份以上的檔案、兩份對同一對 Session 有不同的決定。遇到時沒有東西無聲消失，用「較新者優先」再匯一次就一致。建議維持：「只新增」的意思就是不拿別人的修改。改用向量後，分歧的那些不管哪個策略都會列出。

## 憑證帶來的多問次數

1,000 段歷史、三台、每段 60 輪；「反駁還在的時候又有人回報用過」共 12,349 次。

| 帶憑證的比例 | 結清 | 沒看過，所以該再問 | 多問 |
| --- | --- | --- | --- |
| 照現在的時間規則 | 12,349 | 其中 5,102 次（41%）沒看過卻結清 | 0 |
| 100% | 7,131 | 5,102 | 116（0.9%） |
| 90% | 6,374 | 5,102 | 873（7%） |
| 50% | 3,543 | 5,102 | 3,704（30%） |
| 0% | 0 | 5,102 | 7,247（59%） |

多問幾乎都來自沒帶憑證，不是憑證過期。所以要緊的是讓 Agent 會帶：憑證放在讀知識的答案裡，回報時原樣放回。這是模型的次數，真實比例沒有資料。

## 和已裁定規則衝突的地方

模型照字面做會有反例的只有第一條；其他是規則沒有說到、或和不變式之間的例外。都沒有自行改規則以外的東西，第一條用了建議的式子，並把字面版留作錯版。

1. **待複查的「沒有別的 Session 在它之後回報用過」**，和「沒帶或對不上憑證：只是不結清」互相矛盾。最短反例：`S 反駁 K → Y 回報用過 K（沒看過這個反駁）`，字面規則結清，但沒有人看過。建議：把這半句限定在升級前的回報（`seen_json` 是 NULL）；新的回報一律看憑證。式子在本檔開頭。
2. **舊檔的關聯**用 max，所以兩台都是人的決定、內容不同時會由時間決定，不列出；這是「沒有任何修改無聲消失」的例外。隨機歷史裡發生 66 次。後來裁定不留例外：舊檔的關聯也照其他表，順序未知就列出。模型與產品都已照做。
3. **回答過的關聯要有比兩邊都晚的時間**，規則沒寫。不這樣的話，再匯一次舊檔會用 max 把答案翻回去（錯版「回答過的關聯保留原時間」，9 個反例）。模型已這樣做。
4. **舊檔沒有旗標**：檔案裡推導出來的封存看起來像人封存的，會出一題兩邊畫面一樣的題目（2,085 題裡 13 題）。建議：檔案沒有向量時，改比顯示的狀態，相同就不問。
5. **「回答寫題目的每一列」**：只寫內容不同的列，在模型裡沒有反例。規則照做，只是這支模型證明不了它必要。

## 使用者看得到的改變

| 情況 | 現在 | 之後 | 畫面 |
| --- | --- | --- | --- |
| 兩台都改過同一筆 | 時間較晚的直接贏，不說 | 保留本機，列出兩邊都改過 | 備份頁的匯入預覽 |
| 回答上面那些 | 沒有逐筆選擇，只能換策略 | 選本機或檔案，選完兩台一致 | **需要新畫面**：匯入預覽裡逐筆或逐組選 |
| 證明不了先後（舊檔、還沒升級的電腦） | 用時間猜 | 保留本機，列為「順序未知」 | 匯入預覽，**需要新的類別名稱** |
| 升級後第一次互匯 | 沒有這件事 | 內容相同的不問。兩台不同的每一筆都會列出，包括只有一台改過的，因為升級前沒有記先後 | 匯入預覽，筆數可能很多，**需要能整批選** |
| 重匯同一份舊檔 | 沒有變更 | 沒有變更，但順序未知的題目會再列一次 | 匯入預覽 |
| 匯入時發現有新版而封存的知識 | 看起來和人封存的一樣，要自己重新啟用 | 新版後來被封存時，舊版自動回到有效。人自己取代的不變，仍是真的封存 | 知識頁。要不要標出「因為有新版」：**可能需要新標示** |
| 編輯知識只改標題 | 一併送出狀態 | 沒改狀態就不送 | 知識編輯視窗，看起來一樣 |
| 兩台各留了不同的新版 | 已會列出 | 一樣，但整組都不動，直到回答 | 匯入預覽 |
| 知識被反駁後，別的工作又回報用過 | 一回報就解除待複查 | 只有看過那個反駁的回報才解除，所以待複查會留得比較久 | 知識頁、待處理清單、Agent 讀到的內容 |
| 兩台都改過同一個關聯 | 時間較晚的贏 | 兩邊都是人的決定就列出 | 匯入預覽 |
| 證據、架構圖一台作廢一台還原 | 較晚的贏；舊檔無法判斷就列出 | 兩邊都改過就列出 | 匯入預覽 |
| 匯入說明文字「以時間較新的版本為準」 | 對 | 不對了，要改寫 | 匯入選項的說明，兩種語言 |

「升級後第一次互匯」最容易讓人困擾。緩解不必改規則：升級前先互匯一次，題目就只剩之後改過的；並且讓新畫面能一次選完。

## 已知限制與未查

- 直接複製資料庫檔到另一台：兩台同一個作者。各改一次後向量相同、內容不同，會列出；一台改一次、另一台改兩次，會被當成接續，無聲取較多次的。模型沒有涵蓋。要擋只能在開啟時認出這台不是原來那台，超出這輪範圍。
- 三台時，被擋下的「改寫後的新列」：p40-refresh 已知的缺口，這輪沒有新做法。
- 未查：M 級匯入與記憶體在這個基準上的數字；升級 95、96 的時間；舊版程式讀新匯出檔的反應；L 級；Agent 實際帶憑證的比例。
