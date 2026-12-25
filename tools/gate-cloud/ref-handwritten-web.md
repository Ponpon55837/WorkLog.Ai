# 自製功能巡查 網頁

**H 1 M 3 L 7**（另有任務書已知的 `dayIndex`，不計入）
結論：多數自製演算法比對後零不符，不需要換套件。真正的錯集中在四處：摘要整理會切斷英文單字、輸入法組字、時間軸圖少最後一天、日期選單被截斷。只有時間軸圖那項是改版造成，其餘 1.7.36 就有。

- 基準 `2c17a44c`，對照 1.7.36 `0c4533f3`，Node 26.15.1（已核對 SHASUMS），Chromium（Playwright 1.63.0）。
- 沒有改產品檔，沒有推送。倉庫 `git status` 是乾淨的。

## 項目表

路徑省略 `apps/web/src/`。甲＝已有足夠測試且隨機比對過；乙＝有錯；丙＝沒查到錯但缺邊界測試；丁＝可改用平台內建或現有套件。**本輪沒有丁類。**

| 功能 | 檔案（行數） | 分類 | 比了幾組 | 對照 |
|---|---|---|---|---|
| 相對日期、日期分組 | utils/format.ts（410） | 乙（已知） | 每時區 10,000 組，10 時區 | Temporal polyfill |
| `formatDayTime` | 同上 :52 | 丙 | 10 時區 × 10,000，0 不符 | Temporal |
| `formatReadableSummary` | 同上 :86 | **乙 H1** | 固定反例 | 無 |
| `formatBytes` | 同上 :331 | **乙 L3** | 20,000 | filesize |
| 時間軸每日堆疊 | utils/timeline-days.ts（79） | **乙 M2** | 10 時區 × 10,000 | Temporal |
| 活動日曆（週一起始） | utils/activity-calendar.ts（92） | 丙 | 範圍 10 × 10,000；格子 10 × 22,260；0 不符 | Temporal |
| 日期預設範圍 | utils/date-presets.ts（23） | 丙 | 10 × 10,000 × 4 種，0 不符 | Temporal |
| 週條、週趨勢 | utils/today.ts（47）、week-trend.ts（19） | 丙 | 各 10 × 10,000，0 不符 | Temporal |
| 每日用量補零 | utils/usage.ts（349）`fillDailyRange` | 丙 | 10 × 10,000，0 不符 | Temporal |
| 月曆 42 格（週日起始） | ui/UiDateRangeMenu.vue（398） | 日期丙；版面**乙 M3** | 10 × 60,984，0 不符 | Temporal |
| 一天的起點 | core `day-boundaries.ts:144` | 甲 | 10 × 10,000，0 不符 | Temporal |
| Session 每日洞察 | utils/session-day-insights.ts（43） | 丙 | 只讀程式（用 UTC 相減） | 無 |
| 行差異 | utils/knowledge-page-diff.ts（186） | 甲 | 20,000，重建與最長共同長度皆 0 不符；4000×4000 行約 0.26 秒 | jsdiff |
| 三方合併 | utils/knowledge-page-merge.ts（346） | **乙 L7**，其餘甲 | 20,000 | 不變式 |
| 知識頁 Markdown 匯出 | utils/knowledge-page-markdown.ts（83） | 甲 | 20,000，本文與標題 0 不符 | markdown-it |
| 知識頁分段 | utils/knowledge-page-text.ts（123） | 甲 | 20,000，沒有掉字 | 不變式 |
| Session Markdown | utils/session-markdown.ts（59） | **乙 L6** | 固定反例 | markdown-it |
| 搜尋標色 | utils/highlight.ts（37） | 甲 | 20,000，0 不符 | highlight-words-core |
| 搜尋摘錄 | 同上 :30 `matchExcerpt` | **乙 L4** | 固定反例 | 無 |
| 摘錄區別 | utils/distinguishing-excerpts.ts（53） | 甲 | 10,000，0 不符 | 暴力法 |
| 程式碼連結 | utils/code-links.ts（67） | 甲 | 固定案例（Windows、UNC、`..`、中文） | 無 |
| 架構圖排版 | utils/architecture-diagram.ts（647） | 丙 | 10,000 張、77,839 條線：節點與群組不重疊、結果固定、無 NaN | 不變式 |
| 堆疊長條圖刻度 | ui/UiStackedBarChart.vue（371） | 甲 | 1–2,000,000 與 10⁰–10³⁰⁰，0 不符 | 不變式 |
| 虛擬清單定位 | components/VirtualList.vue（599） | 甲 | 50,000，0 不符 | 線性掃描 |
| 焦點圈、鍵盤層、彈出層 | useFocusTrap（159）、usePopover（88）、useFocusRestore（81） | **乙 M1、M3** | 瀏覽器實測 | 無 |
| 快捷鍵 | useHotkeys（57）、useShellKeys（96） | 丙 | 讀程式 | 無 |
| 指令面板 | domain/CommandPalette.vue（408） | **乙 M1** | 瀏覽器實測 | 無 |
| 拖曳調寬 | ui/UiSidePanel.vue（450） | **乙 L2** | 瀏覽器實測 | 無 |
| 即時更新重連 | useAppRefresh.ts（81） | **乙 L1** | 瀏覽器實測 | 無 |
| 路由查詢、游標分頁 | useRouteQuery（98）、useCursorPages（147） | 丙 | 「寫查詢時切頁」實測正常；其餘讀程式 | 無 |
| 執行中請求輪詢 | useActiveRequestWatch.ts（81） | 甲 | 三個呼叫端都不會拋錯 | 讀程式 |
| 中英文單複數 | i18n/index.ts（171） | **乙 L5** | 掃全部英文訊息 | 無 |
| 下載、複製 | utils/download.ts、useClipboard.ts | 丙 | 讀程式 | 無 |

