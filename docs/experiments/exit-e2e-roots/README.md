# 三個偶爾失敗的瀏覽器測試：根因（#659）

這個資料夾只放證據：重現、根因、建議的修法、改好後的測試（patch）。不接進 CI、vitest 或既有的 Playwright 設定，也不改產品與 `tests/`。

- 起始 SHA：`08266c76c53cb6ac4bc4d51221c9b667dc0d1022`
- 問題：下列測試為什麼偶爾失敗，是產品錯、測試的假設錯，還是環境？怎麼改才不再取決於快慢？

## 結論

| 測試 | 分類 | 根因 | 重現（壓力下） | 修好後（同樣壓力） |
| --- | --- | --- | --- | --- |
| `keyboard-layers` Esc reaches…（WebKit） | **產品錯** | 對話框的欄位同時用原生 `autofocus` 與程式聚焦。WebKit 在下一次畫面更新時才執行原生的那次，把已經移走的焦點搶回來 | 200/200 紅 | 0/200 紅 |
| `session-editor-two-tabs` | **產品錯** | 保存後的重讀被「這次保存自己的通知」中止，編輯器仍照樣關閉；再打開用的是舊版本號，下一次保存被當成別人改過（409） | 40/40 紅 | 0/210 紅 |
| `work-intelligence` shows stale MCP… | 測試的假設錯，**而且紅的不是出錯的那個測試** | 前一個測試（guides first-run…）結束時，攔截函式還在讀伺服器；Playwright 把這個錯算在下一個測試 | 2/4 紅 | 0/4 紅 |
| `work-intelligence` loading, empty, and error | 測試的假設錯 | 載入畫面只留 250 毫秒，用輪詢去看；畫面晚一點畫出來就錯過 | 27/36 紅 | 0/210 紅 |

前兩個是使用者會遇到的錯，**建議改產品，不要改測試**。後兩個的測試改法在 `tests.patch`。

## 做法

`run.mjs` 每次跑一個案例：在暫存資料夾做一份 `tests` 的副本（其餘用連結），需要時套用 `tests.patch`、在伺服器加上固定的延遲、或把 `apps/web` 以改過的來源重新建置。然後用儲存庫自己的 Playwright 設定重複跑，拿實際結果與案例的宣告比對。

| 檔案 | 內容 |
| --- | --- |
| `run.mjs` | 案例、宣告、判定。離開碼：0 符合宣告、1 不符、2 腳本自己失敗 |
| `tree.mjs` | 暫存副本與延遲規則 |
| `variants.mjs` | 修法、錯的修法、故意弄壞的產品 |
| `roots.spec.mjs` | 兩個產品錯的最小重現，先後用關卡固定，不靠時間 |
| `tests.patch` | 建議的測試改法（`git apply docs/experiments/exit-e2e-roots/tests.patch`） |
| `suite.config.mjs` | 沿用 `playwright.config.ts`，只換路徑與連接埠 |

```sh
pnpm build
node docs/experiments/exit-e2e-roots/run.mjs --list
node docs/experiments/exit-e2e-roots/run.mjs --case focus-app
node docs/experiments/exit-e2e-roots/run.mjs --case loading-patched --shards 3 --rounds 70 --limit 1500
```

`--shards` 是同時跑幾個瀏覽器（各有自己的伺服器與資料庫），`--rounds` 是每個跑幾輪。預設值一分鐘左右跑完；上面最後一行是表裡 200 輪以上的跑法。

**真值怎麼來。** 判定不問「有沒有等夠久」，而是看與修法無關的事實：

- 焦點：`document.activeElement` 是不是程式最後一次放的那個元素。最小頁面沒有任何產品程式，只有兩個輸入框。
- 版本：整段過程只有一個分頁在寫，所以伺服器回 409 必定是誤判。
- 錯怪：延遲只加在前一個測試用的 `/api/dashboard`；被怪的測試不讀它的結果。
- 載入：伺服器還沒回答時，畫面必須顯示載入中；故意拿掉載入畫面的產品要變紅。

