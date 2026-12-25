# Claude Code 與 Codex plugin

以 plugin 安裝 Work Intelligence 的 MCP server、agent skill 與保存提醒，不必手動編輯 Agent 設定檔。

> 回到 [README](../README.zh-TW.md)（[English](../README.md)）｜手動註冊與 `pnpm setup:agents` 見 [註冊到 Codex 與 Claude](agent-setup.md)

## 已停止提供

Work Intelligence 已停止提供 Claude Code 與 Codex 的 plugin，1.8.0 起不再更新。已經裝著的人請移除它，改用桌面 App 的「Agent」分頁設定。App 不會改動你的 plugin，移除要你自己做：

1. 打開桌面 App 的「Agent」分頁。啟用 plugin 的 Agent，卡片會寫出移除指令；指令裡 `@` 後面的名稱來自你的設定檔。
2. 在終端機執行那個指令（plugin 只能用 Agent 自己的命令列移除）。一般的形式是 `claude plugin uninstall work-intelligence@worklog-ai` 或 `codex plugin remove work-intelligence@worklog-ai`；裝了不只一個時，卡片會一行列一個。
   - Claude Code 說找不到這個 plugin 時（設定檔啟用了它，但沒有安裝紀錄），改執行卡片寫的 `claude plugin disable …`。
   - plugin 裝在自訂資料夾（`CLAUDE_CONFIG_DIR` 或 `CODEX_HOME`）時，要在設了同一個變數的終端機執行，否則 Agent 的命令列看不到它。
   - 名稱含有不能直接貼到終端機的字元時，卡片不給指令；打開卡片寫的設定檔，把它停用。
3. 回到分頁按一次「預覽變更」，照預覽的內容套用。移除前只靠 plugin 提供的項目（例如保存提醒），這時才會寫入。
4. 用 Codex 時，在 Codex 執行 `/hooks` 信任一次。

> **給開發者與命令列使用者**：`pnpm check` 會列出同樣的指令；沒有桌面 App 時，移除後在 checkout 執行 `pnpm setup:agents`。

只有 plugin 才有的能力，停止提供後的替代做法：

