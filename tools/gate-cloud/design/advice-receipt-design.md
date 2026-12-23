# 顧問：批次 D 寫入回條與巢狀交易（第 1 輪，唯讀，基準 831d6fb2）

結論：同意把「丟錯 ⟹ 沒寫入」放回 `runImmediateTransaction` 的巢狀分支（一個檔、約 25 行），但要補三件事才成立：交易消失時記住第一個原因、巢狀退回時截掉該段登記的提交後動作、交易結束後才丟的錯不在保證內；回條可再刪三樣；候選 context 同意預覽＋配額，但要加「每段總項數」才不會漏讀而不自知。

## 1. 巢狀分支是不是最少的改法

是，就根因而言。寫入交易入口共 74 處（`git grep -nE "(runImmediateSqlTransaction|runImmediateTransaction|runImmediateTransactionWithBackup)[<(]" -- packages apps`，扣掉定義），外層持有者只有 MCP 的 `withCompatibleSchema`（server.ts:744）與少數服務自己的巢狀。apps/mcp/src 的 `definition.run` 內沒有任何 catch（server.ts 只有 :592、:810 兩處，都在派發器外圍）。

在外層交易內會接住錯誤的地方（`grep -nE "\} catch" packages/storage/src/*.ts` 逐一讀過）：

| 位置 | 接住什麼 | 今天 | 改後 |
|---|---|---|---|
| store.ts:1367 匯入逐筆 | 全接 | 留下 0 事件的 Session（缺陷） | 該筆清空 |
| metadata-backfill-service.ts:907 回補逐筆 | 全接 | 留下改到一半的 Session（缺陷） | 該筆清空 |
| agent-read-audit-service.ts:318 稽核 | 全接，盡力而為 | 可能留下沒有明細的稽核列 | 整筆不留，較正確 |
| recoverStale ×4（knowledge-candidates:912、agent-review:1824、兩個 repository） | 只接 schema 已變 | 單一 UPDATE，本來就原子 | 不變 |
| related-work-service.ts:148、search-repository.ts:517 | 只接 schema 已變 | 巢狀時閘門不跑，不會發生 | 不變 |
| project-location-service.ts:58、兩個 deletion service | 換成別的錯再丟 | 外層整個退回 | 不變 |

- **沒有任何一處靠「錯誤後留下前半」才正確。** 其餘 catch 都是 JSON 解析或唯讀提示。
- **直接寫入、沒經過這個函式的逐筆迴圈：沒有。** 兩個迴圈的寫入都在各自的巢狀交易內（finalizeSession 在 store.ts:2483 之前只有讀取；回補在 session-record-service.ts:606）。`applyMetadataBackfill` 開頭把請求改成 processing 的 UPDATE 是直接寫，但不在 catch 內。
- **仍不在保證內的一類（M-2）**：巢狀交易已經返回之後才丟的錯。session-record-service.ts:821「更新後讀不回」在交易外丟，迴圈會記成 `failed`，但那筆已完整寫入。這不是半套，但 `Failed(i) ⇒ writes(i)=∅` 這句就不是真的。修法：把讀回移進交易的回呼裡（一行搬動，檔案屬 A5，排在 A5 之後）。
- 不建議改成「在兩個迴圈各包一次」：把 finalizeSession 整個包進交易，會讓 store／REST 路徑的 Git 讀取落在寫入交易內（`assertNoWriteTransaction`）。
- 既有前例：stored-time-hashes.ts:198 已在同一連線用 SAVEPOINT，後進先出，固定名稱不衝突。

## 2. 提交後動作

提交後動作的清單就是一個堆疊。巢狀進入時記 `mark = 清單長度`。
- 巢狀成功：什麼都不做，登記留在清單，等最外層 COMMIT 後依登記順序執行。
- 巢狀丟錯：ROLLBACK TO、RELEASE 之後，把 `mark` 以後的項目截掉，依登記順序逐一執行它們的 `abandoned`（各自包 try，保留原錯）。截掉就不會被最外層再執行一次。
- 交易已被引擎關掉時同樣截掉並執行 `abandoned`（寫入一樣不在了）。