- `timeline-layout.ts` 在基準已不存在。
- 對照套件只用來比對，都不建議裝進產品。授權：date-fns、luxon、node-diff3、markdown-it、highlight-words-core、focus-trap 是 MIT；jsdiff、filesize 是 BSD-3-Clause。

**清單補查指令**
```
git grep -nE 'setDate\(|getDay\(|86_400_000|addEventListener\(|setTimeout|"Escape"|event\.key|revokeObjectURL|new EventSource' 2c17a44c -- apps/web/src
wc -l apps/web/src/utils/*.ts apps/web/src/composables/*.ts
```

**週起始日**
- 週一：`activity-calendar.ts:34`、`week-trend.ts:5`、`today.ts:19`、`report.ts:68`。
- 週日：只有 `UiDateRangeMenu.vue:92` 與它的星期標籤。

## 發現

### H1 摘要整理會切斷英文單字（1.7.36 就有）
- **位置**：`utils/format.ts:95`。
- **根因**：`completed` 後面是空格時，規則退回比對 `complete`，並把後面的 `d` 當成黏在一起的下一個字。

| 輸入 | 輸出 |
|---|---|
| `Completed the login page.` | `Complete⏎d the login page.` |
| `Uncompleted work` | `Uncomplete⏎d work` |
| `Work on completedAt` | `Work on completed⏎At` |
| `Run a \|\| b` | `Run a⏎⏎b` |
| `Fix issue⏎#123` | `Fix issue⏎123` |

- **影響**：瀏覽器實測，工作列表那一列只剩「Complete」。所有環境都會遇到，只要摘要是英文且含 completed。列表與首頁只在沒有「成果」欄時用到它。Session 內容、待處理明細、報告總覽一律經過它。只影響顯示，資料沒壞。
- **推翻嘗試**：現有測試只固定了 `blockedWork` 會斷行，沒有涵蓋一般英文句子。
- **最小修法**：刪掉這條斷字規則、`|` 換行與去 `#` 規則，原樣顯示。若要保留舊資料的斷行，至少要求狀態字後面緊接大寫字母，並去掉 `i` 旗標；但 `completedAt` 仍會被切。這會改到現有測試的預期值，需要先決定規格。

### M1 輸入法組字中的 Enter 和 Esc 被當成指令（1.7.36 就有）
- **位置**：`CommandPalette.vue:187`、`useFocusTrap.ts:71`、`usePopover.ts:44`。整個網頁沒有任何 `isComposing` 檢查。
- **反例一**：指令面板組「知識」時按 Enter，面板關閉並從 `/sessions` 跳到 `/dashboard`。
- **反例二**：編輯 Session 摘要，已打一段草稿，組字中按 Esc 取消選字，視窗直接關閉，草稿不見，也沒有詢問。
- **環境**：瀏覽器會把組字中的按鍵報成 `Enter`／`Escape` 的平台。依我所知是 macOS；Windows 的 Chrome 多半報成 `Process`，不受影響。這點沒有在真機驗證。
- **最小修法**：在 `dispatchKeydown` 和面板的 `onKeydown` 開頭加 `if (event.isComposing || event.keyCode === 229) return;`。`keyCode` 是為了 Safari。
- **附帶**：編輯視窗平常按 Esc 也不詢問就關閉，只有 `ReportBlockEditor` 會問。要不要統一是產品決定。

