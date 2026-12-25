# 任務：網頁：日期快選跨午夜、命令選單換詞後按 Enter（#628、#629，雲端）

輪次：w1-web-input 第 1 輪｜產品改動：有

不變式範圍：單點（兩個元件的輸入行為；網址、查詢與後端不變）

共用狀態：無（只有瀏覽器分頁內的狀態；沒有跨行程或跨分頁共用）

欄位讀者：不增減資料欄位；元件的使用者用 `git grep -nE "UiDateRangeMenu|useCommandPaletteStore|SELECT \\*" -- apps/web/src tests` 核對

基準：2f5c64f963bdede52e8a00074f71c10a40d1add1
分支：claude/w1-web-input（從 origin/claude/exit-p2-b3-r1 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上逐條重現 issue 的現象；重現不了就停下回報。設計原文寫在較早的版本上，和現在的程式或下面的裁定不一致時，以現在的程式與裁定為準，並在回報列出每一處不一致。

### #628 驗收清單
- [ ] 分頁維持開啟，跨午夜或跨月後重新點選快選時，四種區間都以點選當下的本地日期計算，網址與列表結果一致。
- [ ] 選單本身留開跨午夜時，點選快選也使用新日期。
- [ ] 已套用的固定日期和直接開啟的 `from`／`to` 連結維持原區間；重新點選相對日期才更新。
- [ ] 用固定瀏覽器時鐘測工作歷程，並覆蓋同元件的未結項來源日期篩選。

### #628 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 建議做法（設計草稿，基準 `2ab4231d`）

##### 根因

`components/ui/UiDateRangeMenu.vue:43-64` 的 `presets` 是 `computed`，在裡面呼叫 `new Date()`（`:47`）並把四個區間算成字串存起來。這個 computed 的響應式相依只有 `props.selectionMode`、`props.allowAllDates` 與語系，時間不是相依，所以第一次計算後就一直沿用快取。

快取不會因為關閉選單而釋放：`activePreset`（`:66-68`）和 `triggerText`（`:70-78`）在觸發按鈕上持續讀取 `presets`，元件只要還掛著就不會重算。按下快選時 `choosePreset(preset.range)`（`:111-115`、範本 `:167`）送出的就是前一天算好的區間。

同一個檔案還有兩處相同的寫法：

- `days` 裡的 `today`（`:86`）：跨午夜後月曆上的「今天」外框仍在前一天。
- `watch(open)`（`:133-138`）有重新取 `new Date()`，但只用來決定顯示哪個月份，沒有影響 `presets`。

受影響的呼叫端是 `views/SessionsView.vue:352` 與 `components/domain/OutstandingItemsBox.vue:319`。`ReportsView.vue:62-75` 的兩個用法分別是 `allow-all-dates=false` 的自訂區間與 `selection-mode="single"`，前者同樣有快選，後者沒有。

##### 修法

1. **區間在點選當下計算**：`presets` 只保留 `key` 與 `label`。新增純函式 `datePresetRange(key, now: Date): DateRange`，放在 `utils/format.ts` 或新檔 `utils/date-presets.ts`。`choosePreset(key)` 呼叫 `datePresetRange(key, new Date())`。選單留開跨午夜時也會是正確日期。
2. **顯示用的「今天」改成會更新的 ref**：新增 `composables/useLocalToday.ts`，回傳 `today: Ref<string>`（`YYYY-MM-DD`，本地日期）。更新時機有三個：
   - 排一個到下一個本地午夜的 `setTimeout`，到期後更新並重排。
   - `visibilitychange` 回到可見與 `window` 的 `focus`（休眠或背景分頁的計時器不可靠）。
   - 提供 `refresh()`，元件在 `open` 變成 `true` 時呼叫。
   每個元件實例各自建立與清除，不做模組層級的單例。
3. `activePreset` 改用 `datePresetRange(key, 由 today 還原的 Date)` 比對；`days` 的 `today` 改讀同一個 ref。跨午夜後，網址仍是前一天的固定區間，按鈕文字會從「今天」變成「昨天」或具體日期，這符合驗收第三點（固定日期維持原區間）。
4. 不改動 `model`、網址與查詢行為。已套用的 `from`／`to` 完全不動。

`useLocalToday` 之後也能給 #569（相對日期檢視）與 #570（複查日期到期）使用。

#### 影響範圍

- `apps/web/src/components/ui/UiDateRangeMenu.vue`
- 新增 apps/web/src/composables/useLocalToday.ts（新檔）、apps/web/src/utils/date-presets.ts（新檔）（或併入 `format.ts`）
- 測試：`tests/web/utils`、`tests/web/composables`、`tests/web/components/filter-controls.test.ts`、`tests/e2e/work-intelligence.spec.ts`
- 文件不需要改（行為回到文件描述的樣子）

#### 測試與驗證方式

