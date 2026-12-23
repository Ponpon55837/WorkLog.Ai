# 瀏覽器測試時好時壞的根因（#659）

這個資料夾只放證據：CI 次數、可重跑的重現、根因、建議。不接進 CI、vitest 或既有的 Playwright 設定。次數與根因的基準是 `a32ce904`；之後修好的項目，現況寫在下一節，重現的宣告也改成綠色。

## 先看：現況

| 項目 | 現況 |
| --- | --- |
| 1. 工作知識頁卡在骨架 | 已修：採用「甲」，由 store 觀察自己的查詢（`composables/useStoreQuery.ts`） |
| 2. 「Restore reminder」點不到 | 已修：提醒列與專案群組列的操作區在列內換行 |
| 3. 焦點跳過一列 | 已修：`VirtualList` 外層以項目 id 當 key（清單有傳 `item-key` 時） |
| 4. 選字拖到對話框外就關閉 | 已修：按下與放開都在背景上才關閉，`UiDialog` 與命令面板共用 |
| 5. 離開總覽後側欄數字不更新 | 已修：總覽與提醒頁、總覽與知識頁清單、桌面語言與系統狀態頁各用自己的鍵 |
| 測試 `knowledge-reading`、`dashboard-insights` | 已改成不看順序。重現保留舊寫法，所以宣告仍是紅色 |

第 3 項：別處關掉前面的項目時，焦點留在原項目（`tests/e2e/outstanding-focus.spec.ts`）。

第 1、5 項修好後，`refresh-cost.spec.mjs` 量到一次通知八頁共送出 92 個、需要 92 個，沒人看卻重抓 0、少讀 0。需要的總數比下表的 97 少，因為週報只在總覽頁讀；系統狀態頁的語言另讀一次。

## 基準 `a32ce904` 上的產品錯

1. **工作知識頁卡在骨架，永遠不恢復。** 從總覽點「工作知識」，在待確認決策的第一次回答回來前剛好有一次更新（Agent 寫入、切回分頁），請求被中止，沒有人重發。使用者看到「正在載入工作知識…」一直不動，分頁列也沒有；離開再回來才會好。最小反例：`knowledge-decision-review.spec.mjs` 第一個測試。
2. **英文、寬 375 時，「Restore reminder」點不到。** 延後時間的文字較長時，按鈕被推出方框外；同一列的「Open source」整個看不到。最小反例：`attention-restore.spec.mjs` 第一個測試。
3. **焦點會跳過一列。** 完成一筆未結項後，若舊清單多畫一次，焦點落在「下一列的下一列」。最小反例：`focus-intent.spec.mjs` 第二個測試。
4. **用滑鼠選字，在對話框外放開，編輯框就關掉，剛輸入的文字不見，沒有訊息。** 最小反例：`session-editor-order.spec.mjs` 的 `repro`。
5. **離開總覽後，側欄「總覽」的數字不再隨通知更新。** 兩個查詢共用一筆快取，後來的那個把它停用了。見「三種修法」。

## 任務書問的兩個已知根因

| 已知根因 | `a32ce904` 狀態 | 依據 |
| --- | --- | --- |
| 一次性焦點意圖在清單換新前就被用掉 | **焦點不再遺失**，但落在哪一列仍看順序 | `e3adca5` 讓意圖保留到使用者接手；`focus-intent` 實測：留在清單內 10/10，跳過一列 10/10 |
| 失效中止進行中的請求，沒有發出取代的請求 | **只修了一部分** | `e3adca5` 的 `queryAnswer` 保護明確等待回答的載入；靠 `enabled` 觸發、觀察者已卸載的查詢沒有保護，`knowledge-decision-review` 10/10 卡住 |

## 次數

最近 60 次 CI（2026-12-20T22:08Z 到 2026-12-23T05:37Z）：失敗 32、成功 15、取消 11、進行中 2。逐筆資料（工作、版本、瀏覽器、訊息）在 `history.json`。

| 測試 | 重試才過 | 失敗 | 瀏覽器 | 訊息 |
| --- | --- | --- | --- | --- |
| `knowledge-reading` shows staleness not checked… | 14 | 0 | Firefox 8、WebKit 5、Chromium 1 | `route.fulfill: Route is already handled!` |
| `knowledge-decision-review` opens the decisions tab… | 2 | 0 | Chromium | 找不到「待確認決策」分頁 |
| `work-intelligence` 未結項批次（兩個測試，同一處） | 0 | 2 | Chromium | `Clicking the checkbox did not change its state` |
| `work-intelligence` edits in-progress verification… | 0 | 1 | WebKit | 報告筆數 0，預期大於 0 |
| `dashboard-insights` weekly insights distinguish… | 1 | 0 | Firefox | 等「重試」按鈕 30 秒逾時 |
| `keyboard-layers` Esc reaches the dialog… | 1 | 0 | WebKit | 面板沒有焦點 |

