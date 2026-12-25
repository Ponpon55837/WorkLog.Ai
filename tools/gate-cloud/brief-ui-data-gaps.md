# 設計研究：新介面定案畫面還缺的五項後端資料（雲端）

輪次：ui-data-gaps 第 1 輪｜產品改動：無

不變式範圍：單點（五題各自獨立，每題只替一個畫面補上已經存在資料庫裡的事實）

共用狀態：無（這輪只有設計、量測、補丁與測試，不合併產品程式）

基準：f85c0ac2eeec9fa261becf5c5742f6f51a109599
分支：claude/ui-data-gaps（從 origin/claude/exit-p2-b5-r5 的上述提交開）。
欄位讀者：引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者與寫入者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；本任務不改產品寫入點。

## 背景
新介面以定案畫面為準：`git show origin/claude/exit-gate-scripts:tools/ui-preview/workbench.html`（存成檔案後用 Playwright 打開，看 #home、#know、#graph、#report）。實作各頁時發現下面五處，現有回應沒有畫面要的內容。目標是用最少的欄位與查詢補上，不新增機制。

| 題 | 畫面 | 要什麼 | 現況 |
|---|---|---|---|
| 1 | 今天 | 待處理清單列出「知識候選」，在右邊直接接受或拒絕 | `ATTENTION_KINDS` 沒有候選（packages/core/src/attention.ts、packages/storage/src/attention-service.ts） |
| 2 | 今天、知識「待確認」 | 看決策時可以「存成知識」 | 先確認現有的手動新增知識入口能不能帶入決策文字與來源工作；能就寫出前端怎麼做，不改後端 |
| 3 | 報告「趨勢」 | 最近八期，每期依驗證結果堆疊 | `ActivityDay` 只有日期與筆數 |
| 4 | 關聯「常改的檔案」 | 找檔名；驗證結果分四類；每個檔案最近的變更種類（A／M／D／R） | `Hotspot` 只有總數、失敗、未執行；沒有依檔名篩選 |
| 5 | 關聯「脈絡」 | 「還沒驗」列出沒驗的那件事 | packages/storage/src/session-threads.ts 的 owed 項目，verification 種類的文字是狀態值 |

## 必守的定義
- 驗證狀態全站只有一個定義：packages/storage/src/query/validity.ts 的 `SESSION_VERIFICATION_SQL`（六種值；通過但有缺口＝partial）。第 3、4、5 題都用它。
- 知識候選「等你決定」沿用現有讀取條件。今天頁、左側導覽、「待確認」分頁三個數字各算什麼要寫清楚，不能互相矛盾。
- 使用者已隱藏或延後的提醒，升級後不能重新跳出來（提醒的 `sourceRevision` 由 `target` 等欄位算出，不能改變現有種類的值）。
- 讀取成本不能隨歷史筆數變大得比現在快。
- 不動資料庫結構。一定要加索引或欄位的，停在設計，寫明原因與代價。
- 第 4 題的路徑比對沿用現有的檔案路徑投影與正規化。

## 要做的
每題一節：
1. 要不要做：現有回應在前端組得出來就寫做法，不改後端。
2. 式子：畫面上的值 = 哪些已存事實的函式；空的、作廢的、專案暫停、資料不全各顯示什麼。
3. 補丁：每題一份 `.patch`（含測試），並附「改壞就變紅」的證據。
4. 量測：改前改後各一組 executions、rows、bytes、vmSteps；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 哪些案例會變、變多少。只列數字，不改登記檔。
5. 對其他讀者的影響：REST 文件、MCP、匯出、桌面 App 的待處理數字與通知。
原型、模型與補丁放 `docs/experiments/ui-data-gaps/`。不改 apps/web（六個頁面有別的工作階段在改）；需要前端配合的，寫出欄位名稱與用法。
前例：找一個「待辦匣混合多種來源」的公開專案怎麼避免數字互相矛盾，讀到官方文件或原始碼才算查證；查不到標「未驗證」。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法、最後才寫一般程式碼、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：第二階段對照（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md，你讀不到，結論在此）：
- 投影：不新增
- 答案正確：每題與逐筆真值比對
- 成本的必要性：缺（各題第 1 點回答）
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改產品檔與任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/ui-data-gaps`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 介面缺的後端資料 設計回報」：一句結論；「基準：f85c0ac2eeec9fa261becf5c5742f6f51a109599」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令）；總表（每題：做／不做、欄位、成本變化）；要主會話裁定的（每項附建議）；`設計結論：H <n> M <n>`；實際輸出；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
