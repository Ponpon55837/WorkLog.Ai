# 同類專案的事實對照

查證日期：每一格都是 2026-12-30。內容取自各專案的官方儲存庫或官方文件，逐格打開核對。這不是排名。

- 找到的全部專案、選法與入選理由在[盤點](peers-inventory.md)。這裡比較入選的 18 個，再加上本產品。
- 括號裡是檔案與行號，指「來源」表列出的那個提交。`README:28` 指儲存庫根目錄的 `README.md` 第 28 行。
- 「沒有查到」表示在這次讀的檔案裡沒有找到，不代表那個產品沒有這項功能。
- 只讀文件與原始碼，沒有安裝或執行別人的工具。寫的是它們自己說明的行為，不是實測結果。

## 來源

| 類別 | 專案 | 版本 | 讀的提交或頁面 | 授權 |
| --- | --- | --- | --- | --- |
| 本機記憶 | Memorix | 2.7.0 | [04a8447][memorix] | Apache-2.0（LICENSE:1） |
| 本機記憶 | Basic Memory | 2026-12-29 的提交 | [ba1f3d9][bm] | AGPL-3.0（README:4） |
| 本機記憶 | MemPalace | 3.13.0 | [8815db8][mp] | MIT（README:411） |
| 自動擷取 | claude-mem | 18.1.2 | [37f6381][cm] | Apache-2.0（README:59） |
| 自動擷取 | ai-memory | 3.8.5 | [5d22708][aim] | MIT（README:878） |
| 內建記憶 | Claude Code | 查證日的線上文件 | [官方文件][cc] | 依官方條款使用 |
| 內建記憶 | Codex | CLI 0.180.0 | [cc8ab2e][cx] | Apache-2.0（LICENSE:1） |
| 任務與交接 | beads | 2026-12-29 的提交 | [0c7c593][beads] | MIT（LICENSE:1） |
| 任務與交接 | Storybloq | 1.16.0 | [5e62733][sb] | PolyForm Shield 1.0.0，原始碼可讀但有使用限制（README:85） |
| 任務與交接 | Backlog.md | 2.1.1 | [0a20bc8][bl] | MIT（README:55） |
| 對話檢視 | agentsview | 2026-12-29 的提交 | [cf9ef7c][av] | MIT（README:9） |
| 對話檢視 | Omnilogue | 2.2.6 | [18249b9][om] | MIT（README:71） |
| 記憶函式庫 | mem0 | 2.2.1 | [01e7109][m0] | Apache-2.0（README:270） |
| 記憶函式庫 | Graphiti | 1.0.1 | [b5b3075][gr] | Apache-2.0（LICENSE:1） |
| 決策與來由 | Entire CLI | 2026-12-30 的提交 | [dfdbf25][en] | MIT（README:13） |
| 決策與來由 | cogit | 1.5.3 | [71a5b29][cg] | MIT（README:184） |
| 決策與來由 | Selvedge | 0.3.22 | [28a7b3c][sv] | MIT（README:18） |
| 連到程式碼 | Loom | 1.4.1 | [2dc2129][lm] | Apache-2.0（README:11） |
| 本產品 | Work Intelligence | 1.8.0 發行前 | `885bddc3` | MIT（LICENSE） |

讀不到的官方網域：`cursor.com`、`docs.letta.com`、`linear.app`、`developers.notion.com`、`www.notion.com`、`obsidian.md`、`help.obsidian.md`、`docs.logseq.com`、`support.atlassian.com`、`geminicli.com`、`adr.github.io`、`agents.md`、`git-scm.com`、`clickhouse.com`、`glama.ai`、`sessions-viewer.js-bridge.com`。需要時改讀同一個專案的官方儲存庫；沒有替代來源的就不列。

## 和我們最像的

這一段打開原始碼核對，不只看說明文件。每格先寫查到哪一層：

- **程式裡有**：在原始碼找到對應的資料欄位或程式。我們沒有執行它，所以不代表實測過。
- **只有文件寫**：說明文件寫了，這次沒有找到或沒有對照程式。
- **沒有查到**：文件與原始碼都沒有找到。

Memorix 讀的是 npm 套件 `memorix` 2.7.0 附的原始碼。Storybloq 與 cogit 的 npm 套件只有編譯後的檔案，Loom 單機版與 ai-memory 沒有找到附原始碼的套件，所以讀官方儲存庫的上列提交。cogit 的那個提交在 1.5.3 發行之後，可能含有還沒發行的改動。