### M2 時間軸圖少最後一天（**改版造成**）
- **位置**：`utils/timeline-days.ts:56`。
- **根因**：午夜被日光節約跳過後，`cursor` 停在 01:00，之後永遠比最後一天的 00:00 大。
- **反例**：`America/Santiago`，2026-08-12 到 2026-09-10 應有 30 天，只得 29 天。瀏覽器實測：列表有今天那筆工作，圖卻是空的；台北對照組正常顯示長條。
- **環境**：`Africa/Cairo`、`America/Havana`、`America/Santiago`、`Asia/Beirut`、`Atlantic/Azores`。看 30 天時，2026 年有 29 天會遇到。英國與台灣不會。
- **1.7.36**：在 Cairo 與 Santiago 逐日跑 2026 全年，舊版 `axisTicks` 都沒有少最後一天。
- **最小修法**：改用日期字串比較：`toDateInputValue(cursor) <= timeline.to`。2024–2030 每天的 7／30／90 天檢視，五個時區各 7,671 組：現行各錯 868，改後 0。

### M3 視窗不高時，日期選單下半截點不到（1.7.36 就有，改版後更明顯）
- **位置**：`UiDateRangeMenu.vue` 的面板樣式與 `usePopover.ts` 的 `position()`。面板固定定位、`overflow: hidden`、沒有最大高度。
- **反例**：`/sessions`，可視區 1093×510（約等於 1366×768 筆電放大 125%）。面板底部在 672，49 個按鈕有 21 個在畫面外，捲動後位置不變。1.7.36 同尺寸是 7 個。
- **較寬的版面**：1280×360 有 42 個在畫面外，但捲動頁面可以帶上來。
- **最小修法**：`position()` 算出可用高度，設 `max-height` 並讓面板 `overflow-y: auto`。

### L（七項 1.7.36 都有）

| 編號 | 位置 | 反例 | 使用者看到 | 最小修法 |
|---|---|---|---|---|
| L1 | `useAppRefresh.ts:57` | `/api/events` 第一次回 503，之後正常：13 秒內只連 1 次，新工作不出現，也沒有離線提示 | 畫面不再自動更新，切走分頁再回來才恢復。伺服器連線上限是 32，很少遇到 | 錯誤時若 `readyState === CLOSED`，清掉 `source` 並延後重連 |
| L2 | `UiSidePanel.vue:149` | 分隔線上 `pointerdown` 後 `pointercancel` | 沒按住也會跟著滑鼠改寬度，直到再點一下 | 同時監聽 `pointercancel`；架構圖已這樣做 |
| L3 | `format.ts:331` | 1048575 → `1024.0 KB`；1 TB → `1024.0 GB` | 進位邊界的數字怪 | 用四捨五入後的值判斷進位，並加上 TB |
| L4 | `highlight.ts:36` | 在 `x😀abcdefghi needle` 搜 `needle` | 摘錄開頭出現 � | 切點落在表情符號中間時往前移一格 |
| L5 | `en-US.json`、`i18n/index.ts` 的 `pluralForm` | `1 backups`、`1 items need attention.`、`1 Session · 1 events` | 英文單數文法錯。規則掃到 32 則（1.7.36 是 22 則），含少數誤判 | 補成 `one\|other`；兩個數字的訊息拆開 |
| L6 | `session-markdown.ts:16` | 成果寫 `Use __init__ and List<String>`；檔名含反引號 | 貼到別處後 `<String>` 消失、`init` 變粗體 | 改用 `knowledge-page-markdown.ts` 已有的跳脫方式 |
| L7 | `knowledge-page-merge.ts:231` | 原本 B:x、C:y。一方最前面加 N1；另一方把 B 改名 N2、C 改名 B | 20,000 組隨機合併有 3 組兩個方向結果不同且不報衝突；上述簡化例兩方向都正確 | 屬少見限制。要修需讓最新版帶段落來源，建議先只記錄 |

L7 的三組都是一方刪掉某段，又把別段改成同名，另一方同時改名；標題會落到另一段內容上。內容本身沒有遺失。

