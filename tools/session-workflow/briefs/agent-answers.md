# 給 Agent 的回答：讀不出來就說讀不出來，不說的欄位要點名（agent-answers，#659，雲端）

輪次：agent-answers 第 1 輪｜產品改動：有
不變式範圍：全部（每份帶驗證狀態、檔案數或筆數的回答）
範圍外：寫入回條與 work_get_session 的驗證＝本來就不帶狀態，沒有說假話；清單加驗證篩選＝屬於新功能；最小模型沒到滿分＝照實登記，不為它加說明文字
共用狀態：無（只改讀取的回答怎麼組，不新增狀態、不寫入）
前例研究：S/redesign/research-click-fixes-2.md；盤點研究：S/redesign/research-hand-copy-inventory.md
顧問意見：S/redesign/advice-click-fixes-2.md；設計：S/redesign/design-click-fixes-2.md
設計紅隊：S/redesign/rt-click-fixes-2-design.md；處置：S/redesign/advice-click-fixes-2-disposition.md（H 0 M 4，全部採納進本檔；S/ 開頭的檔你讀不到，需要的都在這裡）
先前 WI：S/wi-q/q-handcopy-ctx.out、S/wi-q/q-handcopy-rec.out（派工會話看，你不要讀）
規則模型：無新規則（不碰合併與匯入的先後）
例外：無

基準：c114f34f9a97e4e81ec1112df13e09ac9d6b31f8（claude/stored-decode，從它開）。分支：claude/agent-answers（只推這個）。
畫面基準：c114f34f9a97e4e81ec1112df13e09ac9d6b31f8
Agent 看得到的回應：有改，改完由派工會話另外重考；題目是 s1（清單裡有 2 筆驗證讀不出來）、s8（進行中有 1 筆讀不出來），依據 redesign/agent-comprehension.md
欄位讀者：沒有新增資料表欄位，也沒有 migration。

不變式：適用對象＝REST、網頁、MCP 每一份說到某一格的回答｜時間點＝組回答的當下｜正確答案＝一格只說一次而且不說假話：讀得出來說值，空的說空，讀不出來說讀不出來，不同時說數字或狀態。

## 白話
驗證讀不出來的工作，同一筆同時寫 `verificationStatus: "not_supplied"`（沒有提供）和 `unreadable: ["verification"]`（讀不出來）。最小模型只信前一句，0/5。檔案清單讀不出來時也同時寫「改了 0 個檔案」。另外有幾個該說的欄位在手抄回答時漏掉。

## 第零步（先交清單，不要先改）
根因在共用處：packages/storage/src/session-verification.ts 約 81 行的 `shownState` 把 unreadable 改回 not_supplied，`recordedVerification` 同類；metadata-backfill-service.ts 約 274 行沒有經過它。列出每一處呼叫、改後 REST／網頁／MCP 各送出什麼、畫面看到什麼，用 send_message 給派工會話，等回覆再改。

## 要做的（每項一個提交，先有紅的測試）
1. 顯示的狀態＝存著的狀態：空＝not_supplied，讀不出來＝unreadable，其餘照原值。拿掉那個改回去的對應，型別讓每個讀者都要處理 unreadable；不在 MCP 另外加一層轉換。狀態已經說了讀不出來，同一筆的 `unreadable` 陣列就不再列 verification（其他欄照列）。
   - 範圍：digest（work_list_sessions、work_search）、file-history、report-agent-view、outstanding-cleanup、metadata-backfill、query/graph-files（欄位名是 `verification`）、query/closing-event（closedBySession 的 `verification`）、hotspot-repository、report-works-service、session-threads、timeline-repository。
   - 網頁的標籤表窮舉補上 unreadable；畫面上看到的字維持現在的「讀不出來」，不可以變成「沒有回報」。按 not_supplied 篩選的結果不變。