| 做法 | Memorix | Storybloq | cogit | Loom | ai-memory | Work Intelligence |
| --- | --- | --- | --- | --- | --- | --- |
| 明確保存一筆工作 | **程式裡有**：任務紀錄分成需求、決策、驗證、風險與結果（src/knowledge/task-continuity.ts:7）；它的 Session 只有起訖時間與摘要（src/types.ts:248） | **程式裡有**：工作項目（src/models/ticket.ts:23）與交接（src/mcp/tools.ts:1067） | **程式裡有**：每則訊息自動一筆，含決策與否決的選項（packages/cli/src/schema/session.ts:24、113）；由人決定何時保存的做法**沒有查到** | **程式裡有**：工作階段摘要，含驗證、決策與下一步（server/memory/domain/session_brief.py:178、179、183）；另有記憶 | **程式裡有**：交接，含摘要、未解問題與下一步（crates/ai-memory-core/src/handoff.rs:78、80、82） | **程式裡有**：Session（packages/core/src/index.ts:618） |
| 連著檔案與提交 | **程式裡有**：記憶可帶提交代碼（src/types.ts:214），也連到檔案與函式（src/codegraph/freshness.ts:17） | **程式裡有**：問題可指到檔案、行號與版本（src/models/issue.ts:37、38、40）；提交收據（src/core/activity-landings.ts:6） | **程式裡有**：提交與檔案（packages/cli/src/schema/session.ts:116、120）；提交帶 `Thought:` 標記（packages/cli/src/git-hooks.ts:199） | **程式裡有**：摘要記檔案（server/memory/domain/session_brief.py:184）與提交代碼（server/memory/api/models_session_brief.py:70）；記憶連到函式（server/memory/domain/code_change.py:72） | **程式裡有**：交接列出碰過的檔案（crates/ai-memory-core/src/handoff.rs:84）。把一筆工作連到提交**沒有查到**；Git 提交只在初次匯入時讀（crates/ai-memory-consolidate/src/bootstrap.rs:1092） | **程式裡有**：提交與變更檔案（packages/core/src/index.ts:643、647） |
| 驗證結果與未完成事項 | **程式裡有**：六種驗證狀態（src/knowledge/task-continuity.ts:17），結案時沒有通過的驗證會標 `unverified`（:151）。獨立的未完成清單**沒有查到**，只有待驗證、風險與未結束的任務 | **程式裡有**：測試階段讀測試的結束代碼，要先在設定開啟（src/autonomous/stages/test.ts:18、27）；工作項目有前置項目（src/models/ticket.ts:31） | **程式裡有**：未完成的事與下一步（packages/cli/src/schema/session.ts:167、168）。驗證結果**沒有查到** | **程式裡有**：上次檢查的結果、未解問題與下一步（server/memory/domain/session_brief.py:178、182、183） | **程式裡有**：未解問題與下一步（crates/ai-memory-core/src/handoff.rs:80、82）。驗證結果**沒有查到** | **程式裡有**：四種驗證狀態與「還沒驗證」的說明（packages/core/src/index.ts:107、325）；未結項逐筆記錄來源（:402） |
| 標示可能過時，由人審查 | **程式裡有**：程式碼改了標可疑，找不到標過時（src/codegraph/freshness.ts:23、14）；審查狀態有四種（src/knowledge/types.ts:27）。審查者可以是人或 Agent（docs/1.2.0-CLAIM-LEDGER.md:36） | **程式裡有**：經驗有上次確認日期與取代關係（src/models/lesson.ts:13、18）。程式碼改了就標示**沒有查到**；放多久的計算還沒有功能使用（src/core/aging.ts:5） | **程式裡有**：架構決策有取代狀態（packages/cli/src/adr.ts:18）。程式碼改了就標示**沒有查到** | **程式裡有**：五種連結狀態，含改過、搬走與找不到（server/memory/domain/code_change.py:72）；修改請求可接受或拒絕（server/memory/domain/change_requests.py:40） | **程式裡有**：使用者或 Agent 的回報（crates/ai-memory-store/src/ops.rs:5835），以及可能的矛盾（crates/ai-memory-cli/src/config.rs:882）。程式碼改了就標示**沒有查到** | **程式裡有**：後來的工作改了適用的檔案就標示（packages/core/src/index.ts:1217）；由人或 Agent 審查（README.zh-TW.md:62） |
| 兩種以上的 Agent | **程式裡有**：含 Claude、Cursor、Codex（src/hooks/types.ts:31、34、36）；文件寫 21 種（README:55） | **程式裡有**：Claude Code 與 Codex（src/autonomous/client-profile.ts:10；README:40） | **程式裡有**：Claude Code 與 Codex（packages/cli/src/agents/index.ts:12、13） | **程式裡有**：Claude Code 外掛（integrations/claude-code-plugin/hooks/loom-session-brief.mjs:2）與 Codex 外掛（integrations/codex-plugin/hooks/loom-session-brief.mjs:2）；文件另列 Cursor（README:4） | **程式裡有**：含 Claude Code、Codex、Cursor（crates/ai-memory-core/src/ids.rs:242、244、248）；文件寫二十種以上（README:29） | **程式裡有**：Codex 與 Claude Code（packages/agent-setup/src/adopt.ts:49） |
| 本機畫面 | **程式裡有**：只在 `127.0.0.1` 提供的 Dashboard（src/dashboard/server.ts:1024） | **程式裡有**：Claude Code 側邊的面板（src/cli/codex-plugin-install.ts:91；README:66）。Mac App 是另外的產品，**只有文件寫**（README:42） | **程式裡有**：工作階段的地圖（packages/cli/src/server.ts:56） | **程式裡有**：Dashboard 的頁面（server/main.py:715）；單機版只在本機提供（README:137） | **程式裡有**：唯讀網頁，預設關閉（crates/ai-memory-cli/src/cli.rs:4086） | **程式裡有**：只在 `127.0.0.1` 提供的 Dashboard（apps/server/src/start-api.ts:318）；桌面 App（README.zh-TW.md:13） |

**最接近的是 Memorix 和 Loom。** 六項兩者都有對應的做法。Storybloq、cogit 與 ai-memory 也有多數項目，但都沒有查到「程式碼改了就標示」；cogit 與 ai-memory 另外沒有查到驗證結果。

### 實際不同的地方

六項裡多數大家都有，所以差別要看下面這些做法。

