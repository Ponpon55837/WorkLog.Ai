# 疑難排解

本頁先列桌面 App 的問題，再列命令列與開發者的問題。App 視窗的「診斷」分頁可以按「匯出診斷資訊…」，存成一個 JSON 檔（路徑已遮蔽，不含工作記錄內容）。回報問題時附上這個檔案即可。

## 桌面 App

### 安裝時出現 Gatekeeper 或 SmartScreen 提示

安裝檔未經簽署（macOS 為 ad-hoc 簽署，Windows 未簽署），這是已知的取捨。出現提示不代表檔案有問題。

- **macOS**：到「系統設定 → 隱私權與安全性」，在下方找到該 App 的提示後選擇允許開啟。
- **Windows**：SmartScreen 顯示「Windows 已保護你的電腦」時，選擇「其他資訊」，再選擇「仍要執行」。

開啟前可先依[使用手冊的核對步驟](user-guide.md#桌面-app-檢查更新)，用發行頁面的 `SHA256SUMS.txt` 核對安裝檔；核對不符時請刪除檔案並重新下載。安裝後你的資料會保留。

### 升級後狀態頁顯示「需要更新資料庫」

升級桌面 App 之後（例如 1.6.63 升到 1.6.64，資料庫結構 34 升到 35），App 自己的資料庫需要先更新才能使用。「狀態」分頁和「資料」分頁的資料庫卡片會寫「資料庫需要更新才能在這個版本使用，更新前會自動備份。」

按「先備份再更新資料庫」。App 會重新檢查檔案、在備份資料夾建立更新前備份、更新資料庫，然後啟動，不需要自己找檔案。這時「重試啟動」是次要按鈕，因為只重試不會更新資料庫。

更新進行時，App 視窗會寫「正在備份並更新資料庫」。首次執行頁選既有資料庫並勾選更新，或按「複製到本機資料夾後更新」時，也會顯示同一段文字。資料多時可能要幾分鐘，App 會一直等到更新完成，不會因為等太久就放棄。請讓 App 繼續執行。更新在最後一步一次存入：存入之前結束 App，資料庫維持更新前的版本，下次開啟可以再更新；存入之後結束 App，資料庫保留新版本，不需要再更新一次。

- **下次開啟時顯示「上次更新資料庫時 App 被結束或中斷，更新沒有完成」**：資料庫仍是更新前的版本，資料沒有被改動。之後由 App 啟動服務；原本由你在 App 之外設定的服務，App 不會替你重新啟動它。準備好時在「狀態」分頁再按一次「先備份再更新資料庫」。
- **開啟 App 時工作列選單第一行寫「另一個程式正在寫入資料庫（可能是上次被中斷的更新，或其他工具），App 正在等它結束…」**：App 要先確認上次的更新有沒有完成，但有程式正在寫入資料庫。可能是上次結束 App 時還沒停下的更新，也可能是 Agent 等其他工具。等待沒有時間上限，那個程式寫完 App 就會繼續。想停止等待可以結束 App，下次開啟會再等一次。上次被中斷的更新如果還沒開始寫入，App 已經先取消它，它不會再改動資料庫。
- **下次開啟時顯示「舊的登入服務仍在執行並使用這個資料庫，所以 App 沒有接手服務」**：上次的資料庫更新沒有完成，資料庫仍是更新前的版本。舊的登入服務還在用這個資料庫，所以 App 沒有自動啟動服務。想改由 App 執行服務並更新，先在「狀態」分頁按「停用舊的登入服務…」，再按「重試啟動」。
- **顯示「另一個程式正在使用資料庫」**：資料庫沒有問題，也沒有被改動。另一個程式（例如 Agent 的 MCP）在 App 讀取時鎖住了資料庫超過 5 秒。App 會自動再試；也可以稍後在「狀態」分頁重試。
- **顯示「磁碟空間不夠更新資料庫」**：你的資料沒有遺失。更新是一次存入的，空間不夠時會整個取消。更新前，App 依資料庫的大小算出要用多少空間：一份會保留下來的備份、資料庫旁的暫存，以及建立索引時寫在系統暫存資料夾的暫存檔（後兩者在更新完成或取消後歸還）。在同一個磁碟上的項目相加，每個磁碟再多留 64 MiB 給系統。訊息會寫出空間不夠的是資料庫、備份資料夾還是暫存資料夾所在的磁碟，並分開寫出 App 暫時要用的空間和你需要再釋放的空間。更新取消時，App 會歸還暫存；如果 Agent 的 MCP 等其他程式還開著資料庫，暫存要等它們關閉後才能歸還，訊息會寫明，下一次更新前 App 會自動收回。這次寫出的更新前備份，只有確認資料庫仍是更新前的版本時才會刪掉。磁碟在更新最後存入的那一步滿了時，App 無法確認，這份備份會留在備份資料夾（「資料」分頁的「開啟備份資料夾」），大小和資料庫一樣，而且就占在已經不夠的磁碟上。SQLite 下次開啟資料庫時會先還原沒有完成的變更；資料庫可以正常開啟後，這份備份就可以刪除：在 Dashboard 的「專案 → 資料備份」找種類為「資料庫遷移前」、時間最新的那一份。更新進行到一半才發現空間不夠時，SQLite 不會指出是哪個磁碟滿了：資料庫、備份資料夾與暫存資料夾都在同一個磁碟時，訊息請你釋放資料庫所在磁碟的空間；不在同一個磁碟時，訊息逐一列出這幾個磁碟、各自的資料夾與現在的可用空間，請釋放其中不夠的那一個。釋放訊息寫的空間後，再按「先備份再更新資料庫」。macOS 上同一個 APFS 容器裡的不同卷宗共用可用空間，但 App 把它們當成不同磁碟分開計算；資料庫、備份資料夾或暫存資料夾放在同一容器的不同卷宗時，實際需要的空間是各項相加，請多留一些。少數情況下更新已經存入，只差最後把舊版的檔案切換成新的寫入模式（WAL）時磁碟滿了：資料庫已經是新版本，更新前的備份同樣保留；釋放空間後再開啟，App 只做這個切換。
- **顯示「上次更新資料庫時 App 在更新完成後、服務啟動前被結束或中斷」**：資料庫已經是新版本，服務會照常啟動，不需要再更新。
- **更新資料庫、匯入大量資料、專案改名或搬移專案位置後，資料庫旁的 `-wal` 檔很大**：這是那次寫入的暫存。之後的寫入（例如 Agent 存入一個 Session）會讓檔案縮回 16 MiB 以內，不需要結束 App 或 Agent。更新後的第一次寫入通常是重建搜尋索引，它本身可能比 16 MiB 大，這時檔案只縮到那次寫入的大小，要到再下一次寫入才回到 16 MiB 以內。備份、匯出或其他程式正在讀取資料庫時，檔案不會縮小，要等讀取結束後的第二次寫入。
- **重試更新留下的備份**：更新前備份另外保留最近 2 份，重試幾次都不會把手動備份、刪除前備份或整理前備份擠掉。

- **資料庫在雲端同步資料夾、卸除式磁碟，或是硬連結**：這些位置不能直接更新，卡片不會提供「先備份再更新資料庫」，改為提供「複製到本機資料夾後更新」。按下後會先確認，再把資料庫複製到 App 的預設資料夾，更新複本並改用它；原本的檔案不會被改動。已經開著的 Agent 會繼續寫入原本的檔案，重新開啟 Agent 後才會改用新位置。
- **顯示「資料庫需要更新但沒有完成」**：沒有任何資料被改動。再按一次「先備份再更新資料庫」。
- **想回到舊版 App**：到「資料」分頁按「從備份還原」，選更新前備份。
- **顯示「版本不支援」**：資料庫是較新版本的 App 建立的，請先把 App 更新到最新版。
- 若要改用其他資料庫檔案，仍可按「選擇資料庫…」，再選「同意更新資料庫結構，使用這個資料庫並重試」。

**English summary.** After upgrading the desktop App (for example 1.6.63 to 1.6.64, schema 34 to 35), the Status tab and the Data tab show "Needs update": "The database needs an update before this version can use it. It is backed up automatically before the update." Press "Back up and update database". The App checks the file again, saves a pre-migration backup in the backups folder, updates the database and starts. "Retry start" is secondary because retrying alone cannot update.

- If the database is in a cloud sync folder, on a removable disk, or is a hard link, it cannot be updated in place. The card offers "Copy to a local folder and update" instead. After you confirm, the App copies the database to its default data folder, updates the copy and switches to it. The original file is not changed. Agents that are already open keep writing to the original until they are reopened.
- If the card says the update did not finish, nothing was changed. Press "Back up and update database" again.
- While the update runs, the App window says "Backing up and updating the database". With a lot of data this can take several minutes, and the App waits until it finishes. Quitting the App stops the update and leaves the database as it was; the next start says the update did not finish and offers it again. If the App was ended after the update finished but before the service started, the next start says so and opens the updated database without updating again.
- Pre-migration backups keep their own last 2 copies, so retrying the update does not push out manual, pre-delete or pre-maintenance backups.
- To go back to an older App, use the Data tab, "Restore from backup", and pick the pre-migration backup.
- "Unsupported version" means the database was made by a newer App. Update the App.

### 狀態頁出現「上次被中斷的操作」

上次執行時若被強制結束（例如斷電或系統當機），下次啟動時「狀態」分頁會顯示「上次被中斷的操作」，說明 App 已經做了什麼復原。按「知道了」即可關閉，不影響之後的操作。

### 連接埠被占用，狀態頁說明已改用「上次正常運作的連接埠」

設定的連接埠被其他程式占用時，App 會改用上次驗證過的連接埠啟動，並在「狀態」分頁說明。你的設定不會被改寫。原本的連接埠釋放後，重新啟動 App 就會再使用它。上次的連接埠也無法使用時，App 停在「狀態」分頁等你處理，資料不會被更動。

### 偵測到舊的登入服務也在使用同一份資料庫

如果曾在命令列安裝過登入服務，App 會提醒兩個後端同時使用同一份資料庫可能造成問題。在「狀態」分頁按「停用舊的登入服務…」可以停用它，資料庫與備份都會保留。細節見[登入自動啟動服務](service.md#改用桌面-app-時)。

### 還原前提示「請先關閉 Agent」

還原會取代目前的資料庫，Agent 還開著時可能仍在使用資料庫，所以 App 會拒絕開始。

1. 關閉所有會啟動 Work Intelligence MCP 的 Codex 或 Claude Code 對話。
2. 回到「資料」分頁，再按一次「還原這份備份…」。

還原沒有開始或失敗時，原本的資料庫不會被更動。

### 選取的備份檔被拒絕

App 在你確認還原之前就會檢查備份檔。以下檔案會被拒絕，並說明原因：來自較新版本的備份（請先更新 App）、不是 Work Intelligence 的資料庫檔案，或已損壞、無法讀取。被拒絕時目前的資料庫不會被更動，請改選其他備份。

### 換新電腦還原後，專案找不到

還原時，App 會列出備份記錄的專案資料夾中，這台電腦上不存在的資料夾，並請你指定它們現在的位置。若你保留原路徑或取消，那些專案會保留舊路徑，之後可以在專案頁逐一重新指定。選擇資料夾時，App 只檢查資料夾是否存在，不會讀取資料夾內的內容。

### 整理資料庫沒有開始

整理資料庫需要獨占資料庫。以下情況會拒絕開始，請等它們結束，或關閉 Agent 對話後再試：

- 有 Agent 連線中（Agent 對話仍開著會啟動 MCP）；
- 匯入、備份或還原正在進行；
- 另一個操作（例如更換資料庫）正在進行。

整理前 App 會先自動備份。若整理失敗，備份仍保留在備份資料夾。

### 更換備份位置後，舊備份不見了

更換備份位置只影響之後建立的備份。既有的備份不會被移動，仍留在原來的資料夾。若要找回它們，請到原資料夾查看；App 的「設定」分頁會顯示目前的備份位置。

### Agent 卡片顯示「需要重新連線」

升級 App 後，Agent 需要重新連線才會載入新版的 MCP 工具。關閉並重新開啟該 Agent 的對話即可。

### Agent 卡片顯示「設定衝突」

App 無法安全地改寫現有的設定。卡片會用白話說明衝突的原因，常見情況與處理方式如下：

- **有手動加入的 Work Intelligence 註冊**：按「改由桌面 App 管理…」。App 會先顯示差異，確認後把註冊改由 App 管理；復原後檔案會與接手前完全相同。
- **註冊指向另一份資料庫**：App 不會悄悄換成另一份資料庫。卡片會列出那份資料庫，並提供「改用這份資料庫」，由你決定。
- **設定檔已被其他工具改寫**：App 不會覆蓋不認得的內容。依卡片說明手動整理該段設定後，在 App 的 Agent 分頁按「預覽變更」，再按「套用變更」。
- **「Codex config.toml 的 mcp_servers.work-intelligence.command（或 .args）已在設定後被修改」**：這個值不是 App 寫入的值，App 不會覆蓋。若改動不是你要的，把 `~/.codex/config.toml` 裡 `[mcp_servers.work-intelligence]` 的這個值刪掉，App 會在下次「套用變更」時補回；若是你刻意改的，保留即可。Codex 自己換引號、調整排版、加上工具核准或其他表格，都不會造成這個衝突。
- **「……寫法無法安全改寫」或「……無法解析」**：App 找不到唯一的一處可以只替換這個值，或整個 `config.toml` 不是有效的 TOML（例如這個伺服器寫成同一行的 `{ … }` 而且需要更新）。把 `[mcp_servers.work-intelligence]` 改寫成一般的表格形式，或修正檔案的語法後，再預覽並套用。
- **「Codex config.toml 已有手動寫的 mcp_servers.work-intelligence，其中……」**：沒有安裝紀錄，而 `config.toml` 裡已經有你或其他工具寫的這個伺服器（有 `command`，或有 `enabled`、`env` 等設定卻沒有 `command`）。訊息會寫明哪個值與 App 的設定不同、哪個值缺少。若這個註冊是舊的手動設定，按「改由桌面 App 管理…」；若不需要它，把 `[mcp_servers.work-intelligence]` 整段刪掉，再預覽並套用。
- **「……mcp_servers.work-intelligence 用 url 連線」**：這個伺服器設成透過網路位址連線，不是 App 設定的本機程序。App 不會覆蓋。若要改回由 App 管理，刪掉 `url` 這一行（或整段 `[mcp_servers.work-intelligence]`），再預覽並套用。
- **「……env.WORK_INTELLIGENCE_DB（或 WORK_INTELLIGENCE_HOME、WORK_INTELLIGENCE_CONFIG_DIR）讓 MCP 不使用 App 的資料庫」**：這個伺服器的 `env` 指定了別的資料庫或設定位置，MCP 會讀寫那裡，hook 仍然寫進 App 的資料庫。若要由 App 管理，刪掉訊息指出的那一行，再預覽並套用；MCP 之後跟隨 App 的資料庫。App 管理的 MCP 與 hook 一律使用 App 的資料庫，不支援只讓 MCP 換到另一個資料庫。`WORK_INTELLIGENCE_DB` 若是 App 自己的值，App 會自己刪掉這一行，不會出現這則訊息：指向 App 目前的資料庫，或是 1.6.54 到 1.6.60 接手手動註冊時寫入、安裝紀錄留有原值的那一行（即使 App 之後換了資料庫或舊檔案已刪除）。
- **「……mcp_servers.work-intelligence 不是表格」**：`mcp_servers.work-intelligence` 被寫成一般的值或 `[[mcp_servers.work-intelligence]]`，不是一張表。把它改成 `[mcp_servers.work-intelligence]` 表格，或整段刪掉，再預覽並套用。
- **「……寫法無法安全移除」**：「移除 Agent 設定」找不到可以只刪掉這個伺服器的位置，例如整個 `mcp_servers` 寫在同一行的 `{ … }` 裡。把它改寫成 `[mcp_servers.work-intelligence]` 表格後再移除，或自己刪掉這個伺服器。
- **「Work Intelligence 安裝紀錄的 Codex MCP 項目無法讀取」**：家目錄的 `.work-intelligence-agent-setup.json` 被改壞，App 讀不出它當初寫進 `config.toml` 的值，所以不修改任何設定。從備份還原這個檔案；或刪掉這個檔案裡 `codexMcp` 那一項，App 之後會把 `config.toml` 裡的註冊當成手動寫的處理。
- **「Codex MCP 的安裝區塊已被修改；保留且拒絕覆寫。」**：這是 1.7.29 以前的訊息。那些版本用註解標記判斷這段設定，Codex 改寫檔案時刪掉標記就會誤報。更新到 1.7.30 以上後重新預覽即可，`config.toml` 不需要手動修改。

### Agent 卡片顯示「已設定，待確認」

App 已寫入設定，但 Agent 還沒有實際使用過 MCP 工具。在 Agent 對話中問一句「這個專案有在 Work Intelligence 記錄嗎？」，之後卡片會更新為「已連線」。

### 系統狀態的「MCP 連線」是 0，或數字比預期少

Web 介面的「系統狀態」頁會說明為什麼是 0：

- **升級前就開著的 Agent 對話不會被計入。** 它們仍使用舊版 MCP。關閉並重新開啟該 Agent 對話，數字就會更新。
- **Agent 已斷線**：重新開啟 Agent 對話。
- **Agent 的 MCP 無法寫入連線記錄資料夾**：頁面會說明；請在「診斷」分頁匯出診斷資訊並回報。
- **Agent 的 MCP 是舊版**：重新開啟 Agent 讓它重新連線；若仍是舊版，請在「Agent」分頁重新設定。

### 檢查更新顯示「無法連線到 GitHub」或逾時

App 只在按下「檢查更新」時連線到 GitHub。離線、網路被防火牆或 proxy 擋住，或連線逾時（10 秒）時，會顯示「無法連線到 GitHub，請確認網路後再試一次。」或「連線逾時，請確認網路後再試一次。」

1. 確認電腦可以上網，並能在瀏覽器開啟發行頁面（「開啟發行頁面」按鈕也需要瀏覽器能連到 GitHub）。
2. 若使用公司網路或 proxy，確認允許連到 `api.github.com`。
3. 不影響已安裝的 App 與資料。網路恢復後再按一次「檢查更新」即可。

### 檢查更新顯示「與 GitHub 的安全連線失敗」

連線到 GitHub 時憑證不受信任，或 TLS 交握失敗，會顯示「與 GitHub 的安全連線失敗。可能是代理伺服器或資安軟體攔截了連線，請檢查後再試一次。」常見原因是公司 proxy 或資安軟體檢查加密連線，或電腦的日期與時間不正確。

1. 確認電腦的日期與時間正確。
2. 若使用會檢查加密連線的 proxy 或資安軟體，請管理者允許 `api.github.com`，或確認它的憑證已安裝在系統中。
3. App 不會略過憑證檢查。仍無法連線時，可按「開啟發行頁面」，改用瀏覽器查看。

### 檢查更新顯示 GitHub 暫時限制查詢次數

GitHub 對這類查詢有配額。超過配額或被限制時，App 會顯示可再試的時間；若無法取得時間，則顯示「請稍後再試」。App 不會自動重試。

### 檢查更新後沒有提供安裝檔

安裝檔只提供 Windows x64 與 macOS（arm64、x64）。在其他平台（例如 Windows arm64、Linux）會顯示「這個平台沒有提供安裝檔，請到發行頁面查看。」請按「開啟發行頁面」，從該版本的檔案清單找到適用的檔案。

## Web 與連線

### Web 顯示「無法連線到 Work Intelligence API」

桌面 App 管理的服務停止，或 App 尚未啟動時，Web 無法連到本機服務。連線恢復後，頁面會自動重新載入目前資料。

1. 確認桌面 App 正在執行，並查看「狀態」分頁的服務狀態。
2. 若「狀態」分頁提示連接埠問題，請依上一節處理。
3. 仍無法連線時，請到「診斷」分頁按「匯出診斷資訊…」，並附在回報中。

## Agent 與 MCP（命令列與開發者）

> **對象：使用命令列或開發模式的人。** 一般使用者可以忽略本節，所有設定都可以在 App 的 Agent 分頁完成。

### 執行環境檢查

```bash
pnpm check
```

`pnpm check` 會唯讀地檢查 Node.js、pnpm、build 產物、資料庫、MCP 註冊、skill 副本與保存提醒 hook，並列出修正方式。請使用 `pnpm check`；不要使用 `pnpm doctor`，pnpm 11 會把它當成套件管理器自己的命令。

### 連接埠被占用（`pnpm start`）

`pnpm start` 遇到連接埠被占用時會顯示「127.0.0.1:<port> 已被占用，Work Intelligence 沒有啟動」並結束。最常見的原因是另一個終端機已經在執行 Work Intelligence：先開啟 <http://127.0.0.1:3210> 確認。若不是 Work Intelligence，請停止占用的程式，或設定 `WORK_INTELLIGENCE_PORT` 為未使用的連接埠再啟動。Web 與 API 使用同一個設定值。

### MCP 沒有載入新工具

MCP 的工具清單在 Agent 建立 stdio 連線時載入。更新後：

1. 在 checkout 目錄執行 `pnpm build`。
2. 關閉並重新開啟 Agent 對話，或重新連線 `work-intelligence` MCP。
3. Codex 可執行 `codex mcp list`、`codex mcp get work-intelligence`；Claude Code 可執行 `claude mcp list`、`claude mcp get work-intelligence`。

若設定路徑或啟動命令已改變，在 App 的 Agent 分頁按「預覽變更」，確認後按「套用變更」即可。

### 保存提醒 hook 沒有觸發

保存提醒 hook 是使用者層級的全域設定，只作用於記錄中的專案。確認：

1. checkout 目錄已執行 `pnpm build`，所需的 `apps/mcp/dist/` 腳本存在。
2. 設定指向這個 checkout 腳本的**絕對路徑**，並位於全域設定檔（Claude Code 的 `~/.claude/settings.json`，Codex 的 `~/.codex/hooks.json`）。
3. Codex 請輸入 `/hooks`，確認 hook 已載入並完成信任；未信任的 hook 會被略過。
4. 確認 Agent 的 `PATH` 找得到 `node`；找不到時，把 hook 指令中的 `node` 改成 Node.js 執行檔的絕對路徑。
5. 出現 `hook timed out` 時，把 hook 的 `timeout` 調成 `10`。Windows 上防毒掃描可能讓每次啟動 `node` 超過 3 秒。
6. 只用 Bash 改檔不會觸發 Codex 的改檔標記。

hook 只在 Work Intelligence 正在記錄的專案中作用，讀不到狀態時會放行。`pnpm check` 只讀取全域設定與 hook 檔案，不會修改任何 Agent 設定。

## 資料與時間

### 工作記錄的時間不對

常見原因是 Agent 自己估計時間，或把本地時間加上 `Z` 當成 UTC（台北時間會差 8 小時）。

- 新的記錄：`completedAt` 晚於伺服器時間超過 5 分鐘會被拒絕；看起來像估計的值會在結果中附上 `timestampWarnings`。
- 修正既有記錄：請 Agent 用 `work_update_session_metadata` 的 `startedAt`、`completedAt` 填入有依據的時間，並帶時區（例如 `+08:00`）。不需要作廢再重建。

### 資料庫忙碌、唯讀或磁碟已滿

這三種錯誤都表示這次寫入沒有保存、已保存的資料沒有變更，不需要從備份還原。

| 代碼 | 原因 | 處理方式 |
| --- | --- | --- |
| `database_busy` | 另一個程序（另一個 Agent 的 MCP 或維護）正在寫入 | 稍候再試；持續發生時在「診斷」分頁查看 |
| `database_read_only` | 資料庫檔案、資料夾或磁碟目前唯讀，或被同步工具鎖定 | 讓檔案與資料夾恢復可寫入後重試；讀取仍可使用 |
| `database_disk_full` | 資料庫所在磁碟沒有空間 | 釋放空間後重試；也可以到 Web 的「專案 → 資料備份」處理較舊的備份 |

### 匯入有衝突

先在 Web 的「專案」頁查看匯入預覽。匯入會新增缺少的資料、略過完全相同的項目，並依原因彙總衝突。預設「只新增」不覆寫既有資料；兩台電腦都在記錄同一專案時，請選「較新者優先」。證據或圖表的衝突若原因是「無法判斷作廢與還原的先後，保留本機狀態。」，表示這筆資料來自升級前、無法證明它何時被作廢或還原；本機狀態不會被覆寫，確認哪一邊是對的後，在 Session 面板直接作廢或還原即可。衝突類別「匯入檔缺少上層資料」表示檔案被手動刪改過，請從來源電腦重新匯出完整檔案。

### 匯入時顯示「無法建立並檢查安全備份」

匯入前必須先寫入並檢查一份備份；寫不出來時匯入不會執行，資料沒有變更。請確認備份資料夾存在、可寫入，且磁碟有足夠空間（約等於資料庫大小），再重試。

### 匯入、預覽或匯出時顯示 `backup_worker_out_of_memory`

背景工作處理的資料超過上限。這次請求沒有變更任何資料，同一份檔案重試也不會成功。請改成一次一個專案分批匯出或匯入。

## 命令列與開發者

> **對象：使用命令列、CLI 或開發模式的人。**

### Windows 的資料庫路徑錯誤（反斜線）

**症狀**：資料看起來「不見了」，或 checkout 目錄多出一個名稱像 `UsersyouDesktop…work-intelligence.sqlite` 的檔案。

**原因**：在 Git Bash 設定 `WORK_INTELLIGENCE_DB=C:\Users\example\data.sqlite` 時，反斜線被當成跳脫字元吃掉，變成 `C:Usersexampledata.sqlite`，Windows 會把它當成磁碟相對路徑。

**修正**：

- Git Bash，單引號包住完整路徑：`WORK_INTELLIGENCE_DB='C:\Users\example\data.sqlite'`
- Git Bash，改用正斜線：`WORK_INTELLIGENCE_DB=C:/Users/example/data.sqlite`
- PowerShell：`$env:WORK_INTELLIGENCE_DB = 'C:\Users\example\data.sqlite'`

現在的版本遇到磁碟相對路徑會拒絕啟動並說明原因，不會悄悄建立新檔。`pnpm check` 會列出 checkout 頂層的 `*.sqlite` 檔名（唯讀）。

### Linux 登入服務的設定檔已寫入，但沒有啟動

**症狀**：`pnpm service:install` 寫入設定檔後，啟動服務時出現錯誤，或服務一直沒有執行。`systemctl --user status work-intelligence.service` 顯示 `bad-setting`，`journalctl --user` 有 `WorkingDirectory= path is not absolute` 與 `Unit configuration has fatal error`。1.7.31 以上的 `pnpm service:status` 顯示「已安裝，但服務設定無法載入」。

**原因**：1.7.30 以前在 systemd 設定檔的 `WorkingDirectory=` 路徑加上了引號，systemd 不接受，整個設定檔無法載入。

**修正**：更新到 1.7.31 以上，重新執行 `pnpm service:install` 並確認預覽。`pnpm service:restart` 不改寫設定檔，對這個狀態會拒絕並提示改用 `service:install`；`pnpm bootstrap` 也會詢問是否重新寫入。如果安裝時說明 Node.js 或 repo 路徑無法寫進 systemd 設定檔，請依訊息改用一般路徑。細節見[登入自動啟動服務](service.md#安裝前)。

### Windows 登入服務已安裝，但沒有執行

**症狀**：`pnpm service:install` 成功，`pnpm service:status` 卻一直顯示已安裝、未執行；或服務用了另一個 checkout 或資料庫。路徑含成對 `%` 時服務日誌通常沒有新內容；pnpm 路徑含 `&` 時日誌有「Starting pnpm start」與「stopped (code=…)」，但 server 沒有起來。

**原因**：1.7.31 以前有兩種情況會這樣。一是 repo、資料庫或其他路徑含有成對的 `%名稱%`（例如資料夾叫 `%OS%` 或 `%APPDATA%`），工作排程器在啟動時把它展開成另一個路徑，設定檔看不出來。二是 pnpm 裝在名稱含 `&` 的使用者資料夾（例如 `Tom & Ann`），舊的 runner 經由 PowerShell 與 cmd.exe 執行 `pnpm.cmd`，在 `&` 處斷開。

**修正**：更新 repo、執行 `pnpm build`，再重新執行 `pnpm service:install` 並確認預覽。第二種情況更新後就能啟動，現在的 runner 直接用 Node.js 啟動 server。

第一種情況 `service:install` 會拒絕並指出是哪一個路徑的哪一段文字。這時舊服務可能還在用展開後的路徑執行，`service:uninstall` 與 `service:restart` 用原本的路徑尋找程序，找不到它，舊的 server 會繼續占用連接埠。請依序處理：

1. 執行 `pnpm service:uninstall`，移除排程工作。
2. 登出 Windows 再登入（或重新開機），讓舊的 server 結束。
3. 把 repo 或資料搬到名稱不含成對 `%` 的資料夾，再執行 `pnpm service:install`。

舊服務實際使用的資料庫是展開後的路徑，不一定是設定檔裡寫的那一個。搬移前先確認資料在哪一個資料夾。細節見[登入自動啟動服務](service.md#安裝前)。

### 還原或維護時資料庫仍被開著（命令列）

`pnpm db:restore` 與 `pnpm db:maintain` 需要獨占資料庫。請先停止 `pnpm start` 或 `pnpm dev`，關閉會啟動 `work-intelligence` MCP 的 Agent 對話，等待 Node 程序退出後再重試。CLI 沒有 `--force` 略過這項檢查，也不要手動覆蓋 SQLite 檔案。

### 升級停在「The database upgrade stopped before changing anything or writing a backup」

1.8 的資料庫升級把每個時間欄位（Session、事件、Knowledge、候選、審查、回饋、稽核、知識頁等的時間）存成同一種格式：UTC 的 `YYYY-MM-DDTHH:mm:ss.SSSZ`，年份 0000 到 9999。其他寫法（例如帶時差、沒有毫秒）會改寫成同一個時間。有兩種值無法保存，遇到時升級在建立備份之前就停止，資料庫一個位元組都不會改：

- `outside`：一個有效的時間，但在 UTC 西元 0000 年之前或 9999 年之後。1.7 接受過這種值，例如輸入「0000 年 1 月 1 日、正時差」會存成 `-000001-12-31T23:00:00.000Z`。1.8 不把它搬進範圍內，因為範圍內沒有位置能保留它和其他時間的先後。
- `unreadable`：不是時間的文字，例如 `2026-02-30T12:00:00Z` 或手動編輯過的內容。

訊息逐行列出欄位、原文、筆數與類別；`outside` 另外寫出它代表的確切時間。最後是補上時間的命令，每段原文都已帶上引號，在 macOS／Linux 的終端機、Windows 的命令提示字元與 PowerShell 都能直接貼上，只要把每個 `<time>` 換成時間。原文含引號、`$`、`%`、`\` 這類會被 shell 改寫的字元時，命令改用 `--read-hex=<十六進位>` 寫出同一段原文。值若顯示為 BLOB 或數字，它不是文字，沒有原文可以指定；訊息會改說明處理方式：用 SQLite 工具把那一欄改成時間，或還原它寫入之前的備份。

**給命令列使用者**：以下命令在 checkout 目錄執行（standalone 版本用對應的 `work-intelligence db:repair-instants`）。

1. 停止 `pnpm start`，關閉會啟動 MCP 的 Agent 對話。
2. 執行 `pnpm db:repair-instants`，列出升級無法保存的原文。
3. 為每段原文指定它代表的時間，一次給完：`pnpm db:repair-instants "--read=<原文>" "--as=<時間>" "--read=<原文>" "--as=<時間>" …`，每個 `--read` 後面緊接它自己的 `--as`。最方便的做法是複製第 2 步列出的命令再填入時間。時間要帶時區，例如 `2026-01-31T09:30:00+08:00`，且必須在 UTC 0000 到 9999 年內。同一段原文在每個欄位都會存成同一個時間，所以 Session 與它的事件、搜尋資料保持一致。空白的原文寫成 `"--read="`。同一段原文給了兩個不同的時間時，命令拒絕（`TIME_READING_CONFLICT`），不改動檔案；重複給同一個時間沒有影響。
4. 每段原文都有時間時，命令直接完成升級（升級前照常建立備份）；還有沒給的原文時，命令列出它們，不改動檔案。只接受清單中的原文。指定的時間讓某個 Session 的開始晚於完成、或完成早於建立時，升級照樣完成，並以「警告：」逐行列出這些 Session，方便確認時間是否填錯；填錯時可從升級前的備份還原後重做。

桌面 App 會顯示「資料庫需要更新但沒有完成」；在命令列完成上面的步驟後再開啟 App。從 1.7 匯出的檔案若含這兩種值，匯入會拒絕並列出同樣的行；請先在原本的資料庫升級並補上時間，再重新匯出。

### `pnpm db:restore` 顯示 `RESTORE_VERIFY_FAILED`

備份在取代資料庫之前未通過完整性檢查。目前的資料庫沒有被取代，已保存的資料都還在。請改用其他備份檔再執行一次。

### 更新後 API 或 MCP 顯示 `server_restart_required`

另一個程序把資料庫升級到較新的 schema 後，舊的 API server 會拒絕寫入。重新啟動 server 即可，不需要還原。

### 開發模式看到 `Unexpected end of JSON input`

較舊的開發 server 在 Vite／API 重啟期間，proxy 可能回傳空的錯誤本文。請更新程式碼、執行 `pnpm build`，重新啟動 `pnpm dev` 後重試；一般使用可改用 `pnpm start`。

## 仍然無法解決

到桌面 App 的「診斷」分頁按「匯出診斷資訊…」，並附上發生時間與操作步驟。分享前請檢查內容，移除你不希望公開的專案名稱或路徑。
