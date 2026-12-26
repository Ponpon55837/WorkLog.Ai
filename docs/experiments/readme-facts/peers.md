# 同類專案的事實對照

查證日期：每一格都是 2026-12-26，逐格打開官方頁面或官方發行的套件核對。依專案名稱的字母順序排列，本產品放最後；不是排名。查不到的寫「沒有查到」。

## 選法

「同類」指為編碼 Agent 保存跨工作階段的記錄或記憶，而且文件或套件可公開查閱。每種做法至少選一個：

| 專案 | 版本 | 代表的做法 | 主要來源 |
| --- | --- | --- | --- |
| Basic Memory | 1.1.0 | 人與 AI 共寫的 Markdown 筆記 | [PyPI 原始碼套件][bm] |
| beads | 1.4.2 | 任務與工作追蹤 | [Go module 文件][beads] |
| Claude Code 內建記憶 | 文件，查證日版本 | 規則檔與 Agent 內建記憶 | [官方文件][cc] |
| claude-mem | 17.20.8 | 自動擷取對話 | [npm 套件][cm] |
| Codex 內建記憶 | CLI 0.180.0 | Agent 內建記憶 | [官方儲存庫][cx]的 0.180.0 標籤與 [npm 套件][cxn] |
| Cursor Rules | 文件，查證日版本 | 編輯器的專案規則檔 | [官方文件][cu]讀不到 |
| mem0 | 2.2.1 | 記憶函式庫與服務 | [PyPI 原始碼套件][m0] |
| Work Intelligence | `cc89b549` | 明確保存的工作記錄 | 本 repository |

沒有選入：MCP 官方的參考記憶伺服器（用途是示範）、Serena（重點是程式碼導覽）、其他以 MCP 保存記憶的小型專案（做法已有代表，而且只查到自述）。

各欄的事實取自上表的來源；套件內的檔案位置寫在括號裡。Cursor 的文件網域在這個環境被網路政策擋下，搜尋摘要不當作依據，所以讀不到原頁的格子一律寫「沒有查到」，README 初稿也不列它。Codex 的文件網域同樣讀不到，改讀官方儲存庫裡同一版的說明與程式。那代表這次沒有讀到，不代表那個產品沒有這項功能。

## 資料與寫入

| 專案 | 資料存在哪裡 | 誰寫入 | 能不能追到來源 |
| --- | --- | --- | --- |
| Basic Memory | 本機 Markdown 檔，另有 SQLite 索引（README:462），也可用 Postgres（README:694）；雲端選用 | AI 與人都可寫；Claude Code 外掛在壓縮前自動留檢查點（plugins/claude-code） | 筆記就是檔案；逐筆對回原對話的機制沒有查到 |
| beads | repository 內 `.beads/embeddeddolt/`，或 Dolt 伺服器（README:148） | Agent 或人用 `bd` 指令明確建立 | 可以：`bd history <id> --events`、`bd provenance`（README:77、docs/CLI_REFERENCE.md:1351） |
| Claude Code | CLAUDE.md 在專案裡；自動記憶在 `~/.claude/projects/<project>/memory/` | CLAUDE.md 由人寫；自動記憶由 Claude 寫，本機預設開啟 | 逐筆來源沒有查到 |
| claude-mem | 本機 `~/.claude-mem`，SQLite；雲端同步選用（README:151） | 掛鉤自動擷取，由另一個 Agent 整理；也能明確保存 | 每筆 observation 有可引用的 ID（README:333）；逐筆對回原對話沒有查到 |
| Codex | `~/.codex/memories` 的 Markdown 檔，加上本機狀態資料庫（codex-rs/memories/README.md「Phase 2」、memories/write/src/lib.rs:121） | 開啟記憶功能後，新對話開始時在背景由模型逐段擷取，再由內部 Agent 整理；預設關閉（features/src/lib.rs:1743） | 整理結果列出原對話的檔案路徑與 thread id（memories/write/templates/memories/consolidation.md:241）；回答用到記憶時要附引用（ext/memories/templates/memories/read_path.md:75） |
| Cursor | 沒有查到 | 沒有查到 | 沒有查到 |
| mem0 | 函式庫預設本機 Qdrant（mem0/configs/vector_stores/qdrant.py:16）；也可自架或用雲端 | 程式呼叫 `add()`，預設由 LLM 抽取（mem0/memory/main.py:770） | 有每筆記憶的變更歷史 `history()`（main.py:1960）；對回原對話沒有查到 |
| Work Intelligence | 本機 SQLite，設定在 `~/.work-intelligence` | Agent 明確保存，通常因為使用者要求；啟用 hook 時，改了檔案卻沒保存會提醒一次（README.zh-TW.md:227）。人也能在 Dashboard 寫；不擷取對話 | 可以：Session 有檔案、提交與驗證；未結項與 Knowledge 記錄來源 Session（packages/core/src/index.ts:378、1031） |

