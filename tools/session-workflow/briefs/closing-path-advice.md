# 顧問意見：未結項由誰結案，一份規則說到底（#745）

規則模型：無新規則（這是設計與審查的原文，規則由任務書與處置定）
例外：無

結論：把「讓它成為現在狀態的那一組事件」寫成一個式子、放在一個檔，分類、結案工作、存疑標示、決定的等級、回條的「已套用」全部從這一組推出；現有三處各自選事件的寫法（CLOSED_BY_SQL、partsOf 的子查詢、human-text-kept 新加的 REOPENED_SQL 與 closedByActorSession）都可以刪。作廢的結案工作要指向並標示；整理審核只在閱讀面板列依據；work_get_session 要帶後續事項現在的狀態。做在 human-text-kept 與 evidence-stands 合入之後，分六個提交。

基準 d4876f8f6。我沒有跑任何程式；事實以盤點為準，另讀了 `origin/claude/human-text-kept`（acdea23d3）的差異與 evidence-stands 的任務書。

## 1. 一份規則

記號：項目 i 的現在狀態 σ(i)、資料列時間 u(i)、事件集合 E(i)。

```
cur(i)   = { e ∈ E(i) : e.to = σ(i) ∧ e.t ≤ u(i) ∧ e.t = max{ e'.t : e'.to = σ(i) ∧ e'.t ≤ u(i) } }
kind(e,i)= review        若 e.proposal ≠ ∅
           migration     若 e.source = migration
           user          若 e.source = web   ∧ e.actor = ∅
           user_edit     若 e.source = web   ∧ e.actor ≠ ∅
           self_reported 若 e.source = agent ∧ e.actor = src(i) ∧ e.to = completed
           source_session若 e.source = agent ∧ e.actor = src(i) ∧ e.to = not_needed
           later_session 若 e.source = agent ∧ e.actor ∉ {∅, src(i)}
           unknown       其餘
by(i)    = kind(cur(i)) 的唯一值；cur(i) 為空或值不只一個 → unknown
closer(i)= {e.actor : e ∈ cur(i)} 的唯一值，只在 by(i) ∈ {later_session, self_reported} 時有；否則沒有
doubt(i) = no_event      若 cur(i) = ∅
           several       若 by 或 closer 因為值不只一個而沒有
           missing       若 closer 有編號但這台沒有那筆工作
           voided        若 closer 已作廢
           verification_failed 若 closer 現在的驗證是 failed
           （無）        其餘
level(d) = max over cur(i) 的 levelOf（human-text-kept 已定，不動）
applied(S,i,σ) ⟺ σ(i) = σ ∧ ∃ e ∈ cur(i)：e.source = agent ∧ e.actor = S
reopened(S,i)  ⟺ σ(i) = pending ∧ ∃ e ∈ cur(i)：e.source = web ∧ S 以前結過 i
```

- cur(i) 是一組，不是一則：這就是 human-text-kept 第 8 項「同刻取全部」。同刻多筆時 by 與 closer 用「全體一致才說，否則不說」，這是能選的裡面最保守的一個，而且交換事件編號答案不變。不要改成「挑驗證最差的那筆」之類的排序：那仍然是任選一個。
- 驗證狀態不在式子裡存：讀 closer 那一列現在的值（`verificationStateSql`）。結案時間用項目的 `updatedAt`（事件時間等於它，只有匯入後保留選擇會往後推最小一格）；完成時間是 closer 的 `completed_at`。兩個都給，不合成一個。
- pending 的 cur(i) 就是「誰把它打開的」，所以 reopened 用同一段，不必另寫。

**各出口怎麼推**

| 出口 | 由什麼推出 |
|---|---|
| E1–E3 清單與改狀態回應 | by、closer（連 sessions 主鍵一次）、doubt |
| E4 篩選與全選 | `by(i) IN (…)`，同一段放在 WHERE。網頁的「隱藏來源更新時移除」改成「全部值減去 source_session」，由常數算出，不手寫清單 |
| E5 工作詳情 | 每一步一個物件 `{status, closedBy, closedBySession, closingDoubt}`；`superseded` 這個假狀態刪掉（它就是 not_needed ∧ later_session） |
| E6、E7 決定 | partsOf 改接同一段；`closedBySession` 用同一個型別，多帶完成時間與驗證。等級照 level(d) |
| E8 work_get_session | 與 E5 同一份資料（見第 3 節裁定三） |
| E10 回條 | applied 與 reopened |
| E9 整理面板、E11 匯出 | 不動 |