最小反例：
- 不截掉 `committed`：巢狀內呼叫 `backUp()`（pre-write-backup.ts:103 登記 `keep`），之後該筆丟錯被迴圈接住，外層照常提交 → `keep` 執行，為一個沒發生的寫入排擠掉舊備份。
- 只截掉自己這層登記的：A 巢狀在 B 巢狀內成功並登記，B 之後丟錯 → A 的寫入已隨 B 退回，A 的動作也要丟。所以用 `mark` 截到底，不用每層各一張清單。
- 在巢狀返回後才登記的（store.ts:2957、:1040）不在該段內，不會被截；它們只讀取，無害。

## 3. 引擎自己退回整個交易之後

sqlite.org lang_transaction：磁碟滿、I/O、中斷、記憶體不足可能自動退回整個交易，用 autocommit 狀態判斷；觸發器的 RAISE(ROLLBACK) 也一樣（S/rt-sp/p.mjs 的第三種情況）。lang_savepoint：交易外的 SAVEPOINT 等於 BEGIN DEFERRED，所以**巢狀入口不檢查就會開出新交易，後面的項目各自存下**，正是今天的現象。

| 時點 | 今天 | 定案 |
|---|---|---|
| 巢狀丟錯，交易已不在 | 繼續跑 | 記 `lost ??= 這個錯`，不下 ROLLBACK TO，重丟 |
| 之後的巢狀入口 | 在 autocommit 下寫入 | `db.isTransaction` 為假就丟 `lost`，不執行 |
| 外層 COMMIT 前 | `cannot commit - no transaction is active` | 交易不在就丟 `lost`（沒有就丟一句說明交易已被資料庫退回的錯） |
| 外層 catch | 丟最後一個錯 | 丟 `lost ?? error` |

`lost` 是外層交易狀態上的一個欄位（和提交後清單放同一筆記錄）。有了它，使用者看到的一定是第一個讓交易消失的原因，不靠每個 catch 配合。逐筆 catch 仍要用既有四個判斷函式重丟環境類錯誤，那是另一件事：store／REST 沒有外層交易，要靠它才會回整批錯誤。

## 4. 保存點的成本與帳本

- 每個巢狀呼叫：成功多 2 個語句（SAVEPOINT、RELEASE），失敗多 3 個。最外層呼叫多 0 個。直接呼叫 store 時，服務內部的巢狀也會多。
- 帳本（`pnpm test:work` → read-paths.bench.mjs `--work`，read-probe.ts）數的是：prepare 過的語句的次數、列數、VM 步數、位元組，加上 `total_changes` 與 FTS5 段數。`exec` 的交易控制語句明文放行、不計數，正規式已含 SAVEPOINT、RELEASE、ROLLBACK TO（read-probe.ts:86）。
- 所以語句類數字**預期不變**（讀碼推論）。兩個要注意：
  1. 那條正規式一次只認一個語句。`ROLLBACK TO x; RELEASE x` 合在一次 exec 會被當成未計數而丟錯，要分兩次 exec。
  2. **FTS5 在 SAVEPOINT 與 RELEASE 時會把暫存的索引寫入落盤**（fts5_main.c 的 `fts5SavepointMethod`、`fts5ReleaseMethod`，已讀原始碼）。同一個交易內若寫了 FTS 之後又有巢狀呼叫，段數與 `changes` 可能變。可能路徑：升級（schema-migrations.ts:445 在遷移交易內重建索引）、MCP 寫入內觸發的 `syncIndex`。
- **M-1**：實作者第一步先跑 test:work、test:work:cold、Scale S/M、read-budgets、check-work-baseline、upgrade-scale。數字有變就停下回報，不改帳本；帳本更動要使用者同意。備案是不動 74 個入口，改成只在兩個迴圈用一個明確的保存點函式（保證範圍變小，要加來源掃描）。
- 每次 MCP 寫入實際有幾個巢狀呼叫沒有量（唯讀輪），驗收時用 exec 計數補上。

## 5. 回條：能刪什麼

`max(|text|,|structuredContent|) ≤ B` 靠的是「每個葉子只經 `put` 寫入、`boundOf(形狀)+額外 ≤ B`」。在這之下：

