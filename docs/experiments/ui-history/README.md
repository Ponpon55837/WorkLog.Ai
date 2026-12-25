# 歷程與未結項：功能核對與畫面比對

資料全部是合成的。截圖在 `shots/`：左邊是定案畫面（`tools/ui-preview/workbench.html`），右邊是實作，高 900，寬度 390、1024、1440、1800。
兩邊的合成資料相近但不相同，只比版面與元件。

| 檔名 | 內容 |
| --- | --- |
| `history-<寬>`、`history-list-390` | 工作清單＋打開一筆工作（390 另有清單） |
| `history-scrolled-<寬>` | 工作閱讀區捲到中段 |
| `history-files-<寬>` | 捲到「改動的檔案」段落（接在「接下來」後面，預設展開） |
| `history-evidence-<寬>` | 展開「證據」 |
| `outstanding-<寬>`、`outstanding-list-390` | 未結項＋打開一筆（390 另有清單） |

定案頁第一次打開時會把收合段落排到內文上方，那是示意頁的錯，實作沒有照抄。

## 功能核對（`docs/experiments/ui-plan/features.md` 屬於本頁的列）

簡稱：WI＝`tests/e2e/work-intelligence.spec.ts`，HR＝`tests/e2e/history-reader.spec.ts`，OC＝`tests/e2e/outstanding-cleanup.spec.ts`。

| 功能 | 在哪裡、怎麼操作 | 測試 |
| --- | --- | --- |
| 網址 `/sessions`、`/worklog`、`/sessions/outstanding`、`?session=`、篩選與頁碼參數 | 不變 | WI「opens the Session panel from a ?session deep link」、HR 第 1、3 條 |
| `/` 聚焦搜尋、`g` 組合鍵、`Ctrl/⌘+K` | 不變 | `navigation.spec.ts`、`command-palette.spec.ts` |
| `J`／`K` | 歷程：Session 面板；未結項：閱讀區換筆（手機沒有鍵盤提示） | `session-adjacent.spec.ts`、HR 第 1、8 條 |
| `Esc` | 關閉面板，焦點回到開啟它的列或連結 | HR 第 1、7、8 條 |
| `Enter`、`F`（新） | 清單上按 `Enter` 閱讀；`F` 切換整頁 | HR 第 1、2 條 |
| 搜尋、專案、Agent、日期、作廢篩選、篩選籤、清除 | 清單欄上方；日期與作廢在「更多篩選」圖示內；Agent 有資料時才出現 | WI「highlights the matched words in Session search」、`date-presets.spec.ts`、HR 第 3 條 |
| 依驗證結果篩選（新） | 清單欄上方的下拉 | HR 第 3 條 |
| 每頁筆數、換頁、日期分組與當日摘要 | 清單欄下方固定；分組不變 | WI「keeps Worklog and Knowledge page-size controls」、HR 第 5 條 |
| 上一筆、下一筆、第幾筆 | 面板工具列與底列 | `session-adjacent.spec.ts` |
| 編輯、複製連結、複製 Markdown | 面板工具列圖示 | WI「edits a Session summary and workSummary in place」 |
| 作廢 | 工具列的直三點 → 作廢 | WI「voids a Session from the panel」、`void-impact.spec.ts` |
| 新增關聯 | 右欄「關聯 Session」區塊內（不在三點選單） | WI「links two Sessions from the panel」 |
| 還原、永久刪除（已作廢） | 正文上方提示列，不變 | WI「permanently deletes a voided Session」 |
| 工作摘要、決策、未結項、架構圖、交接快照 | 中間欄 | `session-panel-sequence.spec.ts`、WI |
| 專案、分支、時間、Agent | 右欄直排（閱讀區 900px 以下放標題下） |
| 改動的檔案 | 「接下來」後面的段落，預設展開；有資料才顯示 A／M／D／R；來源與「不代表 Git commit」在滑過提示 | `apps/web` 單元測試 `session-verification-gaps`、WI「opens changed files in the chosen editor」 |
| 證據、Agent 讀取紀錄 | 仍在中間欄（和施工圖不同） | WI |
| 在編輯器開啟檔案 | 「改動的檔案」每列的圖示按鈕 | WI「opens changed files in the chosen editor」 |
| 拖曳調整面板寬度、記住 | 保留（停靠時也可拖） | WI「resizes the Session panel from its edge」 |
| 未結項：狀態、結案方式、日期、批次、復原 | 未結項分頁清單欄；批次按清單圖示後才出現選取框；單筆操作與開啟來源工作在閱讀區 | WI「filters outstanding nextSteps」「batches at most 100」「selects every matching open item」、OC |
| 整理未結項（請 Agent） | 清單欄上方的掃帚圖示按鈕 | OC |

