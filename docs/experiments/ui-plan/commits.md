# 提交切法

順序的道理：先讓顏色一致，再拿掉淺色（否則後面每一頁都要驗兩種主題），然後是共用元件（只加不改行為），最後一頁一頁換。每個提交做完，沒換到的頁仍是完整的舊版面加新顏色，不會有半頁。

「行數」是新增加刪除。寫「實測」的來自原型的 `git diff --numstat`，其他是估計，抓該提交要動的檔案大小與使用次數。測試處數用 `git grep -c` 數（見 README 的 inv）。

| 編號 | 內容                                                                                                                         |                                            行數 | 要改的 e2e                                                                                                                                                                                                                                          | 要改的單元測試                                                                                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| C1   | 深色換成墨藍，舊名字先指向新名字；對比計算放進測試                                                                           |                             70（實測）＋測試 60 | 無（原型全套實跑，沒有一題因顏色失敗）                                                                                                                                                                                                              | 新增對比測試；`desktop-core/renderer-tokens` 不用改（實跑過）                                                                   |
| C2   | 只留深色：刪淺色區塊、`useAppearance` 的主題、頂端切換、系統狀態與命令面板的項目、修復視窗的 `theme.ts`                      |                                約 250，多半是刪 | 主題迴圈拿掉一半：attention、dashboard-insights、dashboard-layout、knowledge-reading、page-width、related-work、report-presentation、session-editor-private-blocks、timeline-fit；accessibility-states；work-intelligence 的淺色 axe 與主題切換兩題 | `stores/preferences-store`、`utils/port-handoff`、`desktop-core/renderer-theme`、`command-palette`                              |
| C3   | 合併同義變數，改 83 處使用、刪 9 個名字                                                                                      |                                          約 180 | 無                                                                                                                                                                                                                                                  | 無                                                                                                                              |
| C4   | 共用元件：`UiSelect` 展開清單、`UiActionMenu` 直的三個點、`UiBoxRow` 選中、`UiSidePanel` 停靠與右欄、`useFocusTrap` 可隨時改 |                           209（實測）＋測試 120 | 無；都是加法，預設值等於現在                                                                                                                                                                                                                        | 只新增，既有的不用改（實跑過）                                                                                                  |
| C5   | 篩選選單換成 `UiSelect`：`ProjectFilterMenu` 和所有帶 `v-model` 的 `UiActionMenu`                                            |                                          約 260 | `helpers/filter-menu.ts` 改一處，另外 `menuitemradio` 20 處加 `filterMenu(` 13 處，共 33 處：work-intelligence 19、accessibility-states 5、attention 3、report-evidence-focus 2、session-panel-sequence 2、report-evidence-scope 1、輔助檔 1        | filter-controls、project-filter-menu、agent-review-request-box、knowledge-pages-box、outstanding-items-box                      |
| C6   | 外殼：72px 導覽、窄畫面移到下方、拿掉頂端列                                                                                  |                                          約 450 | 頂端列與抽屜 10 處：accessibility-states、command-palette、knowledge-palette-identity、page-width、session-panel-sequence、work-intelligence                                                                                                        | app-sidebar                                                                                                                     |
| C7   | 歷程：清單加閱讀區、Session 停靠、右欄、未結項                                                                               | 731（實測，含新檔 154）＋未結項與檔案清單約 150 | 見下一節，逐題列出                                                                                                                                                                                                                                  | session-verification-gaps 不用改（實跑過）；outstanding-cleanup-panel、session-row-highlight 補選中                             |
| C8   | 知識：三個分頁、待確認合併、面板停靠                                                                                         |                                          約 900 | knowledge-decision-review 11 處、work-intelligence 7、attention 1、unseen-queries 1、knowledge-reading、knowledge-palette-identity、save-again                                                                                                      | agent-decision-review-box、agent-knowledge-review-box 併入 knowledge-candidates-box；knowledge-row-* 三個、knowledge-page-panel |
| C9   | 關聯：脈絡、時間軸、常改的檔案；刪 `GraphCanvas` 與只有它用的程式                                                            |                        約 1,500，其中刪約 1,000 | work-intelligence 的圖 5 題（2006、2642、2656、2783、2836 行）、hotspot-sessions、timeline-fit、unseen-queries                                                                                                                                      | useGraph、graph-node-panel-path、hotspot-sessions-panel、resource-stores 的圖；新增脈絡公式的測試                               |
| C10  | 報告：左清單六項、右側讀                                                                                                     |                                          約 550 | report-presentation、report-evidence-focus、report-evidence-scope、save-again、work-intelligence 的報告題                                                                                                                                           | report-work-panel-in-progress、reports-store                                                                                    |
| C11  | 今天：日曆帶、待處理、今天完成                                                                                               |                                          約 650 | attention 20 處、dashboard-layout 7、dashboard-insights 3、date-presets、save-again                                                                                                                                                                 | attention-item-row                                                                                                              |
| C12  | 管理：專案、資料、用量、系統狀態共用左清單；刪 `UiSplitLayout`                                                               |                                          約 700 | project-git-source、large-import、usage、work-intelligence 的備份與匯入題                                                                                                                                                                           | desktop-no-command、project-git-source-dialog                                                                                   |
| C13  | 文件：worklog-ui 技能、使用者手冊與截圖、`docs/testing.md`                                                                   |                                          約 300 | 無                                                                                                                                                                                                                                                  | 無                                                                                                                              |