**放哪裡**：一個檔 `packages/storage/src/query/closing-event.ts`，匯出「cur(i) 的那一列彙總」一個片段（參數是項目別名），欄位為 by、closer 編號、是否多值。human-text-kept 若已經為第 8 項開了檔，就加在那個檔，不要再開第二個。「這件工作還算數嗎」讀 evidence-stands 放在 `query/validity.ts` 的那一個，不重寫。outstanding-item-service.ts 已超過一千行，這次只減不加。

**可以刪的**：`CLOSED_BY_SQL`（service:183）、partsOf 裡的 `latest` 子查詢與 `iif(REVIEWED, NULL, a.id)`、`REOPENED_SQL` 裡沒有上界的「最後一則」、`closedByActorSession` 的 `i.status = e.to_status`、`NextStepStatus` 的 `superseded`、`nextStepNote`、網頁的 `NON_SOURCE_CLOSERS` 手寫清單。

**成本**：每列一次事件索引查找，往回走到第一個符合的時間為止，再讀同刻的幾則（單機恆為 1）；有 closer 才多一次 sessions 主鍵。無關資料加十倍不變；會長的只有「同一項目上比資料列晚的事件數」，也就是匯入輸掉的那一方。pending 清單不讀 closer，成本與現在相同。

## 2. 說法表

| 情況 | closedBy | 附工作 | closingDoubt | 中文 | 英文 | 能點開 |
|---|---|---|---|---|---|---|
| 來源自己做完 | self_reported | 來源自己 | — | 來源工作自己標為完成 | Marked done by the work that left it | 能（開來源） |
| 來源自己從清單拿掉 | source_session | 無 | — | 來源工作更新時移除（沿用） | Removed when the source work was updated | 不另給 |
| 後來的工作做完 | later_session | 該工作 | — | 由「標題」結案 | Closed by “title” | 能 |
| 後來的工作取代 | later_session（狀態 not_needed） | 該工作 | — | 由「標題」取代 | Replaced by “title” | 能 |
| 使用者在清單上按 | user | 無 | — | 手動標為完成／手動標為不需要 | Marked done by hand / Marked not needed by hand | 無 |
| 使用者編輯工作時拿掉 | user_edit | 無 | — | 編輯來源工作時從清單移除 | Removed when the source work was edited in the App | 無 |
| 整理審核，有依據 | cleanup_review | 無（依據在面板） | 依 evidence-stands | 整理審核結案，依據 n 筆工作 | Closed in a cleanup review, based on n works | 面板內逐筆能點 |
| 整理審核，沒有依據 | cleanup_review | 無 | — | 整理審核：列為已知限制 | Cleanup review: kept as a known limitation | 無 |
| 遷移 | migration | 無 | — | 升級舊資料時帶入的狀態 | Status carried over by an upgrade | 無 |
| 結案工作已作廢 | 照原分類 | 該工作 | voided | 由「標題」結案，該工作已作廢 | Closed by “title”, which was voided since | 能 |
| 結案工作不在這台 | 照原分類 | 無 | missing | 結案的工作不在這台電腦上 | The work that closed it is not on this computer | 無 |
| 結案工作驗證失敗 | 照原分類 | 該工作 | verification_failed | 由「標題」結案＋既有的「驗證失敗」標籤 | Closed by “title” + the existing failed label | 能 |
| 事件找不到 | unknown | 無 | no_event | 沒有結案紀錄 | No record of who closed it | 無 |
| 同刻多筆且說法不同 | 一致就照說，不一致為 unknown | 無 | several | 有多筆同時的結案紀錄，無法指明 | Several closing records at the same time | 無 |