2. 檔案清單讀不出來：不寫 changedFilesCount 等數字與空陣列（digest、graph-files、metadata-backfill 約 267 行）。回條已經這樣做，沿用。
3. `executionStatus: "completed"` 只在驗證讀得出來而且不是 in_progress 時寫。整理脈絡的後來工作（outstanding-cleanup-service 約 682 行）工作摘要讀不出來時，不寫空的 outcomes 與 0。
4. `sessionsAnswer` 改收完整的 `SessionCursorListResult`，帶出 `unreadableSessions`（文件已寫會給，實際沒給）；沒有或 0 就不帶。第一頁而且有 q 時，空框長度要預留最寬的值，否則會超過字數上限。docs/mcp-tools.md 約 564 行說它會給 `verification` 那一格，改成只有 `searchedText`。
5. MCP 組回答「不說的欄位」全部點名：沿用 receipt-shape.ts 的 `everyCode<Exclude<…>>`，少一個或多一個都編譯不過。用在 sessionsAnswer、knowledgeAnswer、work_search、work_recall。回答是聯集型別，要用分配式的 keyof。`timeZone` 只在有日期條件時帶，兩支查法一致。刪掉永遠沒有值的 `SearchQueryResult.warnings`。
6. 歷程頁每日摘要（apps/web/src/views/SessionsView.vue 約 319 行）：加總對不上時補「其他 n」／"n other"，n＝總數 −（通過 − 部分）− 失敗，只在 0 < n < 總數時寫。同一行同樣式。
7. 查原因再決定：work_save_knowledge_page 整頁重寫、原內容讀不出來，存成後仍回 `needsReview: true`，多數 Agent 因此又存一次。若這次存檔其實已經看過目前的內容，就不該再要求；若是刻意，回條要說還差什麼。先用一句話報原因。
8. 摘要讀不出來、決定沒有說明來源時重送，回條 `originUnsaid.items[0].text` 是空字串：沒有字就不列那一筆。

資料都正常時，所有回答逐位元不變，只多第 4、5、6 項寫明的欄位。

## 驗收（貼實際輸出）
### #659 驗收清單
- [ ] 第零步的清單，與派工會話的回覆
- [ ] 正常資料：全部 MCP 與 REST 讀取在基準與這版逐位元比對，只有第 4、5、6 項不同
- [ ] 損壞資料：damaged-cell 矩陣（DAMAGED_CELLS=every）0 個產品錯；tests/helpers/damaged-cell-told.ts 認得新說法，改了哪些期望值逐條寫
- [ ] 一支測試掃過所有回答：同一筆不會同時有讀不出來和 not_supplied、數字或空清單；種一個違反的要紅
- [ ] 故意弄錯：回答型別加一個欄位而不處理，編譯不過
- [ ] 回條與回答字數上限、啟動載入前後數字（回答只會變短或多一個小欄位）
- [ ] 網頁：清單、詳情、時間軸、常改的檔案、脈絡、報告、關聯圖裡讀不出來的那筆，改前改後截圖，看到的字相同
- [ ] 兩個 Node（24.24.0、26.15.1）storage、server、mcp、web 相關測試；lint、typecheck、format:check；讀取成本（VM 步數）前後；產品註解行數前後

註解：預設不寫；原因寫在回報。產品註解總行數不可以比基準多（數法：apps、packages 的 src 裡 .ts 與 .vue，開頭是 //、/*、*、<!-- 的行；基準是 20,635）。

## 後端四問（改到資料庫、服務、API 或 MCP 就要答；和審查四問並用）

**先寫不變式，再動手。** 任務書要有一行：
`不變式：適用對象＝…｜時間點＝…｜正確答案＝…`
接著用公式定義「正確性」與「成本」，再選已知演算法，最後才寫必要的程式碼。

**每一問都要附最小反例和可觀察的證據**（指令輸出、查詢數、列數、步數、時間、測試名）。只寫「有考慮」「不受影響」不算；真的不適用，要寫出為什麼。

1. **掃多少？** 答案大小固定，把無關資料加到 10 倍，列出哪些成本跟著長：SQL 子查詢、排序、回表、JSON 解析、應用層迴圈。每一項寫：不長／長多少／為什麼避不掉。
2. **誰來算？** 列出重複做的工作，能省就直接省。改成背景維護的，寫出寫入、追趕、重建、資料落後各付多少，並和「每次現算」比。
3. **重來會怎樣？** 四種都要守住不變式：同時寫、提交後斷線重送、舊工作晚完成、途中終止後重啟。
4. **呼叫端知道多少？** 「完整但為空、未查詢、尚未追平、部分完成、失敗」五種要分得出來，而且各自知道下一步做什麼。清單變短就要說變短了。

**同根因的其他入口**一起找，附搜尋指令、每個命中怎麼處理。
**測試**：已有的能抓到反例就沿用，寫出測試名；缺哪個情境才補哪個。
**調整測試或成本門檻**：先證明舊判定哪裡錯，再示範故意改壞的版本仍會紅。登記數字的調整照原規定，列表由使用者核准。