合計約 7,000 行。C1～C4 互不相依於頁面，可以先進；C7～C12 每個都能單獨退回。

**刪檔跟著頁面走**，不留到最後：`pnpm check:unused-exports` 會擋沒人用的匯出，留著也過不了。

## C7 要改的 e2e（原型實跑得出）

做法：原樣跑全套一次，看哪些失敗；再把測試複製一份，只把「Session 詳情」的定位改成 `dialog` 或 `region` 都算、作廢改從三個點進去，看剩下的行為還在不在。正式測試一行沒動。

| 測試                                                                                                                                                                              | 為什麼要改                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| session-adjacent、session-panel-sequence、related-work、void-impact、outstanding-cleanup、accessibility-states、keyboard-layers、work-intelligence 裡在 `/sessions` 開 Session 的 | 停靠時不是蓋住頁面的對話框，角色是 `region`                                                      |
| keyboard-layers、void-impact、work-intelligence:2499                                                                                                                              | 作廢收進三個點                                                                                   |
| keyboard-layers:57、90、99                                                                                                                                                        | 情境是「對話框開著時按 J，焦點被下面的面板搶走」。停靠後焦點不會被搶，測試要改成直接把焦點放過去 |
| work-intelligence:573                                                                                                                                                             | 只比通知和換頁鈕的上下；現在兩者左右錯開，要改成比真的重疊                                       |
| work-intelligence:800                                                                                                                                                             | 未結項在 320px 寬的中欄標題會折成兩行，列高 78                                                   |
| work-intelligence:2626                                                                                                                                                            | 拖曳調整寬度，見裁定 6                                                                           |

## 新檔案（只有三個）

| 檔案                              | 既有的為什麼不夠                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `layout/Workbench.vue`（C8 抽出） | `UiSplitLayout` 是整頁一起捲的主側欄，不能各自捲動。C7 先寫在 `SessionsView`，第二頁要用時才抽 |
| `domain/ThreadView.vue`（C9）     | `GraphCanvas` 是二維 SVG、`GraphTimelineBox` 是日期軸泳道，都畫不出一條直線的接續清單          |
| `domain/WeekStrip.vue`（C11）     | `ActivityHeatmap` 是 26 週的格子，不能當七顆日期鈕；資料用同一個 store                         |

`SessionFacts.vue` 是從 `SessionPanelSummary` 搬出來的段落，不是新功能；`useReaderDock.ts` 8 行，只記住閱讀區是哪個元素。

## 脈絡的公式（C9）

一條脈絡 ＝ 只看 `relation = "continues"` 的連線時，互相連得到的那群 Session（連通分量），照完成時間排。

- 資料：`/api/insights/timeline` 本來就回 `sessions` 與帶 `relation` 的 `links`（`packages/core/src/index.ts:4555-4583`），不用動後端。
- 不存、不快取成另一份：每次從載入的資料算。
- 完整度：還有下一頁，或連線有一端不在已載入的 Session 裡，就在最上面說「更早的還沒載入」，給載入鈕。這一端是哪筆由連線直接知道，不用猜。
- 上限：一次查詢最多 366 天、每頁最多 2,000 筆。
- 單筆沒有接續的不列進脈絡清單，在歷程看。