## 每個案例

### 1. `keyboard-layers`：焦點被搶回去（產品錯）

`RecordVoidDialog` 的欄位有 `autofocus`，`useFocusTrap.ts:106` 也找 `[autofocus]` 並自己聚焦。實際順序：

1. 對話框出現，`useFocusTrap` 聚焦輸入框。
2. 使用者按 Tab 或 `j`，焦點移到別處。
3. WebKit 在下一次畫面更新（本機量到 2–50 毫秒後）執行原生 `autofocus`，焦點回到輸入框。

測試在第 3 步之後看焦點，就會得到「面板沒有焦點」。每份文件只有第一次會這樣，所以一次載入裡只有第一個對話框會出事。

最小反例（`minimal`，沒有產品程式）：插入 `<input autofocus>`、聚焦它、再聚焦另一個，等兩個畫面。

| 瀏覽器 | 有原生屬性 | 沒有原生屬性 |
| --- | --- | --- |
| WebKit | 200/200 紅 | 0/40 紅 |
| Firefox（兩種合計） | 0/40 紅 | 同左 |
| Chromium（兩種合計） | 0/40 紅 | 同左 |

Firefox、Chromium 發現已經有焦點就放棄原生的那次，所以只有 WebKit 出事。原本的測試不加壓力、只限制 CPU 時，240 輪失敗 1 輪，訊息與 CI 相同（`expect(panel).toBeFocused()`）。

使用者看到什麼：在 Safari 打開第一個對話框後馬上按 Tab，焦點跳回第一欄，接著打的字進錯欄位。

**修法**：不輸出原生屬性，改用只有程式認得的 `data-autofocus`。這樣聚焦只有一個來源。不要用「延後聚焦」或「再聚焦一次」：那仍是兩個來源在比快慢。

### 2. `session-editor-two-tabs`：自己的保存被當成別人的（產品錯）

實際順序（`reopen-app` 用關卡固定）：

1. `PUT …/edits` 成功，伺服器的版本號加一。
2. 頁面重讀 `GET /api/sessions/:id`。
3. 同一次寫入的通知（SSE）到達，`invalidateActiveQueries` 中止第 2 步，另發一個。
4. `stores/sessions.ts` 的 `Promise.allSettled` 把「被中止」當成「完成」，編輯器關閉。
5. 使用者再打開編輯器；第 3 步的重讀還沒回來，拿到的是舊的 `writeRevision`。
6. 再保存：帶舊版本號，伺服器回 409，畫面說「別處改過」。

不加壓力時本機 40 輪失敗 1 輪，另一次跑完的 56 輪沒有失敗。把 `GET` 延遲 150 毫秒後，原本的測試 10/45 紅。

紅的訊息有兩種，都是編輯器開在舊內容上：編輯器沒有關（上面的 409），或是別人只改了檔案清單，自己打的字卻被當成衝突擱置（測試第 9 步）。修好後 210 輪兩種都沒有出現。

使用者看到什麼：保存後立刻再打開、再改、再保存，被告知有別人改過，剛輸入的內容被擱置，但其實沒有別人。

**修法**：保存的回答已經帶著新的 Session（`result.session`），在關閉編輯器前寫進快取。之後的重讀被中止幾次都無所謂。不變式：

> 快取的 `writeRevision` ≥ 自己最後一次成功保存的回答裡的 `writeRevision`

錯的修法 `saved-stale` 在同一個地方寫快取，但保留舊版本號：10/10 紅。

先前的報告（`exit-e2e-flaky`）記的是另一種症狀：編輯器關了、沒有訊息。**這種症狀沒有重現。**

### 3. `shows stale MCP…`：紅的是下一個測試（測試假設錯）