| 做法 | Memorix | Storybloq | cogit | Loom | ai-memory | Work Intelligence |
| --- | --- | --- | --- | --- | --- | --- |
| 一筆工作怎麼放 | 任務紀錄、記憶與提交記憶分開（src/knowledge/task-continuity.ts:7；docs/GIT_MEMORY.md:14） | 工作項目、問題、交接與經驗各自成檔（README:37） | 一則訊息一筆（README:81） | 同一條工作線共用一份摘要，每次改寫並保留舊版（docs/features/conversations-and-sessions.md:513、556） | 一段對話一頁，另有交接（docs/ARCHITECTURE.md:107、108） | 一筆 Session 放結果、決策、檔案、提交、驗證與未結項（packages/core/src/index.ts:335、643、647、650） |
| 誰寫入 | Agent，或用掛鉤自動擷取（README:55） | Agent，或人用指令（README:39、40） | 自動記錄，由小模型整理（README:102） | 外掛自動存摘要；Agent 也能自己寫（docs/features/plans-and-handoffs.md:20） | 掛鉤自動記錄（README:67） | Agent 明確保存，掛鉤只提醒（README.zh-TW.md:218）；人也能編輯（:82） |
| 多久整理一次 | 寫入時排入維護工作，在背景處理（docs/ARCHITECTURE.md:57） | 沒有查到定期整理 | 每則訊息，結束時再核對（README:81、103） | 壓縮前與結束時（integrations/claude-code-plugin/hooks/loom-session-brief.mjs:4、5） | 對話結束時（docs/ARCHITECTURE.md:106） | 保存時就是整理好的一筆；沒有背景的模型整理（SECURITY.md:9） |
| 要不要模型 | 保存與搜尋不需要（README:194） | 沒有查到另外的模型設定；工作由你的 Agent 做（README:39） | 要，用你的 Claude Code 或 Codex 登入（docs/guide/faq.md:139、docs/guide/codex.md:75） | 沒有模型也能存，但摘要沒有決策（docs/features/conversations-and-sessions.md:540、541） | 預設不用（README:71） | 不需要金鑰，產品不呼叫模型（SECURITY.md:9） |
| 資料放哪裡 | 本機 SQLite（README:49） | 專案裡的 `.story/`（README:37） | 專案裡的 `.cogit/`（docs/guide/faq.md:97） | ClickHouse（README:68）；單機版在 `~/.loom/lite`（README:137） | Git 管理的 Markdown（README:61） | 本機 SQLite（README.zh-TW.md:204） |
| 兩台電腦 | 選用的同步，預設關閉（docs/CONFIGURATION.md:877）；較後的版本優先（src/sync/merge.ts:2），同時改過時留下被換掉的那份（src/sync/engine.ts:245） | 檔案可以用 Git 追蹤（README:37） | 可以用 `git push` 送到自己的儲存庫（README:108） | 可以多人共用一台伺服器（README:290） | 可以共用一台伺服器（README:56） | 用匯出與匯入，寫入前先預覽（README.zh-TW.md:196）；兩台各自取代同一條規則時兩條都留，由你決定（docs/user-guide.md:366） |
| 日到年的工作報告 | 沒有查到 | 沒有查到 | 沒有查到 | 沒有查到 | 沒有查到 | 有，也能自訂期間（packages/core/src/index.ts:1816） |
| 桌面 App | 沒有查到 | Mac App，另外的產品（README:42） | 沒有查到 | 沒有查到 | 有安裝工具的原始碼，但沒有附在發行檔（companions/ai-memory-desktop/README.md:78） | Windows 11 x64 與 macOS（README.zh-TW.md:13） |

- 和 Memorix 比：它支援的 Agent 多得多，能自動擷取、追到函式，也有選用的同步。我們只支援兩種 Agent、不自動擷取，但一筆工作放在一起，另有日到年的報告與桌面安裝檔。驗證、提交與過時標示兩邊都有，不算差別。
- 和 Loom 比：它的摘要也有決策、驗證、檔案、提交與下一步，記憶還會跟著函式搬移，團隊可以共用。差別在它的摘要跟著一條工作線改寫並保留舊版，我們每次工作另存一筆；我們另有報告與桌面安裝檔。
- 「日到年的工作報告」是在各專案的文件與原始碼搜尋 daily、weekly、monthly、quarterly 加 report、digest、summary、review，沒有找到對應功能；換個名稱的功能可能漏掉。Storybloq 有和上次快照比較的 `storybloq recap`（README 第 399 行）。

## 資料與寫入

