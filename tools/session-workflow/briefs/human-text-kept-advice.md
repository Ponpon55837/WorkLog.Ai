# 顧問意見：人改過的內容不可無聲消失（human-text-kept 第 1 輪，樹 0b956711c，只讀）

## 結論

1. **H1 採 (a) 案，但範圍改成「換手才留」**：別人寫的字被換掉時，舊值留成一則歷史事件，回條說出哪幾欄。不擋 Agent。(b) 拒絕、(c) 逐欄合併、(d) 只改契約都不採，理由在第 1 節。
2. **根因不在 finalize 那一行，而在一張表少了兩列**。專案已經有「歷史靠事件保存的值」登記表（project-data-overwritten.ts:37 的 `NOTED_VALUES`：title、completedAt、startedAt、git），也已經有「帶 `previous` 的伺服器事件就是歷史，完成開工紀錄時不刪」的規則（server-facts.ts:13）。summary 與 workSummary 不在表上，所以四個寫入口都不留：finalize 原位完成、更新摘要、更新 workSummary、**匯入覆寫**（紅隊沒走到，同一個根）。
3. **「最後是誰寫的」現在對摘要與 workSummary 存不出來**。最少要多存的是歷史事件 details 裡的一個鍵 `source`（匯入已經在寫 `source: "import"`）。不加欄位、不加表。
4. **紅隊沒列、但同一次重現裡更重的一件**：人在開工期間加的下一步，Agent 完成時因為清單沒有它而被記成「不再需要」。文字還在，但待辦從清單消失。應該沿用整理請求已有的 `heldIds` 留住，和 M5 的 `held` 計數合成一個。
5. **七個 M 可以用一條規則分類**：連帶改變如果只由請求本身決定，寫在契約就夠；如果取決於呼叫端看不到的現況（人改過、整理請求開著、有慣例、已作廢、被重新開啟），就必須出現在回條，而且是一句看得懂的話。M1 到 M5 都是後者。M4 我不同意只補契約。
6. **1.8.0 要做**：H1（含人加的下一步）、M1、M2、M3 的數字、M4、M5、L2，以及 M6、M7 的提示文字。**可以之後**：M6 的根治、M2 的自動恢復、舊資料的作者判定、L3、網頁側的登記表。
7. **拆成五件**，H1 必須排在 receipt-nudges 之後（同檔、同回條額度）。只有網頁提示那件可以同時做。

待使用者決定的在最後一節（U1 到 U3）。

---

## 1. H1 的規則

### 1.1 不變式與公式

```
F      = 人在網頁改得到的文字欄位 = { title, summary, workSummary.<每一段>, verification 的文字 }
         （由 saveSessionEdits 送得出的欄位決定，不另列清單）
a(w)   = 這次寫入是誰：agent｜web｜import
A(s,f) = 目前這段字是誰寫的
       = f 最新一則歷史事件的 source        事件 origin = 'server' 且有 source
       = unknown                            事件沒有 source，或 origin = 'unverified'（舊版、匯入來的）
       = agent                              沒有任何 f 的歷史事件（建立者），U1 另有例外
換手(w,f) ⟺ old(f) ≠ new(f) ∧ A(s,f) ≠ a(w)

I1 留得住： 換手(w,f) ⟹ 寫入後有歷史事件 e：e.field = f ∧ e.previous = old(f) ∧ e.source = a(w)
I2 說得出： a(w) = agent ∧ 換手(w,f) ⟹ f ∈ 回條.replaced，並附一句話
I3 待辦不因省略而結掉： a(w) = agent ∧ 項目 i 離開清單 ∧ 人加的(i) ⟹ i 的狀態不變，i 計入回條.held
     人加的(i) ⟺ i 的建立事件（from_status IS NULL）source = 'web'
```

為什麼「換手才留」而不是「有變就留」：
- 事件只在作者改變時寫，所以最新一則事件的 source 永遠等於目前作者。A 不需要另外存。
- 自己換掉自己的字不留。Agent 從開工到完成每次都會換摘要，更新 nextSteps 更頻繁；全留的話每次 patch 多一份舊清單，而未結項本來就有自己的歷史。
- 這和 Kubernetes「值不同而且是別人管的才算衝突」、MediaWiki「自己和自己的衝突略過」是同一條界線。

