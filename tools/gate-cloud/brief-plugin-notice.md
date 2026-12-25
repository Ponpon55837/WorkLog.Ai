# 任務：移除 plugin 的前置：認對 plugin 還在不在、認得改過的 Claude 設定目錄、提示改成「已停止提供」（#728 第一段）

輪次：plugin-notice 第 1 輪｜產品改動：有

不變式範圍：單點（只改 plugin 的偵測與文案，以及 Claude 設定檔的位置；不移除 plugin、不搬檔；不屬 Phase 2–4）

共用狀態：無（只有設定檔與安裝紀錄；不碰資料庫）

欄位讀者：不增減資料表欄位；型別欄位的讀者用 `git grep -nE "claudePluginEnabled|codexPluginEnabled|codexPluginHooksPresent|installedByPlugin|SELECT \*" -- packages apps scripts tests` 核對。

你在自己的雲端環境裡做完所有步驟，只推分支 `claude/plugin-notice`（從基準開）。

基準：01699fe8d38a934e78022f17f2ad57c55e9547ae（分支 claude/exit-p2-b4-r3）

盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 背景
1.8.0 會移除 Codex 與 Claude Code 的 plugin，改由桌面 App 或 `pnpm setup:agents` 設定。設計與實測在 GitHub 分支 `claude/plugin-removal`（036151a2）的 `docs/experiments/plugin-removal/`，先讀那裡的說明與 `migrate.mjs`；設計報告的重點已寫進本任務書。基準比設計時多了 #682、#726（設定單元、接手過的項目、`preview.notes`），文案與偵測要接在它們上面，不要另開一套。

## 式子
```
啟用中的 plugin(agent) = { 鍵 : 鍵以 work-intelligence@ 開頭 ∧ 設定檔裡是啟用 }      殘留的信任紀錄不算
提示 = f(啟用中的鍵 ≠ ∅, App 或 setup 的設定在不在)      兩個布林值，四格；停用但有殘留 = 沒有 plugin
移除指令 = claude plugin uninstall <鍵>｜codex plugin remove <鍵>      鍵取自設定檔，不寫死
Claude 設定目錄 = CLAUDE_CONFIG_DIR 有值且是絕對路徑 ? 它 : ~/.claude
Claude 的 MCP 檔 = CLAUDE_CONFIG_DIR 有值 ? $CLAUDE_CONFIG_DIR/.claude.json : ~/.claude.json
```

## 要改的（每項獨立提交，每個都能單獨建置）
1. `codexPluginHooksPresent` 把 `config.toml` 裡殘留的信任紀錄當成 plugin 還在，移除後 Codex 卡片永遠說提醒重複。改看是否啟用。`tests/agent-setup/inspect.test.ts` 裡寫死舊行為的那段是修正規格，在報告寫理由。
2. `CLAUDE_CONFIG_DIR`：App 的寫入端、狀態檢查、`pnpm check`、移除與復原都用同一個函式決定位置，寫入端與檢查端不可以各算各的。先用官方文件與可取得的 Claude Code 實跑，確認設了這個變數時 `settings.json`、`.claude.json`、`skills/` 各在哪裡，把證據寫進報告；和上面式子不同時以實測為準。安裝紀錄裡已有的路徑（舊位置寫過的項目）換位置後要照 #682、#726 的規則處理，不留孤兒、不多加第二個提醒。桌面 App 從桌面開啟時通常拿不到使用者在終端機設定的變數：查清楚，說明 App 這時怎麼知道，做不到就在畫面與文件說清楚，不要猜。
3. 文案。`<移除指令>` 由設定檔的鍵產生；多個鍵就列多行。中文用「你」，不用敬語、不用行話；英文同一件事。
   - 只有 plugin
     - 卡片：Work Intelligence 已停止提供 plugin，舊 plugin 不會再更新。請在終端機執行 `<移除指令>`，再回到這裡按「預覽變更」與「套用變更」。App 不會改動你的 plugin。
     - 預覽：`<Agent>` 仍啟用已停止提供的 plugin，這次不寫入它的設定。請先執行 `<移除指令>`，再重新預覽。
     - `pnpm check` ⚠：已啟用的 work-intelligence plugin 已停止提供。建議：執行 `<移除指令>`，再用桌面 App 或 `pnpm setup:agents` 設定。
   - plugin 與 App 的設定都有
     - 卡片：plugin 與 App 的設定同時存在，工具或提醒會重複。plugin 已停止提供，請執行 `<移除指令>`；App 的設定保留，不必重做。
     - 預覽：不需要變更 App 的設定；只要移除 plugin：`<移除指令>`。
     - `pnpm check` ⚠：plugin 與全域設定重複。請移除 plugin（`<移除指令>`），保留全域設定。
   - Codex 換過去後要提醒在 `/hooks` 信任一次。
   - 網頁系統狀態頁（`apps/web/src/utils/status.ts` 與兩份語系檔）：plugin 目前是綠色「正常」，改成警告色與同樣的意思。App 內看得到的網頁文字不放指令（既有規則），改說「到桌面 App 的 Agent 設定看移除步驟」。
