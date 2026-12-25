# 只留深色：要動的全部地方

基準：`2f5c64f963bdede52e8a00074f71c10a40d1add1`。行號與筆數都以它為準。

## 怎麼找的

```bash
B=2f5c64f963bdede52e8a00074f71c10a40d1add1
PAT='prefers-color-scheme|prefersLight|LIGHT_SCHEME|data-theme|dataset\.theme|colorScheme|work-intelligence:theme|THEME_KEY|THEME_PREFERENCES|ThemePreference|ResolvedTheme|resolvedTheme|systemPrefersDark|themeOptions|followSystem|switchTo(Light|Dark)Theme|is-theme-switching|theme-init|themeFor|\["dark", "light"\]|"light"|淺色'
git grep -nE "$PAT" $B -- <路徑> ':!docs/experiments' ':!docs/releases'
```

| 路徑 | 符合行數 | 檔數 |
|---|---|---|
| `apps/web` | 63 | 11 |
| `packages/ui-tokens` | 2 | 1 |
| `packages/schema/src` | 1 | 1 |
| `apps/desktop/src` | 9 | 3 |
| `tests` | 69 | 18 |
| `apps/desktop/tests` | 13 | 3 |
| `playwright.config.ts` | 1 | 1 |
| `.agents` | 9 | 3 |
| `docs`（不含實驗與版本紀錄） | 19 | 15 |
| `knip-baseline.json` | 2 | 1 |
| `CONTRIBUTING.md` | 1 | 1 |

這是線索數，不是要改的行數。`"light"` 會撈到無關的字，例如 `tests` 裡的埠號政策資料。下面是逐一看過後的清單。

## 一、網頁版程式

| 檔案 | 要做什麼 |
|---|---|
| `packages/ui-tokens/tokens.css:108-164` | 刪掉整段 `:root[data-theme="light"]`；第 2 行註解同步改。桌面 App 共用這份檔 |
| `apps/web/public/theme-init.js` | 整檔可刪；`apps/web/index.html:11` 的 `<script>` 一起刪。`data-theme="dark"`（第 2 行）沒有人讀後也可拿掉 |
| `apps/web/src/stores/preferences.ts:6-12, 37-39, 52-72` | 刪主題選項、型別、儲存與計算 |
| `apps/web/src/composables/useAppearance.ts` | 刪主題監聽與換色動畫；只留設定 `<html lang>` 的那行。`theme-color` 已在 `index.html:6` 寫死為深色 |
| `apps/web/src/styles/base.css:234-237` | 刪 `.is-theme-switching` |
| `apps/web/src/components/layout/AppHeader.vue:17, 22, 77-81, 202-205` | 刪太陽／月亮按鈕與動畫 |
| `apps/web/src/components/domain/CommandPalette.vue:24, 48-65` | 刪「切換主題」與「跟隨系統」兩個項目 |
| `apps/web/src/views/SystemStatusView.vue:38, 65-68, 73, 201` | 刪「外觀主題」整組設定與說明 |
| `apps/web/src/utils/port-handoff.ts:11, 57, 67` | 換連接埠時不再帶主題 |
| `apps/web/src/i18n/locales/zh-TW.json`、`en-US.json:96, 97, 1073, 1902, 1915, 1921, 1928` | 刪 7 組字串，兩種語言共 14 行，另加外觀主題的說明句。`:1518` 的 `theme` 是報告的「主題」，**不能刪** |
| `UiSelect.vue:51`、`UiTextInput.vue:97` | `color-scheme: dark` 已經是深色，不必動 |

## 二、共用格式

`packages/schema/src/port-handoff.ts:25, 56-57` 收主題欄位。讀取端 `sanitizeBrowserPreferences` 會丟掉不認得的欄位，所以移除是安全的：舊版桌面 App 送來主題時只會被忽略。`browserPreferencesSchema` 雖是嚴格物件，但 `packages` 與 `apps` 裡沒有人直接用它驗證，只有這個讀取函式取用它的欄位定義。

瀏覽器裡已存的 `work-intelligence:theme` 沒人讀就沒有作用，不需要搬移。

