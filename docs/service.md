# 登入自動啟動服務

Work Intelligence 可在目前使用者登入後自動執行正式模式，並讓本機 Dashboard 與 REST API 共用同一個資料庫。服務是選用功能。

**桌面 App 使用者**：在 App 視窗的「設定」分頁打開「登入時自動啟動」即可（Windows 與 macOS），不需要任何命令。開關會顯示系統實際狀態；若系統的啟動項目被關掉，或 macOS 還在等待核准，卡片會說明原因。以下各節是給 checkout 與命令列使用者的說明。

## 安裝前

在 WorkLog.Ai 專案根目錄安裝依賴並建立正式版：

```sh
pnpm install
pnpm build
pnpm service:install
```

`service:install` 會先顯示將寫入的服務設定檔完整路徑與內容、會建立的目錄、Node.js／pnpm 執行路徑、專案根目錄、資料庫、備份與日誌位置。只有互動終端輸入 `y` 或 `yes` 才會寫入並啟動；其他輸入、EOF 或非互動終端都會取消且不建立目錄。安裝只作用於目前使用者，不需要管理員權限。

服務使用目前工作目錄中的專案與 production build。預設共用 `data/work-intelligence.sqlite`，備份放在同一資料夾下的 `backups/`。如果安裝時設定 `WORK_INTELLIGENCE_DB` 或 `WORK_INTELLIGENCE_BACKUP_DIR`，預覽會顯示解析後的完整路徑，服務會沿用該資料庫與備份位置。Web、MCP、CLI 與自動啟動服務因此可共用同一份記錄。

安裝時會保存當下找到的 Node.js 與 pnpm 絕對路徑，之後服務一直用這個 Node.js 執行。因此 `service:install` 需要在支援範圍內的 Node.js 終端機執行；版本不符時會直接結束，不寫入設定、也不建立資料夾。若搬移 repo、更新 Node.js／pnpm 安裝位置，或更改資料庫環境變數，請重新執行 `pnpm service:install` 並確認新的預覽。升級 Node.js 後一定要重新執行：服務保存的是安裝當時的 Node.js 路徑，用 nvm、fnm、volta 升級後舊版本通常還在，服務會繼續用舊版啟動；舊版不在 `engines.node` 內時，service runner 在啟動 server 之前就把原因寫進日誌並以結束碼 0 結束（1.8 以前安裝的 macOS LaunchAgent 除外，見[架構說明](architecture.md)）；升級 Node.js 後重新執行 `pnpm service:install`。`pnpm check` 與 `pnpm service:status` 會對服務設定檔裡的 Node.js 執行 `--version`，並用同一個範圍判斷。

Linux 有兩點要注意：

- 1.7.30 以前產生的 systemd 設定檔無法載入（`WorkingDirectory=` 的路徑被加上引號，systemd 判定不是絕對路徑），設定檔寫入了，服務卻無法啟動。更新到 1.7.31 以上後，請重新執行 `pnpm service:install`。`service:status` 與 `pnpm bootstrap` 會把這種設定檔顯示成「已安裝，但服務設定無法載入」，並提示重新安裝；`service:restart` 不會改寫設定，遇到這個狀態會拒絕並提示改用 `service:install`。
- systemd 有些路徑無法寫進設定檔，`service:install` 會在寫入任何檔案前拒絕並說明原因：Node.js 的路徑含引號（`"`、`'`）、反斜線或控制字元；repo 路徑含換行、開頭或結尾有空白，或以反斜線結尾；資料庫、備份或日誌路徑含換行。請改用一般路徑下的 Node.js 或搬移 repo 後再安裝。路徑含空白、`$` 或 `%` 可以正常安裝。開頭或結尾的空白只看半形空白與 tab，和 systemd 的判斷一致。`service:uninstall` 與 `service:restart` 不需要重新產生設定檔，所以路徑被拒絕時仍能移除或重新啟動已存在的服務。

Windows 有三點要注意：

