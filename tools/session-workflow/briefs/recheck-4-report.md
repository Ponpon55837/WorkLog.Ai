# 回查第 4 組：決定做了沒、未結項、知識來源（recheck-4 第 1 輪）

規則模型：無新規則（這是審查報告，只記發現，不定規則）
例外：無

回查結論：H 0 M 1 L 6｜漏掉的同類 6

六份任務書的主要寫入口都有接上，沒有找到會丟資料的。最重要的一個漏洞：整理審查用某件工作當證據結掉待辦，那件工作後來作廢，使用者的決定仍顯示「做完」；改由那件工作直接結掉，同樣作廢就會變成「分不出來」。
L 共 6 個：5 個是漏掉的同類，另 1 個（N1）是 receipt-nudges 任務書的判斷式會問錯人，不算漏掉的同類。

審查樹：w-mb，e688ef71c3138ce149919c2828a3f79e80bcc421，只讀，結束時 `git status --short` 0 行。
腳本與輸出：recheck4 的 a.mjs（輸出 a.out）、sweep.mjs（輸出 sweep.out）。全部是合成資料，經 MCP 與 REST 入口。Node 24.24.0。

## 總表

單位是「地方」（入口、資料表或讀取處的一類），不是搜尋命中的行數。

| 任務書 | 放寬後找到幾處 | 已處理（含已在別張單處理） | 不適用 | 漏了 |
|---|---|---|---|---|
| decision-state | 13 | 5 | 6 | 2（G1、G2） |
| decision-left-reopen | 6 | 4 | 2 | 0 |
| decision-left-rest | 7 | 5 | 1 | 1（G3） |
| receipt-nudges | 5 | 3 | 2 | 0（另有 N1） |
| open-item-nudge | 4 | 0 | 4 | 0 |
| knowledge-source | 14 | 9 | 2 | 3（G4、G5、G6） |

## 1. decision-state
**放寬後的不變式**：任何「做完了」的說法，它依據的工作都還算數。

搜尋（以下都在 w-mb 執行，`$X` 是 `packages/storage/src apps/mcp/src apps/server/src ':!packages/storage/src/schema-migrations.ts'`）：
- `git grep -nE 'cleanup_proposal_id|proposal_evidence' -- $X`：19 行
- `git grep -nE 'outstanding_item_events' -- $X`：32 行
- `git grep -nE 'followUpSql|followUpLevelSql|CLOSED_BY_SQL|closedByLeaving' -- $X`：22 行
- sweep.mjs：22 個 Agent 讀取呼叫、31 個 REST 讀取，看哪些回了決定文字卻沒有狀態

| 地方 | 處置 |
|---|---|
| 由工作直接結掉，工作作廢 | 已處理（a.out X1b：`unknown`、reason `voided`） |
| 決定清單、單筆工作，Agent 與 REST 共 4 處 | 已處理，同一份公式（sweep：state） |
| 整理審查結掉，證據工作作廢或永久刪除 | **漏了，G1** |
| 結掉它的工作驗證失敗 | **漏了，G2** |
| 開工脈絡（Agent、REST）、總覽、報告、報告匯出、REST 報告：有決定文字、沒有狀態，共 6 處 | 不適用：只列文字，沒說做完；脈絡是任務書明寫不進 |

**誰寫誰讀**：left_json 由 storeDecisionsLeft（store.ts:3337、session-record-service.ts:1333）、同字合併與匯入寫；讀取只有 followUpSql／followUpLevelSql。「誰結掉的」另有 CLOSED_BY_SQL 一份規則，已在處理（human-text-kept 第 8 項）。
**單點**：任務書沒有寫單點。

## 2. decision-left-reopen
**放寬後的不變式**：清單多出待辦時，沒重新交代的說法都要存疑，不管從哪個入口多出來。

搜尋：`git grep -nE 'replaceSessionDecisions|syncForSessionInTransaction' -- $X` 8 行；`git grep -nE 'left_json|storeDecisionsLeft|withUnsaidPart|gainsOpenWork' -- $X` 56 行。

| 地方 | 處置 |
|---|---|
| 完成存檔（store.ts:3328 → 3337） | 已處理 |
| 更新摘要、網頁編輯、只改 workSummary（共用 session-record-service.ts:1321 → 1333） | 已處理，算 2 處 |
| 匯入（project-data-same-words.ts:347） | 已處理，用同一條 gainsOpenWork |
| 人在網頁重新開啟一筆 | 不適用：狀態現算，直接變成還沒做完 |
| 交接檔匯入 | 不適用：盤點表顯示只寫 sessions、work_events、raw_snapshots |

