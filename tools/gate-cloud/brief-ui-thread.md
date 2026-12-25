# 任務：新介面：關聯改成脈絡（雲端）

輪次：ui-thread 第 1 輪｜產品改動：有

不變式範圍：單點（只換這一頁的版面與元件；網址、請求與資料意義不變）

共用狀態：無（只有畫面，不寫任何新狀態）

基準：c23f6a2ac5feea51bfd521dc571e3a0824472aa4
分支：claude/ui-thread（從 origin/claude/ui-history 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "useCursorPages|UiSplitLayout|SELECT \*" -- apps/web tests` 核對使用處。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
關聯圖由「脈絡」取代：一條線把接續的工作從頭講到現在。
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
- **資料變動引起的重抓，要保留已經載入的筆數、選中的那一筆和捲動位置**（基準的 `useCursorPages` 會回到第一頁）。`useCursorPages` 由歷程頁（分支 claude/ui-history）改一次，你不要改它；做到這一項時 fetch 那個分支，若它已推上這個改動就 cherry-pick 那一個提交，還沒有就先把這條驗收寫進回報「等歷程頁」。
- 共用版面在基準裡：`components/layout/Workbench.vue`（slots：head、預設、foot、reader、side；props：reading、dockSession）與 `composables/useReaderDock.ts`。直接用，不改；真的不夠用才改到最小，並用 send_message 告訴主會話。
- 其他頁同時有人在做：只動這一頁的檢視、它專用的元件與測試。必須改共用元件時改到最小，並在回報單獨列出。
- 頁面專用、換頁後沒人用的程式和文字跟著刪（`node scripts/check-unused-exports.mjs` 會擋）。

## 規格
```text
脈絡 = 只看「接續」連線時互相連得到的工作；讀取用 GET /api/threads、/api/threads/:id、/:id/owed、/:id/segment
展開 n ≤ 2k−1 ? 全部 : 第 0 層 ∪ 前 k−2 筆（k = 12）；列數 ≤ 2k−1；其餘收合並寫幾筆
讀不完時顯示「至少」，不當成全部
```
- 前端不從時間軸自己算連通分量；施工圖那一節已被上面的讀取取代。
- 換日才印日期。工作資料夾：位置(i) ≠ 位置(i−1) 才在時間線上寫一句「從這裡改在另一個工作資料夾做 [分支圖示 名稱]」「從這裡回到專案的主資料夾」，句子有底色，名稱保留圓角外框與圖示，那一段的線換色；整條都在同一處就只在上方說一次；**沒有記錄位置的工作不算進前一段，也不猜**。
- 一起拿掉（使用者同意）：依類型篩選、圖上最多畫幾個、顯示推測的關係、節點與關係的數量。「找兩筆怎麼連起來」留在直的三個點。
- 「還欠幾件」badge 用 owed 的資料。時間軸與常改的檔案保留。
- 刪掉圖形畫布與只有它用的程式；架構圖與其他頁還在用的共用部分不能刪。


## 這一頁的驗收
- `features.md` 屬於這一頁的每一列，寫「在哪裡、怎麼操作、哪個測試」；少一項就不算完成。
- 390、1024、1440、1800 四種寬度的截圖（webp，放 docs/experiments/ui-thread/shots/，只用合成資料），和定案畫面並排比過，列出還不同的地方與原因。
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
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/ui-thread`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 脈絡頁 實作回報」：一句結論；「基準：c23f6a2ac5feea51bfd521dc571e3a0824472aa4」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