1. **新形狀不需要 `fill`。** 四種形狀的清單上限都來自 schema（200、100×10、50、30、500…），是靜態的；`listOf`、`groupsOf` 只是兩個寬度公式，和既有的 `oneOf`、`subsetOf` 同類（回傳 Leaf）。`fill` 留在 finalize。D0 抽出的只有 Leaf、Shape、boundOf、put 與 within／count／instant。
2. **`KNOWN_EXCEEDS` 最後整張刪掉，換成型別要求**：寫入類的定義必須有 `receipt`。派發器裡寫入走 `present`＋`withMatchingProjects`＋`withServerRestartStatus` 的分支就成了死路，一起刪。上界改由一條靜態測試守：∀ 操作 t，`boundOf(shape_t)+extra_t ≤ B`。量測測試只留各形狀一筆最大輸入。
3. **`duplicate_session` 可刪（L）**：同批重複 sessionId 改由 schema 擋下（整個請求無效），回補剩 4 個代碼，迴圈少一個分支。會把「逐筆失敗」變成「整批拒絕」，由主會話決定。
4. `groupsOf(codes, e, max)` 三個參數都要留：清理的 1,000 組證據用每代碼一張清單會到 42K。
5. 寫入回條的 `server` 用既有 SERVER 形狀（不含訊息文字，141），不必算當次實際值；「當次實際值」只用在分頁讀取（`F+|server|+Σw ≤ B`，派發器在執行前已有 restartStatus）。
6. 5 個代碼與匯入 2 個代碼：同意，下一步各不相同。`failed` 的下一步「只重送這筆一次」要等第 1、3 題成立才安全。

## 6. 兩個讀取

**候選 context：同意「既有預覽＋固定配額」，三點修正。**
- 配額用實際值算：先算既有知識清單，再 `s = ⌊(B − F − |server| − |K|) / n⌋`。K 用上界 12,000 會讓知識少的專案白白少一半空間。
- 取法就是既有的「最長放得下的前綴」（finalize 的 `fill` 同一個演算法，貪婪前綴，O(k)）：固定序列為 decisions、outcomes、nextSteps，以 JSON 文字長度計價。不必另寫「先丟哪一段」的規則。
- **加每段總項數與有無 handoff**（例：`sections:{decisions:7,outcomes:4,nextSteps:2}`、`handoff:true`，寬度固定）。只給 `truncated` 時 Agent 不知道漏了多少；有總數就能看到「7 項只看到 2 項」。不變式：顯示項數 < 總項數，或任何一項被切 ⟺ `truncated`。沒有 workSummary 的匯入 Session 給 summary 240 字預覽。
- 不要改 `sessionPreview` 本身：知識頁的 `previewsDigest` 對它取雜湊，改了會動到已讀判斷。候選用自己的組裝，只共用 `previewWorkSummary`（需要加一個 export，排在知識頁批次之後）。
- 更簡單但我不推薦的做法：不給預覽，只給 id、標題、項數，契約要求每個來源都用 `work_get_session` 讀。不會漏，但固定多 n 次呼叫，而且把大小問題整個移到沒有上界的 `work_get_session`。
- 作廢來源回 `unavailableSessionCount`：同意。

**報告 context：同意拿掉 view=full、`maxCharacters` 上限改 B。**
- 更簡單：直接把 `view` 與 `maxHandoffCharacters` 從 MCP schema 刪掉，不留「只收 agent 的列舉」。舊 Skill 傳 `view:"full"` 時 schema 會拒絕未知參數，把指引寫在這個工具的 `invalidMessage`（「全文用 work_get_session」）。少一個只有一個合法值的參數。
- `projection.readWith` 不得再指向 `view:"full"`。REST 不動。

## 7. commit 切分

