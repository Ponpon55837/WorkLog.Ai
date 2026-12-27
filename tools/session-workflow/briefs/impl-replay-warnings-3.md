# 任務書：重送結案時，第一次沒做成的只在現在還需要時才列（第三階段，#659，雲端）

輪次：replay-warnings 第 3 輪｜產品改動：有
不變式範圍：單點（重送同一次 finalize 時的待辦、連結、時間三種清單）
共用狀態：無（只讀現況，不新增存下的狀態）
先前 WI：S/wi-q/q-rw3-ctx.out、S/wi-q/q-rw3-rec.out、S/wi-q/q-rw3-kn.out
研究：S/redesign/research-replay-warnings-r3.md；顧問：S/redesign/advice-replay-now.md；設計紅隊：S/redesign/rt-replay-warnings-design.md；裁定全在下面
退一步：「停止，只改文字」比過，不採用（最弱的模型漏看說明，靠文字不可靠）；做起來若要拆寫入流程，或同一處又修不好，就停下回報，不要再加規則。
Agent 看得到的回應：會變（重送的三種清單、一個新代碼、結案說明括號縮短），合併前由統籌照 S/redesign/agent-comprehension.md 找全新的 Agent 重測

基準：164f2d76f46a6df3c285dd55cc649a9c06360deb（分支 claude/replay-warnings-2）。
分支：claude/replay-warnings-3（從基準開，只推這個）。S/ 開頭的檔案你讀不到，需要的都在本檔。

## 白話
第一次結案有一筆待辦沒結成，之後已經結掉了；重送時回條仍列出它，全新的 Agent 就以為現在還卡住。程式的註解本來就寫「現在仍需要才顯示」，但只有一個欄位照做。這一輪讓清單照做，不靠加長說明。

## 式子
```
列出(t) = { x ∈ 第一次被拒 : 現在還沒做成 }
原因(x, t) = 現在擋著它的 ?? open_now（沒有東西擋著，可以直接做）
這次結掉了哪些 = 請求的 − 第一次被拒的        不看現況，別人後來結掉也不變
重送不寫入，也不代為結掉
```

## 規格（顧問，照它做）
1. `firstWriteAnswer(request, entry, record, now, written)` 多收一個 `now`，由 store 在同一個交易裡先算好；`ANSWER` 的函式仍是純函式。第一次寫入不多讀：用剛存下的代碼組 `now`。
2. `now.items`：對 `entry.first.resolved ∪ superseded` 的 id 呼叫一次 `explainRejections`（帶 `later`、`hasNextSteps` 取紀錄現況）。`outstandingItemWarnings` = 第一次拒的、扣掉現在 `not_pending` 的；每筆代碼 = 現在的代碼，沒有就 `open_now`；`requestId` 用現在的。全部扣光就不出欄位。
3. `open_now` 只加在結案回條的代碼型別，不加進 `OutstandingItemRejectionCode`；`UNRESOLVED_ACTIONS` 加一行，`held_by_cleanup` 那行不動。
4. `now.links`：`namedAndLinked` 的結果當「已連上」；`linkWarnings` = 第一次拒的、扣掉已連上的；句子 = `linkProblem` 現在的代碼 ?? `removed_by_person`（仍被人移除）?? 新句「Nothing blocks it now; it is still not linked.」。
5. `timestampWarnings`：`long_segment` 用 `segmentLengthWarnings(record.startedAt, record.completedAt)` 重算並且要第一次也有；另兩種只在 `Date.parse(record.completedAt) === 存下的那個時刻` 時保留原句。
6. `knowledgeWarnings` 不動；`ANSWER` 上方註解改成「shown ⟺ 第一次沒做成 ∧ 現在仍需要；例外：Knowledge 的 not_found」。開後續卡。
7. `resolvedOutstandingItemIds`、`supersededOutstandingItemIds` 的函式簽章不收 `now`。
8. 測試：主張改成第 3 問的三條；新增「立刻重送逐欄相等」「別人結掉後不列且 resolved 不變」「放開後 `open_now` 且緊接著補救會成功」「放開後來源較晚 → `not_earlier`」「連結後來連上不列」「時間改掉後不列」。
9. 結案說明括號換成第 4 問的 74 字元版本；量 14,400 上限。
10. 分支數：`ANSWER` 各函式都在 5 以內；store 的重送分支若因組 `now` 超過關卡，把「組 now」拆成一個函式（一句話：讀出第一次被拒目標的現況），拆和加分兩個提交。

