# 瀏覽器測試時好時壞的根因（#659）

這個資料夾只放證據：CI 次數、可重跑的重現、根因、建議。不改產品、不改既有測試，不接進 CI、vitest 或既有的 Playwright 設定。基準是 `a32ce904`。

## 先看：HEAD 上還在的產品錯

1. **工作知識頁卡在骨架，永遠不恢復。** 從總覽點「工作知識」，在待確認決策的第一次回答回來前剛好有一次更新（Agent 寫入、切回分頁），請求被中止，沒有人重發。使用者看到「正在載入工作知識…」一直不動，分頁列也沒有；離開再回來才會好。最小反例：`knowledge-decision-review.spec.mjs` 第一個測試。
2. **英文、寬 375 時，「Restore reminder」點不到。** 延後時間的文字較長時，按鈕被推出方框外；同一列的「Open source」整個看不到。最小反例：`attention-restore.spec.mjs` 第一個測試。
3. **焦點會跳過一列。** 完成一筆未結項後，若舊清單多畫一次，焦點落在「下一列的下一列」。最小反例：`focus-intent.spec.mjs` 第二個測試。

## 任務書問的兩個已知根因

| 已知根因 | HEAD 狀態 | 依據 |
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

「建議」欄裡，第 1、5、6 案各有一個綠色測試示範；第 2、7 案沒有實作，只是推論。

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
```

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
- **`session-editor-two-tabs` 在本機 16 次失敗 1 次**：第 9 步按下儲存後，編輯框關掉、沒有錯誤訊息，頁面仍是舊摘要，剛輸入的文字不見。沒有當時的追蹤檔，兩輪都沒重現。近 60 次 CI 沒有出現。
- `accessibility-states` 本機 16 個測試一次全過，近 60 次 CI 也沒有出現，沒有查。
- CI 產物六份只有一份能下載，其餘主機被網路設定擋下。第 1 案的順序由那一份追蹤檔證實，其他 13 次只有相同訊息。
- 第 3、4、5 案在 CI 當時的先後沒有追蹤檔；根因由重現得到相同訊息、程式差異與時間推得。
