# 用 App 設定 Agent

建議使用桌面 App；還沒安裝的話，見 [README 的下載與安裝](../README.zh-TW.md#下載與安裝)。命令列步驟在[命令列（進階）](#命令列進階)，給開發者與沒有安裝檔的系統（例如 Linux）。

Work Intelligence 的 MCP 伺服器是本機 stdio 程序，由 Codex 或 Claude Code 自己啟動。它與 App 的本機服務使用同一份資料庫。這一頁說明在桌面 App 中設定 Agent 的方式，以及保存提醒 hook 的行為。

> 回到 [README](../README.zh-TW.md)（[English](../README.md)）

## 在桌面 App 設定（建議）

請在 App 視窗的「**Agent**」分頁設定。這個分頁為 Codex 與 Claude Code 各顯示一張卡片；第一次執行的首次設定頁也有「設定 Agent」按鈕，可以直接跳到這裡。

- **只看不寫**：打開分頁不會寫入任何檔案。「預覽變更」會逐檔列出差異，家目錄一律顯示為 `~`。
- **套用**：「套用變更」只套用剛才預覽的那份計畫，並把這次變更記錄下來。預覽之後設定檔又變了，App 不寫入任何檔案，請重新預覽。
- **有衝突時**：衝突只擋住它所屬的項目，其他項目照常寫入。項目分為三份 skill 檔（各自一項）、Codex 的 MCP 註冊與 hooks、Claude Code 的 MCP 註冊與 hooks；同一個 Agent 的註冊與 hooks 一起寫入或一起保留。預覽與套用結果會列出保留未動的項目和原因，該 Agent 若已有 App 寫入的內容，卡片顯示「設定衝突」並列出項目名稱。只是因為你手動加入的註冊或 hook 而保留時（App 在那裡沒有寫過自己的），卡片不算衝突。處理原因後再預覽並套用即可。
- **不能安全改寫的檔案**：下列檔案需要改寫時，整個檔案保留原樣，所屬項目算衝突：含有不是 UTF-8 的位元組；JSON 有重複的鍵，或重新寫入後會和原本寫的不一樣的數字（例如很大的整數、小數位很多的數字、`1e-400`、`-0`）。資料夾無法寫入時，裡面的項目同樣保留，其他項目照常寫入。
- **整批衝突**：以下情況什麼都不寫入：安裝紀錄讀不出來、App 內附的 skill 讀不到，或啟動器與 hook 指令稿的路徑不能使用。
- **復原**：右上角三個點裡的「復原上次變更」依記錄把檔案還原成套用前的樣子。若檔案在套用後又被 Agent 改寫，App 只撤銷它自己加入的部分，其他內容保留。Codex 的 `config.toml` 例外：檔案在套用後沒有再被改過時，逐位元組還原成套用前的樣子；被 Codex 改寫過時，只有在套用前還沒有這個 MCP 伺服器的情況下，才依下一節「移除」的同一條規則拿掉整個伺服器。套用前就已有這個伺服器（例如 App 更新了路徑、接手了手動設定，或補上只剩工具核准的伺服器表），App 不會刪掉它，會回報需要手動處理，套用前的內容在備份裡。
- **測試連線**：三個點裡的「測試連線」會測試 MCP 伺服器能否啟動並回應。
- **移除**：三個點裡的「移除 Agent 設定」使用與設定相同的預覽與確認步驟，只移除 App 加入的內容。有衝突的項目（例如安裝後被改過的 skill 檔）保留原狀，安裝紀錄也留著，處理後可以再移除一次；其他項目照常移除。
- **使用的資料庫**：App 寫入的設定會指向 App 管理的 launcher。App 換資料庫時，MCP 與 hook 會一起跟著換。

### 卡片狀態

| 卡片上的字 | 意思 | 你要做什麼 |
|---|---|---|
| 已連線 | Agent 已經實際使用過 Work Intelligence 的工具 | 不需要 |
| 已設定，待確認 | 設定已寫入，但 Agent 還沒有使用過工具 | 在 Agent 對話中，對一個記錄中的專案問一句話，例如「這個專案有在 Work Intelligence 記錄嗎？」 |
| 需要重新連線 | Agent 載入的是舊版伺服器 | 關閉該 Agent 的對話，再重新開啟 |
| 設定衝突 | App 無法安全地改寫其中某個項目；卡片列出項目名稱 | 按「預覽變更」看原因，依原因手動整理那段設定或檔案 |
| 由其他方式管理 | 設定是你手動加入的，或由其他工具寫入 | 依卡片說明；要交給 App 時按「改由桌面 App 管理…」 |
| 需要信任／授權 | Agent 還需要你先信任或授權 Work Intelligence | 依 Agent 的提示完成信任或授權 |
| 執行環境不相容 | 本機的執行環境版本不符合要求 | 依卡片說明更新執行環境，再預覽並套用 |
| 尚未設定 | 還沒有寫入 | 按「預覽變更」再「套用變更」 |

### Claude Code 的設定資料夾

沒有設定環境變數 `CLAUDE_CONFIG_DIR` 時，Claude Code 讀 `~/.claude/`（`settings.json`、`skills/`）和 `~/.claude.json`。設定了它（絕對路徑）時，三者都改在那個資料夾裡：`settings.json`、`skills/`、`.claude.json`。App、命令列與 `pnpm check` 照同一條規則決定位置；不是絕對路徑的值當作沒有設定。指向 `~/.claude` 本身也算有設定，這時 MCP 註冊在 `~/.claude/.claude.json`，不是 `~/.claude.json`。（以 Claude Code 2.1.358 在 Linux 上實測。）

從桌面開啟的 App 通常讀不到你在終端機設定檔裡設的變數。Claude Code 卡片會顯示 App 實際使用的資料夾；如果不是你用的那一個，App 寫的設定 Claude Code 讀不到。

> **給開發者與 CLI 使用者**：在設有 `CLAUDE_CONFIG_DIR` 的終端機裡，於 checkout 執行 `pnpm setup:agents`，會寫進那個資料夾。

安裝紀錄記著每個 Agent 上次寫在哪個資料夾。安裝後才改了 `CLAUDE_CONFIG_DIR`（命令列的 `CODEX_HOME` 同理）時，只有位置不同的那個 Agent 不寫入，另一個 Agent 照常。卡片、預覽與 `pnpm check` 會寫出上次寫在哪裡、這裡看到的是哪裡。從桌面開啟的 App 通常看不到終端機裡設的變數：那個 Agent 仍使用上次的資料夾時，不用處理；確定已改用另一個資料夾時，才「移除 Agent 設定」，再按一次預覽。

- 「移除 Agent 設定」依安裝紀錄移除，不看目前的變數。
- 上次變更之後設定換到另一個資料夾時，「復原上次變更」會拒絕；要拿掉設定請用「移除 Agent 設定」。

已知限制：

- 設定資料夾裡有舊的 `.config.json` 時，Claude Code 讀那個檔，App 仍寫 `.claude.json`。
- 設了 `CLAUDE_CONFIG_DIR` 並用 1.8.0 以上設定過的人，舊版會顯示安裝紀錄格式不受支援；請用新版移除設定。
- 升級後不要再用舊版 App 的「復原上次變更」：它可能蓋掉或刪掉新版寫的安裝紀錄，留下新版移除不到的項目。已經留下時，手動刪掉下列內容（用過 `CODEX_HOME` 或 `CLAUDE_CONFIG_DIR` 時，到那個資料夾找）：
  - Codex：`~/.codex/config.toml` 的 `[mcp_servers.work-intelligence]` 與它底下的表；`~/.codex/hooks.json` 中指令指向 Work Intelligence 的 hook；`~/.agents/skills/work-intelligence/` 與 `~/.codex/skills/work-intelligence/`。
  - Claude Code：`~/.claude.json` 的 `mcpServers.work-intelligence`；`~/.claude/settings.json` 中指令指向 Work Intelligence 的 hook；`~/.claude/skills/work-intelligence/`。

### App 在 Codex 設定檔裡管理的內容

Codex 的 MCP 註冊寫在 `~/.codex/config.toml` 的 `[mcp_servers.work-intelligence]`。App 只管理其中 `command` 與 `args` 兩個值，判斷時看的是值本身，不看寫法。

- Codex 改寫 `config.toml` 時會重新排列內容：換引號、陣列換行、調整鍵的順序、刪掉註解，或在後面加上自己的表格（例如工具核准或 `marketplaces`）。只要這兩個值沒變，App 就不會改動這個檔案，也不會回報衝突。
- 你或 Codex 在這個伺服器底下加的其他設定（例如 `startup_timeout_sec`、`enabled`、`env`、工具核准）一律保留。
- App 更新路徑時，只替換這兩個值，其他文字原樣保留。
- `command` 或 `args` 被改成 App 沒有寫過的值時，App 不會覆蓋，衝突訊息會指出是哪一個值。
- 沒有安裝紀錄時，App 只在這個伺服器不存在，或底下只有 Codex 的工具核准（`[mcp_servers.work-intelligence.tools.…]`）時補上這兩個值。伺服器表裡有其他設定（例如 `enabled`、`env`）卻沒有 `command`，是你或其他工具寫的，App 不會接手，衝突訊息會寫「缺少 command」。有 `url` 時也是衝突，App 不會在旁邊再加 `command`。
- `env` 裡的 `WORK_INTELLIGENCE_DB`、`WORK_INTELLIGENCE_HOME` 或 `WORK_INTELLIGENCE_CONFIG_DIR` 會讓 MCP 不使用 App 的資料庫，而 hook 仍然使用 App 的資料庫。這個伺服器由 App 管理時，這三個變數不能有值；有值時是衝突，訊息會指出是哪一個。
- 例外是 App 自己的 `WORK_INTELLIGENCE_DB`，有兩種：
  - 安裝紀錄顯示這個值是 App 寫的。1.6.54 到 1.6.60 的「改由桌面 App 管理…」會寫入這一行，App 把當時寫的值留在安裝紀錄裡。之後 App 換了資料庫、舊檔案已刪除，或 App 還沒有資料庫設定，這一行仍算 App 的。
  - 值就是 App 目前的資料庫（以檔案本身比對，不比路徑字串；路徑結尾多一個 `/` 也算同一個檔案）。
  
  這兩種情況，App 只刪掉這一行，`env` 被清空時一起刪掉，其他內容不動；預覽會列出這項變更。不刪的話，App 換資料庫時 MCP 會留在舊檔案。
- 「移除 Agent 設定」或「復原上次變更」拿掉這個伺服器時，前後的空行保留原狀，例如 Codex 在自己的表格前加的空行。檔案在套用後被改過時，復原不會補回套用前就落單的舊註解標記行；那一行沒有作用。
- 「移除 Agent 設定」與「復原上次變更」用同一條規則：還在的值都是 App 寫入的值時（被刪掉的值不算被改過），移除整個 `[mcp_servers.work-intelligence]`，包含它底下的工具核准與 Codex 之後加的設定。只拿掉這兩個值會留下沒有 `command` 的伺服器表，Codex 可能無法載入。這兩個值被改過，或 App 無法確認已經移除乾淨時，保留不動並回報。
- 1.7.29 以前的版本在這段設定前後加了 `# >>> Work Intelligence setup:agents >>>` 與 `# <<< … <<<` 兩行註解。1.7.30 起不再寫入，也不再用來判斷；App 改寫這個檔案時會順手刪掉這兩行，不需要改寫時就留著，沒有影響。

### 手動加入的設定

如果你曾自己在 Agent 的設定檔裡加入 Work Intelligence（例如指向原始碼資料夾的啟動方式），卡片會顯示「由其他方式管理」，並提供「改由桌面 App 管理…」。

- 按下後 App 先顯示差異，確認後才改寫。它只接手能辨識的格式；不認得的項目不會被動到。
- 接手時會移除指向原始碼資料夾的工作目錄，以及指向其他資料庫的設定，讓 MCP 與 hook 跟隨 App 的資料庫。其他的環境變數、其他 MCP 伺服器與你自己的 hook 都會保留。
- 「復原上次變更」後，檔案會與接手前逐位元組相同。

### 接手之後

接手過的項目，App 之後只更新指向 App 的欄位：MCP 的 `command`、`args`，hook 的 `command`、`shell`。`env`、逾時、matcher 和其他欄位是你的，換位置後也保留。Codex 的 `config.toml` 照[上一節](#app-在-codex-設定檔裡管理的內容)的規則。

- 你自己把指令改成指向新位置時，只要它是單純呼叫 App 的啟動器（換引號、不加引號都可以），App 會認得並記下。指令前後加了東西（例如 `|| true`、`2>/dev/null`）時，App 不改它，預覽會列出衝突：下一次換位置會蓋掉你加的部分。
- 同一個事件裡同時有指向舊位置和新位置的提醒時，兩個都保留不動，預覽列出衝突。另一個位置不再使用時，刪掉指向它的 hook 後再按一次「預覽變更」。
- matcher 被改成讓那個 hook 不會在該觸發時執行的值時，App 照樣更新位置、保留 matcher，預覽會說明；沒有別的提醒補上時，狀態檢查把這個事件當成缺少。要讓它觸發，把 matcher 改回訊息裡寫的值。舊版 App 寫入的 Codex `PostToolUse` matcher 會換成目前的寫法。
- 接手過的 Claude Code MCP 裡，`env.WORK_INTELLIGENCE_DB` 指向 App 的資料庫時，App 只刪掉這一行；指向別的資料庫（或設定了 `WORK_INTELLIGENCE_HOME`、`WORK_INTELLIGENCE_CONFIG_DIR`）時是衝突，和 Codex 同一條規則。
- 「移除 Agent 設定」的規則不變：你改過整個項目時（例如改了逾時或加了 `env`），保留該項目並告知。

### 別處已經有提醒時

App 從指令的內容認出本產品的保存提醒。認得出的提醒即使指向別的位置也算數，App 不會在旁邊再加一個。

- 認得：指令裡有啟動器檔名和提醒動作，各自是獨立的一段（前後加指令、換引號、`& "…"`、接 `|| true` 或重新導向、包進 `bash -c "…"` 都可以）；或有一個路徑以 `apps/mcp/dist/` 加提醒腳本檔名結尾（包含先 `cd` 到原始碼資料夾再用相對路徑，以及 `pnpm --dir … exec node …`）。
- 認不得，App 會再加一個提醒：先 `cd` 進 `apps/mcp` 再執行 `dist/…`；啟動器的檔名由變數、別名或另一支指令檔給出；腳本被複製成別的檔名。
- 先 `cd` 再用相對路徑時，App 不判斷它在哪個資料夾，一律當成別的位置，訊息顯示指令裡寫的相對路徑。

沒有安裝紀錄時，預覽會寫出是哪個設定檔、那個 hook 指向哪個位置；那個位置不再使用時，刪掉該 hook 再按一次「預覽變更」。別處的提醒不會擋住「移除 Agent 設定」；你把 App 寫的那一個改成指向別處時，移除會保留它並說明。移除時的「這裡」指安裝時寫進去的那個位置。

### 只接手同一份資料庫

接手後，hook 會改用 App 的資料庫。所以只有手動設定使用的資料庫就是 App 目前的資料庫時，App 才會接手。若手動設定指向另一份資料庫（明確設定的 `WORK_INTELLIGENCE_DB`，或 checkout 預設的 `data/work-intelligence.sqlite`），App 不會悄悄換過去。卡片會列出那份資料庫，並提供「改用這份資料庫」，由你決定。

### Agent 連線

Dashboard 的「管理 → Agent 連線」列出每個 Agent 的設定狀態。「管理 → 系統狀態」的「Agent 的即時連線」寫出是否需要重新連線、有幾個程序有新版可用或需要重新連線；Agent 連線過但看不到記錄時，會說明原因，例如 MCP 伺服器是舊版、無法寫入連線記錄資料夾、設定指向另一份安裝，或 Agent 已經斷線。

升級後，升級前就開著的 Agent 對話仍在使用舊版 MCP 伺服器，因此不會被計入。關閉並重新開啟該對話即可。

## 保存提醒 hook（選用）

工作記錄要靠 Agent 記得保存。保存提醒 hook 是**全域**設定（和 MCP 一樣，不綁單一專案）。在「記錄中」的專案裡，Agent 改過檔案、這一輪結束卻還沒保存時，hook 會提醒它一次；同一段未保存的工作只提醒一次。Agent 若判斷工作還沒完成，直接結束即可。

- hook 只讀取 transcript 與專案清單（SQLite 唯讀開啟），不寫入資料庫。
- 讀不到資料或判斷失敗時一律放行，不會擋住 Agent。
- 提醒會附上這段工作的開始時間，讓 Agent 保存時可以直接填入 `startedAt`。
- 長對話被壓縮時，壓縮前會請摘要保留未保存的資訊，壓縮後會把提醒放回上下文。這些壓縮 hook 永遠不會擋住壓縮。

> **對象：開發者。** hook 的安裝、移除與設定細節由 App 或 `pnpm setup:agents` 管理。以下說明只供理解行為；不需要手動編輯設定檔。hook 腳本位於 checkout 的 `apps/mcp/dist/`，且只在 `pnpm build` 之後存在。

- **Claude Code**：`Stop` 事件為主，另有選用的 `PreToolUse`、`PreCompact` 與 `SessionStart`（matcher `compact`）。
- **Codex**：`PostToolUse` 與 `Stop` 為主，另有選用的 `PreToolUse`、`UserPromptSubmit` 與 `SessionStart`（matcher `compact`）。Codex 會略過尚未信任的 hook，需要在 `/hooks` 中檢查並信任。
- 只有在記錄中的專案內改過檔案才會觸發；只用 Bash 改檔的情況，hook 看不到。

### 路徑含特殊字元時

hook 指令是一行文字，意思由解析它的 shell 決定。App 在 Windows 上依各 Agent 實際使用的解析方式寫入：Claude Code 的 hook 一律指定由 PowerShell 執行（`pwsh`，沒有時用內建的 Windows PowerShell），有沒有安裝 Git Bash 都一樣；Codex 用 `cmd /C` 執行。macOS 與 Linux 的指令沒有改變。三種 shell 會改寫不同的字元，沒有共通的跳脫方式，所以路徑含有會被改寫的字元時，App 不寫入設定，卡片顯示「設定衝突」：

- App 管理的 launcher 位於使用者資料夾底下。Windows 使用者名稱或資料夾名稱含 `$`、`` ` ``、`%`、雙引號（`"` 或排版用的 `“ ” „`）、`!`、`^`、`&` 時（例如 `Tom & Ann`），App 無法設定 Agent，衝突代碼是 `launcher-shim-unsafe-characters`。目前沒有替代做法。
- 路徑含空白、括號、`@` 或撇號可以安裝，例如使用者資料夾 `John Smith (Contoso)`。
- 從 checkout 安裝（`pnpm setup:agents`）時，Windows 上 hook 指令稿的路徑含 `$`、`` ` ``、`%`、雙引號（`"` 或 `“ ” „`，PowerShell 把後三個也當成雙引號）或控制字元，或不是 `X:\` 開頭的磁碟路徑（例如 `\\server\share` 這類網路路徑），預覽會列出衝突 `hook-script-unsafe-characters` 或 `hook-script-not-drive-path`，不寫入任何檔案。請把 checkout 搬到名稱不含這些字元的資料夾。路徑含空白、`&`、括號或撇號可以安裝。macOS 與 Linux 的 hook 指令用單引號包住路徑，不受影響。

已經寫入的舊設定仍然可以移除。

### Windows 上的 Claude Code hook

- **需要 Claude Code 2.1.84 以上，提醒才會出現；更舊的版本不會提醒，也不會擋住工作。** 2.1.84 是第一個能依設定用 PowerShell 執行 hook 的版本；2.1.81 到 2.1.83 認得這個設定但拒絕執行（讀自 npm 上各版本的套件內容，2026-12-24 查詢）。2.1.80 以前不認得這個設定，會交給 bash 執行；指令開頭讓 bash 直接放行。App 看不到 Claude Code 的版本，症狀見[疑難排解](troubleshooting.md#windows-上-claude-code-的保存提醒沒有出現)。
- **舊版 App 寫入的格式**在卡片上顯示「需要更新」。在「Agent」分頁按「預覽變更」，再按「套用變更」，App 會原地換成新格式。你改過的項目不會被覆蓋，預覽會列出衝突。以「改由桌面 App 管理…」接手的 hook 若已是舊格式，「套用變更」不會改寫它：按三個點裡的「移除 Agent 設定」，再重新預覽並套用；這樣寫回的是 App 的預設內容，不會保留原本的 `timeout`。手動寫的舊格式 hook（指向 App 的啟動器）不會被改寫，也不會在旁邊再加一份：預覽列出衝突，刪掉該項目後再預覽並套用。

## 命令列（進階）

- **命令列**：在 checkout 目錄執行 `pnpm setup:agents` 會預覽同樣的設定；互動終端輸入 `yes` 才會寫入，並會先備份。`pnpm setup:agents --uninstall` 會預覽並移除它記錄的安裝。有項目因衝突保留未動時，輸出會列出寫了幾項、留了幾項與原因。結束碼：`1` 失敗、整批衝突，或預覽後檔案被改動；否則有項目保留未動時是 `2`，沒有時是 `0`。沒有回答 `yes` 或在非互動終端執行不算失敗，這時什麼都沒有寫入，結束碼同樣是 `2` 或 `0`。`pnpm bootstrap` 遇到 `2` 會繼續設定服務與診斷。詳見[使用手冊](user-guide.md#給開發者與-cli-使用者安裝與正式模式)。
- **Codex 的使用者 skill** 位於 `$HOME/.agents/skills/`；**Claude Code 的使用者 skill** 位於 `${CLAUDE_CONFIG_DIR:-~/.claude}/skills/`（見[設定資料夾](#claude-code-的設定資料夾)）。App 與 `pnpm check` 會檢查它們是否缺少或過期。

## Claude Desktop

Claude Desktop 裡的 Code 分頁和一般對話讀不同的設定，要分開看。

### Code 分頁

Code 分頁讀 Claude Code 的設定。在 App 的「Agent」分頁設定過 Claude Code 就可以使用，不必另外設定。

### 一般對話（手動設定）

桌面 App 沒有一般對話的設定步驟，需要自己編輯 Claude Desktop 的設定檔；App 不會替你改寫這個檔案。

1. 先完成 App 的首次設定。之後 App 會在固定位置放一支啟動器，App 更新時位置不變，所以升級後不用重新編輯設定檔：
   - Windows：`%LOCALAPPDATA%\WorkIntelligence\runtime\bin\work-intelligence-launcher.cmd`
   - macOS：`~/Library/Application Support/WorkIntelligence/runtime/bin/work-intelligence-launcher`
   - Linux：`$XDG_DATA_HOME/work-intelligence/runtime/bin/work-intelligence-launcher`（未設定 `XDG_DATA_HOME` 時是 `~/.local/share/...`）
2. 完全結束 Claude Desktop，打開設定檔（沒有這個檔就新增一個）：
   - Windows：`%APPDATA%\Claude\claude_desktop_config.json`
   - macOS：`~/Library/Application Support/Claude/claude_desktop_config.json`
   - Linux：`~/.config/Claude/claude_desktop_config.json`
3. 貼上下面的內容，把 `command` 換成第 1 步的完整路徑。路徑要寫完整，`~` 和 `%…%` 不會展開；Windows 路徑的 `\` 要寫成 `\\`。檔案裡已經有 `mcpServers` 時，只加入 `work-intelligence` 這一段，不要整份覆蓋。`args` 不能省略。

```json
{
  "mcpServers": {
    "work-intelligence": {
      "command": "/Users/you/Library/Application Support/WorkIntelligence/runtime/bin/work-intelligence-launcher",
      "args": ["mcp"]
    }
  }
}
```

4. 儲存後重新啟動 Claude Desktop。
5. 確認成功：聊天框的 `+` → `Connectors` 出現 `work-intelligence` 和它的工具；再開一個對話問「Work Intelligence 有哪些記錄中的專案？」，回答列出你在 App 裡看到的專案。沒有出現時，檢查 JSON 的逗號與引號、路徑是否完整，以及 App 是否完成過首次設定。

Claude Desktop 的 local MCP 與 Claude.ai/Cowork 的 remote connector 是不同機制；不能直接從 Claude.ai 使用本機 stdio server。詳見 [Claude Desktop local MCP guide](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) 與 [Claude custom connector notes](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)。

## 在其他專案貼上使用說明

任何連上 Work Intelligence MCP 的 Agent 都可以讀取完整的使用說明。若 Agent 不會主動使用 skill，可以把下列簡短規則貼到該專案的 `AGENTS.md` 或 `CLAUDE.md`。它不需要引用 Work Intelligence 的檔案：

```markdown
## Work Intelligence

- 在已由使用者明確設為「記錄中」的專案，開始工作前透過 `work_read` 執行一次 `work_get_context`，提供 `projectRoot`、任務與已知路徑。結果為 `skipped` 時不要讀取該專案的任何資料。
- 工作完成後，在完成驗證與交接後透過 `work_write_idempotent` 執行 `work_finalize_session`；只回報實際確認的成果、變更檔案與驗證結果。若專案不是記錄中，或無法確認狀態，不要建立 Work Intelligence 記錄。
- 第一次呼叫某個 operation 前，讀取 `work-intelligence://agent/tool-contracts/<operation>` 取得該操作的完整契約。
```

## 第一次使用

1. 開啟 App，完成首次設定，並把專案設為「記錄中」（見 [README](../README.zh-TW.md#三步驟保存第一筆-session)）。
2. 到「Agent」分頁，對 Codex 與 Claude Code 分別按「預覽變更」，確認後按「套用變更」。
3. 開新的 Agent 對話，問一句「這個專案有在 Work Intelligence 記錄嗎？」，確認卡片變成「已連線」。
4. 工作完成時，請 Agent 保存這次工作，例如「完成了，請把這次工作記錄到 Work Intelligence。」

未記錄的專案會被略過：MCP 會回傳 `outcome: "skipped"`，不會讀取或保存 handoff、Git 或原始碼資料。這是預期行為。Agent 無法替你把專案切換為「記錄中」，這一步只能在 App 中完成。

可以請 Agent 整理既有的未結項：它只結案有證據支持的項目，附上理由，結果立即生效，你可以隨時重新開啟。見[整理既有未結項](user-guide.md#整理既有未結項)。

## 疑難排解

Agent 相關的問題見[疑難排解](troubleshooting.md#agent-卡片顯示需要重新連線)。