`work-intelligence` 那一組設定為依序執行、不重試，所以一次就讓整輪變紅，後面的測試都不跑。另有三個工作在跑測試前就失敗（安裝瀏覽器逾時），不算測試。

## 每個案例

| # | 測試 | 決定紅綠的順序 | 分類 | 紅 / 對照 | 建議（結果不再取決於順序） |
| --- | --- | --- | --- | --- | --- |
| 1 | `knowledge-reading` | 呼叫 `unrouteAll({behavior:"wait"})` 時有兩個以上處理函式在跑，而且先後結束。先結束的那個關掉攔截，還沒答的請求被自動放行，慢的再回答就丟錯 | 測試，使用者看不到 | 10/10、對照 20/20（Firefox、WebKit 各 5/5、10/10） | 不拆攔截；處理函式看一個旗標，之後的請求原樣放行 |
| 2 | `knowledge-decision-review` | 查詢由別頁的元件先建立，離開那頁後沒有觀察者；失效落在第一次回答回來之前 | **產品錯** | 10/10、20/20 | 觀察者屬於 app 而不是第一個用到的元件，使「啟用 ⟹ 失效後必有取代的請求」 |
| 3 | `work-intelligence` 核取方塊 | 舊版把 `loading` 放進 `:disabled`；背景更新落在「可以點」的檢查與按下之間，按下時剛好停用 | **產品錯，`5904c53` 已修** | 10/10、20/20 | 已做到：背景讀取不影響能不能點 |
| 4 | `work-intelligence` 報告 | 寫入與讀取之間跨過午夜，讀的是新一天的「今天」 | 測試，`cb7e9ba` 已修 | 10/10、20/20 | 已做到：讀 Session 自己的日期 |
| 5 | `dashboard-insights` | 假回應改成正常後，自動更新比點擊先完成，「重試」已經消失 | 測試等錯東西 | 10/10、10/10 | 斷言「恢復成空狀態」，按鈕還在才點 |
| 6 | `attention` en-US 375 | 不是順序：操作區不換行，按鈕中心超出方框就點不到；字型與日期長度決定 | **產品錯** | 5/5、5/5 | 操作區在列內換行，寬度就與文字長度無關 |
| 7 | 焦點意圖 | 寫入後舊的列又畫一次；清單以位置當 key，元素與焦點一起讓給後一列 | **產品錯（輕微）** | 10/10、10/10 | 清單的列以項目 id 當 key |

使用者看到什麼：第 2 案見上；第 3 案是勾選後沒反應、要再點一次；第 6 案是手機寬度下無法恢復提醒；第 7 案是鍵盤使用者接著按 Enter，可能處理到隔一筆的項目。

第 2 案的範圍不只這一頁。實測從總覽到知識頁再回到各頁後，知識清單、慣例、候選、報告、彙整、圖譜、用量、Agent 讀取、活動等查詢都是「啟用但沒有觀察者」：Agent 的寫入不會更新畫面，第一次載入中遇到更新就會卡住。

「建議」欄裡，第 1、5、6 案各有一個綠色測試示範；第 2 案見「三種修法」；第 7 案沒有實作，只是推論。

## 三種修法（第 2 案）

這一節的「現在」與數字都是基準 `a32ce904`。後來採用甲，並補上甲修不到的共用鍵與沒關的候選清單。

根因：`useQuery` 以當下的元件為觀察者，而 store 由第一個用到它的元件建立。`variants.mjs` 在建置時換掉 `useQuery`／`defineStore` 的來源，產品檔案一個都沒改。

量法（`refresh-cost.spec.mjs`）：從總覽巡完八頁、開過三筆 Session，再回到每一頁各送一次通知。同一頁在新分頁直接開啟時讀的請求當作「需要」。下表是八頁加總，每案兩次結果相同。

| 做法 | 第一個反例 | 八頁共送出 | 少讀（該更新而沒更新） | 沒人看卻重抓 | 要改的檔案 | store 對外介面 |
| --- | --- | --- | --- | --- | --- | --- |
| 現在 | 紅 10/10 | 86 | 18 | 每次 1 個 | － | － |
| 甲 `store` | 綠 10/10 | 102 | 2 | 每次 1 個 | 新增 1，改 31 個檔案的匯入 | 不變 |
| 乙 `component` | 綠 10/10 | 102 | 2 | 每次 1 個 | 新增 1，改同樣 31 個；其中 30 個 store 還要換 `defineStore` | 型別不變；但在元件裡呼叫就等於登記 |
| 丙 `refetch-all` | 綠 10/10 | 不能用 | － | － | 1 | 不變 |

