# Knowledge 回報回填與兩台互匯

#659 第三階段的素材，依據 #603、#623。這一輪沒有改產品，基準是 `08266c76c53cb6ac4bc4d51221c9b667dc0d1022`（schema 75）。原型裝在已建置產品的暫存複本裡（`replica.mjs`），裡面的 migration 76 只是原型編號，正式編號由主會話分配。

結論：

- **A 回填**：29 種舊資料、51 次升級，全部等於手寫答案。35 次和舊欄位相同，16 次不同，都是規則使然，沒有漏資料。
- **B 兩台互匯**：長度 4 以內的 41,370 個操作序列，加上另外兩種起點的 8,736 個，兩台結果都相同、不重複、撤回沒有被帶回來。最多兩輪就沒有寫入。
- **C 舊版匯出檔**：6 份檔案、153 筆 Knowledge，「匯入」和「升級同一個資料庫」得到相同的回報列，連 ID 都相同。
- **D #623**：12 個案例都符合手寫答案。改回原本那一種時不寫入，回條說明原因和兩條出路。
- **E 讀取端**：12 條讀取路徑的答案都和現在相同。列表的 VM 步數是 2.4–3.2 倍；複查清單是 8 倍，每筆有 40 筆回報時到 68 倍。

原型另外找到幾件定案沒有寫到的事，見〈要裁定的事〉。

## 怎麼跑

先 `pnpm build`，Node 26.15.1。只用合成資料，暫存檔結束時刪除。`node docs/experiments/p30-feedback-backfill/run.mjs` 一次跑完，約五分鐘，原始輸出寫到 `results/`。

| 指令（在本資料夾） | 回答 | 實測時間 |
| --- | --- | --- |
| `node a-backfill.mjs` | A，含 10 個錯版 | 約 7 秒 |
| `node b-converge.mjs 1`、`node b-converge.mjs 2` | B，長度 4 以內全部序列的兩半 | 各約 67 秒 |
| `node b-converge.mjs starts` | B，另外兩種起點與 `merge` 策略 | 約 40 秒 |
| `node b-converge.mjs mutants` | B 的錯版 | 約 51 秒 |
| `node c-old-files.mjs` | C，含 7 個錯版 | 約 37 秒 |
| `node d-correction.mjs` | D，含 3 個錯版 | 約 35 秒 |
| `node e-readers.mjs`、`index`、`wrong` | E；加索引的版本；錯版 | 各約 2–6 秒 |

規則在 `feedback.mjs`，舊資料的形狀和手寫答案在 `shapes.mjs`。

## 真值怎麼來

- **A、D**：每個案例的答案是手寫的。
- **B**（`truth.mjs`）：不用 SQL，也不比較「最後確認」和「最後反駁」。一台電腦是它聽過的敘述的集合，匯入是聯集，撤回是「取消某一句」的敘述；結果是把還算數的敘述依時間逐句聽完後剩下的狀態。
- **C**：同一份舊資料走兩條路，`匯入(匯出(舊庫))` 要等於 `升級(舊庫)`。升級那條的答案已由 A 核對。
- **E**：同一份資料由現在的產品讀欄位、由原型推導，兩邊的回應要相同。

B 有一處曾寫錯：我以為作廢的 Session 不能回報，產品其實會收下，還原後才算數。改的是真值，依據是產品程式，不是為了配合原型。

## A. 回填

和舊欄位不同的案例（完整表在 `results/a-backfill.txt`）：