- 工作排程器在啟動服務時會展開路徑裡成對的 `%名稱%`（例如 `D:\work\%OS%\repo` 會變成 `D:\work\Windows_NT\repo`），沒有跳脫寫法。設定檔裡看起來是原本的路徑，實際執行的卻是另一個路徑。`$(Arg0)`…`$(Arg32)` 在工作以參數啟動時會被替換，同樣沒有跳脫寫法；CI 實測 `schtasks /Run` 不帶參數，會原樣保留，登入觸發同樣不帶參數，推論結果相同。所以 Node.js、repo、資料庫、備份、pnpm 或日誌路徑含有兩個 `%` 且中間沒有 `\` 或 `/`、含有 `$(Arg` 加數字再加 `)`（不分大小寫與空白，例如 `$(Arg0)`、`$( arg 1 )`），或含有 XML 無法表示的字元（控制字元、U+FFFE、U+FFFF、不成對的 surrogate）時，`service:install` 會在寫入任何檔案、呼叫 `schtasks` 之前拒絕，並指出是哪一個路徑、哪一段文字。pnpm 路徑雖然不再執行，仍寫在設定檔裡，所以一樣會檢查。請把 repo 或資料搬到名稱不含這些文字的資料夾後再安裝。路徑含空白、`&`、`^`、`!`、括號、撇號（`'`、`’`）或單獨一個 `%`（例如 `D:\100%\repo`）可以正常安裝。
- service runner 直接用 Node.js 執行 `scripts/start.mjs`，不經過 PowerShell 或 `pnpm.cmd`。1.7.31 以前的 runner 經由 PowerShell 執行 `pnpm.cmd`，pnpm 路徑含 `&`（例如使用者資料夾 `Tom & Ann`）時服務啟動不了。更新 repo 並執行 `pnpm build` 後即可啟動，不需要重新安裝；設定檔仍會記錄 pnpm 路徑，讓舊的設定檔與桌面 App 的舊服務偵測照常運作。
- `service:restart` 等指令會用 PowerShell 尋找這個 repo 的 runner 程序。路徑寫進 PowerShell 字串時，`'` 與排版用的 `‘ ’ ‚ ‛` 都會寫成兩個，路徑含 `John’s` 這類撇號也找得到程序。

## 更新後重啟

```sh
pnpm service:restart
```

`git pull` 並執行 `pnpm bootstrap`（或 `pnpm build`）之後，用 `service:restart` 讓新版生效。它不改寫服務設定，只停止舊的 server 再啟動，並等待 `/api/health` 回報這個 checkout 的版本；30 秒內沒有回應、或回報的版本不同時會以錯誤結束並指出日誌位置。如果服務保存的 Node.js 不在支援範圍（24.24.0 以上的 24.x，或 26.15.1 以上）或已經不存在，`service:restart` 不會重啟，會請你重新執行 `pnpm service:install`。服務設定無法被服務管理器載入時（Linux 上 1.7.30 以前寫入的設定檔），`service:restart` 也會拒絕並以錯誤結束，請改執行 `pnpm service:install` 重新寫入。`pnpm bootstrap` 偵測到服務已安裝時只會提醒，不會自動重啟。

Windows 的工作排程器「結束」只會停止工作本身的 conhost，底下的 service runner 與 server 仍會占用連接埠，新版因此無法啟動、舊版繼續服務。`service:restart`、`service:install` 與 `service:uninstall` 停止工作後，會另外結束這個 repo 的 `scripts/service-runner.mjs` 程序樹，只比對這個 repo 的 runner 路徑，不會動到手動執行的 `pnpm start`。

## 查看狀態

```sh
pnpm service:status
pnpm check
```

`service:status` 唯讀顯示服務管理器、安裝／執行／登入啟用狀態、設定檔、資料庫、備份目錄與日誌路徑。Web「系統狀態」也顯示相同資訊。這些檢查只讀服務設定並查詢作業系統，不會啟動、停止或修改服務。

## 移除

```sh
pnpm service:uninstall
```

移除前會要求確認。它會停止並移除 Work Intelligence 的服務註冊與服務設定檔；資料庫、備份、日誌及其目錄都會保留。這不會刪除 repo 或任何工作記錄。

### 改用桌面 App 時

桌面 App 會以唯讀方式偵測這個登入服務：

- **警告**：服務可能使用同一個資料庫時，首次執行頁、App 視窗的「狀態」分頁與 Web「系統狀態」頁會顯示「偵測到舊的登入服務（pnpm bootstrap）也在使用這份資料庫；同時執行兩個後端可能造成問題」，並附上可複製的移除指令。
- **移除方式**：在 checkout 目錄執行上面的 `pnpm service:uninstall`。不知道 checkout 時，畫面上會附作業系統的移除指令。
- **服務正在執行**：App 不會在同一個資料庫上自行啟動後端，要按「仍要啟動」並再次確認；這個選擇只在 App 執行期間有效。
- **服務沒有執行、但會在登入時啟動**：App 在登入時於背景啟動的那一次不會啟動後端，工作列會顯示「偵測到舊的登入服務也使用這份資料庫，未自動啟動」，並提供「仍要啟動」與「停用舊的登入服務…」；手動開啟 App 則照常啟動，但持續顯示警告。
- **服務已停用或已移除**：App 照常啟動。
- **連接埠衝突**：連接埠被這個服務占用時，App 會直接說明。
- **在 App 內停用**：辨識得出的服務（內容與 `pnpm service:install` 寫入的一致，且知道 checkout）可以在卡片上按「停用舊的登入服務…」：
  - 先預覽，再以系統對話框確認；
  - 步驟與 `pnpm service:uninstall` 相同，資料庫與備份都會保留；
  - Windows 會立即結束正在執行的舊服務，只結束這個 checkout 的 runner 程序樹；
  - 舊服務看起來正在匯入或備份時會先提醒；
  - 停用後，App 會先以唯讀方式檢查它的資料庫；
  - 停用後不會自行啟動，手動開啟的 App 會提供「立即啟動」。