需要的總數是 97。每頁一次通知平均從 10.8 個變成 12.8 個，多出的 16 個全是現在漏掉的。

- **建議甲。** 結果和乙一樣，但簡單得多。包裝只有一行：`defineQuery(() => useQuery(options))()`，在 store 裡呼叫時由 store 的範圍當觀察者。
- **甲沒有變成「永遠重抓」，是因為各頁離開時已經把 `enabled` 關掉。** 新 store 若忘了關就會一直重抓，所以不變式是「看不到就停用」。唯一沒關的是知識候選清單（`candidatesEnabled` 只開不關），今天就已經每次多抓一個。
- **乙省不下那一個請求**：對話框層從頭到尾掛著，也用同一個 store，所以仍算有人在看。它還要處理 store 互相引用。
- **丙（更簡單的做法）：沒有。** 試過只改一行，讓通知連沒有觀察者的查詢也重抓。查詢函式讀的是「現在選的 Session」，重跑舊的鍵就把目前這筆寫進別筆的快取（實測 3 筆），之後 Session 關不掉。
- **回到舊頁時資料是最新的**，四種做法都是：回頁時 `enabled` 由關變開，會重讀。現在的錯只發生在「停在頁面上時來了通知」。例外是下一點。
- **甲、乙都修不到的 2 個**：總覽 store 與提醒 store 共用同一筆快取，總覽與知識頁清單也是。1.4.9 一筆快取只記最後一個使用者的 `enabled`，離開頁面時停用，連帶停掉還在看的那個。套件 2.0.1（#697）、2.0.3（#706）改成逐一計算；沒有試升級。只靠現有版本，就讓兩者用不同的鍵。

回歸（把修法套進既有測試，沒有改測試）：單元測試 802 個，甲、乙全過。瀏覽器測試（Chromium）294 個，甲、乙沒有多出任何失敗。現在的版本在這台機器上也失敗同樣三個：兩個是第 6 案，另一個是 `work-intelligence` 的「shows outstanding-item loading, empty, and error states」（等一個只出現 250 毫秒的載入畫面，沒有往下查）。

