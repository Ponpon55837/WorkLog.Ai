# 歷程與未結項：功能核對與畫面比對

資料全部是合成的。截圖在 `shots/`：左邊是定案畫面（`tools/ui-preview/workbench.html`），右邊是實作，高 900，寬度 390、1024、1440、1800。
兩邊的合成資料相近但不相同，只比版面與元件。

| 檔名 | 內容 |
| --- | --- |
| `history-<寬>`、`history-list-390` | 工作清單＋打開一筆工作（390 另有清單） |
| `history-scrolled-<寬>` | 工作閱讀區捲到中段 |
| `history-files-<寬>` | 捲到「改動的檔案」（實作一直展開；定案沒有這份清單） |
| `history-evidence-<寬>` | 展開「證據」 |
| `outstanding-<寬>`、`outstanding-list-390` | 未結項＋打開一筆（390 另有清單） |

定案頁第一次打開時會把收合段落排到內文上方，那是示意頁的錯，實作沒有照抄。

## 功能核對（`docs/experiments/ui-plan/features.md` 屬於本頁的列）

簡稱：WI＝`tests/e2e/work-intelligence.spec.ts`，HR＝`tests/e2e/history-reader.spec.ts`，OC＝`tests/e2e/outstanding-cleanup.spec.ts`。

| 功能 | 在哪裡、怎麼操作 | 測試 |
| --- | --- | --- |
| 網址 `/sessions`、`/worklog`、`/sessions/outstanding`、`?session=`、篩選與頁碼參數 | 不變 | WI「opens the Session panel from a ?session deep link」、HR 第 1、3 條 |
| `/` 聚焦搜尋、`g` 組合鍵、`Ctrl/⌘+K` | 不變 | `navigation.spec.ts`、`command-palette.spec.ts` |
| `J`／`K` | 歷程：Session 面板；未結項：閱讀區換筆 | `session-adjacent.spec.ts`、HR 第 1、8 條 |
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
| 專案、分支、時間、Agent、改動的檔案、關聯 | 右欄（不夠寬時接在內文後）；檔案保留 A／M／D／R | `apps/web` 單元測試 `session-verification-gaps`、WI「opens changed files in the chosen editor」 |
| 證據、Agent 讀取紀錄 | 仍在中間欄（和施工圖不同） | WI |
| 在編輯器開啟檔案 | 右欄檔案列的圖示按鈕 | WI「opens changed files in the chosen editor」 |
| 拖曳調整面板寬度、記住 | 保留（停靠時也可拖） | WI「resizes the Session panel from its edge」 |
| 未結項：狀態、結案方式、日期、批次、復原 | 未結項分頁清單欄；單筆操作在列上與閱讀區 | WI「filters outstanding nextSteps」「batches at most 100」「selects every matching open item」、OC |
| 整理未結項（請 Agent） | 清單欄上方的圖示按鈕 | OC |

## 和定案畫面不同的地方

原因四類：資料拿不到、現有功能要保留、使用者後來的裁定（這裡沒有）、共用外框的事。

| 差異 | 原因 |
| --- | --- |
| 工作列第二行是第一項成果，定案是一句摘要 | 現有功能要保留（清單讀取沿用現有內容） |
| 「決策」只有決策文字，沒有理由那一行 | 資料拿不到（決策沒有理由欄位） |
| 改動的檔案在資訊卡裡列出，每列有 A／M／D／R、來源與開啟鈕，下面一行「不代表 Git commit」 | 現有功能要保留 |
| 多出「可能相關」的提示文字，且預設展開 | 現有功能要保留（提示不點開就看得到） |
| 「還沒驗的」下面多一行「之後可能已由其他工作補驗」 | 現有功能要保留 |
| 未結項的狀態叫「待處理」，定案叫「還沒做」 | 共用外框的事（狀態文字全站共用，見 `outstandingItemStatusVisual`） |
| 未結項列的第二行來源是可點的連結；選取框與批次列一直在 | 現有功能要保留 |
| 只有一頁時不顯示翻頁鈕；筆數在左、每頁筆數在右 | 共用外框的事（`UiPagination`） |
| 導覽列多同步鈕、歷程旁有未結項數量；清單欄上的專案選單在標題下方 | 共用外框的事（`AppShell`、`Workbench`） |
| 390 寬的閱讀區用「×」關閉、底部一行 J／K 提示，定案是「‹ 清單」 | 共用外框的事（`UiSidePanel`） |
| 390 寬的未結項不打開閱讀區，完成／不再需要放在清單列上；定案會打開一筆 | **未做**（沿用第一輪的手機版面，不屬四類原因） |
| 沒有「還有下一步」篩選、不能儲存篩選組合（#569） | 資料拿不到（清單查詢沒有參數；偏好設定沒有欄位） |

## 量測

- 230 筆資料、每頁 20 與 100 筆、清單捲到底：分頁、篩選與換頁按鈕的上緣不變。
- 閱讀區逐格捲動 8 次（`scrollTop` 0→960）：右欄上緣固定 93px。
- 第 3 頁由另一個分頁寫入一筆：已載入範圍、選中的一筆不變；`scrollTop` 250→317（歷程）、250→309（未結項），畫面最上方的列不變。WebKit 沒有捲動錨定，該瀏覽器 `scrollTop` 不變、列往下位移一列。
- axe（1440、390，兩個分頁）：沒有違規。