邊界（每個都對過公式）：

| 情況 | 結果 |
|---|---|
| old = new | 不寫事件，不進回條 |
| 人改完又自己改 | A = web = a，不留。編輯器帶 baseVersion，人看得到自己上一版 |
| Agent 開工、人改摘要、Agent 完成 | 兩次換手，兩則事件；回條列 summary 等 |
| Agent append 到人寫的摘要 | 沒有東西被換掉，不寫事件；A 仍是 web，之後 Agent 整段取代時留下混合全文（偏安全） |
| patch 沒送的段落 | 不動 |
| 同鍵重送（duplicate） | 不寫入；replaced 要放進 `FinalizeLogEntry.first`，重播時回條才會一樣 |
| 人把完成紀錄改回進行中，Agent 同鍵改寫（advice-a5 §1.4 的相鄰情況） | 同一條規則蓋到，不需要第二個狀態位元 |
| 舊值超過單值上限（200 萬字） | `keptCopy` 會截短。這是唯一仍會丟的情況，要寫進限制 |
| 匯入後 | 事件 origin 變 unverified，A = unknown，下一次覆寫多留一份（偏安全，一次） |

成本：有欄位真的變了才讀該工作的事件（`idx_events_session_occurred`，O(該工作的事件數)）；換手時多寫一列，大小 ≤ |old(f)|。沒有換手就零寫入。

### 1.2 四案比較

| | (a) 留舊值＋回條說 | (b) 人改過就拒絕 | (c) 逐欄合併 | (d) 只改契約 |
|---|---|---|---|---|
| 會不會丟 | 不會（上限截短除外） | 不會，但被拒的那次完成可能整筆沒存 | 人的字留著；Agent 的字可能被靜靜丟掉 | 會 |
| Agent 多幾步 | 0 | 至少 2（讀、重送），而且重送時還是要選蓋或併 | 0 | 0 到 1（要它先讀） |
| 小型模型 | 不會卡 | 會。finalize 是最重要的一次寫入，被拒後常見結果是放著不管，紀錄永遠停在進行中 | 不會卡，但紀錄變成兩個作者各寫一半 | 不讀契約就照舊 |
| 匯出匯入 | work_events 已在匯出；匯入後 origin 變 unverified，仍算歷史 | 無新資料 | 要多存 Agent 開工時的原值當基準，才分得出誰改了什麼 | 無 |
| 私密內容 | 舊值多一份副本。`redactStoredValue` 與 `hideSessionCopies` 已經會處理事件裡的副本（標題就是這樣）；匯入側的 `hideInTitleHistory` 只認 title，要擴到新欄位 | 無 | 基準也是一份副本，同樣要處理 | 無 |
| 資料量 | 每次換手一列 | 0 | 每筆開工紀錄多一份基準 | 0 |
| 舊資料 | 升級前人改過的分不出來，見 U1 | 同樣分不出來 | 沒有基準，做不了 | — |

不採 (b) 的理由：
1. 拒絕之後 Agent 只有兩條路：照原樣強制重送（結果和今天一樣，還是要靠 (a) 才不丟），或讀了之後自己併。第二條路用 (a) 的回條也能引導，而且不用冒「完成沒存到」的險。所以 (b) 在 (a) 之上只多了一道擋，沒有多保住任何東西。
2. Kubernetes 自己對自動程式的建議就是一律強制，原因是它們可能沒有能力處理衝突（研究檔 #1）。
3. 網頁存檔用拒絕是對的，因為人就在編輯器前，重讀很便宜，拒絕也不會讓別的東西沒存到。兩邊不對稱是有理由的：**拒絕只用在寫入者重讀便宜、而且被拒不會連帶丟東西的地方**。