前一個測試 `guides first-run…` 的最後一步是「重新整理後，沒有引導清單」。這個斷言在頁面還沒拿到資料時就成立，所以測試結束時 `/api/dashboard` 的攔截函式還在 `route.fetch()`。測試結束使它丟錯，Playwright 把錯記在當時正在跑的下一個測試，也就是 `shows stale MCP…`。

把 `/api/dashboard` 延遲 600 毫秒、兩個測試照順序跑兩次：4 個結果裡 2 個紅，紅的都是 `shows stale MCP…`。

`shows stale MCP…` 自己也有同樣的漏洞：按一次更新會送兩個 `/api/system/status`，畫面用第一個回答就通過，第二個還在讀。單獨重複跑 96/210 紅；一輪漏掉的請求只會弄壞下一輪，所以上限是一半。

**修法**（`tests.patch`）：攔截函式不讀伺服器。真實的回答在開頁面之前用 `request` 讀一次，函式只從變數組出回答，因此沒有「還在讀」這個狀態。`guides first-run…` 另外先等標題的專案數出現，再斷言清單不存在。

原本那個斷言還有一個問題：**產品壞了它也通過**。讓引導清單永遠顯示，原測試沒有一輪因此變紅（2/4 紅，紅的都是漏掉的請求）；改過的 4/4 紅。

### 4. `loading, empty, and error states`：載入畫面太短（測試假設錯）

測試讓伺服器晚 250 毫秒回答，再用輪詢找載入畫面。Playwright 大約在 0、100、350、850、1850 毫秒各看一次，250 毫秒的畫面可以整段落在兩次之間。頁面程式晚 950 毫秒載到時：27/36 紅。不是每輪都紅，因為要看畫面落在哪兩次輪詢之間。

**修法**（`tests.patch`）：伺服器等到「已經看到載入畫面」才回答。先後由關卡決定，機器多慢都一樣，也不用固定的等待。產品不顯示載入畫面時：4/4 紅。

## 量測

次數是「紅的輪數／總輪數」。每一輪都是完整的瀏覽器測試。環境：4 核、15 GB 的雲端容器；Node 26.15.1；Playwright 1.64.1；WebKit 2370、Firefox 1555、Chromium headless shell 1243。

| 案例 | 紅／總數 | 瀏覽器數×輪數 |
| --- | --- | --- |
| `focus-minimal` | 200/200 | WebKit，2×100 |
| `focus-minimal-no-attribute` | 0/40 | WebKit，2×20 |
| `focus-minimal-firefox` | 0/40 | Firefox，2×20 |
| `focus-minimal-chromium` | 0/40 | Chromium，2×20 |
| `focus-app` | 200/200 | WebKit，2×100 |
| `focus-app-chromium` | 0/20 | Chromium，2×10 |
| `focus-app-repaired` | 0/200 | WebKit，2×100 |
| `focus-suite-repaired` | 0/40 | WebKit，2×5，每輪四個測試 |
| `reopen-app` | 40/40 | 2×20 |
| `reopen-app-repaired` | 0/210 | 3×70 |
| `reopen-app-wrong-repair` | 10/10 | 2×5 |
| `reopen-suite` | 10/45 | 3×15，讀取延遲 150 毫秒 |
| `reopen-suite-repaired` | 0/210 | 3×70，同上 |
| `loading` | 27/36 | 3×12，頁面程式延遲 950 毫秒 |
| `loading-patched` | 0/210 | 3×70，同上 |
| `loading-patched-broken-app` | 4/4 | 2×2 |
| `status-blamed` | 2/4 | 2×1，兩個測試照順序；延遲 600 毫秒 |
| `status-blamed-patched` | 0/4 | 同上 |
| `first-run` | 4/8 | 2×4，延遲 600 毫秒 |
| `first-run-patched` | 0/45 | 3×15，同上 |
| `first-run-broken-app` | 2/4 | 2×2，同上 |
| `first-run-patched-broken-app` | 4/4 | 2×2 |
| `status` | 96/210 | 3×70，第二個請求延遲 500 毫秒 |
| `status-patched` | 0/210 | 3×70，同上 |
| `status-patched-broken-app` | 4/4 | 2×2 |
| `same-git-source` | 0/10 | 兩個測試，1×5；另有兩次各 20 個也是 0 |
| `same-outstanding-focus` | 0/20 | 兩個測試，1×10 |
| `same-report-presentation` | 0/20 | 兩個測試，1×10 |
| `same-insights-loading` | 0/10 | 1×10；另有兩次共 30 輪也是 0 |

