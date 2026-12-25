# 設計：移除 Claude Code 與 Codex 的 plugin，並讓已裝的人順利換過去（#728，雲端）

### #728 驗收清單
- [ ] 已裝 plugin 的人升級後，App 與 `pnpm check` 說明已停止提供並給出移除與改接步驟；照做後工具與提醒各一份
- [ ] App 不改動使用者的 plugin 設定
- [ ] 只有 plugin 才有的能力逐項列出，寫明改用什麼或不再提供
- [ ] 三支共用程式搬家後，App、server、MCP、獨立版的啟動與打包測試通過
- [ ] 文件、介面文字、發行附件不再叫人安裝 plugin；舊版本說明不改

輪次：plugin-removal 第 1 輪｜產品改動：無

不變式範圍：單點（只拿掉一種安裝方式；不改 MCP 工具、資料庫與保存流程）

共用狀態：無（只碰設定檔偵測與打包，不碰資料庫）

基準：4110388ab06d4d0da393348289e87205dbbbb6dc
分支：claude/plugin-removal（從 origin/claude/ui-base 的上述提交開）。
不屬 Phase 2–4。
欄位讀者：不增減資料表欄位；用 `git grep -nE "plugins/work-intelligence|PluginEnabled|SELECT \*" -- apps packages scripts tests` 核對使用處。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

使用者的決定（原話）：「還有codex claude的插件功能拔掉，現在都直接用mcp還有app管理跟網頁能看了 那個插件功能反而不夠好用」。拿掉已定案，不用討論要不要。

## 要交的東西
1. **對照表**：plugin 提供的每一項能力（MCP 註冊、skill 與流程指南、寫作指南 skill、`dashboard` skill、四到五種提醒事件、沒有 checkout 也能跑的內附 server、`.mcpb`、Linux 使用者）→ App、`pnpm setup:agents`、`docs/standalone.md` 的獨立版各有沒有；沒有的寫明影響到誰、建議怎麼辦。
2. **`.mcpb`**：Claude Desktop 使用者現在有哪些接法？App 能不能管？拿掉後他們怎麼接？給一個建議與理由，附官方文件來源。由使用者決定，你不要決定。
3. **檔案清單**：刪除／搬移／留下／改字四類，每一類附 `git grep` 指令。`plugins/work-intelligence/scripts/` 的 `display-language.mjs`、`node-range.mjs`、`desktop-integration.mjs` 有很多使用者，提議一個新位置並說明為什麼（套件邊界、打包路徑、沒有 build 也能執行的入口）。
4. **換過去的路**：狀態 = {沒裝, 只有 plugin, plugin＋App 設定, 停用但還有殘留信任紀錄} × {Claude Code, Codex}，每一格寫出 App 卡片、設定預覽、`pnpm check` 要說的話（中英），以及照做之後的結果。用暫存的假家目錄實跑「plugin → 移除 → App 設定」，確認工具與提醒各一份。已裝 plugin 的使用者不更新 plugin、只升級 App 時會發生什麼，也要實跑。
5. **提交切法**：每個提交各自能通過全部測試，順序與大小寫清楚。哪些測試因功能拿掉而刪、哪些要改，逐一列出理由。
6. **原型補丁**：把檔案搬移那一步做成補丁放 `docs/experiments/plugin-removal/`，實跑 build、typecheck、獨立版打包與桌面打包煙霧測試中能跑的部分。不提交產品檔。

不做前例研究：理由：本任務自己就是研究，前例查證寫在下面這一節與輸出裡。

## 前例研究
至少三個「產品停止提供某種安裝方式，讓使用者換到另一種」的公開例子（套件管理器、編輯器擴充、CLI 皆可），看它們怎麼偵測舊安裝、怎麼提醒、舊的那份多久後停止運作。每個例子附 ```inv 區塊能重跑的查證或官方連結，回報也要有自己的「基準：<SHA>」與 ```inv 盤點區塊。

## 原則與證據
照 S/redesign/brief-principles.md 的內容（你讀不到，重點是：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。

## 資源與固定規則
- 資源：可跑測試：需要重現。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 120 分鐘內。
- 只推上述分支；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 設定檔測試一律用暫存的假家目錄（HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR）。只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。
- 提交尾行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。

## 輸出
最後一則回覆，繁體中文，標題「# 移除 plugin 設計回報」：先寫結論與要主會話裁定的事；六項成果；「## 實際輸出」；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。