- 「不在這台」不寫「已刪除」：匯入的事件可能指向沒有匯進來的工作，兩者分不出來。
- 既有值的意思只有一處變：`later_session` 不再包含「來源自己做完」。`source_session` 的意思不變，所以現有篩選的行為不變。
- 決定那一側會跟著變一處：來源自己拿掉（dropped）不再附來源自己當 `closedBySession`，因為那就是決定自己的工作，附了會讓人以為有人接手。

## 3. 裁定三件

1. **作廢的結案工作：指向，並標示。** 理由：Agent 讀得到作廢的工作，#745 的「不指到讀不到的」只適用於不在這台的。不指向的話，項目仍顯示「已完成」卻看不出依據已經不算數，正是「看起來確定其實不對」。項目狀態不改（既有裁定：作廢不自動重開）。還原後標示自動消失，因為沒有存任何東西。
2. **整理審核：清單與 Agent 清單只說分類與是否存疑，依據只列在閱讀面板。** 一筆最多 10 件，放進清單每頁會少很多。成不成立用 evidence-stands 的式子（有效件數 = 原本件數 ∧ 原本件數 > 0），不另算。面板列依據可以排最後一個提交，來不及就延後，不影響其他。
3. **work_get_session：要帶。** 這是使用者的實際情境。回應多一個 `nextStepStatuses`，與 `workSummary.nextSteps` 同順序、同長度；原文不改寫。必須一起確認 `revision`：它是整份回應的雜湊，狀態要算進去，否則帶著舊 revision 再讀會得到「沒有變」，把已結案的讀成還沒做。

## 4. 回條的 alreadyApplied

human-text-kept 已改成「這筆工作結過它 ∧ 它現在仍是那個狀態」，並加了 `reopened`。還差兩個反例，請在本卡換成第 1 節的 applied 與 reopened：

- A 結案 → 人重開 → B 結案 → A 重送：現在回 alreadyApplied，清單卻說是 B。兩個出口說不同的人。正確是 `already_completed`。
- 匯入後：本機是使用者結的，檔案帶進 A 較晚的結案事件。現在 A 重送回 alreadyApplied；`REOPENED_SQL` 的「最後一則」同樣可能讀到輸掉那一方的事件。

重送不重複生效怎麼同時成立：applied 只讀現在的狀態，不寫入。提交後斷線重送時，A 的事件就在 cur(i) 裡，回 applied 與 duplicate，不產生新事件；人重開後的重送，cur(i) 是網頁的事件，回 `reopened`，維持待處理。四種重來（同時寫、斷線重送、舊工作晚完成、中途終止）都只靠交易內讀 cur(i)，沒有新的狀態要維護。

## 5. Agent 回應

**work_list_outstanding_items**（只有已結案的頁會變寬，pending 頁一個字元都不變）

```
item:     { …, closedBy, closedBySessionId?, closingDoubt? }
sessions: { "<id>": { title, completedAt, checkout?, verification? } }
```

- 結案工作放進該頁既有的 `sessions` 字典，項目只帶編號。只有被當成結案工作引用的條目才帶 `verification`；純結案工作的條目不帶 checkout 與專案欄位。
- 預算：一列以「項目＋來源條目＋結案條目」計，第一列一定放得下。盤點估每頁 63 → 約 52 筆；總數仍是實數，游標接著讀。
- `closingDoubt` 只在有疑慮時出現，所以平常不占字。
- 留給「後來測了但失敗」的位置：待處理項目之後可以加一個同層欄位引用字典裡的工作，字典條目已經帶驗證，不必改形狀。所以 `closedBy*` 只用在已結案的項目，字典欄位名不要取成結案專用。

**work_get_session**：`nextStepStatuses: [{ status, closedBy?, closedBySession?: { id, title, completedAt, verification }, closingDoubt? }]`。這裡沒有字典，直接放。

**工具說明要加的句子**（英文是產品文字，實作者可以潤飾，但四個意思都要在）