`first-run`、`status` 這類「漏給下一輪」的案例，紅的上限是一半。秒數含建置，只供估計，不是產品的速度。

CI 紀錄：2026-12-08T15:45Z 到 2026-12-24T07:50Z 共 267 次執行、945 份瀏覽器測試紀錄，去掉內容相同的剩 785 份。

| 測試 | 紅的紀錄 | 跑過它的紀錄 |
| --- | --- | --- |
| `keyboard-layers` Esc reaches…（WebKit） | 2 | 約 31 |
| `session-editor-two-tabs` | 0 | 76 |
| shows stale MCP… | 0 | 262 |
| loading, empty, and error | 0 | 262 |

## 錯版會變紅

| 弄壞什麼 | 案例 | 結果 |
| --- | --- | --- |
| 保留原生 `autofocus` | `focus-app` | 200/200 紅 |
| 保存後寫快取，但留舊版本號 | `reopen-app-wrong-repair` | 10/10 紅 |
| 載入畫面拿掉 | `loading-patched-broken-app` | 4/4 紅 |
| 引導清單永遠顯示 | `first-run-patched-broken-app` | 4/4 紅 |
| 更新按鈕沒作用 | `status-patched-broken-app` | 4/4 紅 |

## 同類

### 產品：原生 `autofocus`

`git grep -nE "\bautofocus\b" -- apps/web/src`。所有欄位都經過 `UiTextInput`、`UiTextarea` 或 `UiConfirmHost` 輸出，所以下面的修法一次涵蓋全部對話框。

### 產品：保存後用舊版本號

`git grep -nE "baseVersion|writeRevision|expectedRevision" -- apps/web/src`。同樣是「帶版本號寫入，之後只靠重讀換成新版」的有三處，**只讀過程式，沒有重現**：

- `stores/report-presentation.ts`（`mutation.onSuccess`）與 `SynthesisPresentation.vue:65`、`ReportBlockEditor.vue:144`
- `stores/knowledge-pages.ts`（`invalidatePages`）與 `KnowledgePageEditorDialog.vue:358`
- `stores/attention.ts:91` 與 `AttentionBox.vue:192`

`stores/projects.ts:131` 已經處理過同一件事：重讀失敗時把回答蓋上去。

### 測試：攔截函式會讀伺服器，結束時沒有等它

`git grep -n "route.fetch()" -- tests/e2e`。

| 位置 | 同樣壓力下 |
| --- | --- |
| `project-git-source.spec.ts:242`、`:344` | 沒有紅。最後的斷言需要最後那個回答，沒有多出來的請求 |
| `outstanding-focus.spec.ts:44` | 沒有紅，理由相同 |
| `report-presentation.spec.ts:380` | 沒有紅，理由相同 |
| `work-intelligence.spec.ts:1232`、`:1406`（結束前沒有等處理函式） | 沒有跑 |

這些目前靠「剛好只有一個請求」才安全；頁面多送一個重讀就會漏給下一個測試。不必現在改，新寫的測試照 `tests.patch` 的寫法即可。

### 測試：只留一小段時間的畫面