- 單元（純函式）：`datePresetRange` 在月底、月初、年底、閏年 2 月 29 日的四種快選結果。
- 單元（composable，fake timers）：23:55 建立，推進到 00:10 後 `today` 更新；模擬 `visibilitychange` 也會更新；卸載後計時器與監聽都移除。
- 單元（元件）：23:55 掛載，時間推到隔日 00:10，再點四個快選，`update:modelValue` 是 issue 表格右欄的值。另測選單一直開著跨午夜後點選。
- e2e：`page.clock.install` 設在 2026-11-30 23:55（`timezoneId: "Asia/Taipei"`），開關一次選單，`page.clock.setFixedTime` 到 12 月 1 日 00:10。逐一點四個快選，檢查網址的 `from`／`to` 與清單內容。同一支測試覆蓋未結項的來源日期篩選（網址 `itemFrom`／`itemTo`）。再加兩個情況：直接開啟帶 `from`／`to` 的連結後跨午夜，區間不變；跨月（11 月 30 日 → 12 月 1 日的「本月」）。
- 版面：375 px 寬度下重跑其中一個情況，確認浮層內的快選可以點到；中英文各看一次按鈕文字。

#### 與 #659 的關係

無相依。#659 把這張列在「純前端行為」。修法只在 `apps/web`，不碰任何 API。

#### 風險或待決問題

- 同類的寫法還有幾處不在這張的範圍：`stores/reports.ts:47`（工作報告預設日期在 store 建立時決定）、`composables/useReportsView.ts:66`、`stores/timeline.ts:27`、`stores/activity.ts:15`。分頁長時間開著時，這些的「今天」也會停在舊日期。建議修完這張後另開一張盤點，可以共用 `useLocalToday`。
- 午夜計時器到期時，使用者可能正開著選單。`today` 更新只影響外框與快選的高亮，不關閉選單也不改已選的草稿起日。
- 系統時區在分頁開著時改變屬於少見情況。`focus`／`visibilitychange` 的更新已能涵蓋，不另外處理。


~~~

### #629 驗收清單
- [ ] 輸入改變後，前一個查詢的 Session 或 Knowledge 即刻不能被 Enter 或滑鼠選取。新結果尚未就緒時，清楚顯示搜尋中的狀態。
- [ ] 新查詢完成後，方向鍵、Enter 和 `aria-activedescendant` 一致指向目前查詢的結果。較早查詢的回應晚到時，同樣不能重新取得選取狀態。
- [ ] 符合當前輸入的頁面與偏好設定捷徑仍可立刻使用。用固定時鐘測試 200 毫秒內換詞後按 Enter，並覆蓋新結果送出後尚未回應的情況。

### #629 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 建議做法（設計草稿，基準 `2ab4231d`）

##### 根因

命令選單的清單由兩種時間點不同的來源拼成：

- 頁面與偏好設定用輸入框當下的 `query` 篩選（`components/domain/CommandPalette.vue:33-74`）。
- Session 與 Knowledge 直接取 store 的 `sessions`／`knowledge`（`:75-90`），而 store 的結果屬於 `searchTerm`（`stores/command-palette.ts:12-15`、`:39-40`）。`searchTerm` 要等 `watch(query)` 的 200 ms 計時器到期才更新（`CommandPalette.vue:123-127`）。

所以輸入改變後的 200 ms 內，`items` 仍包含上一個關鍵字的遠端結果。`watch(query)` 又把 `active` 設回 0（`:124`），本地項目沒有命中時，第 0 項就是舊的 Session，Enter 直接走 `choose(items.value[active.value])`（`:117-119`），滑鼠點擊同樣可選（`:174`）。

計時器到期之後就沒有這個問題：query key 帶著 `searchTerm`，新 key 沒有 `placeholderData`，`data` 會先變成 `undefined`，較早的請求由 `signal` 取消。因此錯誤視窗只在 debounce 期間，但這段期間畫面也沒有「搜尋中」的提示，新結果回來前只看到空清單或「找不到符合的項目」（`:189`）。

另一個相關問題：`active` 是索引。使用者在結果回來前按過方向鍵，結果插入後同一個索引會指到別的項目。

##### 修法

1. **store 說明結果屬於哪個關鍵字**：`useCommandPaletteStore` 多回傳 `resultsTerm`（即目前的 `searchTerm`，唯讀）與 `searching`（`enabled && searchQuery.data.value === undefined && 沒有錯誤`）。
2. **元件只在關鍵字相符時顯示遠端結果**：
   - `remoteTerm = query.trim()`。
   - `remoteReady = remoteTerm.length >= 2 && remoteTerm === resultsTerm`。
   - `sessionItems`／`knowledgeItems` 只在 `remoteReady` 時加入 `items`，否則為空陣列。舊結果從 DOM 移除，Enter 與滑鼠都選不到。
   - `remotePending = remoteTerm.length >= 2 && (!remoteReady || searching)`。