| 專案 | 資料存在哪裡 | 誰寫入 | 能不能追到來源 |
| --- | --- | --- | --- |
| Memorix | 本機 SQLite（README:49） | Agent 經 MCP 寫入，也可用掛鉤自動擷取（README:55） | 可以：提交代碼與變更檔案（docs/GIT_MEMORY.md:14） |
| Basic Memory | 本機 Markdown 檔與 SQLite 索引（README:34、547）；雲端選用（README:46） | AI 和人（README:34）；Claude Code 外掛在壓縮前留檢查點（plugins/claude-code/README.md:22） | 筆記就是檔案；逐筆對回原對話沒有查到 |
| MemPalace | 本機 `~/.mempalace/palace`（website/guide/configuration.md:18） | 掛鉤自動保存（README:360），也能由 Agent 寫入（website/reference/mcp-tools.md:124） | 保存的就是對話原文（README:28） |
| claude-mem | 本機 `~/.claude-mem`，雲端同步選用（README:157） | 掛鉤自動擷取，由另一個 Agent 整理（README:383、384）；也能明確保存（README:296） | 每筆 observation 有可引用的 ID（README:341） |
| ai-memory | Git 管理的 Markdown（README:61），資料庫是可重建的索引（README:63） | 掛鉤自動記錄（README:67） | 可以：每頁記錄由哪些 observation 整理而來（docs/ARCHITECTURE.md:779） |
| Claude Code | CLAUDE.md 在專案裡；自動記憶在 `~/.claude/projects/<project>/memory/`（「Storage location」） | 人寫 CLAUDE.md；Claude 寫自動記憶，本機預設開啟（「Auto memory」） | 沒有查到 |
| Codex | `~/.codex/memories`（codex-rs/memories/write/src/lib.rs:121） | 開啟後，新對話開始時由模型在背景整理以前的對話（codex-rs/memories/README.md:31、38）；預設關閉（codex-rs/features/src/lib.rs:1747） | 可以：列出原對話的檔案與 thread id（codex-rs/memories/write/templates/memories/consolidation.md:241） |
| beads | 專案裡的 `.beads/embeddeddolt/`，或 Dolt 伺服器（README:148、149） | Agent 或人用 `bd` 指令建立（README:74） | 可以：`bd history <id> --events`（README:77） |
| Storybloq | 專案裡 `.story/` 的 JSON 與 Markdown（README:37） | Agent 經 MCP，或人用指令（README:39、40） | 問題可指到檔案、行號與版本（src/models/issue.ts:36） |
| Backlog.md | 專案裡的 Markdown（README:44） | Agent 或人用指令、終端介面或網頁（README:79、90、198） | 任務就是 Git 裡的檔案（README:44） |
| agentsview | 把各 Agent 已有的對話同步到本機 SQLite（README:22） | 讀取 Agent 自己寫的對話檔，不必另外保存（README:22） | 可以：變更檔案連回那則訊息（README:53） |
| Omnilogue | 直接讀本機的對話檔（README:35） | 讀取 Agent 自己寫的對話檔，不必另外保存（README:35） | 顯示的就是原對話與工具呼叫（README:33） |
| mem0 | 函式庫預設放本機 Qdrant（mem0/configs/vector_stores/qdrant.py:16）；可自架或用雲端（README:110） | 你的程式呼叫 `add()`，預設由模型抽取（mem0/memory/main.py:760、770） | 對回原對話沒有查到 |
| Graphiti | 自備的圖資料庫（README:81） | 你的程式加入資料，由模型整理成圖（graphiti_core/graphiti.py:1397） | 可以：每個事實都連回原始資料（README:127） |
| Entire CLI | 專案的 Git 參照，預設跟程式碼一起推送（README:137） | 啟用後由掛鉤自動記錄（README:137） | 可以：提交帶 `Entire-Checkpoint` 標記，連到對話與檔案（README:137） |
| cogit | 專案裡的 `.cogit/`，Git 會忽略（docs/guide/faq.md:97） | 自動記錄每則訊息，由小模型整理（README:81、102） | 可以：提交帶 `Thought:` 標記（README:86） |
| Selvedge | 專案裡 `.selvedge/` 的 SQLite（README:31） | Agent 或人明確保存（README:76） | 記錄可帶提交代碼（docs/architecture.md:203） |
| Loom | ClickHouse（README:68）；單機版在 `~/.loom/lite`（README:137） | Agent 保存記憶，連到函式與檔案（README:54）；外掛在壓縮前與結束時自動存工作階段摘要（integrations/claude-code-plugin/hooks/loom-session-brief.mjs:4、5） | 可以：連到程式碼並指出改動的提交（README:93、94） |
| Work Intelligence | 本機 SQLite（README.zh-TW.md:204） | Agent 明確保存，通常因為你要求；掛鉤只提醒（README.zh-TW.md:218）。人也能在 Dashboard 編輯（README.zh-TW.md:82） | 可以：Session 有檔案、提交與驗證（packages/core/src/index.ts:643、647、650）；未結項記錄來源 Session（:402） |

## 過時、雲端與支援範圍

