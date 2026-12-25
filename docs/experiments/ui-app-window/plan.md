# 施工圖

行數是 `git diff --numstat 6132d54d` 的結果（加／減）。

## 檔案

### 畫面（`apps/desktop/src/renderer/repair/`）

| 檔案 | 處理 | 行數 | 內容 |
| --- | --- | --- | --- |
| `page-bar.ts` | 新增 | +67 | 固定的列、圖示按鈕、三個點選單 |
| `icons.ts` | 新增 | +160 | 用到的圖示 |
| `theme.ts` | 刪 | −16 | 只剩深色 |
| `repair.css` | 改寫 | +334／−378 | 新版面；仍然只用 tokens.css 的變數 |
| `agents-view.ts` | 改 | +84／−78 | 操作移到列與選單；計畫排在最前面 |
| `data-view.ts` | 改 | +42／−21 | 資料夾與選擇資料庫進選單；清單排最後 |
| `restore-view.ts` | 改 | +70／−41 | 選擇備份檔、重新整理移到列；一列一份備份；只有被按的那列顯示「還原中」 |
| `status-view.ts` | 改 | +25／−13 | 重試啟動移到列；阻擋時錯誤排在清單前 |
| `setup-view.ts` | 改 | +20／−19 | 三個操作移到列；找到的資料庫排最後 |
| `language-view.ts` | 改 | +19／−18 | 單選改原生下拉選單 |
| `diagnostics-tab.ts` | 改 | +11／−13 | 匯出移到列 |
| `tabs.ts` | 改 | +6／−1 | 圖示；上下鍵也能切換 |
| `focus.ts` | 改 | +4 | 重畫後，開著的選單維持打開 |
| `index.html` | 改 | +3／−6 | 框架改左右排 |
| `settings-view.ts` | 改 | +2／−1 | 加上列 |
| `dom.ts`、`maintenance-view.ts` | 改 | 各 +1／−1 | 標題層級；只有建議整理時才是主按鈕 |
| `repair.ts` | 改 | −4 | 不再跟隨系統主題 |
| `actions.ts`、`backup-directory-view.ts`、`badge.ts`、`context.ts`、`diagnostics-view.ts`、`dialog.ts`、`diff.ts`、`legacy-block.ts`、`legacy-disable-view.ts`、`login-item-view.ts`、`panels.ts`、`port-view.ts`、`setup-memory.ts`、`storage-risk-card.ts`、`update-view.ts`、`view-model.ts` | 留 | 0 | |

### 其他

| 檔案 | 處理 | 行數 | 內容 |
| --- | --- | --- | --- |
| `packages/ui-tokens/tokens.css` | 改 | +35／−35 | 色票；和 ui-plan 第 1 個提交相同，Dashboard 也會變 |
| `packages/desktop-core/src/shell/i18n.ts` | 改 | +3 | `moreActions` |
| `packages/desktop-core/src/shell/restore-i18n.ts` | 改 | −6 | `factTime`、`factSize` 沒有人用了 |

不動：`apps/desktop/src/main/`、`apps/desktop/src/preload/`、`packages/desktop-core` 的其他檔。

## 提交切法

1. `1-tokens.patch`：色票。和 Dashboard 共用，要單獨看 Dashboard 的截圖。
2. `2-app-window.patch`：視窗與測試。不拆：列、CSS 與各頁互相依賴，拆開後中間的提交會有操作不見。
3. #568 的比較與取消：等它的產品碼合併後，再接到那一列。

## 測試

| 測試 | 改什麼 | 為什麼 |
| --- | --- | --- |
| `tests/desktop-core/renderer-theme.test.ts` | 刪 | 測的 `theme.ts` 刪了。使用者已定只有深色 |
| `tests/desktop-core/language-view.test.ts` | 單選按鈕改讀 `select` 與 `option` | 元件換了。選項、文字、停用與失敗的斷言都留著 |
| `tests/desktop-core/maintenance-view.test.ts` | 替換 `page-bar.js` | 這個測試沒有 `document`；沒有改任何斷言 |
| `tests/desktop-core/renderer-tabs.test.ts` | 上下鍵從「不動」改成「移動」 | 分頁改成直的，依 WAI-ARIA 用上下鍵；左右鍵的斷言留著 |
| `desktop-smoke/helpers.ts` | 加 `chooseFromMenu` | 打開三個點再選 |
| `agents`、`crash-recovery`、`migration-interruption`、`desktop` 的 `.spec.ts` | 進選單的項目改用 `chooseFromMenu` | 只有點法不同，後面檢查的檔案與資料庫結果不變 |
| `language.spec.ts` | `check` 改 `selectOption` | 同上 |
| `shell-window.spec.ts:478` | 「跟著系統換色」改成「不管系統設定都維持一種」 | 行為由使用者決定改變；改成驗證新行為，不是刪掉 |
| 兩份 `screenshots.spec.ts` | 不再拍淺色 | 沒有淺色了 |

實跑結果（Linux，套上兩個 patch）：

- `pnpm vitest run --config packages/desktop-core/vitest.config.ts`：130 個檔，3,370 筆通過，9 筆略過。
- 桌面煙霧測試整套：104 筆通過、2 筆略過、2 筆失敗。
  - `desktop.spec.ts:138`：基準上同一個斷言也失敗，原因是清單漏了 `restoreToLocal`，和這次無關。
  - `shell-window.spec.ts:478`：當時還沒改的主題測試；改寫後單獨重跑通過。
- 整套跑完後又修了兩條 CSS（選單寬度、對話框焦點框）。之後重跑的是 Agent、語言、主題、更新中斷 9 筆，全過；沒有再重跑整套。
- 合併前要在 PR 的 CI 再跑一次整套。

## 要在 CI 或實機看的

| 平台 | 項目 | 怎麼看 |
| --- | --- | --- |
| Windows | 中文字型（Microsoft JhengHei）的行高、側欄「首次設定」是否換行 | `packaged-smoke/screenshots.spec.ts` 的圖 |
| Windows | 顯示比例 125%、150% 時，最小視窗 720×560 沒有水平捲動 | 實機 |
| Windows | 高對比模式下，圖示、選取的分頁與焦點框看得見 | 實機；檢查腳本已用 Chromium 模擬驗過選取的分頁 |
| Windows | 捲軸佔寬度時，切換分頁內容不左右移動 | 實機；預覽用 `scrollbar-gutter: stable` |
| Windows | 系統是淺色時，標題列是淺色、內容是深色，是否能接受 | 實機；標題列由系統畫 |
| macOS | 捲軸設定「永遠顯示」與「捲動時顯示」兩種 | 實機 |
| macOS | 系統設定開啟「鍵盤導覽」前後，Tab 能不能走到每個按鈕 | 實機 |
| macOS | 下拉選單用 `base-select` 畫，方向鍵與輸入首字能選 | 實機 |
| 兩者 | 螢幕閱讀器讀出三個點的名稱、選單項目、還原結果 | NVDA、VoiceOver |
| 兩者 | 服務起不來時打開視窗：不連網、圖示都在 | 煙霧測試已涵蓋；安裝版再看一次 |