3. **搜尋中的狀態**：`remotePending` 時在 listbox 外顯示一列 `role="status"` 的「正在搜尋 Session 與 Knowledge…」（listbox 只能包含 option，沿用 `:164` 的做法）。「找不到符合的項目」改成只在 `items.length === 0 && !remotePending` 時顯示。
4. **選取以項目 ID 記錄**：`active` 改為 `activeId`，另有 `activeIndex` computed。`items` 改變後，如果 `activeId` 已不在清單內就改選第一項。`aria-activedescendant`、`aria-selected`、Enter、方向鍵都讀同一個 `activeIndex`。
5. **Enter 的行為**：有本地命中（頁面、偏好設定）時照常立即可用。清單為空且 `remotePending` 時 Enter 不做任何事，不關閉選單。
6. debounce 留在元件，維持 200 ms。

晚到的舊回應不需要另外處理：每個關鍵字有自己的 cache entry，`data` 只跟目前的 key。補一個測試鎖住這個行為即可。

#### 影響範圍

- `apps/web/src/components/domain/CommandPalette.vue`
- `apps/web/src/stores/command-palette.ts`
- `apps/web/src/i18n/locales/zh-TW.json`、`en-US.json`（新增 `palette.searching`）
- 測試：`tests/web/stores/shell-stores.test.ts`、新增 `tests/web/components/command-palette.test.ts`、`tests/e2e/work-intelligence.spec.ts`

#### 測試與驗證方式

- 單元（store）：連續設定兩個關鍵字，先回應第二個、再讓第一個晚到，`sessions` 只反映第二個；`resultsTerm` 與 `searching` 在各階段的值。
- 單元（元件，fake timers）：
  - 顯示 A 的結果後改成 B，在 200 ms 內按 Enter：不開啟任何 Session，選單仍開著，舊項目不在 DOM，狀態列出現。
  - 200 ms 後、回應前按 Enter：同上。
  - B 回應後：第一項被選取，`aria-activedescendant` 指向它，Enter 開啟 B 的結果。
  - 輸入同時命中頁面名稱時，Enter 立即跳頁。
  - 結果回來前按過 ↓，結果插入後選取仍停在原本那一項。
- e2e：用 `page.clock` 固定時間，並以 `page.route` 延後 `/api/sessions` 回應，重現 issue 的四個步驟與「已送出尚未回應」的情況，另保留對照組。chromium、firefox、webkit 都跑。
- 版面與無障礙：375 px 寬度下狀態列不撐寬對話框；中英文各看一次；`accessibility-states.spec.ts` 加一個「搜尋中」狀態的 axe 檢查。

#### 與 #659 的關係

無相依。#659 把這張列在「純前端行為」。修法只用現有的 `listSessions` 與 `searchKnowledge`，不需要新欄位或新查詢。#582（階段 2）之後會多一組知識頁正文結果，屆時照同樣的 `remoteReady` 規則加入即可，建議在 #582 的 PR 提醒這一點。

#### 風險或待決問題

- 輸入只差尾端空白時 `remoteTerm` 不變，結果會保留，這是預期行為，需要有測試避免之後被改掉。
- 兩個來源其中一個失敗時，store 目前吞掉錯誤回傳空陣列（`stores/command-palette.ts:23-33`），畫面會顯示成沒有結果。是否要區分「搜尋失敗」不在這張的驗收內，建議另開卡。
- 狀態列的高度變化可能讓清單跳動。建議固定放在清單下方、footer 上方，並在 `prefers-reduced-motion` 下不加動畫。


~~~

## 主會話裁定（優先於設計原文）
- 先載入 `worklog-ui`、`worklog-web-code-style`、`worklog-code-layout`。
- #628 的「今天」全產品只留一個來源：用 git grep 找出其他在元件掛載時就固定「今天」的地方，同一根因的一起改，不同的列出來。
- #629 不動後端與查詢延遲的 200 毫秒。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；apps/web 測試全套；相關 e2e（`--trace off`）。
- 新測試要能在 Node 24 與 Windows 跑；不用固定埠、不量牆鐘時間；路徑比對用既有工具。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 使用者文件、`docs/releases/1.8.0-notes.md`（中英各一條）與 `CHANGELOG.md` 照現有格式更新；介面文字中英都要，繁中不用敬語。
- 一個 issue 一個提交，每個都能建置並過型別。訊息說明根因、式子與成本，寫「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：上面的設計原文（主會話的 issue 分類把這幾張列為獨立項目，不屬 Phase 2–4）；工作記錄查詢 S/wi-q/s-palette.out、S/wi-q/s-datepreset.out；盤點 S/redesign/research-p2-prestart-inventory.md。
不做前例研究：設計原文已由顧問對照過程式與前例，這輪只實作。

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/w1-web-input`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 日期快選與命令選單 回報」：起訖 SHA；逐張 issue 的重現與結果；驗收清單逐條對照；和設計原文不一致之處；介面改動全文；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