| 舊資料 | 舊欄位 | 推導 | 原因 |
| --- | --- | --- | --- |
| 確認它的 Session 已作廢 | 仍算確認 | 退到前一次確認 | 作廢的 Session 不算；還原後會回來 |
| 只有欄位，反駁它的 Session 已作廢 | 需要複查 | 不需要 | 同上；仍補一列，還原後複查會回來 |
| 反駁它的 Session 已永久刪除 | 需要複查 | 不需要 | 回報要有來源，記在 migration 報告 |
| 確認它的 Session 已永久刪除，只剩時間，稽核指出是 Session | 像本人確認 | 沒有確認 | 那個時間不是本人的，記在報告 |
| 同一筆 Session 兩種都有 | 已確認 | 需要複查，兩筆都不計 | #623 的衝突 |
| 反駁的時間比結清它的本人確認還晚 | 已確認 | 需要複查 | 只比時間，看不出誰先寫 |
| 欄位落後於回報列 | 較早的確認 | 較晚的確認 | 回報列才是事實 |
| 同一次本人確認有兩列，其中一列已撤回 | 已確認 | 沒有確認 | 任一台撤回就是撤回 |
| 欄位還寫著已撤回的確認 | 已確認 | 沒有確認 | 回報列才是事實 |

前七列從 schema 46 和 75 各跑一次，後兩列只在 75 存在，所以是 16 次。

- **時間拼法**：`last_confirmed_at` 讀不出時間時，產品現有的升級檢查會先停下，不會走到回填。`review_json` 裡的時間不受時間拼法修正處理，要自己讀成時刻；讀不出來時改用來源 Session 的完成時間，不必放棄。
- **順序**：先建唯一索引再合併，升級會失敗並整個取消（兩種起點都是）。
- **分不出來的一種**：Session 已永久刪除、只剩時間、也沒有稽核列。它會變成一筆本人確認，結果與舊欄位相同，但作者是猜的。`e2cb5fc0` 到 `daa75897` 之間的永久刪除會留下這種資料。

## B. 兩台互匯

14 種操作：本人確認、撤回、Session S 回報適用、S 回報反駁、作廢或還原 S、較晚完成的 T 回報反駁、匯入，各兩台。序列結束後互匯到沒有寫入，再比對兩台的推導結果、回報列與真值。`starts` 與 `mutants` 多一種操作：更正 S 的完成時間並回報適用。

| 起點 | 長度 | 序列數 | 差異 |
| --- | --- | --- | --- |
| 只有欄位、本人確認過 | 1–4 | 41,370 | 0 |
| 沒有回報 | 1–3 | 4,368 | 0 |
| 只有欄位、已被反駁 | 1–3 | 4,368 | 0 |

最小反例（都由錯版重現）：

- **回報時間也要合併。** 一台回報後，另一台更正同一筆 Session 的完成時間再回報，自然鍵相同、時間不同。只合併撤回狀態時，兩台各留自己的時間，不再有寫入，結果卻永遠不同。原型兩邊都取較早的時間。
- **同自然鍵、不同 ID 的列不能略過。** 現在的匯入會略過，對方的撤回和時間就遺失了。
- **本人確認的時間不能直接用時鐘。** Session 的完成時間可以比時鐘晚五分鐘內，之後的本人確認會結不掉那筆反駁。原型用 `max(現在, 這筆 Knowledge 最後一筆回報 + 1 毫秒)`。

固定 ID 和自然鍵是兩道防線：只拿掉一道，結果仍然正確；兩道都拿掉就變紅。同一筆回報在兩台各有一個 ID 是正常的（兩台各自回報時），不影響結果。

`merge` 策略不在結論裡：兩台都有的 Session 有差異時，它保留本機那一份，所以作廢不會傳過去。長度 2 的 210 個序列有 16 個兩台不同，全部含作廢。

## C. 舊版匯出檔

schema 46 與 75 各三種檔案：原樣、沒有回報列、只有三個欄位（回報列與稽核都沒有）。每份都用物件和逐列讀檔兩種方式匯入，後者是 App 與 CLI 用的那一種。重複匯入不再寫入；檔案匯回它自己升級後的資料庫也不寫入。沒有稽核的檔案和有稽核的資料庫會替同一件事取不同 ID，靠自然鍵合成一列。先撤回再匯入三種舊檔，確認都沒有回來。