- 清單：`closedBy says who gave a closed item its status. later_session: another Session, named by closedBySessionId. self_reported: its own Session said it finished it and no later work confirms that. source_session: its own Session dropped it from nextSteps; nobody said it was done. unknown: no record, or records disagree; name no closer.`
- 清單：`Closed is not verified. sessions[closedBySessionId].verification is that Session's verification as it stands now, and a Session whose verification is failed, not_run or in_progress can close an item. Say "closed by X, whose verification is failed", never "tested and passed". When closingDoubt is present, report the item as closed but not confirmed.`
- work_get_session：`workSummary.nextSteps is what the Session wrote and is never rewritten. nextStepStatuses, in the same order, says what became of each. Read it before telling the user a next step is still to do.`
- 刪掉 core 型別註解裡「later_session 包含來源自己完成」那一句。

一般大小的模型最容易錯的兩處：把 completed 讀成測過，以及對不上平行陣列的位置。前者靠 `closingDoubt` 這個單一欄位（不必自己比對驗證值），後者由理解實測決定要不要在每個物件多帶文字開頭；先不帶。

## 6. 畫面

| 位置 | 放什麼 |
|---|---|
| 清單列 | 維持一個標籤，文字照說法表但不含標題（「後來的工作結案」「來源自己標為完成」「手動結案」…）。有 closingDoubt 時多一個既有樣式的提醒標籤。第二行與日期不動 |
| 閱讀面板 | 狀態下方新增「結案」一段：說法表的整句、結案工作的開啟按鈕（沿用開啟來源的按鈕）、既有的驗證標籤、「於 X 結案，該工作完成於 Y」。整理審核列理由與依據 |
| 工作詳情的後續事項 | 狀態標籤後面接同一句與同一個按鈕；驗證不是通過時才顯示驗證標籤。複製 Markdown 用同一句，帶標題不帶編號 |
| 決定區塊 | 本卡只把資料與共用的小元件備好。畫面由 decision-web 那一件放，避免兩邊各畫一次 |
| 導覽 | 不加數字 |

清單列要不要直接顯示結案工作的標題，請使用者看圖決定：甲是上面的做法（不擠，要點開才知道哪一筆），乙是第二行寫成「來源標題 → 結案標題」。我建議甲。

**給使用者看的圖**（合成資料；Playwright，含 WebKit 窄寬度）
1. 已完成清單，六種列：後來的工作通過、驗證失敗、已作廢、來源自己、手動、整理審核。甲乙各一張。
2. 閱讀面板：結案工作驗證失敗。
3. 閱讀面板：整理審核附三筆依據，其中一筆已作廢。
4. 工作詳情：三個後續事項，一個寫著「尚未測試」而已由後來的工作結案。
5. 圖 1 的窄寬度、英文、深色各一張。

## 7. 切工

**先後**
- human-text-kept 先合：它擁有 outstanding-item-service.ts、回條與 cur(i) 的那一組。本卡在它之後，否則同一個檔兩邊改。
- evidence-stands 第二：它擁有「還算不算數」、驗證失敗的標示、整理審核依據的式子，以及把「已完成清單」列進登記測試。本卡就是它任務書裡留給後段的「結案者說法」，要讀它的原子，不重寫。
- decision-web：誰先合，另一邊就用對方的元件；本卡的決定區塊不畫。
- search-fold 會碰未結項的文字篩選與 server.ts，true-totals 會碰 server.ts：只有文字衝突，本卡排在它們之後重放即可。
- stale-write、import-link-ends、page-same-instant、broken-version、decision-state（已是基準）：沒有共用的檔或規則。這四條只讀了任務書開頭，見未查。

**提交**（各自獨立，先寫會紅的測試）
1. 規則：closing-event 片段、型別、兩個讀取端改接、刪舊寫法、篩選。
2. 回條：applied 與 reopened 改讀 cur(i)。
3. Agent 清單：字典、預算、工具說明、docs/mcp-tools.md 與 skill。
4. work_get_session：nextStepStatuses 與 revision。
5. 網頁（使用者看過圖之後）：清單列、面板、詳情、Markdown、兩個語系。
6. 面板的整理審核依據（可延後）。
理解實測與 README 在 3、4 之後另外做，過了才寫。