| # | 內容 | 檔案 | 錯版：拿掉修正後會紅的測試 | 先後與重疊 |
|---|---|---|---|---|
| c0 | 巢狀保存點、`lost`、提交後截斷 | sqlite-transaction.ts、tests/storage/sqlite-transaction.test.ts | T1–T6 | 不碰 A5、知識頁、#718 的檔案，可最先做；先過 M-1 |
| c1 | 兩個逐筆 catch 重丟環境類錯誤；讀回移進交易（M-2） | store.ts:1367、metadata-backfill-service.ts:907、session-record-service.ts:821 | T7、T8 | 與 A5 同檔，**A5 之後** |
| D0 | 抽 receipt-shape.ts；分頁框架計入 server；matchingProjects 改計數 | receipt-shape.ts（新）、finalize-receipt.ts、matching-projects.ts、server.ts | 24,043／24,135／30,306 三個紅測 | c0 之後 |
| D1 | 形狀 A（Session 更新） | session-update-receipt.ts、change-status-follow-up.ts、server.ts | KNOWN_EXCEEDS 對應 5 列 | **A5 之後**，動工前重刷盤點 |
| D2 | 形狀 B（知識、頁面） | knowledge-page-receipt.ts、knowledge-page-service.ts | 對應 6 列 | **知識頁批次之後** |
| D3 | 形狀 C 之一 | 批次回條、agent-form.ts、contracts.ts | 對應 3 列 | 無重疊 |
| D4 | 形狀 C 之二＋代碼 | 批次回條、metadata-backfill-service.ts、store.ts:1279 | 對應 3 列；代碼表測試 | c1、A5 之後；匯入路徑與 #718 第二階段同區，排在它之後 |
| D5 | 形狀 D（報告請求）；刪 KNOWN_EXCEEDS、定義型別要求 receipt | 請求回條、contracts.ts、server.ts | 靜態上界測試；型別檢查 | D1–D4 之後 |
| D6 | 兩個讀取 | knowledge-candidates.ts、knowledge-page-service.ts（一個 export）、schema index.ts:951–952、:1062、server.ts | T9–T12 | 知識頁批次之後 |

#718 第二階段的 database-redaction.ts 自己開 BEGIN IMMEDIATE（:795），不經這個函式，不受 c0 影響。專案資料匯入在 `runImmediateTransactionWithBackup` 內，會受 c0 影響，M-1 的量測要含匯入 bench。

## 8. A5 之後要重看的

- 第 1 題的 catch 清單與 74 個入口（重跑兩條 grep）；A5 若新增「接住後繼續」的地方要補進表。
- 交易返回後才丟錯的位置（今天是 session-record-service.ts:821）與提交後動作的登記位置（store.ts:2957）。
- 形狀 A 的欄位、`structuredContent` 額外的 177、`writeRevision`，以及 D1 的 KNOWN_EXCEEDS 列。
- finalizeSession 在交易前是否仍只有讀取（匯入逐筆的保證靠這點）。
- 帳本基準：A5 若動了工作量，M-1 要在 A5 之後的基準上重量。

## 參考資料對照

| 論點 | 來源 |
|---|---|
| 根因在巢狀分支直接執行 | 清單 2「半套寫入」；清單 8 sqlite-transaction.ts:56；清單 6 p.mjs |
| 三種半途情況與引擎退回 | 清單 3「先處理的缺陷」、量測 m3／m4／sp |
| catch 清單、74 入口 | 清單 8 各檔（本輪 grep） |
| 交易外 SAVEPOINT＝BEGIN DEFERRED、後進先出、同名取最近 | sqlite.org lang_savepoint 第 2、3 節（本輪 curl 讀到） |
| 自動退回的錯誤種類、用 autocommit 判斷 | sqlite.org lang_transaction「Response To Errors Within A Transaction」（同上） |
| 寫入語句進行中不能開保存點；FTS5 於保存點落盤 | sqlite/sqlite 的 src/vdbe.c:4067、ext/fts5/fts5_main.c:3267–3297（raw.githubusercontent.com） |
| 帳本數什麼 | 清單 8 之外：read-probe.ts:27–58、:86，package.json:71；清單 1 的驗收段 |
| 形狀、boundOf、put、fill | 清單 8 finalize-receipt.ts:40–63、:370–446；清單 4「形狀與上界」 |
| 出口加 server 與 matchingProjects | 清單 4 處置第 1 點；server.ts:543、:780–795；matching-projects.ts |
| 代碼與失敗來源 | 清單 3「問題二」；清單 5 第二次處置 D-1 |
| 候選預覽、68,211、匯入 Session 空預覽 | 清單 3「三種做法比較」；knowledge-candidates.ts:437–510；knowledge-page-service.ts:273–378 |
| view=full、maxCharacters | 清單 3「view=full 能不能拿掉」；清單 4 處置第 4 點；schema index.ts:951–962 |
| 回條只併能沿用現有規則的讀取 | 清單 5 ruling-exit-batch 第 2 條 |
| WI 既往紀錄 | 清單 7：只看到標題層級相關（#706 A4 Git 移出寫入交易、地基卡 R 收據上界），沒有與本設計衝突的決策 |

