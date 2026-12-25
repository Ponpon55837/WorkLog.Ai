# 任務：桌面 App 視窗換成新樣式

輪次：ui-app-window-impl 第 1 輪｜產品改動：有

不變式範圍：單點（只改視窗的畫面與它的測試，不動主程序、IPC 與操作結果）

共用狀態：無（畫面只顯示主程序給的狀態，不新增狀態）

基準：b8ae83e68cf661867f41ce6ecb50a1793449ee67
分支：claude/ui-app-window-impl（從 origin/claude/ui-foundation 的上述提交開）。
欄位讀者：不動資料表；用 `git grep -nE "repair/|repair.css|SELECT \*" -- apps/desktop packages/desktop-core tests desktop-smoke` 核對誰引用要改的檔。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
把桌面 App 的視窗換成使用者已同意的新樣式。使用者看過 preview.html 後回答「可以」。

## 要讀的
- 定案畫面與施工圖：`git fetch origin claude/ui-app-window`，a1e7af6c55561c95cb0984068c4b691f51101ce4 的 docs/experiments/ui-app-window/（README、plan、inventory、preview.html、check.mjs）。用瀏覽器打開 preview.html 實際操作過再動手。
- 色票與圖示：起點已經有新色票和 Phosphor 圖示（claude/ui-foundation）。

## 設計原則（使用者要求）
- 第一性原理、不疊床架屋、不重造輪子：先用瀏覽器內建能力，再用現有元件，都不夠才新增，新增要寫為什麼。視窗維持 TypeScript＋DOM，不改用 Vue、不加套件。
- 只有深色。所有現有功能都保留，一個都不能少（inventory.md 逐項核對）。
- 能用圖示說清楚的操作只放圖示，一定有 title 與 aria-label；確認／推翻、對話框主按鈕、危險操作保留文字。
- 直的三個點選單沒有文字也沒有箭頭，每個項目都有圖示。
- 整頁的操作固定在上方工具列，不放在長度會變的內容後面：清單塞到 200 筆，按鈕位置不變。
- **施工圖和定案畫面不同時，以定案畫面為準。**

## 要做的（一個提交一件事）
1. 套 2-app-window.patch 的內容。**不套 1-tokens.patch**，色票用起點的；repair.css 在起點已改過一次，用起點的變數名稱。
2. （和第 1 點同一個提交）圖示直接用和網頁同一套的 Phosphor bold：icons.ts 只放用到的圖形路徑，來源、版本與授權寫在檔頭；同一個意思在網頁和 App 用同一個圖形，對照起點 apps/web 裡的用法。第三方授權清單照儲存庫現有做法更新。
3. 桌面煙霧測試「a missing database opens the repair window…」在基準上就紅：清單漏了 restoreToLocal。單獨一個提交修測試清單。
4. 使用者文件裡描述視窗位置的句子跟著改（分頁在左邊、操作在上方工具列、三個點）。英文與中文都改。

## 不做
- 不動 apps/desktop/src/main、preload 與 packages/desktop-core 的行為。
- #568 的還原前比較畫面由別的分支做，這裡不接；restore-view.ts 的改動盡量小，方便之後合併。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；tests/desktop-core 整套全過；桌面煙霧測試整套全過（xvfb）；check.mjs 對新版跑到 0 項失敗，並附現況的反例輸出；三種視窗大小（920×760、720×560、1600×1000）與中英文截圖
- 不跑工作量帳本：理由：不動 packages/storage 與讀取路徑。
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
- 先讀 `.claude/skills/worklog-ui`、`worklog-code-layout`、`worklog-docs-writing`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/ui-app-window-impl`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# App 視窗 實作回報」：一句結論；「基準：b8ae83e68cf661867f41ce6ecb50a1793449ee67」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
