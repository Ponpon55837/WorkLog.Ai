# 任務：新介面的地基：顏色、圖示、共用元件、篩選、外殼（雲端）

輪次：ui-foundation 第 1 輪｜產品改動：有

不變式範圍：單點（只換外觀與容器；頁面內容、網址、請求與狀態不變）

共用狀態：無（只有畫面樣式與容器，不改 store 的資料與請求）

基準：581a809a7bd2f1a0fd77f4a771fd2d180cbec0a9
分支：claude/ui-foundation（從 origin/claude/backend-redesign-1.8-sync35 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "lucide-vue-next|UiActionMenu|SELECT \*" -- apps packages tests` 核對使用處。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
把使用者定案的新介面搬進現有的 Vue 程式。這一段只做地基，之後每一頁再各自換。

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

## 提交（依序，每個都能單獨建置、過測試，畫面完整）
1. **C1 顏色**：照 tokens.md，危險色用 0.72。對比計算放進測試。
2. **C3 合併同義變數**，最小字級 12 改 13；改完用 390、1024、1440 三種寬度看全部頁面有沒有多出的換行或擠壓，列出來並修。
3. **圖示**：lucide 換成定案畫面用的 Phosphor bold（MIT）。用官方 Vue 套件，具名匯入，不自己畫路徑、不從外部載入；先核對套件的授權、維護狀況與打包大小，寫進回報；不合用就說明並提替代。定案畫面同一個意思用同一個圖示。第三方授權清單照專案做法更新。拿掉沒人用的舊套件。
4. **C4 共用元件**：UiSelect 展開清單（base-select，不支援時用系統清單）、UiActionMenu、UiBoxRow、UiSidePanel 停靠與右欄、useFocusTrap。停靠時**保留拖曳調整寬度**：拖清單與閱讀區的分界，沿用同一個把手與同一個記住的偏好。
5. **C5 篩選換成 UiSelect**。
6. **C6 外殼**：72px 導覽、窄畫面移到下方、拿掉頂端列；頂端列的每一個功能都有新位置（features.md「外殼」）。
C2（只留深色）基準已經做了；核對桌面修復視窗也只有深色，沒有就補在 C1。

e2e 只能改定位方式與「設計改變」的期望；每一處寫理由，不得放寬斷言。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；apps/web、desktop-core 相關測試全過；e2e 三個瀏覽器全跑（每個瀏覽器用 E2E_PROJECTS 分開、`--trace off`）。每個提交附 390、1024、1440、1800 的截圖（webp，放 docs/experiments/ui-foundation/shots/，只用合成資料），並和定案畫面並排比過，列出還不同的地方。axe 沒有新違規。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與基準比，有差異就逐項列出原因，不登記。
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
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/ui-foundation`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 介面地基 實作回報」：一句結論；「基準：581a809a7bd2f1a0fd77f4a771fd2d180cbec0a9」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
