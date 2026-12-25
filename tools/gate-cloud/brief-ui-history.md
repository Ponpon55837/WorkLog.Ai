# 任務：新介面：歷程與未結項（雲端）

輪次：ui-history 第 1 輪｜產品改動：有

不變式範圍：單點（只換這一頁的版面與元件；網址、請求與資料意義不變）

共用狀態：無（只有畫面，不寫任何新狀態）

基準：4110388ab06d4d0da393348289e87205dbbbb6dc
分支：claude/ui-history（從 origin/claude/ui-base 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "useCursorPages|UiSplitLayout|SELECT \*" -- apps/web tests` 核對使用處。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
第二段的第一頁，也負責抽出其他頁共用的版面。
照定案畫面把這一頁搬進現有的 Vue 程式；只換版面與元件，網址、請求、權限與資料的意義不變。

## 要讀的
- 施工圖：`git fetch origin claude/ui-plan`，`66c34558d416311436aad87524bc82921e55374a` 的 docs/experiments/ui-plan/ 全部（README、commits、components、tokens、features、risks）。那個分支的產品改動是原型，可參考，不要整個 cherry-pick。
- 定案畫面：`git fetch origin claude/exit-gate-scripts`，tools/ui-preview/workbench.html，用瀏覽器打開實際看過、量過。

## 設計原則（使用者要求）
- 第一性原理、不疊床架屋、不重造輪子：先用瀏覽器內建能力，再用現有元件，都不夠才新增，新增要寫為什麼。維持 Vue 與現有狀態管理。
- 只有深色。所有現有功能都保留，一個都不能少（features.md 逐項核對）。
- 能用圖示說清楚的操作只放圖示，一定有 title 與 aria-label；確認／推翻、對話框主按鈕、危險操作保留文字。
- 直的三個點選單沒有文字也沒有箭頭，每個項目都有圖示。
- 整頁的操作固定在上方工具列，不放在長度會變的內容後面：清單塞到 200 筆，按鈕位置不變。
- **施工圖和定案畫面不同時，以定案畫面為準。**
- 下拉選單用地基的 UiSelect；數量一律是標題旁的 badge；圖示用地基的 Phosphor 對照，不自己畫。
- 右欄獨立捲動，中欄捲動時右欄的位置一像素都不能動。
- **資料變動引起的重抓，要保留已經載入的筆數、選中的那一筆和捲動位置**（基準的 `useCursorPages` 會回到第一頁）。先看基準是否已有共用做法；沒有就在 `useCursorPages` 改一處，各頁共用。
- 其他頁同時有人在做：只動這一頁的檢視、它專用的元件與測試。必須改共用元件時改到最小，並在回報單獨列出。
- 頁面專用、換頁後沒人用的程式和文字跟著刪（`node scripts/check-unused-exports.mjs` 會擋）。

## 提交（依序）
1. **共用版面**：`layout/Workbench.vue`（左清單、中閱讀區、右欄各自捲動；窄畫面一次一欄）與記住閱讀區的 composable，Session 面板可停靠在閱讀區。這個提交不換任何頁。**做完先單獨推上去**，其他五頁從它開始，之後不要改寫這個提交。
2. **歷程**：清單加閱讀區。寬畫面自動打開第一筆，但不寫進網址；清單上方依驗證結果篩選（後端參數已在基準）；Enter 閱讀、F 切換整頁；上一筆／下一筆照目前的篩選。
3. **右欄**：改動的檔案保留 A／M／D／R 字母與產品的顏色、驗證、關聯；編輯在工具列直接看得到；作廢等少用的收進直的三個點。
4. **未結項**：同一個版面；加「還有下一步」條件（用未結項現有的查詢；若要動後端先停下回報）；整理請求與批次操作都保留。
5. **#569 儲存篩選組合**：只在能用現有偏好設定存、又不加後端時做；否則寫進回報的下一步。先看 issue 內文。


## 這一頁的驗收
- `features.md` 屬於這一頁的每一列，寫「在哪裡、怎麼操作、哪個測試」；少一項就不算完成。
- 390、1024、1440、1800 四種寬度的截圖（webp，放 docs/experiments/ui-history/shots/，只用合成資料），和定案畫面並排比過，列出還不同的地方與原因。
- 清單塞到 200 筆：整頁操作的按鈕位置不變；右欄逐格量上緣只有一個值。
- 在第 3 頁的位置由另一個分頁寫入一筆：已載入的筆數、選中的那筆、捲動位置都不變。
- 鍵盤：上一筆／下一筆、Esc、焦點回到原處；axe 沒有新違規。
- 每個提交都能單獨建置、過測試、畫面完整。

e2e 只能改定位方式與「設計改變」的期望；每一處寫理由，不得放寬斷言。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；apps/web 與 desktop-core 相關測試全過（改了文字就跑整個 desktop-core）；`tsc -p tsconfig.e2e.json`；這一頁的 e2e 三個瀏覽器全跑（`E2E_PROJECTS=<瀏覽器> node scripts/run-e2e.mjs <檔案> --trace off`），另外 chromium 跑全套一次。e2e 裡的 idempotencyKey 要含專案路徑或測試編號；測分頁的題目要擋掉 `**/api/events`。
- 錯版至少 8 個，每個實際改壞一次（不提交），`timeout 120` 包起來單獨跑，附變紅的斷言。新測試要能在 Node 24 與 Windows 跑。
- `docs/rest-api.md`、`docs/releases/1.8.0-notes.md`（中英）與 `CHANGELOG.md` 更新；文字不用敬語。
- 每個提交都能單獨建置與過型別；訊息用英文，寫根因、式子與成本，寫「Not to be released on its own.」，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 不做前例研究：理由：設計已對照過大廠規範與前例，這輪只實作。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：上面的規格與施工圖；不屬 Phase 2–4。
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-ui`、`worklog-web-code-style`、`worklog-code-layout`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/ui-history`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 歷程頁 實作回報」：一句結論；「基準：4110388ab06d4d0da393348289e87205dbbbb6dc」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