## 和定案畫面不同的地方

原因四類：資料拿不到、現有功能要保留、使用者後來的裁定、共用外框的事。

| 差異 | 原因 |
| --- | --- |
| 「決策」沒有理由那一行 | 資料拿不到（決策沒有理由欄位） |
| 合成資料沒有「哪些 Agent 讀過」 | 資料拿不到（有資料時照常顯示） |
| 敏感資訊遮蔽提示是一行灰字「已遮蔽 N 處敏感資訊」；定案是警告圖示加一句說明 | 現有文案與元件，本輪只確認有顯示 |
| 沒有「還有下一步」篩選、不能儲存篩選組合（#569） | 資料拿不到（清單查詢沒有參數；偏好設定沒有欄位） |
| 摘要下多「範圍」，「還沒驗的」下多「之後可能已由其他工作補驗」 | 現有功能要保留 |
| 未結項清單欄多一顆整理圖示（掃帚；原本和批次選取同圖示，已換掉） | 現有功能要保留 |
| 已結案的列保留「由後續工作結案」這類標籤 | 現有功能要保留 |
| 定案把收合段落排在內文前，實作排在內文後 | 使用者後來的裁定（定案這裡是示意頁的錯） |
| 閱讀區不到 900px 時，專案等資料放在標題下 | 使用者後來的裁定 |
| 清單第二行：有摘要用摘要（`summary`），沒有才用 `workSummary.outcomes[0]` | 照定案；寫明欄位 |
| 只有一頁時不顯示翻頁箭頭（筆數照常顯示）；390 寬清單底部保留這一列 | 現有行為保留 |
| 搜尋框與文字輸入框也改成填色、沒有框線 | 和下拉選單一致（定案的清單搜尋框也是填色） |
| 導覽列多同步鈕與歷程數量；390 寬未結項閱讀區下方仍有導覽列 | 共用外框的事（`AppShell`） |
| 字重看起來比定案細 | 共用外框的事（定案頁與 App 的字型不同） |
| 會佔寬度的捲軸（Windows、Linux）下，1440 寬的內文左距是 48px，定案 52px；外殼為了換頁不跳動預留捲軸空間 | 共用外框的事（`AppShell`，有 `page-width.spec.ts` 守著） |

## 量測

- 閱讀區左緣到標題左緣，歷程與未結項：1024 寬 32px、1440 寬 52px、1800 寬 48px（不佔寬度的捲軸；`session-reader.spec.ts` 守著，容許 ±1）。寬於定案的欄寬上限後，內文不再往中間移。
- 230 筆資料、每頁 20 與 100 筆、清單捲到底：分頁、篩選與換頁按鈕的上緣不變。
- 閱讀區逐格捲動 8 次（`scrollTop` 0→960）：右欄上緣固定 93px。
- 第 3 頁由另一個分頁寫入一筆：已載入範圍、選中的一筆不變；`scrollTop` 250→317（歷程）、250→309（未結項），畫面最上方的列不變。WebKit 沒有捲動錨定，該瀏覽器 `scrollTop` 不變、列往下位移一列。
- axe：e2e 裡的 AxeBuilder 檢查（含歷程、未結項、展開的專案下拉）沒有重大違規。