## 建議補的測試
1. `formatReadableSummary`：一般英文句子、`||`、`#123`，要求不切斷單字。
2. 用子行程設 `TZ` 跑日期測試：London、Santiago、Cairo、Lord_Howe。現有測試在台北、倫敦、聖地牙哥各跑 452 個全過，**沒抓到** `dayIndex` 與 M2。
3. 組字中的 Enter 與 Esc：指令面板、對話框、彈出選單各一個。
4. 日期選單在 1093×510，所有按鈕都要能捲到。
5. 事件串流先回 503 再恢復，要會重連。
6. `pointercancel` 後停止調寬；`formatBytes` 的進位邊界；摘錄不切斷表情符號。

## 四問
1. **是不是從根因處理？** 上面的修法都針對根因：M1 在按鍵分派處一次擋掉，M2 改掉比較方式，`dayIndex` 改公式。H1 的根因是用猜的方式斷字，所以建議刪除而不是加例外。
2. **同類的地方有沒有一起找過？** 有，見下一節。
3. **能不能改成用資料不變式算出來的公式？** 可以。`dayIndex` 用 `Date.UTC(年, 月, 日) / 86_400_000`；M2 用日期字串大小。M3 可用「面板底部不超過可視區」當不變式。
4. **有沒有為了過關而去動測試？** 沒有，本輪沒改任何測試或產品檔。提醒：修 H1 會改到現有測試的預期值，那是規格改變，要明講。

## 同類

**`dayIndex`（`format.ts:250`）**
- 直接使用處：`format.ts` 第 70、83、234、247、257、271 行。
- 往外影響：`formatPointerTime`、`formatPointerDay`、`formatRelative`、`calendarDaysSince`、`formatDayGroup`、`formatShortDay`，以及所有呼叫它們的列表、專題、待處理與知識畫面。
- London 1990–2110 年有 242 天步進錯誤。2026-03-30 會把昨天寫成「今天」；2026-10-26 會把昨天寫成日期。
- 2026 年會錯的時區有 12 個：London、Dublin、Lisbon、Guernsey、Jersey、Isle_of_Man、Canary、Madeira、Faeroe、Troll、Casablanca、El_Aaiun。
- 新公式：10 個時區各 132,582 組、418 個時區的 2026 全年，都是 0 不符。
- 其他除以一天毫秒數的三處（`format.ts:56`、`reports.ts:405`、`session-day-insights.ts:25`）都正確。

```
git grep -nE 'dayIndex\(' 2c17a44c -- apps/web/src
git grep -nE '/ (86_400_000|DAY_MS)' 2c17a44c -- apps/web/src
git grep -nE '\.setDate\(' 2c17a44c -- apps/web/src            # 逐日累加的迴圈只有 timeline-days.ts:56
git grep -nE 'isComposing|keyCode' 2c17a44c -- apps/web/src    # 無結果
git grep -nE '"Escape"' 2c17a44c -- apps/web/src               # 8 處
git grep -nE 'pointermove|pointercancel' 2c17a44c -- apps/web/src
git grep -nE 'formatReadableSummary\(' 2c17a44c -- apps/web/src # 7 個呼叫處
```

## 主張分級
- **瀏覽器實測，兩版都跑**：H1、M1、M3、L1、L2。
- **M2**：基準在瀏覽器實測並有台北對照；1.7.36 用函式比對。
- **函式實跑，兩版都跑**：L3、L4、L5、L6、L7、`dayIndex`。
- **推論，未實測**：M1 在各作業系統的實際按鍵名稱；1093×510 對應哪種筆電與縮放；L1 在日常使用中多常發生。

## 反例嘗試
試過但沒有錯，或撐不住而撤掉的：
- 快速改查詢條件後立刻切到載入很慢的頁面：正常抵達，沒被取消。
- `useActiveRequestWatch` 檢查失敗後停止輪詢：三個呼叫端都自己接住錯誤，不會發生。
- 三方合併「一方沒改就取另一方」、內容無聲消失：各 20,000 組都是 0。
- 架構圖：77,839 條線有 71 條穿過別的節點，1 條超出上緣 5 像素。屬排版品質，不列為錯。1.7.36 有 1 張圖觸發 NaN 檢查，沒有深究。
- 知識頁文字 `007. James Bond` 會變成 `7.`：太少見，不列。

## 與前例的差異
依任務書不做前例研究。與常見套件的差異：
- 行差異、搜尋標色與套件結果相同。
- `formatBytes` 最大單位是 GB，filesize 會到 TB。
- 三方合併以段落為單位，不是 node-diff3 的逐行合併，所以改用不變式檢查。