| 專案 | 過時或矛盾時 | 需要雲端服務或模型金鑰嗎 | 支援哪些 Agent |
| --- | --- | --- | --- |
| Memorix | 引用的程式碼改了就標為可疑，找不到就標為過時（src/codegraph/freshness.ts:23、14） | 本機保存與搜尋不需要模型金鑰（README:194） | 21 種工具與其他 MCP client（README:55） |
| Basic Memory | 有整理矛盾與過時內容的技能，先列計畫（skills/memory-defrag/SKILL.md:3） | 本機版不需要雲端；雲端每月 19 美元起（README:185） | Claude、Codex、Cursor、ChatGPT 等（README:32） |
| MemPalace | 可以把事實標為已結束（website/concepts/knowledge-graph.md:13）；自動偵測矛盾還在規劃（website/concepts/contradiction-detection.md:4） | 不需要（README:296） | Claude Code、Codex CLI、Cursor 有自動保存（README:360）；其他可用 MCP |
| claude-mem | 沒有查到 | 本機使用不需要雲端帳號（README:257）；整理時會用所選的模型（README:398）。使用統計預設開啟，可關閉（README:157） | Claude Code、Codex、Cursor、OpenCode 與另外 11 種（README:138） |
| ai-memory | 記憶隨時間淡出（README:74），標出可能的矛盾（README:79） | 預設不呼叫模型，不需要金鑰（README:71） | 二十種以上（README:29） |
| Claude Code | 指示互相矛盾時可能任選其一（「Consistency」）；`/doctor prompt-audit` 可以檢查（「Audit your instruction files」） | 需要能使用 Claude 的帳號或供應商（官方文件 [Authentication](https://code.claude.com/docs/en/authentication)） | Claude Code；也能讀 AGENTS.md（「AGENTS.md」） |
| Codex | 由模型在整理時處理（codex-rs/memories/write/templates/memories/consolidation.md:334）；引用時要說可能過時（codex-rs/ext/memories/templates/memories/read_path.md:58） | 需要 ChatGPT 帳號或 API 金鑰（README:70、72） | Codex（README:1） |
| beads | 可標示被哪一筆取代，舊的會關閉（docs/CLI_REFERENCE.md:2656）；列出久未更新的項目（:2142） | 本身不需要；選用的 AI 比對要金鑰（docs/CLI_REFERENCE.md:2047） | Claude Code、Codex、Cursor 等（README:45） |
| Storybloq | 經驗可標示取代了哪一筆，並記上次確認日期（src/models/lesson.ts:13、18） | 沒有查到需要帳號；審查功能要用 Codex 等工具的登入（README:64） | Claude Code、Codex（README:40） |
| Backlog.md | 決策可以標示被哪一筆取代（CLI-INSTRUCTIONS.md:54） | 不需要（README:55） | Claude Code、Codex、Cursor 等（README:198） |
| agentsview | 抽取出來的知識可以核准或封存，仍是實驗功能（README:58） | 不需要；伺服器預設只在本機（README:773） | 讀得到 Claude Code、Codex、Cursor 等的對話（README:374、377、383） |
| Omnilogue | 沒有查到 | 不需要帳號，不上傳對話（README:35） | 讀得到 Claude Code、Codex CLI、Cursor 等的對話（README:41） |
| mem0 | 抽取時只新增、不覆寫（README:58）；可設到期日（mem0/memory/main.py:788） | 需要模型，預設用 OpenAI，可換供應商（README:197） | 以函式庫或服務接入，不限編碼 Agent（README:110） |
| Graphiti | 事實有有效期間，變動時舊的標為失效而不刪除（README:125） | 需要模型與圖資料庫（README:81、167）；模型可以用本機的（README:282） | 以函式庫接入（README:81）；另有 MCP 伺服器（README:348） |
| Entire CLI | 沒有查到 | 記錄對話不需要帳號（README:51）；託管與審查功能要登入（README:59） | Claude Code、Codex、Cursor 等（README:11） |
| cogit | ADR 有取代狀態（docs/guide/adr.md:22） | 沒有伺服器與帳號（README:107）；整理時用你自己的 Claude Code 或 Codex 登入（docs/guide/faq.md:139、docs/guide/codex.md:75） | Claude Code、Codex CLI（README:118） |
| Selvedge | 列出到了重新檢視時間，或條件已成立的決策（README:569） | 不需要（README:32） | Claude Code、Codex CLI、Cursor 等（README:320、321、322） |
| Loom | 函式或檔案改了就標示，原文不變（README:93、95） | 單機版啟動不需要金鑰（README:122）；使用統計預設開啟，可關閉（docs/features/observability/telemetry.md:22、README:138） | Claude Code、Codex、Cursor 與其他 MCP client（README:4） |
| Work Intelligence | 後來的 Session 改了適用的檔案就標示可能過時（packages/core/src/index.ts:1217），可用新的取代（:1132）；由人或 Agent 審查（README.zh-TW.md:62） | 不需要；產品程式不呼叫模型，不送出記錄（SECURITY.md:9） | Codex、Claude Code（packages/agent-setup/src/adopt.ts:49） |

## 怎麼安裝

「桌面安裝檔」指下載後可以直接安裝的 App。只列官方說明寫的主要方式。

| 專案 | 桌面安裝檔 | 要先裝執行環境嗎 | 安裝方式 |
| --- | --- | --- | --- |
| Memorix | 沒有查到 | Node.js 22.19 以上（README:194） | `npm install -g memorix`（README:197） |
| Basic Memory | 沒有查到 | Python，經由 uv（README:79）；雲端版不必安裝（README:201） | `uv tool install`（README:82） |
| MemPalace | 沒有查到 | Python 3.10 以上（README:382） | `uv tool install` 或 `pip`（README:86、98） |
| claude-mem | 沒有查到 | Node.js 20.19 以上的 20.x，或 22.12 以上（README:450） | `npx claude-mem install`（README:148） |
| ai-memory | 有原始碼，還沒有附在發行檔（companions/ai-memory-desktop/README.md:78） | 不用：單一執行檔（README:94） | 安裝腳本、Scoop 或 Homebrew（README:226、279、304） |
| Claude Code | 有：macOS、Windows、Linux（官方文件 [Setup](https://code.claude.com/docs/en/setup)） | 不用；改用 npm 安裝時才要 Node.js（同一頁） | 安裝腳本、Homebrew 或 WinGet（同一頁） |
| Codex | 有桌面 App（README:7）；支援哪些系統這次沒有查到 | 用 npm 安裝時要 Node.js（README:42）；安裝腳本與 Homebrew 沒有寫需要 | 安裝腳本、npm 或 Homebrew（README:19、42、47） |
| beads | 沒有查到 | 用 npm 安裝時要 Node.js（README:115）；其他方式沒有寫需要 | Homebrew、npm 或安裝腳本（README:114、115、116） |
| Storybloq | 另外的 Mac App，在 App Store（README:42） | Node.js 20 以上（README:62） | `npm install -g`（README:58） |
| Backlog.md | 沒有查到 | 用 npm 或 Bun 安裝時要有對應的環境（README:152、153）；也可用 Homebrew（README:154） | npm、Bun、Homebrew 或 Nix（README:152、153、154、155） |
| agentsview | 有：macOS、Windows（README:83） | 桌面 App 與安裝腳本沒有寫需要；用 PyPI 時要 Python（README:107） | 桌面 App、安裝腳本、Homebrew 或 Docker（README:83、74、85、95） |
| Omnilogue | 有：macOS、Windows、Linux（README:18） | 沒有寫需要 | 下載安裝檔，或用 Homebrew（README:18、23） |
| mem0 | 沒有：是函式庫或自架服務（README:110） | Python 或 Node.js（README:123、136） | `pip install` 或 `npm install`（README:123、136） |
| Graphiti | 沒有：是函式庫（README:81） | Python 3.11 以上，加上圖資料庫（README:164、165） | `pip install`（README:187） |
| Entire CLI | 沒有查到 | Git 2.29 以上（README:47） | Homebrew 或安裝腳本（README:31、32、33） |
| cogit | 沒有查到 | Node.js 22.13 以上（README:118） | `npm install -g @cogit/cli`（README:121） |
| Selvedge | 沒有查到 | uv 與 Python，建議 3.11 到 3.14（README:55、56） | `uv tool install`（README:51） |
| Loom | 沒有查到 | 單機版套件還沒上架，目前要用 Docker（README:123、125）；上架後要 Node.js 或 Python（README:129、132） | 目前用 Docker（README:125） |
| Work Intelligence | 有：Windows 11 x64、macOS（README.zh-TW.md:13）。沒有 Linux 桌面安裝檔（README.zh-TW.md:232）；安裝檔沒有發行者簽章（README.zh-TW.md:21） | 桌面 App 不用，已內含 Node.js（docs/standalone.md:3）；命令列的獨立套件要 Node.js（README.zh-TW.md:232） | 建議下載桌面 App（README.zh-TW.md:13）；開發者也能從原始碼啟動（README.zh-TW.md:240） |

## 帶走、刪除與畫面

| 專案 | 匯出與刪除 | 畫面 |
| --- | --- | --- |
| Memorix | 可匯出 Markdown（docs/API_REFERENCE.md:171）；可刪除記憶（:1586） | 本機 Dashboard（docs/DASHBOARD.md:27） |
| Basic Memory | 檔案放在自己的磁碟，可直接帶走（README:186、190） | 用 Obsidian 或編輯器看（README:209）；雲端版有網頁（README:201） |
| MemPalace | 可匯出（website/reference/cli.md:151）；可逐筆刪除（website/reference/mcp-tools.md:159） | 沒有查到 |
| claude-mem | 有匯出與匯入的腳本（docs/public/usage/export-import.mdx:96） | 本機網頁（README:316、326） |
| ai-memory | Markdown 檔可直接帶走（README:61）；有清除指令（README:95） | 唯讀網頁，要另外開啟（README:656） |
| Claude Code | 自動記憶是 Markdown，可編輯或刪除（「Audit and edit your memory」） | 對話中用 `/memory` 瀏覽（「View and edit with /memory」） |
| Codex | 沒有查到 | 沒有查到 |
| beads | `bd export`（docs/CLI_REFERENCE.md:3011）；`bd prune`、`bd purge` 清除（:5696、:5762） | 官方是命令列；其他畫面由社群製作（README:586） |
| Storybloq | 可匯出 JSON 或 Markdown（README:400）；可刪除（README:352） | Claude Code 側邊的面板（README:66）；另有 Mac App（README:42） |
| Backlog.md | 任務就是 Markdown；可匯出成網頁（README:269）；可刪除（CLI-INSTRUCTIONS.md:198） | 本機網頁看板與終端介面（README:79、90、187） |
| agentsview | 可匯出 HTML（README:63）；可移到垃圾桶（docs/usage.md:1220） | 本機網頁與桌面 App（README:23） |
| Omnilogue | 可匯出 HTML 或 JSON（CHANGELOG.md:562）；可清除遺失位置的對話（CHANGELOG.md:136） | 桌面 App，支援 macOS、Windows、Linux（README:18） |
| mem0 | 可刪除（mem0/memory/main.py:1883）；專用匯出沒有查到 | 自架與雲端版有 Dashboard，函式庫沒有（README:114） |
| Graphiti | 可移除加入過的資料（graphiti_core/graphiti.py:2346）；專用匯出沒有查到 | 沒有內建，要自己做（README:108） |
| Entire CLI | 紀錄是 Git 參照，可用 Git 帶走（README:137）；可刪除 checkpoint（README:179） | 命令列；另有 entire.com 網站（README:154） |
| cogit | `cogit prune` 刪除舊紀錄（README:110）；專用匯出沒有查到 | 本機的工作階段地圖（README:83） |
| Selvedge | 可匯出 CSV（README:287）；預設不刪除，可設保留天數（README:714） | 命令列；網頁還在規劃（docs/architecture.md:2216） |
| Loom | 可匯出 Markdown（docs/reference/cli.md:539） | Dashboard（README:73、137） |
| Work Intelligence | 專案匯出 JSON（apps/server/src/routes/system.ts:409）；Session 可複製成 Markdown（apps/web/src/components/domain/SessionPanel.vue:59）；知識頁與報告可下載 Markdown（docs/user-guide.md:253、103）。作廢後可永久刪除 Session（apps/server/src/routes/sessions.ts:43），也可刪除專案（apps/server/src/routes/projects.ts:175） | 本機 Dashboard；桌面 App 支援 Windows x64 與 macOS（README.zh-TW.md:13） |

## 各自比較合適的情況

這張表是依上面的事實整理的判斷。

| 專案 | 它做得比較好的地方 | 什麼情況選它比較合適 |
| --- | --- | --- |
| Memorix | 支援的工具多；能追到函式；驗證狀態分得細 | 常換用很多種 Agent，或想自動擷取 |
| Basic Memory | 資料就是人能編輯的 Markdown；有雲端與團隊版 | 想把筆記留成檔案，或要跨裝置使用 |
| MemPalace | 保存對話原文，不經過摘要 | 想找回當時一字不差的內容 |
| claude-mem | 不必要求就會記錄；支援的 Agent 多；有雲端同步 | 不想提醒 Agent 保存，也接受由模型整理 |
| ai-memory | 自動記錄而且預設不用模型；有多人共用的伺服器 | 想自動交接，或整個團隊共用一份記憶 |
| Claude Code | 已經內建，開場自動載入 | 只用 Claude Code，需要的是規則與少量偏好 |
| Codex | 已經內建，開啟後自動整理 | 只用 Codex，想讓它自己記住以前的對話 |
| beads | 任務相依、稽核與多寫入者 | 多個 Agent 分工處理有先後相依的長任務 |
| Storybloq | 從計畫、審查到交接有一套流程 | 想讓 Agent 照固定流程做，並跟著專案保存 |
| Backlog.md | 看板、驗收條件與 Markdown 任務 | 想先審任務與計畫，再讓 Agent 動手 |
| agentsview | 能搜尋很多種 Agent 的完整對話，並統計費用 | 想找回對話原文，或看用量 |
| Omnilogue | 桌面 App 支援三種系統，讀現有的對話檔 | 只想瀏覽以前的對話，不想改變工作方式 |
| mem0 | 可嵌入自己的程式，模型與向量庫都能換 | 正在開發自己的 Agent 或應用 |
| Graphiti | 事實有有效期間，能查某個時間點的狀態 | 開發的應用需要追蹤事實怎麼變 |
| Entire CLI | 每個提交自動連到完整對話 | 想從提交回看整段對話，也接受推到 Git 遠端 |
| cogit | 從一行程式碼找回理由；自動記下否決的選項 | 想逐行追問「為什麼」，不想手動保存 |
| Selvedge | 決策可寫明何時該重新檢視 | 只想明確保存決策與否決的做法 |
| Loom | 記憶跟著函式搬移與改名；自動存工作階段摘要；可給團隊自架 | 程式碼常重構，或要團隊共用 |
| Work Intelligence | 一筆工作連著檔案、提交、驗證與未完成事項；有報告與桌面 App；不需要模型金鑰 | 用 Codex 或 Claude Code，想在自己的電腦查「做過什麼、為什麼、還剩什麼」 |

## 不是同類，但常拿來做這件事的工具

這些工具的用途更廣，不是專門替 Agent 保存工作，所以分開列。先確認有官方外掛、範本或 MCP 連接，或有公開專案真的這樣用，再決定列不列。沒有寫提交的來源，讀的是查證日的預設分支或線上文件。

| 工具 | 有人這樣用的來源 | 結果 |
| --- | --- | --- |
| Obsidian | 官方提供給 Agent 的技能，列出 Claude、Codex、Cursor 等（[obsidian-skills][obs] README:3、35） | 列入筆記類 |
| Notion | 官方 MCP 伺服器，Agent 可讀寫頁面（[notion-mcp-server][nt] README:6、12） | 列入筆記類 |
| Logseq | 官方桌面程式內有 MCP 伺服器的程式碼（[logseq][ls] src/electron/electron/mcp_server.cljs:1），官方使用說明讀不到 | 不列入 README：用法查不到 |
| GitHub Issues | 官方 MCP 伺服器可建立與更新 issue（[github-mcp-server][gh] README:9）；[ccpm][ccpm] 用 issue 當 Agent 工作的依據（README:115） | 列入議題追蹤 |
| Jira | 官方 MCP 伺服器，附 Claude Code 與 Codex 的設定（[atlassian-mcp-server][at] README:47、115、116） | 列入議題追蹤 |
| Linear | GitHub 官方文件說明 Copilot 可直接處理 Linear 的 issue（[整合說明][lin]）；Linear 自己的網站讀不到 | 列入議題追蹤，只寫這份文件有的事 |
| git 歷史加 ADR | 官方 ADR 範本（[MADR][madr] README:14）；cogit 會把 ADR 帶給 Agent（docs/guide/adr.md:22） | 列入 |
| 專案裡的 Markdown | [AGENTS.md][ag] 格式；Claude Code 讀 CLAUDE.md（[官方文件][cc]）；[planning-with-files][pwf] 用三個 Markdown 檔記計畫、發現與進度（README:15） | 列入 |

「比 WorkLog.Ai 多或少」是依上面的來源與本產品的程式整理的判斷。少的那一項指工具本身沒有這種固定欄位或自動行為；用範本或外掛可以自己補。

| 工具 | 適合做什麼 | 記 Agent 的工作時多了什麼 | 少了什麼 | 什麼時候用它就夠了 | 能不能搭配 |
| --- | --- | --- | --- | --- | --- |
| 筆記：Obsidian、Notion | 寫與整理各種筆記 | 內容不限於程式；Obsidian 的筆記是 Markdown 檔（obsidian-skills README:113），Notion 有託管服務（notion-mcp-server README:6） | 沒有固定的驗證、變更檔案與未完成欄位；適用的檔案改了，筆記不會自己標示 | 已經有整理筆記的習慣，而且由你決定要記什麼 | 可以：Session 複製成 Markdown，知識頁與報告下載成 Markdown，再自己貼上。沒有自動同步 |
| 議題追蹤：GitHub Issues、Linear、Jira | 安排與分派要做的事 | 團隊共用；GitHub 的 issue 有相依關係與子項目（[About issues][ghi]），合併 PR 可自動關閉 issue（[連結 PR][ghl]） | 重點是要做的事；做完後的決策與驗證要自己寫進內容或留言 | 每件工作都已經有 issue，結果也寫在裡面 | 可以：把 Session 的 Markdown 貼進 issue。沒有自動建立或同步 |
| git 歷史加 ADR | 保存程式改動與重要決策 | 跟著專案走，每個人都拿得到；`git blame` 可以查某一行是哪個提交改的（[git-blame][gb]:21） | 沒寫進提交說明的事查不到；ADR 的狀態由人更新（[MADR 範本][madr] template/adr-template.md:3） | 提交說明寫得完整，重要決策也都有 ADR | 可以：Session 記錄提交代碼（packages/core/src/index.ts:643）。不會替你寫 ADR |
| 專案裡的 Markdown | 給 Agent 看的規則、計畫與進度 | 不必安裝；Claude Code 開場會載入 CLAUDE.md | 檔案會越來越長，要自己整理；沒有依專案、日期或驗證結果的篩選 | 只需要幾條規則，或只追蹤手上這一件工作 | 可以：Session 複製成 Markdown 後自己存檔。規則仍適合放在 CLAUDE.md 或 AGENTS.md |

Work Intelligence 這邊的依據：複製成 Markdown 在 `apps/web/src/components/domain/SessionPanel.vue:59`；知識頁下載在 `apps/web/src/composables/useKnowledgePageDownload.ts:47`；報告下載見 `docs/user-guide.md:103`。

## Work Intelligence 不適合的情況

- 希望完全自動記錄。Agent 沒有保存，就不會有那一筆工作；掛鉤只提醒，不會代為保存（README.zh-TW.md:218）。
- 需要團隊共用或跨裝置同步。API 只在本機 `127.0.0.1` 提供（apps/server/src/start-api.ts:318），沒有同步服務。
- 主要使用 Codex 與 Claude Code 以外的 Agent。目前只支援這兩種；Memorix、claude-mem 與 ai-memory 支援的比較多。
- 需要靜態加密。JSON 匯出沒有加密，資料庫與備份也應視為含私人記錄（docs/user-guide.md:390）。
- 需要 Linux 桌面安裝檔，或有發行者簽章的安裝檔（README.zh-TW.md:21、232）。
- 只需要幾條規則。CLAUDE.md 或 AGENTS.md 就夠了。
- 要求資料完全不離開電腦。產品不會上傳記錄，但 Agent 讀到的內容可能由 Agent 送往遠端模型（SECURITY.md:9）。

[memorix]: https://github.com/AVIDS2/memorix/tree/04a84477759cae3c1ef2b816e5911fac3fe6dd12
[bm]: https://github.com/basicmachines-co/basic-memory/tree/ba1f3d9d5cad2f6fdd9f7e4d42b62ae461d8e341
[mp]: https://github.com/MemPalace/mempalace/tree/8815db887bd3c6a078cc9bcdffacecf5f898b408
[cm]: https://github.com/thedotmack/claude-mem/tree/37f6381b5c87cc6a07b79474e4e85a1cdf169ead
[aim]: https://github.com/akitaonrails/ai-memory/tree/5d22708a12e72bce1e5a69ca947abc1b20a37ad2
[cc]: https://code.claude.com/docs/en/memory
[cx]: https://github.com/openai/codex/tree/rust-v0.180.0
[beads]: https://github.com/gastownhall/beads/tree/0c7c59330f4d47d492923af2575eee1e7051941f
[sb]: https://github.com/Storybloq/storybloq/tree/5e627331ded4c9d9cd6ecdd8e5d3103272f68af3
[bl]: https://github.com/MrLesk/Backlog.md/tree/0a20bc83f55187038997e67a5e956050591a1b2b
[av]: https://github.com/kenn-io/agentsview/tree/cf9ef7c0bf44c5ff82686e01258682b9ffe68ff5
[om]: https://github.com/jhlee0409/omnilogue/tree/18249b949725ce97e11fe1d780a0741fb80cab66
[m0]: https://github.com/mem0ai/mem0/tree/01e71093f862b7a76d83384433f7be3a955da06e
[gr]: https://github.com/getzep/graphiti/tree/b5b3075fc80edbb72e5cc04b66fc21218bca295a
[en]: https://github.com/entireio/cli/tree/dfdbf256aea331ffe43e6c7f5899f2e0cb8348ce
[cg]: https://github.com/erensrtky/cogit/tree/71a5b29dc78c49cc5751344cbc3c76b3c1fb4f02
[sv]: https://github.com/masondelan/selvedge/tree/28a7b3c2fb365cddf6fa12a623fff230a2df2b5a
[lm]: https://github.com/ClickHouse/loom/tree/2dc21293b4104f00ac488d3843eda0f0e7fb9eec
[obs]: https://github.com/obsidianmd/obsidian-skills/tree/43d0e1faa2c671b07264cfd5e2406d6f5745eba5
[nt]: https://github.com/makenotion/notion-mcp-server/tree/9508ae7c1b19baff04e247d864cf82cf42e53072
[ls]: https://github.com/logseq/logseq/tree/da145f0ab6bd1383577f0e9474da1ac92de892b1
[gh]: https://github.com/github/github-mcp-server/tree/abadc771cdadacb4de16dc59dd8faf748ee82ab6
[ccpm]: https://github.com/automazeio/ccpm
[at]: https://github.com/atlassian/atlassian-mcp-server/tree/1b4f2d5304589c9a562753850150843bb4fea2a5
[lin]: https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-linear
[madr]: https://github.com/adr/madr/tree/0aeec91ad7d208ecc1e8244b4d8b73ee11aeb26d
[ag]: https://github.com/agentsmd/agents.md
[pwf]: https://github.com/OthmanAdi/planning-with-files
[ghi]: https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issues
[ghl]: https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue
[gb]: https://github.com/git/git/blob/master/Documentation/git-blame.adoc