## 主張分級

- **讀到原文**：SQLite 兩頁的規定；vdbe.c 與 fts5_main.c 的三段；本報告列出的所有程式行為。
- **讀碼推論（沒有執行）**：帳本語句類數字不變；FTS5 段數可能變的路徑；沒有任何一處依賴前半寫入；稽核改後較正確；`lost` 足以蓋掉 `no transaction is active`。
- **沿用他人實測（沒有重跑）**：研究報告的大小數字、四種半途情況、主會話的 p.mjs 重現。
- **待證**：每次寫入的巢狀呼叫數；RETURNING 四處（knowledge-service.ts:309、650、856、1486）都以單次取值結束、不會在寫入語句進行中進巢狀。

## 反例嘗試

- 「巢狀一律開保存點就夠」→ 推翻：引擎退回後 SAVEPOINT 會開新交易，後面項目照存。要先看 `isTransaction`。
- 「catch 配合重丟就能看到原因」→ 不夠：稽核與未來的全接 catch 會吞掉；所以原因記在交易狀態上。
- 「函式保證後 `failed` 一定沒寫入」→ 推翻：:821 在交易返回後才丟（M-2）。
- 「每層各自一張提交後清單」→ 推翻：內層成功、外層巢狀失敗時漏丟（第 2 題）。
- 「保存點不影響帳本」→ 沒能推翻也沒能證實：exec 不計數，但 FTS5 落盤時點會變（M-1）。
- 「照抄知識頁預覽」→ 研究已推翻（68,211）；我另外試「改用 JSON 寬度的靜態葉子、不要配額」：守得住，但 n 小時浪費空間，不如一次除法。
- 「兩個迴圈各包一層交易更直接」→ 推翻：Git 會落進寫入交易。

## 必要的測試清單

- T1 巢狀丟錯後該段寫入為空、外層其他寫入保留並提交（p.mjs outer＋ABORT 同形）。
- T2 匯入三檔第二檔失敗：無 0 事件 Session；重試補上，不回 `already_imported`。
- T3 RAISE(ROLLBACK)：整次呼叫的錯誤訊息是原因，不含 `no transaction is active`；三檔都沒存下。
- T4 交易被引擎關掉後的巢狀入口不執行回呼（回呼內計數為 0）。
- T5 巢狀丟錯：該段登記的 `committed` 不執行、`abandoned` 各執行一次；之前與之後登記的照常在外層提交後依序執行。
- T6 內層成功、外層巢狀丟錯：內層登記的也被放棄。
- T7 回補一筆中途失敗（MCP 路徑）：該 Session 的檔案、驗證、完成時間全是舊值。
- T8 磁碟滿（max_page_count）：MCP 與 store 兩條路徑都回整批錯誤，沒有逐筆 `failed`。
- T9 候選 context：跳脫極限＋5,000 筆知識 ≤ B；每個 Session 至少有 id 與標題。
- T10 候選 context：顯示項數 < 總項數 ⟺ `truncated`；匯入 Session 有 summary 預覽。
- T11 報告 context：`maxCharacters` 上限為 B；傳 `view` 被拒且訊息指向 work_get_session。
- T12 `projection.readWith` 不含 `view`。
- T13 靜態：∀ 寫入操作，`boundOf(shape)+extra ≤ B`；每個寫入定義都有 `receipt`。
- T14 工作量閘門全套在 c0 前後數字相同（M-1）。

## 未解問題

- **M-1** 保存點是否改變帳本（FTS5 落盤時點）沒有實測；變了就要使用者同意或改用備案。
- **M-2** 交易返回後才丟的錯使 `failed ⟹ 沒寫入` 不成立；修正在 A5 的檔案裡，要排在 A5 之後。
- **M-3** 候選 context 加「每段總項數」與刪掉 `view` 參數都會改 Agent 看到的契約，屬產品取捨，待主會話定。
- L：`duplicate_session` 改由 schema 擋；REST 整批錯誤訊息要說明「前面的項目可能已套用」；RETURNING 四處待證。

環境：curl 讀 sqlite.org 與 raw.githubusercontent.com 成功，下載檔放在 S/adv-receipt-fetch（只有這四個檔，非報告）。沒有安裝、建置或執行任何測試，沒有改 S/w-ci。

設計結論：H 0 M 3