`git grep -nE "waitForTimeout|setTimeout\(resolve" -- tests/e2e`。同樣寫法只有 `dashboard-insights.spec.ts:72`（500 毫秒）。頁面程式延遲 0.8–1.4 秒時 40 輪沒有紅。輪詢最長的間隔是一秒，500 毫秒仍可能整段落空，所以仍建議換成同樣的關卡。

### 測試：剛重新整理就斷言「不存在」

這種斷言在畫面還沒載入時就通過。`git grep -nE "toHaveCount\(0\)" -- tests/e2e` 逐一看前一步後，還沒有先等到資料的有：

- `work-intelligence.spec.ts:1322`（下一步等到列之後沒有再看一次）
- `work-intelligence.spec.ts:2524`、`:2563`（作廢、刪除後列表沒有那一列）
- `work-intelligence.spec.ts:4435`（手機寬度的知識清單）

它們不會偶爾變紅，問題相反：**產品壞了也可能是綠的**。這四處只讀過，沒有用弄壞的產品試。

## 給實作者的清單

### 產品

| 檔案 | 改什麼 |
| --- | --- |
| `apps/web/src/components/ui/UiTextInput.vue`、`UiTextarea.vue` | `:autofocus` 改成 `:data-autofocus="autofocus \|\| undefined"`。屬性名 `autofocus`（prop）不變，呼叫端不用改 |
| `apps/web/src/components/ui/UiConfirmHost.vue` | `<UiButton autofocus` 改成 `<UiButton data-autofocus` |
| `apps/web/src/composables/useFocusTrap.ts`（`activate`） | 選擇器改成 `[data-autofocus]` |
| `apps/web/src/stores/sessions.ts`（`saveSessionEditsMutation.onSuccess`） | 失效之前，把 `result.session` 併入 `queryKeys.sessions.detail` 的快取 |

`variants.mjs` 的 `autofocus-marker`、`saved-version` 是可直接對照的完整改法。

`UiShowcaseView` 的展示欄位不在對話框裡，改了之後不會自動聚焦；要保留就自己呼叫 `focus()`。

### 測試

套用 `tests.patch`：只動 `tests/e2e/work-intelligence.spec.ts` 的三個測試。

### 會踩到的

- `tests/web/components/knowledge-editor-dialog.test.ts:65-66,83-84` 檢查 HTML 裡有沒有 `autofocus` 字樣。`data-autofocus` 也含這個字，所以照樣通過；建議改成檢查 `data-autofocus`。
- 沒有要改的登記檔、欄位或 migration。

### 必測

1. WebKit：打開第一個對話框後，同一個畫面內移走焦點，焦點留在新位置（照 `roots.spec.mjs` 的 `app: focus…`）。
2. 每個有起始欄位的對話框，打開後焦點仍在那一欄。
3. 保存後的重讀被中止時，再打開、再保存會成功（照 `app: the editor…`）。
4. 真的有另一個分頁改過時，仍然要顯示衝突（既有的 `session-editor-two-tabs`）。

## 沒有證明的

- `session-editor-two-tabs` 先前那種「關了、沒有訊息」的症狀沒有重現。它可能是後來已修掉的「點背景就關閉」，這只是推論。
- 後兩個測試在 CI 紀錄裡沒有紅過，也沒有拿到當初失敗的紀錄。重現的是同一個測試、可以造成失敗的先後，不能證明當初就是它。
- 「負載高」用固定的延遲代替，不是真的把 CPU 用滿。
- Chromium 是 headless shell 1243，CI 用 1248。用完整的 Chrome 跑兩個分頁的測試會每次都紅，因為背景分頁的畫面更新被降到每秒一次；那是環境，沒有算進來。
- 只有 Linux 的 WebKit，沒有在 macOS 的 Safari 上試。
- 兩個產品修法一起套在暫存副本上，網頁單元測試 816 個與型別檢查都通過；完整的瀏覽器測試沒有跑。
- `tests.patch` 只跑了被改的三個測試，沒有跑整份 `work-intelligence.spec.ts`。
