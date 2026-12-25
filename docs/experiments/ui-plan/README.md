# 介面施工圖

把定案的預覽畫面搬到現有 Vue 元件的計畫。基準 `6132d54dc06164c3b3de9e9937503ad32c00eedb`。

**`apps/web` 與 `packages/ui-tokens` 的改動是原型，只是證據，不合併。** 正式施工照 `commits.md` 重做。

| 檔案                           | 內容                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------ |
| [components.md](components.md) | 142 個 `.vue` 留、改、合併或刪                                                 |
| [tokens.md](tokens.md)         | 設計變數對照；對比計算在 [改前](contrast-before.md)、[改後](contrast-after.md) |
| [features.md](features.md)     | 現有功能逐項對到新位置                                                         |
| [commits.md](commits.md)       | 13 個提交、要改的測試、估計行數、脈絡的公式                                    |
| [risks.md](risks.md)           | 可及性、桌面 App、效能、瀏覽器差異與驗法                                       |

## 原型：工作歷程

作法是「換容器、不換內容」：`UiSidePanel` 多一個 `dock` 屬性，有地方停靠時用 `<Teleport>` 把同一個面板放進右側閱讀區，沒有時照舊是浮層。Session 詳情的內容、狀態與請求都沒有重寫。

| 寬度 | 導覽 | 清單 | 閱讀區                     | 截圖                           |
| ---: | ---: | ---: | -------------------------- | ------------------------------ |
| 2560 |   56 |  520 | 兩欄，正文 800＋右欄 520   | [圖](shots/sessions-2560.webp) |
| 1800 |   56 |  432 | 兩欄，正文 716＋右欄 402   | [圖](shots/sessions-1800.webp) |
| 1440 |   56 |  400 | 兩欄，正文 623＋右欄 351   | [圖](shots/sessions-1440.webp) |
| 1024 |   56 |  320 | 單欄 638，右欄接在正文下面 | [圖](shots/sessions-1024.webp) |
|  390 | 抽屜 | 全寬 | 點一筆後以浮層蓋滿         | [圖](shots/sessions-390.webp)  |

其他：[還沒選](shots/empty-1440.webp)、[三個點選單](shots/menu-1440.webp)、[下拉展開](shots/select-1440.webp)。資料是合成的。

**原型沒做的**：導覽仍是 56px 加頂端列（C6）、篩選仍是舊選單（C5）、未結項沒停靠、其他頁只換了顏色。

## 要裁定的

| 編號 | 問題                                                                                                                           | 建議                                       |
| ---: | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
|    1 | 預覽能依驗證結果篩選歷程，後端沒有這個參數                                                                                     | 不做，不為它加端點                         |
|    2 | 桌面 App 的修復視窗會跟系統變淺色                                                                                              | 一起改成只有深色（C2）                     |
|    3 | 預覽的脈絡清單有「還欠 N 件」、能搜內文；時間軸 API 只有標題與驗證狀態                                                         | 清單不放、只搜標題，讀詳情時才顯示         |
|    4 | 預覽的危險色疊在淡底上只有 3.98                                                                                                | 亮度 0.70 改 0.72，得 4.65                 |
|    5 | 最小字級 12px 改 13px，137 處一起變                                                                                            | C3 改值，改完重看換行；沒有實測            |
|    6 | 停靠時沒有「拖曳調整面板寬度」                                                                                                 | 停靠時拿掉，其他頁的浮層保留               |
|    7 | 寬螢幕進歷程，要不要自動開第一筆                                                                                               | 開，但不寫進網址；原型目前是空狀態         |
|    8 | 圖示與字型                                                                                                                     | 沿用 lucide 與系統字型，不從外部載入       |
|    9 | 預覽多了 F 整頁、Enter 閱讀                                                                                                    | 是新功能，先不做                           |
|   10 | C7 有四處要改測試的期望，不只是定位：通知位置（:573）、列高 70（:800，現在 78）、拖曳寬度（:2626）、keyboard-layers 的焦點情境 | 先同意再改；列高若不接受，標題改成單行截斷 |