- **不會自動移除**：沒有按下並確認「停用舊的登入服務…」時，App 不會停止、修改或移除這個服務。

## 各平台位置

| 平台 | 管理方式 | 使用者層級設定檔 | 日誌 |
| --- | --- | --- | --- |
| macOS | LaunchAgent，登入後啟動並在意外停止後重啟 | `~/Library/LaunchAgents/ai.workintelligence.server.plist` | `~/Library/Logs/Work Intelligence/server.log` |
| Windows | Task Scheduler 登入工作，使用目前登入者與最低權限 | `%LOCALAPPDATA%\Work Intelligence\service\work-intelligence.task.xml` | `%LOCALAPPDATA%\Work Intelligence\logs\server.log` |
| Linux | `systemd --user`，登入時啟動並在非預期停止後重啟 | `${XDG_CONFIG_HOME:-~/.config}/systemd/user/work-intelligence.service` | `${XDG_STATE_HOME:-~/.local/state}/work-intelligence/logs/server.log` |

服務設定內容在安裝時預覽，包含該機器的絕對路徑；分享前請先檢查並遮蔽個人資料夾名稱。

## 疑難排解

- **狀態是「無法判定」**：確認目前使用者的服務管理器可用，再執行 `pnpm service:status` 和 `pnpm check`。Linux 請在已登入的使用者 session 中執行 `systemctl --user status work-intelligence.service`；macOS 可用 `launchctl print gui/$(id -u)/ai.workintelligence.server`；Windows 可在工作排程器查看 `Work Intelligence`。
- **已安裝但沒有執行**：查看上表的服務日誌。也可檢查預設連接埠 `3210` 是否被另一個 Work Intelligence 或其他程式占用；先停止衝突的程序，再執行 `pnpm service:restart`。
- **服務用的 Node.js 太舊**：1.8 需要 Node.js 24.24.0 以上的 24.x，或 26.15.1 以上。以舊版 Node.js 安裝的服務在啟動時會在日誌寫一行說明後停止，不會反覆重啟（1.8 以前安裝的 macOS 服務除外，它會每 10 秒重試一次）。`pnpm service:status` 會列出服務使用的 Node.js，`pnpm check` 會把太舊或無法執行的版本列為錯誤。改用符合這個範圍的 Node.js 終端機，重新執行 `pnpm service:install` 即可。
- **Linux 的設定檔已寫入，但服務無法啟動**：1.7.30 以前寫入的設定檔無法載入，`systemctl --user status work-intelligence.service` 會顯示 `bad-setting`，`journalctl --user` 有 `WorkingDirectory= path is not absolute`，`pnpm service:status` 顯示「已安裝，但服務設定無法載入」。更新後重新執行 `pnpm service:install`；`service:restart` 不改寫設定，修不好這個狀態。
- **Windows 服務已安裝但沒有執行，日誌也沒有新內容**：1.7.31 以前安裝時，路徑若含成對的 `%名稱%`，工作排程器執行的是展開後的路徑；pnpm 路徑含 `&` 時 runner 無法啟動 server。更新 repo、執行 `pnpm build` 後重新執行 `pnpm service:install`；路徑被拒絕時，依[疑難排解](troubleshooting.md#windows-登入服務已安裝但沒有執行)先移除舊服務，再把 repo 或資料搬到其他資料夾。
- **找不到 pnpm 或執行檔**：在安裝 pnpm 的終端機重新執行 `pnpm build` 與 `pnpm service:install`，並確認預覽列出的 Node.js、pnpm 與 repo 路徑存在。
- **不支援的作業系統**：登入自動啟動目前支援 macOS、Windows 與 Linux；其他平台仍可從終端機執行 `pnpm start`。

CI 只在暫存目錄產生設定檔並以假服務管理器驗證；Linux 另用 `systemd-analyze verify` 檢查設定檔能被 systemd 載入；Windows 另把產生的工作排程器設定原樣登錄一次，確認 `schtasks` 接受；再換掉觸發條件與執行身分（改成 SYSTEM、手動啟動），搭配假的 runner 實際執行，確認路徑原樣傳到程序、`%OS%` 會被展開、`$(Arg0)` 只在帶參數啟動時被替換，測試結束後刪除這些工作。CI 不會安裝或啟動 Work Intelligence 的 OS 服務。Windows、macOS、Linux 的實機安裝仍需依 [發行驗收清單](release-checklist.md) 由使用者本人驗收。