## 規格裡提到的第 3、4 問原文
### 3. 既有主張怎麼改寫
現在（tests/storage/finalize-first-write.test.ts 第 4 行）：`again(k, t).f = first(k).f，對每個之後的 t`。改成三條：
1. `again(k, t).f = ANSWER[f](q, e_k, r_t, s_t)`，其中清單欄位 `⊆ refused(k)`（重送永遠不會多列第一次沒拒的）。
2. 兩次之間資料沒變時 `again(k, t) = first(k)`（原來的逐欄相等，變成這條的特例；第一次寫完立刻重送必須逐欄相等）。
3. 不含 `s_t` 的欄位對任何 t 都相等：`resolvedOutstandingItemIds`、`supersededOutstandingItemIds`、`knowledgeFeedback` 計數、`knowledgePagesAcknowledged`、`nextStepsRewrite`、`redactions`、`privateTagWarnings`、`baselineChangedFiles`、`changedFileChangesSource`、`knowledgeWarnings`（本輪例外）。
`resolvedOutstandingItemIds` 的函式不收 `s_t` 參數，型別上就讀不到現況；別人後來結掉的那筆，從 `unresolved` 消失，但不會跑進 `resolved`（它不是這次結的）。小實驗見「反例嘗試」。

### 4. 括號文字
現在（162 字元）：`duplicate: already stored; unresolved: what the first write did not write, other counts too (check work_get_session first); next, changeStatusMissing: missing now`
改後（74 字元）：`duplicate: already stored; unresolved and warning counts: still undone now`
省下 88 字元，新代碼的一行 `- open_now: nothing holds it now: work_resolve_outstanding_items with this sessionId`（84 字元）用掉其中 84，淨少 4 字元；連結的新句不進合約（回條只給計數）。實作者仍要用 `tests/mcp/tools-list-budget.test.ts` 的 14,400 上限量過。字數是我用 `wc -m` 算的，合約全文沒有重組量過［推論］。

### 審查四問
1. 根因：是。根因是一個欄位裡放了兩個時間（第一次的原因＋現在式的動作），不是文字不夠清楚；改文字（理解測試的 99 字元草稿）治不了「已經結掉還列著」。
2. 同類：`git -C /tmp/worklog/full-clone grep -n "record\." origin/claude/replay-warnings-2 -- packages/storage/src/finalize-first-write.ts` 只命中 `gitOmitted` 一行；其餘 `ANSWER` 的函式列逐一處置見上表與第 3 問第 3 條。另一類同類（知識、知識頁、審查請求等其他寫入流程的重送）已有後續待辦，不在本輪。
3. 公式：可以，見「規則層級」。邊界：空（第一次沒拒）→ 欄位不出現、0 句查詢；單一 → 1 筆；全部都已做成 → 欄位不出現（不是空清單）；極大 → 受請求清單既有上限，10 萬筆的集合運算 13 ms。
4. 測試：會動一個既有期望——「逐欄相同」那條主張（第 3 問）。理由是主張本身被裁定改寫，不是為了過關；要保留它當特例（資料沒變時仍逐欄相等）。

## 另外要注意
- 第一次的代碼是空的（沒有原因）那一格，不可以被誤標成 `open_now`；加性質測試。
- `started_after_completed` 存下的時刻是請求的開始時間還是完成時間，先讀碼確認再寫等式。
- 四種不可能同時出現的組合用型別擋掉，不寫執行期檢查。

## 前例
前幾輪與顧問已讀過。這一輪不用再查；想到更好的做法就附來源。

## 驗收（貼實際輸出）
### #659 驗收清單
- [ ] 規格第 8 條的測試；隨機 5,000 次：立刻重送逐欄相等；改動後重送，每一格等於獨立寫的真值；重送前後整庫指紋不變
- [ ] `open_now` 之後照說明呼叫補救工具會成功；來源較晚的會得到 `not_earlier` 而不是 `open_now`
- [ ] 重送多讀幾句、握鎖時間改前改後；第一次寫入的語句數不變
- [ ] 結案說明全文長度（兩個語言版本）與上限 14,400 的餘裕
- [ ] 錯版至少 8 個全部變紅（不扣已做成、不帶先後、照抄第一次原因、代為結掉、連結不看現況、時間不看現況、空原因標成 open_now、resolved 跟著現況變）
- [ ] build、typecheck、lint、format:check、未使用匯出、整潔關卡；storage、server、mcp 全套跑到結束，和基準比紅

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。Node 26.15.1 從 nodejs.org 下載（核對 SHASUMS256.txt）。淺層複製先 `git fetch --unshallow`。先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。長指令放背景。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只推自己的分支，一般推送，不改寫已推的提交。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。S/ 開頭的檔案你讀不到，需要的都在本檔。
- 提交說明英文一句話開頭，結尾兩行固定為 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交裡不寫模型名稱（執行環境若自動加了，提交前換掉）。
- 登記檔（各種 baseline、known-violations）的數值不改；會變的列成表交回，由使用者核准。

## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# 重送照第一次回答 第三輪回報」：結論與最後提交完整 SHA；驗收輸出；「## 四問」「## 同類」「## 規則層級」「## 主張分級」（實測／讀碼／前例／推論）「## 反例嘗試」「## 前例搜尋紀錄」「## 與前例的差異」「## 未查」「## 程式碼品質」。完成或卡住時用 send_message 通知派工會話一句話。

## 原則與證據
## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。

整潔關卡（收件時由程式檢查）：分支數 = 1 + 判斷的個數。改到或新增的函式，分支超過 15 而且比基準多就退回；要加功能，先把那個函式依職責拆開再加，拆開和加功能分成兩個提交。報告附上改到的函式改前改後的分支數與行數。不可以為了過關把一段程式切成沒有意義的小函式：每個拆出來的函式都要能用一句話說明它負責什麼。

## 程式碼品質（和功能一樣是驗收條件）

使用者原話：「派出的平行也要讓他們做好程式碼品質，不是只有寫好數學式、演算法、功能能用就叫做好」。

1. **一個函式只負責一件事**，能用一句話說明。新增或改到的函式以 15 個分支為上限（分支數 = 1 + 判斷的個數）；原本就超過的，這次改完不能更多，改到的檔案「超過 15 的部分加總」也不能增加。新規則要有自己的家（資料表的一列、一個階段），不是在最近的大函式再加一個 `if`。要在很長的函式裡加東西，先把它依職責拆開（一個只搬移、不改行為的提交），再加功能（另一個提交）。
2. **一種事情只有一種寫法**。動手前先找現成的函式、元件、查詢建構方式並沿用；同一段邏輯出現第二次就收成一份，不要複製改兩個字。
3. **放在對的地方**：照該資料夾既有的分層與檔案順序（repo 的 `.claude/skills/` 有後端、前端、程式排列的慣例，先讀對應的那幾份）。不要把新功能塞進已經超過 1,000 行的檔案，除非它本來就屬於那裡的職責。
4. **用框架與語言的正規做法**：Vue 用元件、props、插槽，不從父元件改子元件的樣式，不手動改畫面節點；TypeScript 不用 `any`、不用 `as unknown as` 蓋過型別；SQL 一律綁定參數。非得繞過時，寫明為什麼沒有正規做法，並在報告列出。
5. **沒用到的就刪**：被取代的程式、欄位、文字、測試一起刪，不留相容層。
6. **名稱說得出用途**；註解只寫程式看不出來的原因，數學式寫在它對應的函式上。推導過程與審查經過寫在報告，不寫進程式；連續 8 行以上的註解要在報告說明。
7. 不可以為了過關把一段程式切成沒有意義的小函式。判斷方法：拆完之後，下一條同類的規則有沒有明確的地方放。
8. 拆既有的函式要先證明行為不變：新舊並排跑差異 0，而且逐條植入錯誤都要變紅（只用隨機資料不夠，曾經 52 萬列差異 0 卻抓不到植入的錯）。比對走公開入口，不為拆分改測試。

整潔關卡：交回前自己跑，把輸出貼在報告（`<ts home>` 是裝了 typescript 的 repo 根目錄）：
```
git fetch origin claude/exit-gate-scripts && git show FETCH_HEAD:tools/session-workflow/tidy-check.mjs > /tmp/tidy-check.mjs
node /tmp/tidy-check.mjs <repo> <基準> <最後提交> <ts home>
```
有「變差」就先處理；確實不能拆的逐一說明理由。有「說明」的項目逐一說明。報告多一節「## 程式碼品質」：上面八點各一句，加上改到的函式改前改後的分支數與行數、淨增減行數。