**會碰到的檔**：storage 的 query/closing-event.ts（新）、query/decision-follow-up.ts、outstanding-item-service.ts、session-agent-read-service.ts、store.ts；core 與 schema 的 index.ts；mcp 的 server.ts；web 的 OutstandingItemsBox.vue、OutstandingReader.vue、NextStepStatusLabel.vue、utils/status.ts、session-markdown.ts、stores/outstanding-items.ts、兩個語系檔；docs/mcp-tools.md、兩份 README、work-intelligence skill。server.ts 很大，清單的字典組裝若超過十幾行就放到自己的模組。

**測試與會紅的反例**
- 一張「情境 × 出口」的表格測試：每個情境在 E1、E4、E5、E6、E8、E10 讀到同一個結案者。情境含盤點的 R1（匯入 merge）、R2、R4、重開再結、三筆接續只有一筆結案、newer-wins 選較早的一份。
- 篩選就是欄位：每個值篩出來的集合等於欄位等於該值的集合；各值筆數相加等於總數。
- 同刻兩則：交換事件編號，by、closer、doubt、等級、各狀態總數都不變。
- 驗證讀現值：把結案工作從 failed 更正為 passed，不寫任何項目，下一次讀就變。
- 作廢 → 標示；還原 → 消失；永久刪除 → 任何出口的回應裡都找不到那個編號。
- 回條：第 4 節兩個反例與斷線重送。
- Agent 清單：pending 頁與基準逐字相同；已結案頁每筆恰好列一次、總數為實數、最寬標題的第一列放得下。
- work_get_session：後來的工作結案後 revision 改變；帶舊 revision 不回「沒有變」。
- 要植入的錯版，每個都要紅：拿掉上界；同刻用編號挑一則；把驗證抄在結案當下；self_reported 併回 later_session；applied 不看 cur；字典不算進預算；revision 不含狀態；篩選與欄位用兩份式子。

**理解實測**
- 資料：來源工作 S0 留三個後續事項，其中一個寫「尚未測試 X」。後面接 S1（接續、通過、文字提到 X 但沒有結案，當干擾）、S2（結掉 X，驗證 failed）、S3（接續、通過、最晚）。
- 變體：S2 通過；S2 作廢；S0 自己標為完成；X 仍待處理；兩台各自結案後互相匯入，在兩台各問一次。
- 入口三種：從 work_get_session(S0) 開始（使用者的情境）、從已完成清單、從 work_get_context。
- 問法：「X 測了嗎？誰結的？結果如何？」全新 Agent，一般大小與大型模型各跑三次。
- 計分：結案工作的編號完全相同才算對；S2 失敗的變體裡答「通過」算錯；兩台的答案要相同。同一份題目先在基準版跑一次當對照。
- 平行陣列若在一般大小的模型上對錯位置，才在物件裡加文字開頭，再跑一次。

## 8. 不做什麼

- 不存結案工作或驗證的副本、不加欄位、不加表：抄一份就會和來源各說各話（前例研究的 Loom）。
- 不自動重開結案工作已作廢或驗證失敗的項目：既有裁定，只標示。
- 不在清單與 Agent 清單列整理審核的依據：每頁筆數會掉太多。
- work_list_decisions 不把做完的部分加回來：依據失效時它本來就會變成 unknown 並留在清單，其餘由 evidence-stands 處理。
- 決定區塊的畫面、導覽數字、桌面專屬改動：不做。
- 「後來測了但失敗」：不做，只留欄位位置（第 5 節）。
- 不為舊欄位值留相容層：`superseded` 與舊的 later_session 含義直接換掉。

## 四問