## 過時、雲端與支援範圍

| 專案 | 過時或矛盾時 | 需要雲端服務或金鑰嗎 | 支援哪些 Agent |
| --- | --- | --- | --- |
| Basic Memory | `memory-defrag` 技能整理矛盾與過時內容，先列計畫（skills/memory-defrag） | 本機版不需要；雲端個人方案每月 19 美元（README:146） | Claude、Codex、Cursor、ChatGPT 與其他 MCP client（README:130） |
| beads | `bd supersede` 以新的一筆取代並關閉舊的（docs/CLI_REFERENCE.md:2653）；`bd stale` 列出久未更新的工作（docs/CLI_REFERENCE.md:2139） | 本身不需要；自動壓縮與 AI 比對重複要模型金鑰，另有不需金鑰的做法（docs/CLI_REFERENCE.md:6214、2045） | Claude Code、Codex、Cursor 等（README:45） |
| Claude Code | 指示互相矛盾時可能任選其一；`/doctor prompt-audit` 可檢查指示檔 | 需要能使用 Claude 的帳號或供應商；記憶檔在本機 | Claude Code；也能讀 AGENTS.md |
| claude-mem | 沒有查到 | 不需要雲端帳號（README:251）；整理時會用所選的模型（README:390）。使用統計預設開啟，可關閉（README:151） | Claude Code、Codex、Cursor、OpenCode 等；其他 MCP client 可以搜尋（README:251） |
| Codex | 整理時由模型處理矛盾與過時內容，來源刪除後清掉只靠它的記憶（consolidation.md:170、334）；太久沒用到的不再選入（README「Phase 2」）；使用時要說明可能過時（read_path.md:65） | 需要能使用 Codex 的帳號或供應商；記憶檔在本機，擷取時把對話內容送給模型（README「Phase 1」） | Codex |
| Cursor | 沒有查到 | 沒有查到 | 沒有查到 |
| mem0 | 抽取只新增、不覆寫（README:57）；可設到期日，也可自行更新 | 預設需要 OpenAI 的模型與 embedding（mem0/llms/openai.py:40、mem0/embeddings/openai.py:15），可換供應商 | 以 SDK 或服務接入，不限編碼 Agent |
| Work Intelligence | 標示可能過時（packages/core/src/index.ts:1050），可用新的一筆取代舊的（:1044）；是否真的過時由人或 Agent 審查 | 不需要；產品程式不呼叫模型 | 連接設定只支援 Codex 與 Claude Code（packages/agent-setup/src/adopt.ts:49） |

## 帶走、授權與畫面