## 測試結果

| 測試                                                  | 結果                                                          |
| ----------------------------------------------------- | ------------------------------------------------------------- |
| 最終版：web 單元、desktop-core                        | 901 過；3,372 過、9 略過                                      |
| 最終版：vue-tsc、eslint、prettier、SFC 順序、未用匯出 | 過                                                            |
| 正式 e2e 原樣跑（較早的原型）                         | 有失敗，也有因前面失敗而沒跑到的；逐題原因在 commits.md 的 C7 |
| 最終版跑 e2e 副本，Chromium 焦點相關 8 檔             | 71 過                                                         |
| 最終版跑 e2e 副本，Firefox、WebKit 各 4 檔            | 各 24 過                                                      |
| 最終版跑 e2e 副本，`work-intelligence`                | 87 過、2 略過（一題本來就略過，一題是拖曳寬度）               |

副本的全部差異在 [tools/c7-tests.diff](tools/c7-tests.diff)：定位改成對話框或 `region` 都算、作廢從三個點進去，加上裁定 10 的四處期望。`tests/e2e` 一行沒改。

## 重跑

```sh
node docs/experiments/ui-plan/tools/contrast.mjs
node docs/experiments/ui-plan/tools/components.mjs <解出基準 apps/web 與 tests 的資料夾>
node docs/experiments/ui-plan/tools/measure.mjs chromium <瀏覽器執行檔> <有合成資料的服務網址>
```

## 依賴的現有程式（inv）

欄位：編號、預期筆數、查詢指令，以 tab 分隔。

```inv
VUE	142	git ls-tree -r --name-only 6132d54d apps/web/src | grep -c '\.vue$'
SELECT	1	git grep -nE '<select' 6132d54d -- 'apps/web/src/*.vue' | wc -l
SIDEPANEL	16	git grep -nE '<UiSidePanel' 6132d54d -- 'apps/web/src/*.vue' | wc -l
MENU	22	git grep -nE '<UiActionMenu' 6132d54d -- 'apps/web/src/*.vue' | wc -l
SPLIT	10	git grep -nE '<UiSplitLayout' 6132d54d -- 'apps/web/src/*.vue' | wc -l
TRAP	4	git grep -nE 'useFocusTrap\(' 6132d54d -- 'apps/web/src/*' | wc -l
AMDR	1	git grep -nE 'added: "A"|modified: "M"|deleted: "D"|renamed: "R"' 6132d54d -- apps/web/src/components/domain/ChangedFileList.vue | wc -l
TIMELINE-ROUTE	1	git grep -nE 'insights/timeline' 6132d54d -- apps/server/src/routes/insights.ts | wc -l
CONTINUES	3	git grep -nE '"continues"' 6132d54d -- packages/core/src/index.ts | wc -l
GRAPH-USE	1	git grep -lE 'GraphCanvas' 6132d54d -- apps/web/src tests | wc -l
THEME-LIGHT	2	git grep -nE 'data-theme' 6132d54d -- packages/ui-tokens/tokens.css | wc -l
OLD-TOKENS	83	git grep -ohE 'var\(--(bg-inset|bg-subtle|bg-hover|fg-subtle|accent-emphasis|danger-emphasis|fg-on-emphasis|border-on-emphasis|success-emphasis)\)' 6132d54d -- apps/web apps/desktop packages/ui-tokens | wc -l
FILTER-E2E	33	git grep -ohE 'filterMenu\(|menuitemradio' 6132d54d -- tests/e2e | wc -l
SESSION-FILTERS	1	git grep -nE '^const sessionFilterParams' 6132d54d -- apps/server/src/routes/sessions.ts | wc -l
DESKTOP-OPEN	4	git grep -nE 'openExternal' 6132d54d -- apps/desktop/src/main/dashboard.ts | wc -l
```