不採 (c) 的理由：finalize 每次都整份送摘要與 workSummary，沒有「Agent 沒送的欄位」。要合併就得知道 Agent 開工時寫了什麼（三方合併的基準），而完成的摘要幾乎一定和開工的不同，所以摘要每次都是衝突，合併解不了。清單段落可以取聯集，但結果是一份沒有任何人完整看過的紀錄。update 的 patch 模式已經是段落層級的 (c)，夠了。

(d) 單獨不夠，但 (a) 要附一句契約。

### 1.3 落點（讀碼）

- 新增一個小模組放規則：`作者(db, sessionId, field)` 與 `留下被換掉的值(db, sessionId, field, 舊值, 來源, 時間)`。四個呼叫點：
  - store.ts:3232 finalize 原位改寫（title、summary、workSummary 各段；verification 已有自己的歷史表）
  - session-record-service.ts 的 applySummary（replace）、applyWorkSummary（送來的段落）
  - applyTitle 已經留舊值，只補 `source`
  - project-data-overwritten.ts 的 `NOTED_VALUES` 加 summary 與 workSummary，匯入覆寫就一起蓋到
- REST 的 `/summary` 路由（routes/sessions.ts:265）呼叫 `updateSessionSummary` 沒有來源參數，會被當成 agent。要補參數並傳 "web"；`updateSessionTitle`（:255）同樣。
- I3：outstanding-item-service.ts:917 的 `heldIds` 現在只收「整理請求開著的項目」，加上「人加的、仍待處理的」。回傳 held 筆數（M5 也要這個）。
- 回條：finalize-receipt.ts、session-update-receipt.ts 加 `replaced`（欄位名）與一句話。照 receipt-nudges 的實測，話要直接寫在回條裡，例如：
  `The user edited these fields and this write replaced them. Their text is kept in the Session's history. Read it, put back what still holds with work_update_session_work_summary mode patch, and tell the user.`
  放不下時照既有順序省略，欄位名優先於句子。
- 網頁：utils/event-correction.ts 只認 title 等幾個 field，加 summary 與 workSummary 各段，歷史面板才看得到前後值。
- 契約一句：完成會取代整份文字；使用者改過的欄位會列在 replaced。

### 1.4 多存的東西，每個讀者怎麼處置

任務書要的指令 `git grep -nE "SELECT \*|[a-z]\.\*" -- packages/storage/src` 共 24 個命中，**沒有一個讀 sessions 或 work_events**（最接近的是 project-data-completeness.ts:49 的通用子查詢，只取 id 與上層欄位；session-repository.ts:91 是註解，實際用 `sessionColumns` 明列）。本案不加欄位，sessions 的讀者不受影響。多的是 work_events 的列，讀者逐一：

| 讀者 | 處置 |
|---|---|
| query/session-parts.ts:20（工作詳情的事件） | 會多出事件。網頁要認得新 field（見上）；Agent 讀到的事件多一則，寬度要量 |
| search-documents.ts:175（搜尋只索引事件的 summary） | 事件 summary 用固定句子。details 不進索引，所以舊字搜不到。這是要的：被換掉的字不該再被召回 |
| server-facts.ts deleteReplacedEvents | 帶 previous 就留。要一條測試：開工、人改、完成之後事件還在 |
| server-facts.ts readServerFact、deleteLocalFacts | 只認固定的 field 名，新名字不相撞，不動 |
| project-data-export 與匯入 | 已匯出 summary 與 details_json，不用登記新欄位。匯入後 origin = unverified |
| project-data-overwritten.ts heldInNotes、hideInTitleHistory | 前者跟著 `NOTED_VALUES` 走；後者寫死 title，要改成對表上每個文字欄位都做。**這是本案最容易出錯的地方** |
| database-redaction.ts hideSessionCopies、db:redact | 已涵蓋 work_events 的文字欄位。要一條測試：人的舊摘要含私密段，之後被選取隱藏，事件裡的副本一起遮 |
| 刪除工作、刪除專案的計數 | 外鍵連動刪除，計數會多，不用改 |
| report-service.ts（用 SERVER_NOTE_SQL 排除伺服器事件） | 讀碼看到有排除，沒有逐行確認報告脈絡不會帶到舊字，列入未查 |