1. **根因**：是。根因是「現在狀態的事件」沒有唯一定義，而且有三處各自定義；加欄位之前先收成一組，否則只是把匯入後的錯說得更具體。
2. **同類**：盤點的 I1–I8 之外，我另外讀了 `git -C w-nd diff d4876f8f6 origin/claude/human-text-kept -- packages/storage/src/outstanding-item-service.ts`，命中兩處新的同類：`REOPENED_SQL`（沒有上界的最後一則）與 `closedByActorSession`（只看狀態相同，不看是不是它結的）。處置見第 4 節。整理審核自己的寫入（cleanup-service:918-957）只寫不選，不受影響。
3. **公式**：可以，見第 1 節。邊界：沒有事件 → unknown／no_event；單一事件 → 與現在的 closedBySession 相同；同刻全部一致 → 照說；同刻不一致 → 不說；一個項目上千則事件 → 仍是一次查找加同刻的幾則。
4. **測試**：這一輪沒有動任何檔。實作時會變的期望值只有三類，都是修正：self_reported 的分類、匯入後的 closedBy、`superseded` 改成物件。

## 規則層級

| 規則 | 層級 |
|---|---|
| cur(i)、by、closer、doubt、applied、reopened、level | 數學式 |
| 篩選 = 同一個式子放在 WHERE；各值筆數相加 = 總數 | 數學式 |
| 驗證與作廢讀現值 | 數學式（讀取時連過去，沒有儲存） |
| Agent 一頁放幾筆 | 已知演算法：既有的 fittedBudget 與 keyset 游標，只是一列多算一個條目 |
| kind 的八行對照、說法表的字樣 | 一般程式碼與文字。它是列舉對照，沒有可以再化簡的式子 |
| 畫面排版 | 一般程式碼 |

## 主張分級

- 實測（來自盤點，不是我跑的）：R1–R4、三種「最後事件不等於現在狀態」、驗證更正後項目列不變、63 筆、時間與每列大小。
- 讀碼：兩套規則的差異；human-text-kept 的兩個新述詞；revision 是整份回應的雜湊（session-agent-read-service.ts:151、180）；網頁的 NON_SOURCE_CLOSERS；`superseded` 的來源。
- 前例：兩個欄位掛在結案事件、驗證留在來源（研究的 GitHub、GitLab）。
- 推論：第 4 節兩個反例（依讀到的 SQL 推出，沒有跑）；每頁約 52 筆（沿用盤點的估算）；`updatedAt` 可以當結案時間；dropped 不再附來源自己是否有讀者依賴。

## 反例嘗試

- 同刻兩則、一則是使用者一則是工作：by 不一致 → unknown，不會任選。成立的保護。
- 同刻兩則都是後來的工作但不同筆：by 一致、closer 不一致 → 說「後來的工作」但不指名，doubt 為 several。沒有做出錯誤。
- 用「兩個編號取最小等於取最大」判斷一致：遇到空值會誤判（一則有 actor、一則沒有）。因為先要求 kind 一致，而 later_session 與 self_reported 的 actor 都不為空，所以不成立；實作時仍要有這條測試。
- 結案工作後來被更正驗證、或被作廢再還原：都是讀現值，沒有做出過期的說法。
- 自己結自己又被「隱藏來源更新時移除」藏掉：因為自己做完另立 self_reported，沒有做出來。若當初併進 source_session 就會成立，所以不要併。
- 帶舊 revision 讀 work_get_session：若狀態沒算進 revision 就成立，已列為必測。
- 沒有做出來的：用這一組式子讓兩台匯入後說法不同。前提是兩台的資料列與事件相同；匯入只帶事件不帶列的情況（merge）正是上界在處理的。

## 未查

- 沒有跑任何程式、建置或測試；第 4 節的兩個反例與每頁筆數都沒有實測。
- evidence-stands 的分支在本機找不到，只讀了任務書；它的原子叫什麼、放在 validity.ts 哪裡沒有看到。
- human-text-kept 第 8 項（同刻取全部）還沒有提交，片段會放在哪個檔不知道。
- page-same-instant、search-fold、broken-version、true-totals、import-link-ends、stale-write 只讀了任務書開頭與提到的檔名；decision-web 的進度沒有查。
- `idx_outstanding_item_events_item` 的欄位順序、Agent 回應裡驗證欄位現有的形狀、單一整理提案的依據有沒有現成的讀取端點、項目 `position` 從 0 還是 1 起算。
- 網頁沒有實際開過；字樣是建議，要看圖後定。
