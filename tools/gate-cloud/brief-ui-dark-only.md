# 任務：介面只留深色，拿掉淺色與跟隨系統（雲端）

輪次：ui-dark-only 第 1 輪｜產品改動：有

不變式範圍：單點（只有一組色票；深色畫面的每個像素不變）

共用狀態：無（少一個存在瀏覽器的偏好；其他偏好照舊）

欄位讀者：換連接埠時的交接格式少讀一個 `theme` 欄位；用 `git grep -nE "browserPreferencesSchema|sanitizeBrowserPreferences|work-intelligence:theme|SELECT \*" -- packages apps tests` 逐一處置

基準：ef94dda8a22d413fcf0248952fc25d0b0c738906
分支：claude/ui-dark-only（從 origin/claude/exit-p2-b3-r2 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務不改這些寫入點，都不影響。

## 開工第一步
使用者已經定案：「保留深色就好，不要淺色模式」。先照下面清單的指令在基準上重跑一次，核對每一處；清單是在較早的提交上做的，行號以現在的程式為準，多出來或不見的都列進回報。

### 要動的全部地方（主會話盤點；行號來自較早的提交）
~~~text
### 只留深色：要動的全部地方

基準：`2f5c64f963bdede52e8a00074f71c10a40d1add1`。行號與筆數都以它為準。

#### 怎麼找的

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

#### 一、網頁版程式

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

#### 二、共用格式

`packages/schema/src/port-handoff.ts:25, 56-57` 收主題欄位。讀取端 `sanitizeBrowserPreferences` 會丟掉不認得的欄位，所以移除是安全的：舊版桌面 App 送來主題時只會被忽略。`browserPreferencesSchema` 雖是嚴格物件，但 `packages` 與 `apps` 裡沒有人直接用它驗證，只有這個讀取函式取用它的欄位定義。

瀏覽器裡已存的 `work-intelligence:theme` 沒人讀就沒有作用，不需要搬移。

#### 三、桌面版

| 檔案 | 要做什麼 |
|---|---|
| `apps/desktop/src/renderer/repair/theme.ts` | 整檔可刪 |
| `apps/desktop/src/renderer/repair/repair.ts:13` | 刪匯入與呼叫 |
| `apps/desktop/src/renderer/repair/repair.css:2`、`index.html:9` | 改註解；`index.html` 的腳本不延後載入是為了先套主題，要重新確認是否仍需要 |

`apps/desktop/src` 沒有用到 `nativeTheme`，所以主程序不用改。

#### 四、測試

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

#### 五、文件與技能說明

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

#### 六、圖片

- `docs/images/` 有 16 張介面截圖。抽看的 `zh-TW/overview.png` 是深色，不會因為拿掉淺色而過時；重塑後 16 張都要重拍。
- `docs/images/` 有 8 張 SVG 示意圖依讀者的 GitHub 主題變色。這和產品的主題無關，**建議保留**，否則在淺色 GitHub 上會變成一塊黑。

#### 風險

- 現在用淺色的人升級後會直接變深色，版本說明要講清楚。
- 印出或在強光下閱讀會比較吃力，沒有替代方案。

~~~

## 主會話裁定（優先於上面的盤點）
- 只刪不加：不加「主題已移除」的提示、不加搬移程式、不加旗標。瀏覽器裡已存的主題值留著不讀。
- 舊版桌面 App 交接時送來 `theme`（值可能是 light、dark、system）不得讓整份交接失敗，其他偏好照樣套用；要有測試。
- 深色的色票值、版面與元件外觀一律不變；介面重塑是下一步，不在這裡做。
- 只保留原本屬於兩種主題共用、而且現在仍有人讀的東西；沒有讀者的屬性、變數、函式、字串、樣式一起刪。
- 測試：深淺兩輪的迴圈只留深色，深色原本的斷言一條都不能少；專測切換主題的測試刪除，回報逐條列出刪了什麼、為什麼。新增一條瀏覽器測試：系統設成淺色、瀏覽器裡也存著舊的淺色偏好時，畫面仍是深色，桌面修復頁也一樣（桌面那條用現有的單元測試方式）。
- `docs/images/` 的圖都不動。GitHub 上依讀者主題變色的示意圖保留。
- `.agents/skills/worklog-ui` 只改和主題有關的句子，其餘等重塑時再改。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；packages/schema、apps/web、桌面核心（tests/desktop-core）測試全套；改到的 e2e 檔全部跑 chromium（`--trace off`），另抽兩檔跑 webkit。
- 新測試要能在 Node 24 與 Windows 跑；不用固定埠、不量牆鐘時間；路徑比對用既有工具。
- 至少四個錯版（留下淺色色票並套用、交接遇到 theme 就整份拒收、修復頁跟隨系統、設定頁還有主題）實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 使用者文件、`docs/releases/1.8.0-notes.md`（中英各一條）與 `CHANGELOG.md` 照現有格式更新；介面文字中英都要，繁中不用敬語。
- 程式與測試、文件分成一到兩個提交，每個都能建置並過型別。訊息說明根因、式子與成本，寫「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：使用者裁定（介面重塑，不屬 Phase 2–4）；工作記錄查詢 S/wi-q/s-darkonly.out；盤點 S/redesign/research-p2-prestart-inventory.md。
不做前例研究：只刪除功能，範圍由盤點決定。

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/ui-dark-only`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 只留深色 回報」：起訖 SHA；盤點逐列的處置（表格）；刪掉的測試逐條與理由；介面改動全文；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