---

## 2. 「最後是誰寫的」現在存得出來嗎

| 東西 | 現在 | 依據 |
|---|---|---|
| 驗證 | 知道 | session_verification_updates 記 "agent"、"web" |
| 未結項的狀態、建立 | 知道 | outstanding_item_events.source，建立也有一則 |
| 未結項的改寫字句 | 不知道 | 只改文字，沒有事件 |
| 決定的裁決 | 知道 | 人的裁決留在列上 |
| 知識頁 | 知道 | lastAuthor 與版本歷史 |
| 標題 | 不知道 | 事件有前後值，沒有誰 |
| 摘要、workSummary | 不知道 | 更新紀錄只存指紋（#675 之後），網頁存檔與 Agent 更新寫進同一張表，分不出來 |

最少要多存：歷史事件 details 的 `source`。能不加欄位，理由是事件只在換手時寫，最新一則就是答案。

考慮過但不採的替代：
- 在 sessions 加「每欄最後作者」：要過欄位分類表（schema-migrations.ts:312 那張是凍結的）、匯出匯入、content_seq 條件，成本高很多。
- 用 change_seq 比「Agent 上次寫入後有沒有人動過」：它連附證據、作廢都會前進，不分欄位，會誤報。
- 存 Agent 上次寫入各欄的雜湊，比現值：抓得到所有非 Agent 的改動，但每個 Agent 寫入口都要維護，而且遮蔽一改就誤報。

---

## 3. 七個 M

一條分類規則：

```
Δ(w)   = 這次寫入實際改到的（表、列、欄）
N(w)   = 請求指名要改的
連帶(w) = Δ(w) ∖ N(w)
只由請求決定的連帶   ⟹ 契約或畫面提示寫一句就夠        （每次都一樣，讀一次就知道）
取決於現況的連帶     ⟹ 必須在回條，而且是一句話        （呼叫端事前不可能知道）
反方向：回條說做了的 ⟹ 現在真的是那個狀態              （M1）
```

| | 類別 | 紅隊的最小修法 | 意見 |
|---|---|---|---|
| M1 | 回條說做了，其實沒有 | 已套用 ⟺ 結過 ∧ 現在仍是那個狀態；不自動再結 | 同意。receipt-nudges 第 7 項已收，不另開 |
| M2 | 取決於現況（有人設了慣例） | 沿用 convention_withdrawn，三個回條都加；不自動恢復 | 同意前半。**補一點**：Agent 更正回報之後，慣例沒有回來，這時回條也要說（例如 convention_stays_withdrawn），否則 Agent 會以為更正把一切復原了。這和 M1 是同一類。自動恢復見下 |
| M3 | 取決於現況 | 影響查詢加兩個數字，不自動重開 | 同意。`voidImpactNone` 在只有未結項受影響時說「沒有…引用」，是一句不實的話，所以排進 1.8.0 |
| M4 | 取決於現況（已被作廢） | 契約補一句 | **不同意只補契約**。這是現況決定的，照規則要在回條。回條已有 `session.voidedAt` 欄位，但 receipt-nudges 的實測是「只放代碼不夠，要有話」（填對 3→10）。反例：小型模型收到 finalized 加一個時間欄位，照樣回報使用者「已存好」。回條加一句：這筆已被作廢，不會出現在清單；告訴使用者，不要自行還原 |
| M5 | 取決於現況（整理請求開著） | held 計數 | 同意，receipt-nudges 第 7 項已收。I3 用同一個計數，原因分兩種：整理中、使用者加的 |
| M6 | 只由請求決定，但人不知道 | 提示＋通知筆數；照位置沿用另議 | 1.8.0 同意。根因補充如下 |
| M7 | 只由請求決定 | 欄位提示一句 | 同意。另外 `saveSessionEdits` 的結果沒有帶未結項的增減（`applyWorkSummary` 有算，沒回傳），通知才說不出「2 項記為不再需要」。回傳它，通知用真實數字 |