報告要有「## 後端四問」：先不變式與兩個公式，再逐問用這個格式：
```
### 1 掃多少
結論：…
反例：最小的會出錯的例子
證據：指令與輸出
```

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。Node 26.15.1 從 nodejs.org 下載（核對 SHASUMS256.txt）。淺層複製先 `git fetch --unshallow`。長指令放背景。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只推自己的分支，一般推送，不改寫已推的提交。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。S/ 開頭的檔案你讀不到，需要的都在本檔。
- 提交說明英文一句話開頭，結尾兩行固定為 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交裡不寫模型名稱（執行環境若自動加了，提交前換掉）。
- 畫面與文字出現的資料一律是合成資料，不出現任何人的專案名稱、路徑或工作內容。

## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# 給 Agent 的回答 回報」：結論與最後提交完整 SHA；驗收輸出；「## 後端四問」（### 1 掃多少、### 2 誰來算、### 3 重來會怎樣、### 4 呼叫端知道多少）「## 四問」「## 同類」「## 規則層級」「## 主張分級」（實測／讀碼／前例／推論）「## 反例嘗試」「## 前例搜尋紀錄」「## 與前例的差異」「## 未查」「## 程式碼品質」。完成或卡住時用 send_message 通知派工會話一句話。

時紅時綠的測試，第一次紅就留一行「偶發紀錄：版本＝<完整提交>｜環境＝…｜輸入或種子＝…｜訊息＝…｜原因＝已知（…）或不明｜處置＝…」；原因不明只能撤回或待查，不可改期望值。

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

中途更正：派工會話送的訊息只會排隊，不會打斷你正在跑的回合。所以每次提交之後、每次要跑整套之前，都先呼叫一次 ReadNotifications，讀到更正就先照更正改，再往下做。報告開頭寫一行「任務書版本：<你最後照著做的任務書提交編號 40 碼>」。
- 有背景工作在跑時，不要用 sleep 空等：先做下一件能做的，或結束回合等完成通知。空等時收不到派工會話的更正（12-31 疊合因此晚了一小時以上）。

## 原則與證據（使用者的原則，主會話精簡；原文在 S/redesign/brief-evidence-rules.v1.md 與使用者訊息）
目標是把根基打對，避免後面花更高成本重修。
- 從第一性原理想：先找根因，不要一個反例一個反例地補，也不要疊床架屋（別的閘門已經在做的事不要再做一次）。
- 規則或界線的優先順序：能用數學式就用數學式（例如回收界線＝各投影存下的進度取最小值，一個查詢算完）；其次用已知演算法（heap、雙指標、keyset 分頁、單調佇列），commit 寫出演算法名稱和成本；最後才寫一般程式碼。
- 交回前自問四件事，報告裡要談到：是不是從根因處理？同類的地方有沒有一起找過（附搜尋指令，並追呼叫者）？能不能改成用資料不變式算出來的公式？有沒有為了過關去動測試？
- 主張要附證據：成本、讀取次數、方向這類說法，附上實際跑的指令和輸出位置。新增的測試或量測，要證明量到的不是空的，而且植入錯版會變紅。
- 同一處連續兩次修不好，就停下來回報「方向可能錯了」，附上考慮過的替代方案。
- 驗收：每個 commit 都要在自己的 SHA 上單獨通過；份數與每份 worker 數用 `bash S/accept-slots.sh` 決定（輸出「n w」，每份 vitest 帶 `--maxWorkers=w`），有其他 agent 同時在跑才加 `nice -n 10`。Node 用 S/nodes 的 24.24.0 與 26.15.1；讀取量基準在升級卡合入前仍用 26.14.0。
- 界線：不碰 S/real；不在主 repo、S/rd 做改狀態的 git 操作，也不新增 worktree；不寫入 /home/user/WorkLog.Ai；不手改帳本；不建立 session、trigger、排程，不 add_repo；被拒的操作不繞過，回報即可。
- 遇到工作環境的問題（檔案不見、權限不足、工具壞掉）就寫進報告，不要自己想辦法繞過。
- 驗 lockfile 或安裝一律用 CI 的 pnpm 11.16.0 加全新 store（本機 pnpm 12 會快取供應鏈驗證，看不出 minimumReleaseAge 擋下）。

- 驗收腳本的並行度由主會話負責，不交給實作者判斷：每個 vitest 步驟執行前都用 `bash S/accept-slots.sh` 依當下負載算出 `--maxWorkers`（例如 `w() { bash S/accept-slots.sh | head -1 | cut -d" " -f2; }`，再寫 `--maxWorkers=$(w)`），不在排程時固定一個 w。主會話在負載下降時，要主動檢查正在跑的驗收並調整。（2026-12-18，U1 r9 在高負載時排程，固定 w=1 一路跑下去）