## 前例搜尋紀錄
無。任務書說明本輪不做，理由是對照組就是各領域常用的套件。

## 未查
- 真實作業系統的輸入法；Safari 與 Firefox；真的觸控裝置。
- 頁面開著時改系統時區；兩層彈窗的 Esc（已有 `keyboard-layers.spec.ts`，沒重跑）；焦點元素被移除（只靠現有單元測試）；卸載後的監聽器只讀程式。
- `download.ts` 與 `reports.ts:612` 點擊後立刻釋放下載網址，另外兩處延後 60 秒。沒重現失敗，不列為錯。
- 自訂 366 天用量圖的首尾標籤可能都是同一個 `MM/DD`，沒有實測。
- 關聯圖排版、`verification-history`、`previousReportRange`、`formatTokens`、`formatDuration` 沒做隨機比對。
- 依規定跳過敏感資訊遮蔽的程式；沒跑完整測試套件。

## 關鍵腳本

**M2：現行與修法比對**，用 `TZ=America/Santiago node fix.mjs` 執行：
```js
const p=x=>String(x).padStart(2,"0"),f=d=>`${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;
const loc=s=>{const[a,b,c]=s.split("-").map(Number);return new Date(a,b-1,c)};
let n=0,oldBad=0,newBad=0;
for(let i=0;i<2557;i++)for(const L of[7,30,90]){
  const to=f(new Date(2024,0,1+i,12)),from=f(new Date(2024,0,1+i-L+1,12));n++;
  const a=[];for(const c=loc(from),l=loc(to);c<=l;c.setDate(c.getDate()+1))a.push(f(c));
  const b=[];for(const c=loc(from);f(c)<=to;c.setDate(c.getDate()+1))b.push(f(c));
  if(a.length!==L||a.at(-1)!==to)oldBad++; if(b.length!==L||b.at(-1)!==to)newBad++}
console.log(process.env.TZ,"views",n,"current wrong",oldBad,"proposed wrong",newBad);
```

**`dayIndex`：新舊公式**，用 `TZ=Europe/London node day.mjs` 執行（由 `dates.mjs` 精簡，只比相鄰日的步進；原版另對照 Temporal）：
```js
const o=d=>Math.floor(new Date(d.getFullYear(),d.getMonth(),d.getDate())/864e5);
const u=d=>Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/864e5;
let a=0,b=0;for(let i=0;i<44193;i++){const x=new Date(1990,0,1+i,12),y=new Date(1990,0,2+i,12);
if(o(y)-o(x)!==1)a++;if(u(y)-u(x)!==1)b++}console.log(process.env.TZ,"old",a,"new",b);
```

**H1、L3、L4**，`base.mjs` 是用 esbuild 把 `apps/web/src/utils` 打包的檔案：
```js
const m=await import("./base.mjs");
for(const t of ["Completed the login page.","Uncompleted work","Fix issue\n#123","Run a || b","Work on completedAt"])
  console.log(JSON.stringify(m.fmt.formatReadableSummary(t)));
console.log([1048575,1073741823,2**40].map(m.fmt.formatBytes));
console.log(m.hl.matchExcerpt("x😀abcdefghi needle",["needle"]).isWellFormed());
```

**M1：組字中按鍵**，Playwright，先聚焦輸入框：
```js
const c=await page.context().newCDPSession(page);
await c.send("Input.imeSetComposition",{text:"知識",selectionStart:2,selectionEnd:2});
await c.send("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"Enter",code:"Enter",
  windowsVirtualKeyCode:229,nativeVirtualKeyCode:229}); // 編輯視窗改用 "Escape"
```

**L1：事件串流先回 503**：
```js
let n=0;await page.route("**/api/events",r=>++n===1
  ?r.fulfill({status:503,contentType:"application/json",body:"{}"}):r.continue());
// 開 /sessions，等 9 秒，新增一筆工作，再等 4 秒：n 仍為 1，新工作沒出現
```

其餘腳本（`dates.mjs`、`zones.mjs`、`text1.mjs`～`text3.mjs`、`arch.mjs`、`min.mjs`、`ui*.cjs`）在 `/tmp/claude-0/s/482339922132/scratchpad/cmp` 與 `/tmp/claude-0/s/482339922132/scratchpad/ui`。這個容器回收後就會消失。