M2 自動恢復的公式（之後再做）：`恢復(k) ⟺ 撤回的原因是這一則回報 ∧ 之後沒有別的寫入動過 k 的慣例狀態`。稽核紀錄有 auditId 與 changedFields，查得出來。現在不做，因為要先確認「之後沒有別的寫入」查得準。

M6 的根因：網頁編輯器每段送純文字（紅隊引的 useSessionEditor.ts，我沒有讀這個檔），所以決定列的身分只能靠字句比對，改一個字就是刪一筆加一筆。照位置或相似度沿用有反例：人把同一格改成另一個不同的決定，會錯繼承 user_requested，變成「看起來確定但是錯的」。根治是編輯器送列的 id，改字就是改同一列；來源維持（改的人就是使用者），places 與剩餘項目標成待確認。這是另一件設計，不放 1.8.0。

L1：同意統一。已作廢的工作，文字類寫入要嘛都拒絕、要嘛都收並在回條說。現在一半一半，沒有規則可講。建議都收，回條用 M4 那句。
L2：同意，已在 receipt-nudges 第 7 項。
L3：契約一句，之後。

---

## 4. 哪些一定要在 1.8.0

| 項目 | 會丟 | 會讓人相信錯的事 | 何時 |
|---|---|---|---|
| H1 文字（I1、I2），含匯入覆寫 | 會，補不回 | 會 | 1.8.0 |
| H1 人加的下一步（I3） | 待辦從清單消失 | 會（顯示不再需要） | 1.8.0 |
| M1 | 否 | Agent 說已結，其實沒有 | 1.8.0（nudges 7） |
| M2 回條 | 慣例被取消，人不知道就等於丟 | 會 | 1.8.0 |
| M3 數字 | 否 | 對話框說沒有影響；被作廢的工作結掉的項目仍顯示完成 | 1.8.0 |
| M4 回條一句 | 否 | Agent 以為存好且看得到 | 1.8.0 |
| M5、L2 | 否 | 會 | 1.8.0（nudges 7） |
| M6 提示、M7 提示與筆數 | M6 丟來源與進度，重送可補 | 會 | 1.8.0，只改文字與通知 |
| L1 統一 | 否 | 輕微 | 1.8.0 若順手，否則之後 |
| M6 根治（編輯器送 id） | — | — | 之後 |
| M2 自動恢復 | — | — | 之後 |
| U1 舊資料作者判定 | 升級前人改過、升級後第一次被 Agent 蓋 | — | 由使用者決定 |
| L3、網頁側登記表、對 update 類操作加條件式寫入 | 否 | 輕微 | 之後 |

---

## 5. 測試怎麼擋同類

兩層，各擋一種。

**第一層：哨兵字串（擋 H1 這一類，紅隊的表格層級登記表抓不到）**
```
對 F 的每個欄位 f，經網頁存檔寫入唯一字串 σ_f，另加一筆人的下一步 σ_step
對登記的每個 Agent 寫入 w（清單來自 tests/helpers/mcp-write-entries.ts 的 REGISTERED_WRITES）各跑一次：
  ∀ f： 整庫搜尋找得到 σ_f  ∧ （σ_f 還在現值 ∨ f ∈ 回條.replaced）
        σ_step 的狀態仍是 pending ∨ 請求指名結掉它
三種順序：人先 Agent 後、Agent 先人後、人改後 Agent 同鍵重送
再加一列：匯入一份較新的檔
```
- F 由網頁存檔的輸入結構產生，新增可編輯欄位時自動多一列；沒有對應處理就紅。
- 整庫搜尋就是紅隊重現時用的方法，直接當判定。
- 錯版要紅：拿掉 finalize 的那次留值；把換手寫成只看 a(w)；把 `NOTED_VALUES` 的 summary 拿掉；把 heldIds 的新條件拿掉。

**第二層：登記表（擋 M2 到 M5 這一類）**
紅隊的 changes 欄位照做，多一個規則：每項連帶標成「每次都有」或「看現況」。
- 每次都有：指到契約的一句，測試查那句真的在。
- 看現況：必須指到回條欄位，而且登記的情境裡要有一次那個現況成立；沒有實測到就紅。
- M1 這類（什麼都沒動卻說做了）用七個主題各一支三種順序的情境，斷言「回條說的狀態 = 讀回來的狀態」。