## 待查證：逐 commit 驗收分層（使用者已同意，查證通過才生效）
- 中間 commit：build、typecheck、lint、test:work 等工作量閘門、vitest --changed 受影響測試。
- head：兩 Node 全套。
- 生效條件：research-percommit.md 結論 + 重放第 6 輪 c2 失敗能被抓到。
- 2026-12-18 查證通過，自 mig67 起生效（research-percommit.md、replay-r6c2/result.md）：
  - 中間 commit：build、typecheck、lint/prettier/sfc/unused、work 閘門（test:work、cold、Scale S/M、read-budgets、check-work-baseline），`vitest run --changed <parent>`（storage 與 mcp，只用 Node 26.15.1），加固定 smoke 組 tests/storage/equivalence-endpoint.test.ts。
  - head commit：照舊全套，兩個 Node。
  - 固定 smoke 組只能加不能減；之後再遇到中間 commit 漏抓，把該斷言補進 smoke 組。
- 2026-12-18 使用者同意「甲」：驗收一次只跑一份、給滿核心。accept-slots.sh 第三版改用即時可執行數（/proc/loadavg R，9 次取樣中位數）取代落後的 1 分鐘平均；輸出固定 n=1。根因：本機 storage 全套 w=1 要 27 分鐘，CI 同一指令 4 核 3 分鐘。機器空下來後實測給滿核心的時間，再決定要不要「乙」（交給 CI）。
- 固定 smoke 組（中間 commit 必跑，只能加不能減）：tests/storage/equivalence-endpoint.test.ts、tests/server/plugin.test.ts、tests/server/plugin-bundle.test.ts（12-19 加：改 skill 不在 import 圖上，`vitest --changed` 選不到）。test:work 用 S/node26-14/node-v26.14.0-linux-x64（帳本基準），不是 S/nodes。
- 查外部文件：這個環境只能連允許清單上的網站，被擋時會顯示 ENOTFOUND，不要重試，改讀 GitHub 上的文件原始檔（raw.githubusercontent.com），例如 git → git/git 的 Documentation/、Kubernetes → kubernetes/website、etcd → etcd-io/website。沒有實際讀到的來源不能列成前例，憑記憶寫的標「推論」。SQLite 官方文件 www.sqlite.org 用 `curl` 讀得到（12-22 實測），WebFetch 工具仍會失敗。

## 測試分級（使用者 2027-01-02）
寫測試前先選最便宜、又真的抓得到錯的那一級，由上往下選，選到就停：
1. 型別：讓錯的寫法編譯不過。
2. 程式掃描（lint、scripts/）：結構、命名、清單有沒有漏。
3. 單元：純函式的輸入與輸出，不開資料庫、不啟動行程。
4. 單一資料庫：要靠 SQL、交易、索引才看得到的行為。
5. 跨行程或整條流程：鎖、斷線重送、當掉再開、MCP 與 REST 的接線。
6. 瀏覽器：只有畫面才看得到的。
報告列出每條新測試在哪一級，第 4 級以上要寫「為什麼上一級抓不到」。同一件事不在兩級各測一次。建立一次能共用的資料就共用；能平行就平行；等待的空檔拿來做別的。

## 整套測試在哪裡跑（2027-01-02）
自己的機器只跑：改到的檔、同根因的檔、新加的檔。整套（全部 storage、MCP、server、web、三個系統、兩個 Node）交給 GitHub 多台分片跑：推上後告訴派工會話完整提交編號，由它啟動並把紅的交回。等的時候繼續寫報告、清查同類、量成本，不要空等。

## 先用設定，再寫程式（使用者 2027-01-02）
要擋一種錯或做一件重複的事：先查現成工具有沒有設定（TypeScript、ESLint、Vitest、Playwright、GitHub），再查已有的規則或外掛，都做不到才寫腳本。新腳本要寫一句「為什麼設定做不到」。

註解：使用者 01-02「儘量不要有沒用的註解 我們都有wi紀錄了」。預設不寫。只有「拿掉後下一個人很可能改壞」才留一兩行（平台怪癖、外部規定的值、順序／安全／併發的不變式、看起來像錯其實是故意的取捨）。原因、歷史、日期、議題編號、審查經過寫在回報，不寫在程式裡。產品註解總行數只減不增，合併時由程式比對；要加一行就先刪一行沒用的。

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