**單點**：成立。寫清單的入口只有上面兩條，都接了；匯入另走同一條式子。

## 3. decision-left-rest
**放寬後的不變式**：同一件事有兩份紀錄時，合併後不可少掉任何一份說過的話；取「最後一次」要用寫入的順序。

搜尋：`git grep -nE 'ORDER BY [a-z_.]*(created_at|occurred_at|recorded_at|updated_at|changed_at|decided_at) DESC' -- packages/storage/src ':!packages/storage/src/schema-migrations.ts'`，逐筆看過，取「最後一則事件」的只有兩處。

| 地方 | 處置 |
|---|---|
| moveItem 的事件時間 | 已處理 |
| 整理審查的事件時間（outstanding-cleanup-service.ts 的 insertEvent） | 已處理，用列的時間 |
| 決定狀態選事件 | 已處理 |
| CLOSED_BY_SQL 選事件 | 已在處理（human-text-kept 第 8 項） |
| 同字的未結項兩筆縮成一筆 | 已處理：留下還沒做的那筆，決定仍是還沒做完（a.out X4） |
| 同字的決定兩筆縮成一筆：left | 已處理（這次的 M4），但**來源漏了，G3** |
| 知識回報的時間 | 不適用：時間定義就是工作完成時間；1.8 起看過與否用 seen 記，不比時間 |

**單點**：不完全成立。「一個決定的部分怎麼結掉」多一個結案者（整理審查的證據工作），見 G1。

## 4. receipt-nudges
這份的產品改動不在受審樹裡：`git grep -n "Did the user ask for it"` 0 行。只能審任務書。

| 地方 | 處置 |
|---|---|
| 完成存檔、更新摘要 | 任務書涵蓋，算 2 處 |
| 整理請求開著、已結分兩種代碼、重新開啟再結 | 已在處理（human-text-kept 第 1 項） |
| 網頁改寫決定或刪掉一行 | 不適用：已知 M6、M7 |
| 交接檔匯入、補登中繼資料 | 不適用：兩者都不寫決定 |

**單點**：成立。但第一條判斷式會問錯，見 N1。

## 5. open-item-nudge
搜尋：`git grep -nE 'RELATED_OUTSTANDING_HINT|nextStepsRewrite|decisionsUnsaid' -- $X` 21 行，提示常數的使用處都在 context-recall-service.ts。
結論是不採用，產品沒改（origin/claude/open-item-nudge 的 tools/open-item-nudge/results.md），所以沒有新的同類要追。4 處（開工脈絡、完成存檔的內部結果、MCP 回條、未結項清單）都不適用。
**單點的理由不成立，但沒有造成缺口**：任務書說提示在「收工回應」。實際上 MCP 收工回條的 `related` 只有編號，沒有提示文字；那句話只在帶 task 或 paths 的開工脈絡出現（a.mjs Y8，results.md 也這樣寫）。日後要重測，先決定要改的是哪個時間點。

## 6. knowledge-source
**放寬後的不變式**：凡是從一件工作得來的東西，那件工作不算數時，每個讀取都看得出來。

搜尋：`git grep -nE 'KNOWLEDGE_DOUBT_SQL|KNOWLEDGE_ANSWERS_SQL|knowledgeDoubtOf|staleFlags\(' -- $X` 41 行；`git grep -nE 'knowledge_candidates' -- packages/storage/src ':!packages/storage/src/schema-migrations.ts'` 69 行；`git grep -nE 'has_knowledge|knowledgeNode\(' -- 同上` 8 行；加上 sweep.mjs。

| 地方 | 處置 |
|---|---|
| 知識清單、精簡清單、歷史、開工脈絡、工作詳情、需要處理 | 已處理，6 處（sweep：marked；需要處理帶 `sourceVoided: true`，腳本標 UNMARKED 是誤判） |
| 報告來源狀態、知識頁來源核對、作廢與刪除預覽的規則清單 | 已處理，3 處（讀碼） |
| 圖、圖路徑、時間軸 | **漏了，G4** |
| 待審的候選知識 | **漏了，G5** |
| 被它取代而封存的舊規則 | **漏了，G6** |
| 待確認的決定 | 不適用：來源作廢後就不在清單與審查裡（a.out Y7，decisionCount 0） |
| 來源永久刪除 | 不適用：已有卡 card-knowledge-source-deleted |

**單點**：不成立。候選知識與被取代的舊規則是同一個根。

## 漏掉的