4. `pnpm check` 不可以只因為 plugin 啟用就說「提供 MCP、skill 與 Stop hook」：checkout 更新後 plugin 的檔案可能已經不在。確認得到才說有，確認不到就說不能確認。
5. 文件：`docs/agent-setup.md`、`docs/troubleshooting.md`、`docs/releases/1.8.0-notes.md`、`CHANGELOG.md`。`docs/plugins.md` 只在開頭加一段停止提供與移除步驟，其餘等移除時再改。

不做：移除 `plugins/`、marketplace、`plugin:link`、`.mcpb`，搬 `scripts/*.mjs`，改 `.agents/skills/work-intelligence/SKILL.md`。

## 四問對照（主會話已做；你要自己重驗）
- 前例：Homebrew、VS Code 擴充、Claude Code 的 npm 版、Docker Compose v1，都是只提醒與給步驟、不替使用者移除。
- 同類：把「殘留」當「啟用」的判斷用 `git grep -nE "PluginHooksPresent|hooks\)\?\.state" -- packages apps` 再找一次；寫死 `~/.claude` 或 `.claude.json` 的地方用 `git grep -nE "\.claude\.json|\.claude[\"'/]" -- packages apps scripts` 全部列出並逐一處置。

## 完成條件
- 每項先寫會紅的測試再改；報告列「修前紅的斷言」。每項至少一個錯版，證明測試會變紅。
- 八格（兩個 Agent × 四種狀態）各有測試，卡片、預覽、`pnpm check` 三處說法一致，且只由上面的式子決定。
- 用分支 claude/plugin-removal 的 `migrate.mjs`（真的 Claude Code 與 Codex，假家目錄）重跑一次，另加「設了 CLAUDE_CONFIG_DIR」這一格：換完後 1 個 server、4 個工具、1 個 Stop 提醒。
- 隨機歷史（安裝、換位置、設或清 CLAUDE_CONFIG_DIR、開關 plugin、移除、復原，至少 300 段）：不多加第二個提醒、不丟使用者內容、不留孤兒。真值獨立重寫。
- agent-setup、desktop-core、server、web 相關測試全過；`pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都是 0。
- 不為過關放寬任何斷言；改過的既有期望值逐條寫理由。

### #728 驗收清單
- 升級後 App 與 `pnpm check` 說明已停止提供並給步驟，照做後工具和提醒各一份：本任務做（第 1、3、4 項與 migrate.mjs 重跑）。
- App 不擅自改動使用者的 plugin 設定：本任務要有測試，八格裡 plugin 的設定位元組都不變。
- 只有 plugin 才有的能力逐項列出：設計報告已列；`docs/plugins.md` 開頭那段放這張表。
- 三支共用程式搬家後的打包測試：不在本任務（後續提交）。
- 文件、介面文字、發行附件不再叫人安裝 plugin：本任務改介面文字與四份文件，發行附件留給後續提交。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md（同一份在 main 的 `tools/session-workflow/brief-principles.md`）：根因、公式優先、不疊床架屋、能刪就刪。依據：設計與前例 S/redesign/research-728-plugin-removal.md（同內容在分支 claude/plugin-removal）；裁定 S/redesign/ruling-728.md；工作記錄查詢 S/wi-q/s-setupunit.out（主會話已用過，雲端不需要）；盤點 S/redesign/research-p2-prestart-inventory.md。
先讀 `.claude/skills/worklog-code-layout`、`worklog-docs-writing`、`worklog-ui`。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一指令十分鐘內，長的放背景。Node 用 26.15.1（從 nodejs.org 下載並核對 SHA256），測試另需 24.24.0。
- 一律用暫存的假家目錄，不登入任何帳號、不碰真的設定。只用合成資料。
- 只推 `claude/plugin-notice`。不開 PR、不留言、不派子代理、不建立工作階段、不加 repo。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫根因、式子、成本；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆就是報告，標題「# plugin 停止提供的提示 實作回報」，繁體中文：起訖 SHA 與每個提交；逐項結果；修前紅；錯版表；八格實際輸出；CLAUDE_CONFIG_DIR 的證據與限制；改過的既有期望值與理由；使用者看得到的文字全文（中英）；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