| plugin 提供的能力 | 改用什麼 |
|---|---|
| 一次安裝 MCP、`work-intelligence` skill 與保存提醒 hook | 桌面 App 的「Agent」分頁，或 `pnpm setup:agents` |
| `dashboard` skill（`/work-intelligence:dashboard`，請 Agent 開啟網頁） | 不再提供 skill。桌面 App 的工作列「開啟 Dashboard」，或在 checkout 執行 `pnpm dashboard` |
| `worklog-report-writing` skill（隨 plugin 安裝成 skill 檔） | 不再安裝成 skill 檔；MCP 仍以 `work-intelligence://agent/worklog-report-writing/SKILL.md` 提供同一份指南 |
| 不需要 clone 也不需要 App 的內附 MCP server（release 附件） | 桌面 App（Windows、macOS），或[獨立套件](standalone.md) |
| `.mcpb`（Claude Desktop 一般聊天的擴充） | 不再提供；手動改 Claude Desktop 的設定檔，見[「Claude Desktop（進階，手動設定）」](agent-setup.md#claude-desktop進階手動設定) |
| 不下載 checkout，直接從 git marketplace 安裝（Codex） | 不再提供；安裝桌面 App 或使用獨立套件 |

下面的內容描述停止提供前的 plugin，供還裝著它的人查閱。

## 它是什麼、不是什麼

`plugins/work-intelligence/` 是一個同時給 Claude Code 與 Codex 用的本機 plugin。它**不內含** Work Intelligence 本身，只帶一支啟動器 `scripts/launch.mjs`：啟動器找到你本機的 WorkLog.Ai checkout，執行和 `pnpm setup:agents` 註冊的同一支 `apps/mcp/dist/index.js`。因此：

- **資料庫位置不變**：預設仍是 repo 的 `data/work-intelligence.sqlite`；Agent 環境有設 `WORK_INTELLIGENCE_DB` 時照樣使用它。plugin 不會建立第二個資料庫。
- **原本的用法不受影響**：Web UI、REST API、CLI、`pnpm setup:agents`、手動 `claude mcp add`／`codex mcp add` 都照舊。plugin 不寫入、不移除任何既有設定。
- **更新方式不變**：在 repo 執行 `git pull`、`pnpm install`、`pnpm build`；plugin 經由 MCP launcher（`apps/mcp/dist/launcher.js`）執行 server，build 後同一個連線會自動換成新版，不必重新連線。尚未有 launcher 的舊 checkout 會直接執行 `apps/mcp/dist/index.js`。

| 內容 | Claude Code | Codex |
|---|---|---|
| MCP server `work-intelligence` | ✓ | ✓ |
| `work-intelligence` skill 與其 `references/` 流程指南（與 `.agents/skills/work-intelligence/` 相同） | ✓ | ✓ |
| `dashboard` skill（開啟 Web UI，見下方 [Dashboard](#dashboard)） | ✓（`/work-intelligence:dashboard`） | ✓（直接請 Agent 開啟） |
| 保存提醒 hook | ✓（`PreToolUse`、`Stop`、`PreCompact`、`SessionStart` `compact`） | ✓（`PostToolUse`、`PreToolUse`、`Stop`、`UserPromptSubmit`、`SessionStart` `compact`；需在 `/hooks` 信任） |

## 共用準備

```bash
cd /path/to/WorkLog.Ai
pnpm install
pnpm build
pnpm plugin:link
```

`pnpm plugin:link` 把這個 checkout 的路徑寫進 `~/.work-intelligence/plugin-link.json`（可用 `WORK_INTELLIGENCE_CONFIG_DIR` 改目錄），只寫這一個檔。Agent 把 plugin 複製到自己的快取後，啟動器靠它找回 repo。`pnpm plugin:link --remove` 會刪除它。

啟動器依序尋找 repo：環境變數 `WORK_INTELLIGENCE_HOME` → plugin 本身所在的 repo（從本 repo 的 marketplace 原地載入時）→ `plugin-link.json`。找不到或還沒 build 時，MCP 會在 stderr 說明原因並結束；保存提醒 hook 則靜默放行，不會擋住 Agent。

## Claude Code

```bash
claude plugin marketplace add /path/to/WorkLog.Ai
claude plugin install work-intelligence@worklog-ai
```

也可以在 Claude Code 內輸入 `/plugin marketplace add /path/to/WorkLog.Ai`，再從 `/plugin` 安裝。repo 根目錄的 `.claude-plugin/marketplace.json` 列出這個 plugin。從本機目錄加入的 marketplace 會原地載入 plugin，所以 Claude Code 不一定需要 `plugin-link.json`，但先執行 `pnpm plugin:link` 也無妨。

plugin 的 MCP server 由 Claude Code 以 plugin 名稱區分，工具與 prompt 會出現在 plugin 底下；skill 會以 `work-intelligence:work-intelligence` 出現。

## Codex

在本 repo 開啟 Codex 時，它會讀到 `.agents/plugins/marketplace.json`，可以從 `/plugins` 安裝 `work-intelligence`。要在其他專案也使用，請把它加為個人 marketplace：`codex plugin marketplace add Ponpon55837/WorkLog.Ai`（或本機路徑），再從 `/plugins` 安裝。Codex 會在自己的 marketplace clone（例如 `~/.codex/.tmp/marketplaces/worklog-ai`）裡執行 plugin，那份 clone 沒有 build，所以**必須**先在你的 checkout 執行 `pnpm plugin:link`，或在 Codex 環境設定 `WORK_INTELLIGENCE_HOME`。啟動器會略過沒有 build 的 checkout，改用連結的那一份。

Codex 的 MCP 設定在 `plugins/work-intelligence/codex.mcp.json`，以 `"cwd": "."`（plugin 根目錄）執行 `node ./scripts/launch.mjs mcp`；沒有寫 `cwd` 時 Codex 不會從 plugin 目錄啟動。Codex 的保存提醒 hook 在 `plugins/work-intelligence/hooks/codex-hooks.json`（由 `.codex-plugin/plugin.json` 的 `hooks` 指定；不用 Claude Code 的預設檔名 `hooks/hooks.json`），以 `node "${PLUGIN_ROOT}/scripts/launch.mjs" codex-finalize-reminder` 執行；Codex 從工作目錄執行 hook，所以路徑必須以 `${PLUGIN_ROOT}` 開頭。內容與 `pnpm setup:agents` 寫入 `~/.codex/hooks.json` 的相同；改用 plugin 後，請刪除 `~/.codex/hooks.json` 中指向 `apps/mcp/dist/codex-finalize-reminder.js` 的項目，否則提醒會執行兩次。

## Dashboard

plugin 不會自動啟動 Web UI；Dashboard 由 checkout 的正式模式 server 提供（預設 <http://127.0.0.1:3210>，可用 `WORK_INTELLIGENCE_PORT` 改 port），與 MCP 使用同一個資料庫。三種開法：

- **請 Agent 開啟**：說「打開 Work Intelligence dashboard」。plugin 的 `dashboard` skill 會讓 Agent 執行下列指令並回傳網址。Claude Code 也可以直接輸入 `/work-intelligence:dashboard`。
  - Claude Code：`node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" dashboard --open`，launcher 用與 MCP 相同的順序找到已 build 的 checkout（略過 Codex 沒有 build 的 marketplace clone）。
  - Codex：從 `WORK_INTELLIGENCE_HOME` 或 `~/.work-intelligence/plugin-link.json` 找到 checkout，再執行 `node "<checkout>/scripts/dashboard.mjs" --open`。Codex 的沙盒若擋下背景程序或 `127.0.0.1` 連線，Agent 會請你核准，或改由你自己執行 `pnpm dashboard`。
- **自己執行**：在 checkout 執行 `pnpm dashboard`。
- **登入時自動啟動**：執行一次 `pnpm service:install`，見 [登入自動啟動](service.md)。

`scripts/dashboard.mjs` 先檢查 `/api/health`：server 已在執行就只印出網址；否則以 `node scripts/start.mjs`（與 `pnpm start` 相同）在背景啟動，等到 health 正常再印出網址，加上 `--open` 會開啟預設瀏覽器。port 被其他程式占用、或 checkout 尚未 build 時，會說明原因並結束，不會覆寫任何設定。以這種方式啟動的 server 會持續執行，直到重新開機或你結束它。release 附的自帶 server 版本沒有 Web UI。

## 不要同時用兩種接法

plugin 與 `pnpm setup:agents`（或手動 `mcp add`）二選一即可；兩者並存時 Agent 會看到兩份相同的工具、skill 與提醒（提醒本身每段工作只會出現一次）。`pnpm check` 偵測到 Claude Code 已啟用 plugin、全域設定又註冊了 `work-intelligence` MCP 或 Stop hook 時會提出警告；只啟用 plugin 時，它不再要求手動註冊 Claude MCP、skill 與 hook。Codex 同理：`config.toml` 啟用了 `work-intelligence@…` plugin 時，doctor 不再要求手動註冊 Codex MCP 與 skill；plugin 與 `[mcp_servers.work-intelligence]` 並存時會提出警告。

從手動註冊改用 plugin：先 `pnpm setup:agents --uninstall`（預覽後確認；它也會移除 Codex 的手動設定），再安裝 plugin。這個指令只移除它自己安裝的項目；依本頁以外的說明手動加入的設定要自己移除：Claude Code 執行 `claude mcp remove work-intelligence --scope user`，並刪除 `~/.claude/settings.json` 中指向 `apps/mcp/dist/finalize-reminder.js` 的 Stop hook；Codex 執行 `codex mcp remove work-intelligence`。移除後執行 `pnpm check` 確認沒有重複。改回手動：在 Agent 中停用或移除 plugin，再執行 `pnpm setup:agents`。

## 信任與權限

- **Claude Code**：plugin 的 Stop hook 隨 plugin 啟用，不必另外授權；可在 `/hooks` 檢視，或在 `/plugin` 停用整個 plugin。第一次呼叫 MCP 工具時，Claude Code 會照一般 MCP 權限規則詢問。
- **Codex**：安裝 plugin 後，在 Codex 輸入 `/hooks`，找到 work-intelligence plugin 的 hooks，檢視後選擇信任（Trust）；未信任的 hook 會被略過，MCP 與 skill 不受影響。hook 內容改變（例如更新 plugin）後，Codex 可能要求重新信任。

## 安裝與排錯

| 症狀 | 原因與處理 |
|---|---|
| MCP 沒有連上，stderr 出現 `Work Intelligence repository not found` | Agent 把 plugin 複製到快取後找不到 checkout。在 repo 執行 `pnpm plugin:link`，或設定 `WORK_INTELLIGENCE_HOME`；也可以改用 release 附的自帶 server 版本。 |
| `Missing apps/mcp/dist/index.js in …` | 找到的 checkout 都還沒 build。在你的 checkout 執行 `pnpm install && pnpm build && pnpm plugin:link`，再重新連線 MCP。訊息列出的 Codex marketplace clone（`.codex/.tmp/marketplaces/…`）不需要 build。 |
| `NODE_SQLITE_UNSUPPORTED`、`Work Intelligence 需要 Node.js`、`node:sqlite` 相關錯誤、`ERR_UNKNOWN_BUILTIN_MODULE` 或 `no such module: fts5` | Node.js 不在 `>=24.24.0 <25 || >=26.15.1` 內（例如 22.x、23.x 或舊的 24.x）。改用 24.24.0 以上的 24.x，或 26.15.1 以上；`node --version` 確認 Agent 使用的是同一個 Node。 |
| 工具或 skill 出現兩份 | plugin 與 `pnpm setup:agents`／手動 `mcp add` 同時啟用。依上方「不要同時用兩種接法」擇一；`pnpm check` 會指出重複。 |
| 資料庫不是預期的那一個 | MCP 啟動時在 stderr 印出 `connected using <路徑>`。依序檢查 `WORK_INTELLIGENCE_DB`、`WORK_INTELLIGENCE_HOME`、`~/.work-intelligence/plugin-link.json`。 |
| 更新 repo 後 Agent 提示需要重新連線 | 只有 MCP launcher 本身更新時才會出現：重新連線一次 MCP（Claude Code 可用 `/mcp` 重新連線，或重新開啟工作階段），之後的 build 會自動切換。 |
| Dashboard 打不開 | 執行 `pnpm dashboard` 看訊息：未 build 時先 `pnpm build`；port 被占用時停止該程式或設定 `WORK_INTELLIGENCE_PORT`；server 沒有在時限內就緒時，改用 `pnpm start` 在前景執行查看錯誤。 |
| 保存提醒沒有出現 | 提醒只在「追蹤中」的專案、改過檔案且上次保存後才出現，同一段工作只提醒一次；`pnpm check` 會檢查 hook 設定。 |

其餘 MCP、資料庫與 hook 問題見 [疑難排解](troubleshooting.md)。

## 版本與檢查

`plugin.json` 的版本與根目錄 `package.json` 相同，發版時一起更新；`tests/server/plugin.test.ts` 會檢查版本、兩個 Agent 的 MCP 設定、skill 與其 `references/` 流程指南逐檔和 `.agents/skills/work-intelligence/` 一致，以及啟動器的尋找、轉送與失敗行為；`tests/server/plugin-bundle.test.ts` 會實際執行 `pnpm build:plugin`，在沒有 checkout 的暫存 HOME 啟動內附 server，確認 MCP 握手、skill resource 與資料庫位置。修改 canonical skill 後請同步複製到 `plugins/work-intelligence/skills/work-intelligence/SKILL.md`。`claude plugin validate plugins/work-intelligence` 與 `claude plugin validate .` 可檢查 Claude Code 的 manifest 與 marketplace。

## 不用 checkout 的版本（release 附件）

`pnpm build:plugin` 在 `dist/plugin/` 產生：

| 檔案 | 用途 |
|---|---|
| `work-intelligence/`、`work-intelligence-plugin-<版本>.zip` | 同一個 plugin，另外帶有以 esbuild 打包的 MCP server（`server/`），不需要 clone 或 build |
| `work-intelligence-<版本>.mcpb` | Claude Desktop 擴充，雙擊安裝 |

發行 tag 時 workflow 會把兩個檔案附到 GitHub Release。repo 內的 `plugins/work-intelligence/` 不含 `server/`，所以從本 repo marketplace 安裝的行為不變。

啟動器仍然先找 checkout（`WORK_INTELLIGENCE_HOME` → 所在 repository → `plugin-link.json`），只有找不到已 build 的 checkout 時才用內附的 server。內附 server 的資料庫：

1. `WORK_INTELLIGENCE_DB`（`.mcpb` 安裝時可填「Database file」）；相對路徑以 `~/.work-intelligence`（或 `WORK_INTELLIGENCE_CONFIG_DIR`）為基準，絕對路徑照用
2. `WORK_INTELLIGENCE_HOME` 或 `pnpm plugin:link` 指向的 checkout 的 `data/work-intelligence.sqlite`：與 Web UI 共用同一個資料庫
3. 都沒有時：`~/.work-intelligence/data/work-intelligence.sqlite`（可用 `WORK_INTELLIGENCE_CONFIG_DIR` 改目錄）

內附 server 隨 plugin 整包更新，不做 checkout 的 build 監看與重新連線提示。它需要 Node.js 24.24.0 以上的 24.x，或 26.15.1 以上（`node:sqlite` 與 FTS5，以及 2026-12 的安全修補）；`.mcpb` 的 manifest 宣告了這個需求，內附 server 在更低的 Node.js 上也會自己拒絕啟動。Claude Desktop 如何用 manifest 比對它內建的 Node.js 沒有在實機驗證過。Web UI、REST API、備份 CLI 仍需要 checkout。

- Claude Code：`claude --plugin-url <zip 的網址>` 試用一次，或解壓後加入自己的 marketplace。
- Claude Desktop：下載 `.mcpb` 後雙擊，或從「設定 → 擴充功能」安裝。
- 上架 Anthropic 目錄或 OpenAI plugin 目錄時，應提交這個自帶 server 的版本；目錄的審核規則以各平台說明為準。

claude.ai 與 ChatGPT 網頁版只能連遠端 HTTPS MCP，與「資料只留在本機」的設計衝突，目前不提供。


## 1.5.1 寫作指南資源

發行 plugin 同時包含 worklog-report-writing skill 及英文／繁體中文參考頁；MCP 也提供三個固定 resource URI。work-intelligence skill 的 `references/` 流程指南（報告、修正與回補、整理未結項、Knowledge、架構圖、讀取紀錄）放在 skill 資料夾內 `SKILL.md` 旁，只載入 skill 檔案、不讀 MCP resources 的 client 也能依核心的指引讀到；MCP 以 `work-intelligence://agent/work-intelligence/references/<guide>.md` 提供同一份內容。單獨安裝 work-intelligence skill 的 client 由其 MCP 指引按需讀取，不必另複製全域詞典。打包後需在沒有原始 checkout 的位置核對資源可讀與內容一致。