### G1（M）整理審查的證據工作作廢，決定仍說「做完」
- **會遇到什麼**：使用者說「每個清單都要有總數」，Agent 清單那一處還沒做。整理審查說「某件工作已經做了」而結掉它，之後那件工作因記錯被作廢。問「哪些還沒做完」時，這個決定仍列在做完，也不標「只有自己說的」，是最肯定的那種說法。
- **重現**（a.mjs X1、X1b、Y1、Y1b）：
```
整理審查結掉，證據工作作廢       → {"state":"done"}
同一件工作直接結掉，再作廢       → {"state":"unknown", reason "voided"}
證據工作永久刪除                 → 仍是 done；REST 的 followUp=done 也列出它，doneSelfReported 0
判成 not_needed，證據工作作廢    → 仍是 not_needed
作廢前的影響查詢                 → pages 0、reports 0、knowledge 0，沒提到這筆待辦
```
- **位置**：query/decision-follow-up.ts 的 CLOSER_GONE 只看 `actor_session_id`；整理審查的事件這欄固定是 NULL，依據存在 outstanding_cleanup_proposal_evidence。這違反設計自己的式子「由已作廢或已刪除的工作結掉的＝分不出來」。
- **補不補得回來**：可以，狀態是現算的，資料沒丟，改公式後舊資料也會對。人可以重新開啟那筆。
- **最小修法**：不加欄位。
```
結案者(e) = { actor }                若 e 有 actor
          = 提案的證據工作           若 e 來自整理審查，且 kind = 'resolution'
結案者不在了 ⟺ 沒有一個還存在且未作廢
```
  `resolution` 規定至少一件證據，所以刪除後剩 0 列也算不在了。`acknowledged` 本來就沒有證據，不受影響。計數原型已跑（Z2）：有效 1、作廢 0、還原 1。只剩部分證據時是否仍算數，要由設計決定；上式採「還有一件就算」。
  human-text-kept 第 4 項要加的「由它結掉且仍結案的」數字，也要算進證據是它的，否則影響查詢仍會漏。
- **來源**：狀態公式是這次改出來的；整理審查結案不隨證據作廢，以前就有。

### G2（L）結掉它的工作驗證失敗，決定仍說「做完」
- **會遇到什麼**：後來的工作結掉待辦，之後驗證被更正為失敗。決定仍是做完，沒有任何標示；同一件工作如果是知識的來源，知識會標 `verification_failed`。「來源算不算數」有兩份規則。
- **重現**（a.mjs X9）：以 failed、not_run 存檔並結掉，或結掉後把驗證改成 failed，三種都是 `{"state":"done"}`，完成存檔的回條也沒提醒。
- **補不補得回來**：可以，現算。
- **最小修法**：比照知識，只標示、不改狀態：那一部分的結案工作帶上驗證失敗。是否要改變狀態是設計題，顧問意見與設計都沒有談到。
- **來源**：這次改出來的。

### G3（L）同字的決定列兩次，縮成一次時丟掉「使用者決定」
- **會遇到什麼**：Agent 把同一句話先寫成純文字、又寫成使用者決定並附還沒做的步驟；之後更新只留一次純文字。這個決定從使用者決定的清單消失。
- **重現**（a.mjs X3）：
```
前：[unspecified] 無 left；[user_requested] left 有 1 筆未結項
後：[unspecified] left {"items":[null,"<那筆未結項>"]}；使用者決定清單 0 筆；回條沒有提醒
```
- **位置**：session-decision-service.ts 的 replaceSessionDecisions：left 會合併離開的那些列，來源只取配對到的那一列。
- **補不補得回來**：可以，Agent 用物件形式重送；但沒有人知道要補。
- **最小修法**：這次沒明說來源時，留下的來源取同字各列中有標明的那個；`user_requested` 優先。匯入的同字配對要一起核對。
- **來源**：丟來源以前就有；這次修 M4 時只合併了 left。

### G4（L）圖、圖路徑、時間軸看不出規則的來源已作廢
- **會遇到什麼**：Agent 用 work_get_graph 或人看關聯頁，規則節點只有標題與 active。同一個節點會標 `forked`，卻不標來源作廢，也不標被回報不成立。
- **重現**：sweep.out 的 work_get_graph、/api/graph、/api/graph/path、/api/insights/timeline 都是 UNMARKED；a.out Y9 有節點原文，work_get_graph_path 也一樣。
- **位置**：graph-builder.ts 的 knowledgeNode 與 withForkMarks。
- **文件不符**：docs/mcp-tools.md:760 寫「每個讀取結果都帶 sourceState」。
- **補不補得回來**：不涉及資料；打開那條規則就看得到。
- **最小修法**：和 forked 走同一條路，一頁一次批次補上標示；時間軸若決定不標，就改文件那句。
- **來源**：這次的範圍寫小。實作報告 rep-knowledge-source.md 已把關聯頁與時間軸列為待裁定，但我沒有找到後續的卡，所以列在這裡。