**官方說法。** 文件警告：[「Most of the time, it's a bad idea to consume a query within a store, as it will make the query _immortal_」](https://github.com/posva/pinia-colada/blob/main/docs/guide/queries.md)，並建議用 `enabled` 暫停。這個專案已經這樣做，所以甲的代價有限。[`defineQuery`](https://github.com/posva/pinia-colada/blob/main/docs/advanced/reusable-queries.md) 是官方的共用做法；在另一個 `defineQuery` 的 setup 裡第一次呼叫會壞掉（[#689](https://github.com/posva/pinia-colada/issues/689)）。文件沒有寫「觀察者是第一個元件」，那是讀原始碼得到的。

## 兩個分頁編輯同一筆 Session

`session-editor-order.spec.mjs` 用閘門排「儲存、另一方的更新通知、重新載入」的全部六種先後。開始前有一次讀取卡在半路，拿的是舊資料。

| 先後 | 結果 |
| --- | --- |
| 儲存→通知→載入、儲存→載入→通知 | 各 10/10 沒有遺失 |
| 通知→儲存→載入、通知→載入→儲存 | 各 10/10 沒有遺失 |
| 載入→儲存→通知、載入→通知→儲存 | 各 10/10 沒有遺失 |

每次都是：儲存被拒、顯示說明、輸入的文字還在欄位裡、再存一次就成功。原測試開追蹤檔、同時跑別的測試當負載，再跑 20 次也全過。**所以當時那一次沒有重現，這三件事的先後不是原因。**

找到另一條確定會遺失的路：在欄位裡按下滑鼠、拖到框外放開，瀏覽器把點擊算在兩者的共同外層，也就是背景，`UiDialog` 的 `@click.self` 就關掉對話框（10/10；在框內放開 10/10 正常）。所有用 `UiDialog` 的表單共用這段程式（讀碼）。建議：按下與放開都在背景上才關閉。畫面結果和那一次失敗相同（關閉、沒有訊息、文字不見），但沒有證據說那一次就是它：測試沒有拖曳。

## 怎麼跑

先 `pnpm install --frozen-lockfile`、`pnpm build`，在儲存庫根目錄執行：

```sh
node docs/experiments/exit-e2e-flaky/run.mjs --case knowledge-reading --repeat 10
node docs/experiments/exit-e2e-flaky/run.mjs --case knowledge-reading --repeat 5 --browser firefox
node docs/experiments/exit-e2e-flaky/run.mjs --case knowledge-decision-review --repeat 10
node docs/experiments/exit-e2e-flaky/run.mjs --case outstanding-checkbox --repeat 10
node docs/experiments/exit-e2e-flaky/run.mjs --case report-midnight --repeat 10
node docs/experiments/exit-e2e-flaky/run.mjs --case dashboard-insights --repeat 10
node docs/experiments/exit-e2e-flaky/run.mjs --case attention-restore
node docs/experiments/exit-e2e-flaky/run.mjs --case focus-intent --repeat 10
node docs/experiments/exit-e2e-flaky/run.mjs --case session-editor-order --repeat 3
node docs/experiments/exit-e2e-flaky/run.mjs --case knowledge-decision-review --repeat 10 --variant store
node docs/experiments/exit-e2e-flaky/run.mjs --case refresh-cost --repeat 1 --variant store
```

`--variant` 可用 `head`、`store`、`component`、`refetch-all`，會先把網頁建置到暫存資料夾。`EXIT_FLAKY_VERBOSE=1` 會列出是哪些請求。

結束碼：0 每次都和宣告的一樣、1 有一次不一樣、2 腳本自己失敗或超過 52 秒（印出卡在哪一步）。紅色測試必須以 CI 上那句訊息失敗才算數；重現自己的步驟逾時不算。同時最多跑兩個，四核心跑三個會逾時。

- 每次執行自己開伺服器、暫存資料庫與空的家目錄，結束時刪掉。
- 順序用閘門控制，不用固定延遲。`document` 的 `visibilitychange` 與伺服器通知走同一個失效函式，用它代替通知。
- 除第 1 案外都讓 `/api/events` 懸著不答。沒有這樣做時，別的測試寫入造成的真通知曾讓第 2 案的對照組失敗一次（1/10），也就是 CI 上的同一件事自然發生。
- 第 3 案在瀏覽器收到的程式裡放回舊條件；程式形狀變了就直接失敗，不會靜靜變綠。
- 第 6 案看字型，換一台機器可能不紅。

## CI 記錄怎麼來

```sh
R=repos/<owner>/<repo>
gh api "$R/actions/workflows/364888392/runs?per_page=60&page=1" > ci/runs.json
gh api "$R/actions/runs/<run>/jobs?filter=all&per_page=100" > ci/jobs/<run>.json
gh api "$R/actions/jobs/<job>/logs" > ci/logs/<job>.log
node docs/experiments/exit-e2e-flaky/history.mjs --logs ci > docs/experiments/exit-e2e-flaky/history.json
```

只讀 Playwright 自己在最後列出的 `flaky` 與 `failed` 名單，不靠搜尋字串猜。

## 前例

- **Pinia Colada 原始碼**（`query-store.ts`）：`invalidateQueries` 寫明「使符合的查詢失效並取消，再重抓活躍的」。借：失效的規則本來就只保證活躍的查詢，所以要修的是「誰在觀察」。不借：`refetchActive: "all"`，那會連沒人看的查詢也重抓。沒找到相同的 issue（只看了標題）。
- **Playwright**：型別檔對 `unrouteAll` 的 `wait` 只說等處理函式結束，沒說其他請求會先被放行。借：以網頁優先的斷言等結果。不借：重試，它只會把第 2 案藏起來。官網打不開，只看搜尋摘要。
- **Google Testing Blog**：打不開，只看搜尋摘要（並行、未定義行為、第三方、基礎設施）。借：把環境和測試分開。不借：它的分類沒有「產品真的有錯」，這裡七個案例有四個是。

## 未查

- **`keyboard-layers`（WebKit）沒有穩定重現。** 三輪約 170 次只看到一次：面板拿到焦點 5 毫秒後，對話框裡帶 `autofocus` 的輸入框又把焦點拿回去。記呼叫堆疊的兩輪都沒再發生，不知道是誰呼叫的。
- **`session-editor-two-tabs` 那一次失敗的原因。** 本機共 55 次只失敗 1 次，那次沒有追蹤檔。已排除的先後見上。
- 沒有試升級 Pinia Colada 2.x。
- `accessibility-states` 本機 16 個測試一次全過，近 60 次 CI 也沒有出現，沒有查。
- CI 產物六份只有一份能下載，其餘主機被網路設定擋下。第 1 案的順序由那一份追蹤檔證實，其他 13 次只有相同訊息。
- 第 3、4、5 案在 CI 當時的先後沒有追蹤檔；根因由重現得到相同訊息、程式差異與時間推得。