會漏什麼：
- 畫面文字對不對（M6、M7、M3 的對話框），只能查句子存在。
- 舊值留著但人沒去看（CouchDB 文件說的「實際上等於丟了」）。測試只保證找得回來與 Agent 被告知。
- sessions 以外由人寫的字：知識內文、知識頁、報告摘要。這次沒盤點，哨兵只蓋工作紀錄。
- 多行程同時寫、分段匯入、兩邊都改過的匯入衝突。

---

## 6. 拆件、檔案、先後

| 件 | 內容 | 主要檔案 | 先後 |
|---|---|---|---|
| P0 | receipt-nudges（進行中），已含 M1、M5、L2 | session-record-service.ts、outstanding-item-service.ts、MCP 回條與契約 | 先 |
| P1 | H1：I1、I2、I3，哨兵測試先紅後綠 | 新模組；store.ts（finalize 原位改寫）；session-record-service.ts（applySummary、applyWorkSummary、applyTitle、兩個 REST 入口的來源）；project-data-overwritten.ts；outstanding-item-service.ts（heldIds）；finalize-receipt.ts、session-update-receipt.ts、contracts.ts；web 的 event-correction.ts 與文字檔 | P0 之後 |
| P2 | M2：兩個回條代碼與契約 | knowledge-service.ts（applyKnowledgeFeedback、withdrawConventionsInDoubt）、MCP 的 finalize、metadata、void 回條 | P1 之後 |
| P3 | M3、M4、L1：作廢影響兩個數字、已作廢的回條一句 | 作廢影響查詢、finalize-receipt.ts、void 回條、web 對話框與文字檔 | P2 之後 |
| P4 | M6、M7：提示文字；`saveSessionEdits` 回傳未結項增減；通知用真實數字 | apps/web 文字檔與編輯器通知；session-record-service.ts 的 saveSessionEdits 回傳型別 | 網頁文字可以和 P1 同時；回傳那一小段等 P1 |
| P5 | 登記表加「每次都有／看現況」 | tests/helpers/mcp-write-entries.ts | 跟著 P2、P3 各自補列 |

不能同時做的原因：
- P0、P1 改同一批函式（applyWorkSummary 的回傳、syncForSessionInTransaction 的 held）。P1 的 held 直接用 P0 做出來的計數，不要各做一份。
- P0 到 P3 都往同一個回條加字，上限 2,000 字是共用的。先排額度：P1 的欄位名＋一句、P2 的一個代碼、P3 的一句，各自最寬情況加總後再動工。

和 receipt-nudges 的重疊：M1、M5、L2 已在它的第 7 項，本案不重做。P1 的 held 是把第 7 項的計數多加一個原因；兩者的契約句要合成一句。

---

## 主張分級

- 實測：無。這一輪沒有跑程式。H1 與 M1 的重現引用紅隊與派工會話。
- 讀碼：`NOTED_VALUES` 只有四列；帶 previous 的事件算歷史且完成時保留；applyTitle 留舊值、applySummary 與 applyWorkSummary 不留；finalize 原位改寫直接 UPDATE；更新紀錄 #675 起只存指紋；heldIds 的條件；REST 兩個入口沒有來源；writeRevision 在回條裡；24 個 `SELECT *` 命中都不讀 sessions 或 work_events；web 的 event-correction 只認幾個 field；搜尋只索引事件 summary。
- 前例：研究檔 1 到 5 讀了原文，6 到 8 只看摘要。
- 推論：小型模型被拒後會卡住（沒有量過，依 Kubernetes 的建議與 receipt-nudges 的實測方向推的）；換手才留的資料量很小（沒有量過人改紀錄的頻率）；匯入覆寫會丟人的摘要（讀碼推出，沒有重現）。

## 反例嘗試