| 專案 | 匯出與刪除 | 授權 | 畫面 |
| --- | --- | --- | --- |
| Basic Memory | 檔案可直接帶走；可刪除筆記 | AGPL-3.0-or-later（PKG-INFO） | 本機用 Obsidian 或編輯器看；雲端版有網頁 |
| beads | `bd export`（docs/CLI_REFERENCE.md:3010）；`bd prune`、`bd purge` 永久刪除已關閉的項目（:5663、:5722） | MIT（LICENSE） | 官方是命令列；網頁與終端介面是社群專案（README:219） |
| Claude Code | 純 Markdown，可直接編輯、複製或刪除；`/memory` | 專有條款（npm 套件 LICENSE.md，2.1.358） | 在對話中用 `/memory` 瀏覽 |
| claude-mem | 可刪除 observation（plugin/scripts/server-service.cjs 的 `deleteObservation`）；可選擇逐筆複製到 GBrain（README:367）；OpenClaw 版的決策工具可匯出 Markdown（README:238）；主程式的整批匯出指令沒有查到 | Apache-2.0（package.json） | 有本機網頁（README:310） |
| Codex | 沒有查到 | Apache-2.0（npm `@openai/codex` 0.180.0 的 package.json） | 沒有查到 |
| Cursor | 沒有查到 | 沒有查到 | 沒有查到 |
| mem0 | `delete()`、`delete_all()`（main.py:1883、1904）；專用匯出沒有查到 | Apache-2.0（PKG-INFO） | 自架與雲端有 Dashboard；函式庫沒有（README:113） |
| Work Intelligence | 專案可匯出 JSON；作廢後可永久刪除 Session，也可刪除整個專案（apps/server/src/routes/sessions.ts:43、packages/storage/src/project-deletion-service.ts:410） | MIT（LICENSE） | 本機 Dashboard；桌面 App 支援 Windows x64 與 macOS |

## 各自比較合適的情況

這張表是依上面的事實整理的判斷。Cursor 沒有讀到原頁，所以不列。

| 專案 | 它做得比較好的地方 | 什麼情況選它比較合適 |
| --- | --- | --- |
| Basic Memory | 資料就是人能直接編輯的 Markdown；支援的 client 多；有跨裝置與團隊雲端 | 想把筆記留在 Obsidian 或一般檔案裡，或要跨裝置使用 |
| beads | 任務相依、可接手的工作與稽核；資料跟著 repository 走，可用 Git remote 同步 | 多個 Agent 分工處理有相依關係的長任務 |
| Claude Code | Claude Code 內建，不必另外安裝；開場自動載入 | 只用 Claude Code，需要的是規則與少量偏好 |
| claude-mem | 不必要求就會記錄；支援的 Agent 多；有選用的雲端同步 | 不想每次提醒 Agent 保存，也接受由模型整理對話內容 |
| Codex | Codex 內建，不必另外安裝；開啟後自動從以前的對話整理 | 只用 Codex，想讓它自己記住以前的對話 |
| mem0 | 可嵌入自己的程式；模型、embedding 與向量庫都能換 | 正在開發自己的 Agent 或應用，需要一層記憶 |
| Work Intelligence | 一筆工作連著檔案、提交、驗證與未完成事項；有可審查的 Knowledge 與本機 Dashboard；不需要模型金鑰 | 用 Codex 或 Claude Code，想在自己的電腦查「做過什麼、為什麼、還剩什麼」 |

## Work Intelligence 不適合的情況

- 希望完全自動記錄。Agent 沒有保存，就不會有那一筆工作；hook 只提醒，不會代為保存（README.zh-TW.md:227）。
- 需要團隊共用或跨裝置同步。API 只在本機 `127.0.0.1` 提供（apps/server/src/start-api.ts:307），沒有同步服務。
- 主要使用 Codex 與 Claude Code 以外的 Agent。
- 需要靜態加密。JSON 匯出沒有加密，資料庫與備份也應視為含私人記錄（docs/user-guide.md:333）。
- 需要 Linux 桌面安裝檔，或有發行者簽章的安裝檔（README.zh-TW.md）。
- 只需要幾條規則。CLAUDE.md 或 AGENTS.md 就夠了。
- 要求資料完全不離開電腦。產品不會上傳記錄，但 Agent 讀到的內容可能由 Agent 送往遠端模型（SECURITY.md:9）。

[bm]: https://pypi.org/project/basic-memory/1.1.0/
[beads]: https://pkg.go.dev/github.com/gastownhall/beads@v1.4.2
[cc]: https://code.claude.com/docs/en/memory
[cm]: https://www.npmjs.com/package/claude-mem/v/17.20.8
[cx]: https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/memories/README.md
[cxn]: https://www.npmjs.com/package/@openai/codex/v/0.180.0
[cu]: https://cursor.com/docs/rules
[m0]: https://pypi.org/project/mem0ai/2.2.1/
