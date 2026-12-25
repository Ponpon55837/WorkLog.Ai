# 歷程與未結項：功能核對與畫面比對

資料全部是合成的。截圖在 `shots/`：左邊是實作，右邊是定案畫面（`tools/ui-preview/workbench.html`），寬度 390、1024、1440、1800。
兩邊的合成資料不同，只比版面與元件。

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

| 差異 | 原因 |
| --- | --- |
| 搜尋框不在清單欄最上面 | 屬於外殼，不在本頁範圍 |
| 分頁用底線分頁，不是分段控制 | 沿用現有 `UiUnderlineNav` |
| 沒有週曆列 | 需要新的每日統計查詢 |
| 列的第二行是第一項成果，多一個檔案數 | 保留現有清單資訊 |
| 面板標題在固定的標頭列，右欄放完整中繼資料，決策、事件等區塊在中間欄 | 沿用現有 `SessionPanel` |
| 沒有外殼底部的快捷鍵提示列 | 屬於外殼 |
| 未結項列上保留「完成」「不再需要」兩顆圖示鈕，列上沒有日期欄 | 現有功能全部保留；日期在第二行 |
| 未結項閱讀區沒有來源工作的摘要段落，也沒有整頁鈕 | 摘要需要多一個請求 |
| 清單欄標題下多一個「未結項」與筆數 | 分頁上的數量是全部待處理，這個是篩選後的數量 |
| 「新增關聯」在右欄的關聯區塊，不在三點選單 | 和關聯清單放在一起，沿用現有表單 |
| 沒有「還有下一步」篩選 | 工作清單查詢沒有這個參數，只在前端篩會讓分頁失真 |
| 沒有儲存篩選組合（#569） | 現有偏好設定不能存，需要新的儲存與介面 |

## 量測

- 230 筆資料、每頁 20 與 100 筆、清單捲到底：分頁、篩選與換頁按鈕的上緣不變。
- 閱讀區逐格捲動 8 次（`scrollTop` 0→960）：右欄上緣固定 93px。
- 第 3 頁由另一個分頁寫入一筆：已載入範圍、選中的一筆不變；`scrollTop` 250→317（歷程）、250→309（未結項），畫面最上方的列不變。WebKit 沒有捲動錨定，該瀏覽器 `scrollTop` 不變、列往下位移一列。
- axe（1440、390，兩個分頁）：沒有違規。