- 想推翻「不用加欄位」：找作者會錯的順序。Agent→人→Agent→Agent→人，逐步對過，最新事件的 source 都等於目前作者。匯入後 source 不可信，所以規定 unverified 一律當 unknown，偏向多留。沒推翻。
- 想推翻 I3：Agent 其實做完了人加的那一步，完成時沒列它。留住會讓它一直待處理。但正確做法本來就是用 resolvedOutstandingItemIds 結掉（receipt-nudges 第 6 項：拿掉不等於做完），回條的 held 會提醒。沒推翻。
- 想推翻「(b) 沒有多保住東西」：如果 Agent 被拒後真的去讀、去併，結果比 (a) 好。成立，但 (a) 的回條給同樣的資訊，差別只在有沒有先擋。對會讀的模型兩者等價，對不會讀的模型 (b) 較差。
- 推翻了自己原先的想法：一開始想用 change_seq 當「有人動過」的判定，讀到它連作廢稽核都會前進後放棄。
- (a) 的弱點沒有消掉：舊值留著，但畫面上顯示的是 Agent 的字。人不去看歷史就不知道。目前只靠 Agent 轉告與歷史面板。

## 參考資料對照

- rt-use-journeys.md：H1 的三步最小修法，(1)(2)(3) 都採，但 (1) 改成換手才留，並補上匯入與人加的下一步。M4 不同意只補契約。其餘同意。
- advice-a5.md §1.4：當時建議用第二個狀態位元處理「人改回進行中」。本案的 I1 蓋到那個情況，那張後續卡可以併入。
- prompt-receipt-nudges.md：第 6、7 項已含 M1、M5、L2；「話要在回條裡」的實測是本案 M4 與 I2 的依據。
- 先前 WI 三份：有「同鍵原地完成」的知識與 startedAt 的紀錄，沒有談到人改過的內容。
- research-human-text-kept.md：已更新，五個讀了原文。Kubernetes 支持欄位層級作者與不擋自動程式；CouchDB 支持留舊值但要告知；HTTP、Git、MediaWiki 是拒絕那一派，適用於寫入者會帶版本的情況。

## 不做什麼

- 不擋 Agent 的 finalize，不要求它帶版本。
- 不做逐欄或逐項合併。
- 不加 sessions 欄位、不加表、不恢復更新紀錄裡的前後全文（#675 拿掉的）。
- 不自動恢復慣例、不自動重開被作廢工作結掉的項目。
- 不照位置或相似度沿用決定的來源。
- 不把被換掉的舊字放進搜尋索引。
- 不盤點知識、知識頁、報告裡人寫的字（這次範圍是工作紀錄；列入未查）。

## 未查

- 沒有跑任何程式；I1 到 I3 沒有原型。
- 沒有讀 apps/web 的編輯器、對話框與 useSessionEditor.ts；Agent 讀工作時事件 details 會不會完整回傳、寬度多少，沒有確認。
- 報告脈絡是否會帶到歷史事件的舊字，沒有逐行確認。
- 回條加字後離 2,000 字還有多少，沒有量。
- 人改紀錄有多常發生，沒有資料。
- 外部網站連不到，RFC 6585、Strimzi、維基規範仍只有摘要。

## 待使用者決定

- **U1 舊資料**：升級前人改過的摘要沒有事件，會被當成 Agent 寫的。可以加一條：`作者未知 ⟺ 沒有 f 的歷史事件 ∧ 這筆工作有升級前的更新紀錄列`（列的建立時間早於這次遷移的套用時間；更新紀錄列不會被刪，查得到）。效果是這些工作第一次被 Agent 覆寫時多留一份，回條寫「作者不明」。代價是多一次存在查詢，以及舊工作第一次修補時回條多一句。建議做。
- **U2 自己換自己要不要也留**：標題現在是有變就留。摘要若比照，規則更簡單，但每筆開工紀錄完成時都多一則事件，更新 nextSteps 每次多一份舊清單。建議不比照，標題維持現狀。
- **U3 人加的下一步（I3）**：留住之後，它不在那筆工作的清單裡，但仍待處理（和整理請求留住的項目同一種狀態）。另一個選擇是把它補回清單。建議先留住不補回，因為補回等於替 Agent 改它送來的清單。