- **逐列讀檔時，回報列的種類與時間、稽核的內容不在列上**（留在磁碟）。原型第一版直接讀列，重複的本人確認沒有合併，匯入在唯一索引失敗；換算前要先用 `hydrateRow` 補齊。這一版留作錯版。
- 檔案一定要有 `knowledge_feedback` 與 `knowledge_audit` 兩個鍵，可以是空陣列；缺鍵會在格式檢查被拒絕。
- 沒有稽核的檔案會讓上面「分不出來的一種」變成本人確認。
- 新版匯出的檔案，舊版會以 schema 較新為由拒絕，所以不會讀到空的欄位。

## D. #623

| 案例 | 結果 |
| --- | --- |
| 適用 → 反駁 | 反駁算數，回條說前一筆已撤回 |
| 反駁 → 適用 | 適用算數，回條說前一筆已撤回 |
| 適用 → 反駁 → 適用（反過來也是） | 維持第二次的結果，不寫入，回條說不能改回 |
| 之後請本人確認，或由另一筆 Session 回報 | 可以結清 |
| 同一次呼叫兩種都給 | 算反駁（現有行為） |
| 兩台各報一種 | 兩筆都列出、都不計數、需要複查 |
| 並存後作廢那筆 Session | 兩筆都不算，不需要複查 |
| 並存後同一筆 Session 再回報一次 | 衝突解除 |
| 並存後本人確認 | **仍需要複查**（見裁定 1） |
| 兩台各自改報成相反的一種 | **兩筆都被撤回，什麼都不剩**（見裁定 2） |

現在的產品在前三種順序都得到「已確認、不需複查」，兩列都算數，回條沒有任何說明。

回條原文：`this Session already corrected this report once, so it cannot be changed back; nothing was written. Ask the user to confirm the Knowledge, or report it from another Session.`

## E. 讀取端

直接讀欄位的地方（`git grep -nE "review_json|last_confirmed" -- packages/storage/src`）：

| 用途 | 位置 | 改法 |
| --- | --- | --- |
| 列表、搜尋結果、內容、單筆 | `session-record-codecs.ts` 的 `knowledgeColumns`（store、knowledge-repository、knowledge-service、agent-review-service、`query/session-parts.ts` 共用） | 改這一處 |
| 精簡列表的複查標記 | `knowledge-repository.ts:98` | 改用推導 |
| 複查清單與關注提醒 | `knowledge-service.ts` 的 `inDoubtColumns`、`inDoubtRowsOf`、`inDoubtRowsAcross`；`attention-service.ts` 吃它的結果 | 改用推導，見下 |
| 慣例清單與上限 | `knowledge-service.ts:1633`、`:1696`；`project-data-transfer.ts:2799` | 改用推導 |
| 保存時的回報提示 | `knowledge-review-hint.ts:266` | 改用推導 |
| 審核請求的指紋 | `agent-review-service.ts` 的 `knowledgeFingerprint` | 欄位順序與舊文字相同，指紋不變 |
| 匯入 | `project-data-transfer.ts`、`knowledge-own-session.ts`、`version-rank.ts` | 見清單 |
| 匯出 | `project-data-export.ts` 照欄位匯出 | 欄位為空，事實在回報列 |

信任計數 `evidenceFor`、`search-repository.ts` 的 `evidenceFactors` 讀的是回報列，但沒有排除已作廢的 Session 和衝突，要一起改。報告的服務沒有讀這三個欄位；知識頁自己的 `needsReview` 是另一套，不受影響。

查詢成本（VM 步數；列數兩邊都相同；完整表在 `results/e-readers*.txt`）：

| 讀取 | 2,000 筆各 4 回報：現在 → 推導 | 500 筆各 40 回報：現在 → 推導 | 加索引後 |
| --- | --- | --- | --- |
| 列表一頁 50 | 15,894 → 37,621 | 76,572 → 202,508 | 36,475／192,718 |
| Agent 列表 20 | 3,957 → 12,796 | 29,229 → 79,059 | 12,319／75,048 |
| 複查清單 | 27,473 → 228,574 | 6,923 → 471,034 | 166,334／375,839 |
| 關注提醒 | 31,719 → 232,820 | 21,969 → 486,080 | 170,580／390,885 |
| 慣例清單 | 11,426 → 14,631 | 2,876 → 25,581 | 12,431／20,631 |
| 信任計數 50 | 8,631 → 15,831 | 75,141 → 147,141 | 不變 |
| 回想 | 367,103 → 658,119 | 639,513 → 1,377,803 | 657,963／1,376,415 |
| 開工內容 | 77,471 → 85,608 | 584,853 → 635,824 | 83,147／628,673 |
| 單筆歷程 | 410 → 840 | 2,604 → 5,216 | 818／5,018 |
| 全文搜尋、匯出 | 相同 | 相同 | 相同 |