## 三、桌面版

| 檔案 | 要做什麼 |
|---|---|
| `apps/desktop/src/renderer/repair/theme.ts` | 整檔可刪 |
| `apps/desktop/src/renderer/repair/repair.ts:13` | 刪匯入與呼叫 |
| `apps/desktop/src/renderer/repair/repair.css:2`、`index.html:9` | 改註解；`index.html` 的腳本不延後載入是為了先套主題，要重新確認是否仍需要 |

`apps/desktop/src` 沒有用到 `nativeTheme`，所以主程序不用改。

## 四、測試

| 檔案 | 要做什麼 |
|---|---|
| `tests/e2e/`：`attention`（2 處）、`dashboard-insights`、`dashboard-layout`、`knowledge-reading`、`page-width`、`related-work`、`report-presentation`、`session-editor-private-blocks`、`timeline-fit` | 深淺兩色的迴圈拿掉淺色那輪 |
| `tests/e2e/work-intelligence.spec.ts` | `2352-2393` 是切換主題的專屬測試，刪除；`3101`、`3324`、`4671` 附近是深淺兩色的迴圈 |
| `tests/e2e/accessibility-states.spec.ts:51` | 不必再設定深色 |
| `playwright.config.ts:38-39` | 註解改掉；`colorScheme` 可留 |
| `tests/web/stores/preferences-store.test.ts`、`tests/web/utils/port-handoff.test.ts`（含第 175 行起整段 `theme-init.js`）、`tests/web/stores/system-status-desktop.test.ts:77` | 刪或改主題的部分 |
| `tests/schema/port-handoff.test.ts` | 改成驗證舊的主題欄位會被忽略 |
| `tests/desktop-core/renderer-theme.test.ts` | 整檔刪 |
| `tests/desktop-core/renderer-tokens.test.ts` | 刪「淺色只覆寫已有名稱」那條，其餘保留 |
| `apps/desktop/tests/desktop-smoke/shell-window.spec.ts:478-497` | 刪跟隨系統主題的測試 |
| `apps/desktop/tests/desktop-smoke/screenshots.spec.ts:59`、`packaged-smoke/screenshots.spec.ts:253` | 只拍深色 |
| `knip-baseline.json:59, 192, 193` | 移除已刪的匯出名稱 |

建議補一條測試：系統設成淺色時，畫面仍是深色。

## 五、文件與技能說明

| 檔案 | 要做什麼 |
|---|---|
| `docs/user-guide.md:251, 253, 258` | 刪主題說明、命令選單的「主題」、偏好設定的主題 |
| `docs/architecture.md:52, 56, 58` | 改成只有一組色票 |
| `docs/testing.md:46, 973` | 改測試說明 |
| `README.md:89`、`README.zh-TW.md:89` | 系統狀態那列去掉主題 |
| `docs/desktop/README.md` 的實機檢查項目 | 拿掉深淺切換 |
| `.agents/skills/worklog-ui/SKILL.md:8, 12`、`references/tokens.md:7, 56` | 改成單一深色；重塑後這份規則本來就要重寫 |
| `CONTRIBUTING.md:24` | 「新顏色要同時定義深色與淺色」「在兩種主題檢查」改成只有深色 |
| `.github/workflows/desktop-smoke.yml:108` | 只有註解 |
| `CHANGELOG.md` | 新增一筆；舊紀錄不改寫 |

`docs/releases/`、`docs/desktop/desktop-v1-*` 和舊預覽 `redesign-1.6.36-preview.html` 是歷史紀錄，不改。

## 六、圖片

- `docs/images/` 有 16 張介面截圖。抽看的 `zh-TW/overview.png` 是深色，不會因為拿掉淺色而過時；重塑後 16 張都要重拍。
- `docs/images/` 有 8 張 SVG 示意圖依讀者的 GitHub 主題變色。這和產品的主題無關，**建議保留**，否則在淺色 GitHub 上會變成一塊黑。

## 風險

- 現在用淺色的人升級後會直接變深色，版本說明要講清楚。
- 印出或在強光下閱讀會比較吃力，沒有替代方案。
