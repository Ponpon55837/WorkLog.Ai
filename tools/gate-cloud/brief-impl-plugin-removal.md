# 任務：拿掉 Claude Code、Codex 的 plugin 與 Claude Desktop 的 .mcpb（雲端）

輪次：plugin-removal-impl 第 1 輪｜產品改動：有

不變式範圍：單點（只移除 plugin、.mcpb 與辨認它們的程式；App、`pnpm setup:agents`、獨立版的安裝行為不變）

共用狀態：無（不改資料庫；設定檔只有既有的寫入路徑）；不屬 Phase 2–4

### #728 驗收清單
- [ ] 三支共用程式搬家後，App、server、MCP、獨立版的啟動與打包測試全部通過
- [ ] 沒有 plugin、marketplace、plugin zip、.mcpb、`plugin:link`、`build:plugin`；發行流程不再產生它們
- [ ] App、`pnpm check`、網頁不再辨認舊 plugin 與 .mcpb，也不另做提示
- [ ] App 不碰使用者自己的 plugin 設定
- [ ] 1.8.0 更新說明寫明不再提供、怎麼移除、每項能力改用什麼
- [ ] 現行文件與介面不再叫人安裝 plugin；舊版發行說明與歷史紀錄不改

基準：d599453335538c28588e5117b3b322f25233cf78
分支：claude/plugin-removal-2（從基準開，只推這個分支；基準在 GitHub 分支 claude/ui-stack-4）
欄位讀者：不增減資料表欄位；`git grep -nEi "plugin|mcpb|marketplace|SELECT \*" -- apps packages scripts tests .github` 列全並逐一說明刪、改或保留的理由（一般名詞與第三方 plugin 不算）。
盤點處置：基準已包含到第八批與新介面；研究時的行號可能移動，先用同一組 `git grep` 重列。P1（匯入共用腳本的檔案）102 變 104、P3 9 變 10，都是之後新增的使用者，一起改。

## 使用者的決定（原話）
- 「codex claude的插件功能拔掉，現在都直接用mcp還有app管理跟網頁能看了」；「一起拿掉 mcpb」
- 「也不用特別提示吧 1.8.0就是整個翻新了啊」；「沒有那些人 整個專案我知道的使用者就沒有用外掛來裝的」
所以不留相容、不留偵測、不做停用提示。更新說明一段話就好。
- 一般 Claude Desktop 對話改用文件教學，手動改設定檔，指向 App 裝好的啟動器；Code 分頁會讀 Claude Code 的設定，不必另外設定。

## 提交切法（每個都能單獨建置與測試）
1. **搬檔**：`plugins/work-intelligence/scripts/` 的 node-range、display-language、desktop-integration（各含 `.d.mts`）搬到 `scripts/entry/`，改全部匯入者與用 `join` 組路徑的地方（約 108 個檔）、打包與 CI 的路徑條件。這一步行為不變。
2. **移除**：整個 `plugins/`、`.claude-plugin/`、`.agents/plugins/`、`scripts/build-plugin.*`、`scripts/plugin-link.mjs`、對應的 package.json 指令、CI 與發行步驟、只給 plugin 用的 hook 模式與啟動檔、`docs/plugins.md`、相關測試。兩處鏡像的 skill 只剩一份，鏡像檢查一起拿掉。
3. **移除辨認**：agent-setup 的 inspect、plan、文字，doctor，App 的首次啟動與 Agent 頁，網頁狀態與兩份語系檔。`display-language` 若有因改名留下的重複嘗試，一起拿掉。
4. **文件**：README 兩份、docs/agent-setup.md（Code 分頁與一般對話分開寫；手動設定的步驟寫清楚檔案在哪、貼什麼、怎麼確認成功）、architecture、mcp-tools、release、release-checklist、standalone、testing、troubleshooting、docs/releases/1.8.0-notes.md、CHANGELOG，中英文。

## 要小心的
- **資料庫位置不能因此改變**：`plugin-link.json` 與 `desktop-integration.json` 會影響獨立版或 App 找資料庫。先列出每一個讀者，證明移除後同一台電腦找到的資料庫和現在相同；會變的那個讀者就保留，寫明原因（這是資料問題，不是相容提示）。
- 舊 MCP 程序還在跑時更新：啟動器版號改變後要重新連線一次，照既有機制，不加新提示。
- 有兩個測試在移除啟動檔後會「空跑也通過」：逐一確認每支測試真的還在驗東西。
- App 看得到的文字不能出現終端機指令。

## 測試與驗收
- 用真的 Codex 與 Claude Code（假家目錄）各裝一次：App 路徑與 `pnpm setup:agents`，結果都是 1 個伺服器、4 個工具、1 個結束提醒；拿不到真的程式就照既有整合測試並寫明。
- 獨立版：`pnpm build:standalone` 之後真的啟動一次；桌面打包測試在 Linux 能跑的部分跑過。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit`、`pnpm test:rest`、各套件 `test:coverage` 逐一跑；`tests/mcp/mcp-language.test.ts`；閱讀預算 36,900 變少就照測試要求下修預算並回報。
- 錯版至少六種（少改一個匯入路徑、發行流程還在打包、偵測殘留、資料庫位置改變、文件連到已刪的頁、語系檔殘留字串）都會紅。
- 最後列出 repo 還剩哪些 plugin 字樣，各自為什麼留。
- 不做前例研究：理由：做法已定案，設計研究在 S/redesign/research-728-plugin-removal.md，全文在 `git show origin/claude/plugin-removal:docs/experiments/plugin-removal/README.md`（和這裡不同時以這裡為準）。

## 四問（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則 S/redesign/brief-principles.md（重點：根因、公式優先、不疊床架屋、能刪就刪、不為過關動測試、結果如實）。工作記錄 S/wi-q/release-728-design-1225.out。先讀 `.claude/skills/worklog-backend`、`.claude/skills/worklog-docs-writing`。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一前景指令十分鐘內，長的放背景。Node 從 nodejs.org 下載並核對 SHA256。
- 只推 claude/plugin-removal-2。不開 PR、不留言、不派子代理、不建立工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫原因與影響，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 移除外掛 回報」：第一段寫結論與要主會話裁定的事；提交與完整 SHA；資料庫位置的證明；刪掉幾個檔幾行；剩下的字樣與理由；沒有人能替代的能力清單；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