時間另計（Linux x64 雲端容器、Node 26.15.1、單次）：複查清單 2.9 → 12.3 毫秒，與 1.1 → 21.8 毫秒；一頁 50 筆的列表最多 10.5 毫秒。

「加索引」是一個只含有效反駁的部分索引，複查清單先由它挑出候選。成本變成跟著「有過有效反駁的筆數」走，不再跟著全部筆數走。40 筆回報那一組每一筆都有 4 個有效反駁，所以改善有限。另試過每筆只算一次最後確認：回報少時更貴，而且多一個讀取預算不允許的計畫步驟，所以沒有採用。

## 錯版會變紅

| 題 | 錯版 |
| --- | --- |
| A | 先建索引再合併、隨機 ID、不用稽核 ID、時間用文字比、已撤回的列當成沒有、已刪除 Session 的時間當成本人、撤回仍計、作廢仍計、沒有衝突規則、同時刻算反駁 |
| B | 不同 ID 就略過、時間不合併、沒有衝突規則、本人時間用時鐘、改報不撤回前一列、撤回仍計、作廢仍計、以檔案狀態為準、第三次回報無聲、隨機 ID 加上沒有自然鍵 |
| C | 檔案不換算、逐列讀檔時不補齊、沒有自然鍵、以檔案狀態為準、隨機 ID、已撤回的列當成沒有、已刪除 Session 的時間當成本人 |
| D | 兩列都留、第三次回報無聲、沒有衝突規則 |
| E | 撤回仍計 |

「不用稽核 ID」在 C 不會變紅，因為兩條路一起用內容 ID，仍然相等；由 A 負責。

## 要裁定的事

1. **並存的衝突，本人確認後要不要結清？** 照定案的公式，永遠留在「需要複查」，只有那筆 Session 再回報或被作廢才能解除。建議改成：衝突裡的反駁也要晚於最後一次確認才算。原型以變體驗證過，12 個案例只有這一個改變。
2. **兩台各自改報成相反的一種時，兩筆都被撤回。** 沒有計數也不需複查，那筆 Session 也不能再回報。可以接受，或改成「兩種都有、但有效的不是剛好一筆」算衝突。後者沒有做原型。
3. **同一筆回報兩台時間不同時取哪一個？** 原型取較早的。取較晚的也會收斂，重點是兩台選法相同。
4. **本人確認的時間**是否採用 `max(現在, 最後一筆回報 + 1 毫秒)`。
5. **複查清單的成本**：是否加部分索引，或接受現在的倍數並調整讀取預算。

## 給實作者的清單

要改的檔案（都在 `packages/storage/src`，另註明者除外）：