### G5（L）來源作廢的候選知識仍在待審，看不出來
- **會遇到什麼**：人在候選清單看到它、按接受才被拒。Agent 開審查請求也會拿到它，讀完送出才得到 `source_voided`，候選仍留著，下次再來一次。
- **重現**（a.out X7、Y7）：作廢來源後，候選清單仍 2 筆、沒有標示，計數 2；審查請求 `candidateCount: 2`，來源工作也沒標作廢；送 accept 得到 `knowledge_rejected`、`source_voided`。來源作廢的待確認決定則不會列出，兩邊規則不同。
- **位置**：agent-review-service.ts 的 candidatesOf、knowledge-candidate-pages.ts 的 scopeSql，都只看 status。
- **補不補得回來**：可以，還原來源或由人拒絕。
- **最小修法**：清單與審查內容帶同一個來源標示；審查請求不收來源已作廢的候選，和決定一致。作廢影響查詢順便給候選筆數。
- **來源**：以前就有。

### G6（L）取代舊規則的新規則來源作廢，舊規則仍封存，沒人說
- **會遇到什麼**：工作 B 記了新規則並取代舊規則，B 後來作廢。新規則會列入待確認，但舊的（可能才是對的）仍是封存；影響查詢只列新規則。
- **重現**（a.out X6）：作廢後 `Rule` archived、`New rule` active 並帶 `review.reason: source_voided`；影響查詢的 knowledge 只有 `New rule`。
- **補不補得回來**：可以，先封存新的、再恢復舊的，但順序沒人說。
- **最小修法**：待確認的原因與影響查詢多一句「它取代了某條規則」，附那條的編號。不自動恢復。
- **來源**：以前就有；這次多了待確認，正好可以帶上這句。

### N1（L，任務書的式子，不算漏掉的同類）沒註明來源的提醒會問錯
- 任務書寫 `沒註明來源(d) ⟺ d 是純文字`。但更新時送純文字，會保留原本存著的來源。
- **重現**（a.out Z1）：已是 `user_requested` 的決定以純文字重送，資料仍是 `user_requested`，left 也還在。照任務書的式子，回條會再問「是使用者要的嗎」。
- **最小修法**：改成 `沒註明來源(d) ⟺ 這次送的是純文字 ∧ 寫入後存著的來源是 unspecified`。功能尚未進這棵樹，現在改最便宜。

## 主張分級
- **實測**：G1 到 G6、N1 的重現；總表中引用 a.out 或 sweep.out 的各格；證據有效數的原型。
- **讀碼**：各問題的位置與原因；報告與知識頁的來源核對；匯入走 gainsOpenWork；時間排序的盤點。
- **引用他人**：open-item-nudge 的 225 次結果；交接檔匯入只寫三張表（rt-use-journeys.md 的盤點）。
- **推論**：Agent 或人會因此相信錯的事；沒有跑模型，也沒有量過多常發生。修法都沒有實作驗證。

## 反例嘗試
想推翻 G1：
- 可能是作廢本來就不影響決定 → 對照組 X1b 會變成分不出來，不成立。
- 可能是只有完成才這樣 → 判成 not_needed 也一樣。
- 可能永久刪除會處理 → 證據列變成 0，狀態仍是做完。
- 可能是設計刻意 → 設計與顧問意見只說整理審查是結論，沒有談證據作廢；現有測試 decision-follow-up.test.ts:392 只驗結掉後的狀態。

懷疑後不成立，沒有列入：
- 同字未結項縮成一筆會丟掉還沒做的：不會（X4）。
- 整理審查的「已知限制」讀成不需要動手：設計與顧問意見明寫。
- 純文字重送會洗掉使用者決定的來源：單列時不會（Z1）。
- 需要處理清單看不出來源作廢：有 `sourceVoided`。

## 未查
- 搜尋與召回：資料庫剛建好，索引回 `rebuilding`，沒有命中可看；文件說會帶標示，未實測。
- G1 到 G3 在兩台匯入、還原、升級之後的樣子；桌面 App；真正的瀏覽器畫面。
- 掃描裡有 4 個網址沒有得到內容（單筆知識的路徑不存在、報告清單 2 個參數不對、工作脈絡的 owed 回 404）；圖路徑的 Agent 入口改在 Y9 單獨跑過。
- receipt-nudges 的實作不在這棵樹；human-text-kept、stale-write、import-link-ends 的分支內容沒有看。
- 沒有跑整套測試。
