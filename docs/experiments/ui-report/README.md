# 報告頁：功能核對與畫面差異

截圖在 `shots/`（390、1024、1440、1800；全部是虛構資料）。

## 功能核對（features.md 屬於這一頁的列）

| 功能 | 在哪裡、怎麼操作 | 測試（`tests/e2e/`） |
| --- | --- | --- |
| 六章的網址 `/reports/{overview,work,trend,risks,raw,evidence}` | 左清單六項；`J`／`K`、方向鍵、工具列上一項／下一項 | `report-layout`「chapters are walked by keyboard and by the toolbar」 |
| 日、週、月、季、年、自訂，選日期 | 左清單上方；箭頭換上一期／下一期 | `work-intelligence`「builds a report for a custom date range」、`report-layout`「the period arrows step one period」 |
| 整理版與原始版 | 總覽上方的分段切換 | `report-layout`「the summarized and original versions switch」 |
| 請 Agent 整理、重新產生 | 整理卡片內；重新產生是工具列圖示 | `work-intelligence`「keeps the report synthesis card readable」 |
| 移除版本 | 整理卡片的歷史版本，每列一顆移除 | `report-layout`「…and a past version is removed」 |
| 每段的編輯、置頂、隱藏、還原 | 段落的三個點與鉛筆 | `report-presentation`「report projection and editor」 |
| 複製 | 工具列：基本複製；總覽另有整理版複製 | `report-presentation`「basic copy stays available」「copy preview keeps source failures distinct」 |
| 匯出 Markdown、JSON | 工具列的匯出選單 | `report-language` |
| 證據搜尋與類型篩選 | 證據章節 | `report-evidence-scope` |
| 證據定位、已移除附件的提示 | 章節裡點附件 | `report-evidence-focus` |
| 整頁閱讀 | 工具列最右的圖示或 `F` | `report-layout`「chapters are walked by keyboard and by the toolbar」 |
| 一年活動圖（可點某天） | 趨勢章節最下面 | `report-layout`「a day of the year's activity opens that day's report」 |
| 部分驗證數字 → 歷程的同一批 | 數字是連結 | `report-layout`「the partially verified number opens the Sessions it counts」 |
| 跨期工作、超過 200 筆的提示 | 工作章節、閱讀區上方 | `work-intelligence`「lists work that started before the report period」「reports session truncation」 |

## 和定案畫面的差異

| 差異 | 原因 |
| --- | --- |
| 沒有底部快捷鍵列 | 共用版面沒有提供，本任務不改共用版面 |
| 搜尋與重新整理在導覽列，不在清單上方 | 共用版面 |
| 標題是「工作報告」，專案篩選在標題下 | 沿用現有 `PageHeader` 與 `ProjectFilterSelect` |
| 閱讀區標題是章節名；整理標題在卡片裡 | 沿用現有整理卡片，不重做 |
| 歷史版本、調整紀錄留在卡片內；重新產生在工具列 | 同上 |
| 每段仍有鉛筆與來源數量鈕 | 沿用現有段落元件 |
| 總覽專屬的兩顆圖示在工具列左側 | 其他按鈕換章節時不移位 |
| 趨勢沒有「最近八期」比較圖，左清單說明寫「節奏、專案占比、一年的熱度」 | 報告 API 只回本期與上期，本任務不改請求 |