- `schema-migrations.ts`：新 migration，排在 v57 時間拼法之後。先換算與合併，再建 `UNIQUE (knowledge_id, occurred_at) WHERE session_id IS NULL`，再清空三個欄位。報告寫入補了幾列、合併幾列、哪些因 Session 不在而沒有補。
- 換算只寫一支，升級和匯入共用（原型的 `convertReports`）。
- `session-record-codecs.ts`：`knowledgeColumns`。
- `knowledge-service.ts`：`inDoubtColumns`、`inDoubtRowsOf`、`inDoubtRowsAcross`、慣例兩處、`evidenceFor`；`applyKnowledgeFeedback` 改報與回條；`updateKnowledge` 的確認時間；`withdrawConfirmation` 只標撤回，不再 JOIN 稽核，否則補回來的列撤不掉。`priorConfirmation`、`revertConfirmation`、`reversedConfirmations` 可以刪。
- `project-data-transfer.ts`：`makePlan` 在 `applyDeletedSessions` 之前換算，先用 `hydrateRow` 補齊；`UNIQUE_FIELDS` 加本人確認的自然鍵；自然鍵相同時合併撤回與時間，不能略過；`planKnowledgeTail` 不再還原確認。
- `knowledge-repository.ts`、`knowledge-review-hint.ts`、`search-repository.ts`（`evidenceFactors`）、`version-rank.ts`、`knowledge-own-session.ts`、`session-deletion-service.ts`（清欄位那段可以刪）。
- **`knowledge.change_seq` 與 `updated_at`**：現在回報會改 `knowledge` 這一列，Agent 決定的過期檢查（`agent-decision-order.ts` 的 `readKnowledgeRevision`）靠這個變動。原型不再寫這一列，兩個值都不動（實跑確認）。實作時回報、撤回、作廢與還原都要讓這個版本改變，否則過期的決定會被接受。
- **慣例**：複查可以因作廢、還原或匯入而出現或消失，沒有寫入時機可以撤銷慣例標記。讀取時過濾已足夠，要決定標記是否留著。

會踩到的既有測試與登記檔（讀碼列出，沒有對原型執行）：

- 登記檔：`packages/core/src/project-data-columns.ts`、`packages/core/src/time-columns.ts`、`packages/schema/src/index.ts`、`stored-json-shapes.ts`、`database-schema.ts` 的 `NAMED_READ_INDEXES`、`query/read-budget.ts`、`packages/storage/bench/read-budget-known-growth.json`、`packages/storage/bench/equivalence/truth.mjs`。
- `tests/storage/`：`knowledge-confirmation-withdrawal`、`knowledge-evidence`、`knowledge-trust`、`knowledge-conventions`、`knowledge-conventions-transfer`、`kept-record-states-migration`、`import-unique-keys`、`import-plan-equals-writes`、`import-tail-and-restore`、`import-supersede-plan`、`project-data-coverage`、`project-data-format-version`、`project-data-transfer`、`schema-migrations`、`upgrade-samples`、`upgrade-fingerprints`、`session-deletion`、`session-deletion-two-databases`、`version-rank-scan`、`text-column-coverage`、`stored-times`、`stamp-events`、`attention`、`read-budgets`。
- `tests/redesign/fixed/issue-662-confirmation.test.ts`、`tests/mcp/server.test.ts`。

必測案例：

- A 表的每一列；兩次升級的 ID 相同；索引先於合併時升級失敗。
- 同一筆 Session 在兩台以不同完成時間回報。
- 兩台同自然鍵、不同 ID，其中一台已撤回。
- 反駁的時間比時鐘晚，之後本人確認。
- 撤回後匯入三種舊檔；同一份檔案用物件和逐列讀檔匯入，結果相同。
- #623 三種順序、並存、第三次回報不寫入也不計數。
- 補回來、沒有稽核的本人確認可以撤回。
- Agent 讀取後有新的回報或作廢，舊的決定要被拒絕。

## 限制

- 沒有改產品，也沒有對原型跑產品的測試。上面的測試清單是讀碼得到的。
- 三個欄位在原型裡清空、沒有刪除。刪欄位對匯入格式的影響沒有驗證。
- B 是一筆 Knowledge、兩筆 Session、兩台電腦、長度 4 以內。三台、更長的序列、永久刪除的組合沒有窮舉；永久刪除只有 D 的一個案例（刪除的那台拒收，另一台保留，兩台結果不同，與現在的規則相同）。
- 兩台的本人在同一毫秒確認會合成一筆，之後任一台撤回就一起撤回。
- E 的資料是合成的，成本取決於真實資料裡每筆 Knowledge 的回報數，這裡沒有量真實資料。Web 畫面與 HTTP 沒有執行。
- 沒有走過還原備份的路徑。檔案裡有三個欄位的 Knowledge 會整列讀進記憶體，大檔案的記憶體用量沒有量。
