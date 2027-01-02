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
- **顯示「另一個程式正在使用資料庫」**：資料庫沒有問題。另一個程式（例如 Agent 的 MCP）在 App 讀取時鎖住了資料庫超過 5 秒。App 會自動再試；也可以稍後在「狀態」分頁重試。
- **按下更新後顯示「另一個程式鎖住了資料庫，更新已整個取消」**：更新要先取得資料庫的寫入權，最多等 30 秒；舊版的資料庫檔案（rollback-journal 寫入模式）在最後存入時，還會再等最多 5 秒讓其他程式讀完。如果是另一個 1.8.0 以上的程式正在更新同一個資料庫，會等它更新完，最多 10 分鐘。另一個程式（例如 Agent 的 MCP）一直沒有放開，所以 App 取消了整個更新，你的資料沒有被改動。資料庫原本就是新版本、不需要更新時，同樣的情況會顯示「另一個程式正在使用資料庫」。App 不會自己再試這次更新：請等那個程式結束，或先關閉開著 Work Intelligence MCP 的 Agent 對話，再按「先備份再更新資料庫」。
- **標題以「磁碟空間不夠」開頭**：標題同時寫出資料庫的狀態。「磁碟空間不夠，資料庫更新已整個取消」表示 App 確認資料庫仍是更新前的版本，你的資料沒有被改動；「磁碟空間不夠，無法確認資料庫更新是否已還原」表示 App 無法確認，請按「重試啟動」，SQLite 會先還原沒有完成的變更；「磁碟空間不夠，資料庫已是新版本但還沒完成最後一步」表示資料庫已經是新版本（見本段最後）。只有第一種會提供「先備份再更新資料庫」。更新前，App 依資料庫的大小算出要用多少空間：一份會保留下來的備份、資料庫旁的暫存，以及建立索引時寫在 SQLite 暫存資料夾（通常是系統的暫存資料夾）的暫存檔（後兩者在更新完成或取消後歸還）。所以要釋放空間的，可能是資料庫、備份資料夾或 SQLite 暫存資料夾所在的磁碟。在同一個磁碟上的項目相加，每個磁碟再多留 64 MiB 給系統。訊息會寫出空間不夠的是資料庫、備份資料夾還是暫存資料夾所在的磁碟，並分開寫出 App 暫時要用的空間和你需要再釋放的空間。更新取消時，App 會歸還暫存；如果 Agent 的 MCP 等其他程式還開著資料庫，暫存要等它們關閉後才能歸還，訊息會寫明，下一次更新前 App 會自動收回。這次寫出的更新前備份，只有確認資料庫仍是更新前的版本時才會刪掉。磁碟在更新最後存入的那一步滿了時，App 無法確認，這份備份會留在備份資料夾（「資料」分頁右上角三個點裡的「開啟備份資料夾」），大小和資料庫一樣，而且就占在已經不夠的磁碟上。SQLite 下次開啟資料庫時會先還原沒有完成的變更；資料庫可以正常開啟後，這份備份就可以刪除：在 Dashboard 的「管理 → 備份與還原」找種類為「資料庫遷移前」、時間最新的那一份。更新進行到一半才發現空間不夠時，SQLite 不會指出是哪個磁碟滿了：資料庫、備份資料夾與暫存資料夾都在同一個磁碟時，訊息請你釋放資料庫所在磁碟的空間；不在同一個磁碟時，訊息逐一列出這幾個磁碟、各自的資料夾與現在的可用空間，請釋放其中不夠的那一個。釋放訊息寫的空間後，再按「先備份再更新資料庫」。macOS 上同一個 APFS 容器裡的不同卷宗共用可用空間，但 App 把它們當成不同磁碟分開計算；資料庫、備份資料夾或暫存資料夾放在同一容器的不同卷宗時，實際需要的空間是各項相加，請多留一些。少數情況下更新已經存入，只差最後把舊版的檔案切換成新的寫入模式（WAL）時磁碟滿了：資料庫已經是新版本；這次若有寫出更新前備份，它同樣保留。釋放空間後再開啟，App 只做這個切換。
- **顯示「資料庫旁有一筆沒有完成的變更」**：資料庫旁有一個檔名結尾是「-journal」的檔案，是某次寫入中途被中斷留下的（例如更新進行到一半時電腦關機）。在撤銷這筆變更之前，App 讀不到資料庫的內容；App 檢查資料庫時只讀，不會動它，也不會自己撤銷它。SQLite 無法確認這個檔案屬於旁邊的資料庫：如果你在那之後手動換過資料庫檔案（例如把備份複製到原位），撤銷會把別的檔案的內容寫進現在的資料庫。所以由你決定。「資料庫」卡片會說是哪一種情況：
  - 可以撤銷：按「撤銷沒有完成的變更」，SQLite 會把資料庫恢復到那次寫入開始之前的狀態，接著 App 啟動服務。如果你手動換過資料庫檔案，不要撤銷，改按「從備份還原」。
  - 資料庫旁同時有「-journal」和「-wal」：SQLite 自己不會留下這種組合，所以這兩個檔案至少有一個不屬於現在的資料庫，App 不提供撤銷。請按「從備份還原」。
  - 資料庫在網路磁碟或雲端同步資料夾：這個檔案可能是另一台電腦或同步工具留下的，App 不在這裡撤銷。請在平常寫入這個資料庫的電腦上開啟一次，或按「從備份還原」。

  「資料」分頁的候選資料庫與首次執行頁上的資料庫，旁邊有這種檔案時標成「旁邊有沒有完成的變更（-journal 檔），撤銷之前讀不到內容」，可以撤銷時有「撤銷沒有完成的變更後重新檢查」。App 自己的操作（例如資料庫更新）中途被中斷、下次啟動時，App 會為那個檔案撤銷它自己留下的變更，網路磁碟與雲端同步資料夾除外。Agent 的 MCP 與命令列也不會撤銷它：它們以寫入方式開啟資料庫之前會先唯讀看一次，遇到這種檔案就停下，Agent 會回報 `DATABASE_NEEDS_RECOVERY`。在 App 處理完之後，Agent 的下一次呼叫會自動重新開啟資料庫，不必重開對話。沒有安裝 App 時，從備份還原：

  1. 看 Agent 或命令列回報的訊息：「停下的資料庫」下一行是那個資料庫的完整路徑；備份資料夾裡有更新前備份時，「最新的更新前備份」下一行是最新一份的完整路徑。路徑各占一行，後面沒有標點，整行複製就是路徑。這份備份是某一次更新開始前寫出的，不一定是這次停下之前的狀態：如果「-journal」是其他程式（例如 SQLite 編輯工具）留下的，這份備份可能是更早一次更新寫的，那之後的資料不在裡面。
  2. 想選別的備份時，`db:backups` 會列出備份資料夾裡的備份。它只讀備份資料夾，不開資料庫，所以這時也能用。
  3. 關閉開著 Work Intelligence MCP 的 Agent 對話，把環境變數 `WORK_INTELLIGENCE_DB` 設成「停下的資料庫」那一行的路徑，再執行 `db:restore`，後面接要還原的備份路徑（checkout 在 checkout 的根目錄執行 `pnpm db:restore`，獨立安裝版是 `work-intelligence db restore`）。`db:restore` 沒有選擇資料庫的選項，它還原的是 `WORK_INTELLIGENCE_DB` 指向的資料庫，沒有設定時是預設位置的資料庫；Agent 的 MCP 設定裡設了 `WORK_INTELLIGENCE_DB`、終端機沒有時，不設就會還原到別的資料庫。目前的資料庫和它的「-journal」會原樣改名保留，不會被撤銷或刪除。

  Work Intelligence 建立新的資料庫時，先在旁邊的暫存資料夾（名稱像 `.wi-<數字>-<數字>-<亂碼>.tmp`）裡建好、已經是 WAL 模式，才放到資料庫的位置，所以建立途中被中斷不會在資料庫的位置留下任何東西；被中斷時留下的暫存資料夾，下一次建立資料庫時會自動清掉。這種情況通常來自從備份或匯出複製來的檔案（還不是 WAL 模式）第一次開啟時被中斷、1.7 的資料庫檔案更新到一半被中斷，或其他程式寫過的檔案。資料庫的位置沒有資料庫檔案、只留著「-journal」等檔案、還原改名保留的檔案（名稱含「.replaced-」），或舊版還原留下的暫存檔（名稱含「.restoring」）時，Agent 與命令列同樣停下，不會在那裡建立新的資料庫；要找回資料時，請照上面的步驟從備份還原。如果你確定不需要那些檔案、要從空的資料庫重新開始，可以自己把它們移到別的資料夾（Agent 不會替你移動它們），下一次開啟就會建立新的資料庫。這段期間「資料」分頁的「整理資料庫…」與「檢查完整性」會停用，因為整理要以寫入方式開啟資料庫。「從備份還原」不會備份讀不出來的資料庫，而是把它連同「-journal」原樣改名（名稱含「.replaced-」）留在同一個資料夾。還原失敗、這些檔案又沒能改回原本的名稱時，它們通常會一起留在那個名稱下，App 會寫出那個名稱；連把它們搬到一起也失敗時（例如防毒軟體一直鎖住檔案），App 會分別寫出主檔的名稱和還留在原名的側檔。請不要刪除或移動名稱以資料庫檔名開頭的檔案，關閉鎖住它們的程式後再還原一次。
- **顯示「上次更新資料庫時 App 在更新完成後、服務啟動前被結束或中斷」**：資料庫已經是新版本，服務會照常啟動，不需要再更新。
- **更新資料庫、匯入大量資料、專案改名或搬移專案位置後，資料庫旁的 `-wal` 檔很大**：這是那次寫入的暫存。之後的寫入（例如 Agent 存入一個 Session）會讓檔案縮回 16 MiB 以內，不需要結束 App 或 Agent。更新後的第一次寫入通常是重建搜尋索引，它本身可能比 16 MiB 大，這時檔案只縮到那次寫入的大小，要到再下一次寫入才回到 16 MiB 以內。備份、匯出或其他程式正在讀取資料庫時，檔案不會縮小，要等讀取結束後的第二次寫入。
- **重試更新留下的備份**：同一個狀態重試更新不會多出備份，也不會刪掉舊的。兩次重試之間寫了新資料時會多一份，到 2 份為止：之後的失敗若確認資料庫沒有變更，會收回自己剛寫的那一份。更新前備份另外保留最近 2 份，只在更新成功後輪替，不會把手動備份、刪除前備份或整理前備份擠掉。
- **整理資料庫前與還原前的備份**：各自保留，份數與手動備份相同（各預設 3 份），不會擠掉手動備份，也不會互相擠掉。
- **刪除專案前的備份**：和手動備份分開保留，份數相同（預設 3 份）。手動備份不會把它擠掉；它仍含有被刪除專案的資料，只有之後再刪除專案時才會被較新的取代，要提早移除請在「備份與還原」刪除。

- **資料庫在雲端同步資料夾、卸除式磁碟，或是硬連結**：這些位置不能直接更新，卡片不會提供「先備份再更新資料庫」，改為提供「複製到本機資料夾後更新」；錯誤說明也會請你按這個按鈕。按下後會先確認，再把資料庫複製到 App 的預設資料夾，更新複本並改用它；原本的檔案不會被改動。已經開著的 Agent 會繼續寫入原本的檔案，重新開啟 Agent 後才會改用新位置。Agent、獨立伺服器與命令列不檢查位置，完整限制見[使用手冊](user-guide.md#升級前先確認資料庫在哪裡)。
- **更新停下時的標題**：標題寫出資料庫現在的狀態，說明會寫出這次的備份是否保留，以及下一步要按哪個按鈕。只有確認資料庫仍是更新前的版本時，App 才會提供「先備份再更新資料庫」；無法確認或已經更新時，App 只提供「重試啟動」。
  - 「資料庫需要更新」：更新還沒有開始，資料沒有被改動。按「先備份再更新資料庫」。
  - 「更新前的備份沒有寫成」：App 沒有更新資料庫。在「資料」分頁按右上角的三個點，選「開啟備份資料夾」，確認資料夾存在、可以寫入、空間足夠，或在「設定」分頁更換備份位置，再按「先備份再更新資料庫」。
  - 「資料庫更新失敗，已整個取消」：更新出錯並已整個取消，資料沒有被改動。確認磁碟正常、檔案沒有被防毒軟體等程式鎖住，再按「先備份再更新資料庫」。
  - 「資料庫更新失敗，無法確認是否已還原」：App 無法確認資料庫是否仍是更新前的版本，所以不提供更新。按「重試啟動」。資料庫旁若還留著沒有完成的變更，App 會顯示「資料庫旁有一筆沒有完成的變更」，由你決定要不要撤銷（見上面）。仍然無法開啟時，到「資料」分頁按「從備份還原」。
  - 「資料庫已是新版本，還沒完成最後一步」：資料庫已經是新版本，只差切換寫入模式。按「重試啟動」，App 會接著完成，不會再更新一次。這次若有寫出更新前備份，它會留在備份資料夾；資料庫原本就是新版本、只差切換寫入模式時（例如從新版的備份還原後），不會寫出備份。
  - 「這次資料庫更新已撤回」：App 啟動時的復原撤回了這次更新。「無法確認這次資料庫更新是否仍要進行」：App 讀不到自己的操作紀錄，所以停下了更新。兩者的說明都會寫出資料庫的狀態；資料庫仍是更新前的版本時，按「先備份再更新資料庫」。
  - 「資料庫裡有這個版本讀不出來的時間」：更新在改動任何資料之前停下。App 內沒有可以修正的操作，再按一次更新也會停在同一處，所以 App 不提供更新。修正方式見[升級停在「The database upgrade stopped before changing anything or writing a backup」](#升級停在the-database-upgrade-stopped-before-changing-anything-or-writing-a-backup)，需要開發者工具；資料庫在雲端同步資料夾、網路或卸除式磁碟，或是硬連結時，先照那一節的步驟複製到本機再修正。
  - 「這個版本不支援這份資料庫的文字編碼」：資料庫的文字不是以 UTF-8 儲存，這個版本無法更新它，資料沒有被改動。App 不提供更新；請在「資料」分頁選擇其他資料庫，或在「診斷」分頁匯出診斷資訊回報。
- **想回到舊版 App**：到「資料」分頁按「從備份還原」，選更新前備份。還原會先把目前的資料庫整份存成一份安全備份，再整檔取代，所以較新版本寫入的資料也還留在那份備份裡。這是舊版程式唯一會變更較新版本資料庫的操作。
- **顯示「版本不支援」**：資料庫是較新版本的 App 建立的，請先把 App 更新到最新版。
- 若要改用其他資料庫檔案，仍可按右上角的三個點，選「選擇資料庫…」，再選「同意更新資料庫結構，使用這個資料庫並重試」。

**English summary.** After upgrading the desktop App (for example 1.6.63 to 1.6.64, schema 34 to 35), the Status tab and the Data tab show "Needs update": "The database needs an update before this version can use it. It is backed up automatically before the update." Press "Back up and update database". The App checks the file again, saves a pre-migration backup in the backups folder, updates the database and starts. "Retry start" is secondary because retrying alone cannot update.

- If the database is in a cloud sync folder, on a removable disk, or is a hard link, it cannot be updated in place. The card offers "Copy to a local folder and update" instead, and the error text names that button. After you confirm, the App copies the database to its default data folder, updates the copy and switches to it. The original file is not changed. Agents that are already open keep writing to the original until they are reopened. Agents, the standalone server and the command line do not check the location; the full limitation is in the [user guide](user-guide.md#升級前先確認資料庫在哪裡) (Chinese).
- When an update stops, the title says what state the database is in, and the text says whether this attempt's backup was kept and which button to press. The App offers "Back up and update database" only when it has confirmed the database is still at its earlier version; when that is not known, or the database was already updated, it offers "Retry start" only.
  - "The database needs an update", "The pre-update backup could not be written", "The database update failed and was cancelled whole", "Another program has the database locked; the update was cancelled whole", and "Not enough disk space; the database update was cancelled whole": your data was not changed. Fix the cause the text names, then press "Back up and update database". For the lock: the update waits up to 30 seconds for write access (and an older rollback-journal file up to 5 more seconds at its final save) and the App does not retry it on its own; wait for the other program, such as an Agent's MCP, to finish, or close it first. A database that is already at the new version and needs no update shows "Another program is using the database" in the same situation.
  - "This database update was withdrawn" and "It is not known whether this database update is still wanted": the text says what state the database is in. When it is still at its earlier version, press "Back up and update database".
  - "The database update failed, and it is not known whether it was rolled back" and "Not enough disk space; it is not known whether the database update was rolled back": press "Retry start". If an unfinished change is still beside the database, the App shows "An unfinished change is beside the database" and lets you decide whether to undo it (see below). If it still cannot be opened, use the Data tab, "Restore from backup".
  - "The database has the new version, but the last step did not finish" and "Not enough disk space; the database has the new version, but the last step did not finish": press "Retry start"; the App finishes the write-mode switch without updating again. A pre-update backup is kept only if this attempt wrote one; a file that was already at the new version and only needed the switch has none.
  - "The database holds times this version cannot read" and "This version does not support the database's text encoding": the update stopped before changing anything, and updating again would stop at the same place, so the App does not offer it.
- While the update runs, the App window says "Backing up and updating the database". With a lot of data this can take several minutes, and the App waits until it finishes. Quitting the App stops the update and leaves the database as it was; the next start says the update did not finish and offers it again. If the App was ended after the update finished but before the service started, the next start says so and opens the updated database without updating again.
- "An unfinished change is beside the database": a file whose name ends in "-journal" is beside the database, left by a write that was cut off. Until that change is undone the App cannot read the database; its checks only read and never undo it on their own. SQLite cannot tell whether that file belongs to the database beside it: if you replaced the database file by hand after that (for example by copying a backup to its place), undoing it writes another file's pages into the current database. So the choice is yours, and the Database card says which case it is:
  - It can be undone: choose "Undo the unfinished change". SQLite returns the database to how it was before that write began, and the App starts the service. If you replaced the database file by hand, do not undo it; choose "Restore from backup".
  - Both a "-journal" and a "-wal" file are beside it: SQLite never leaves that combination, so at least one of the two does not belong to the current database and the App offers no undo. Choose "Restore from backup".
  - The database is on a network drive or in a cloud-sync folder: the file may have been left by another computer or the sync tool, so the App does not undo it there. Open the database once on the computer that normally writes to it, or choose "Restore from backup".

  A found database on the Data tab or the first-run page with such a file beside it reads "An unfinished change (a -journal file) is beside it; its contents cannot be read until that is undone", with "Undo the unfinished change and check again" where it can be undone. When an operation of the App itself (a database update, for example) was cut off, the next start undoes the change the App left in that file, except on a network drive or in a cloud-sync folder. An Agent's MCP and the command line do not undo it either: before they open the database for writing they look at it read-only, stop at such a file, and the Agent reports `DATABASE_NEEDS_RECOVERY`. Once it is handled in the App, the Agent's next call opens the database again; there is no need to restart the conversation. Without the App, restore a backup:

  1. Read the message the Agent or the command line reports: the line after "停下的資料庫" (the stopped database) is that database's full path, and when the backups folder holds a pre-update backup, the line after "最新的更新前備份" (the newest pre-update backup) is the newest one's full path. Each path is on a line of its own with nothing after it, so the whole line is the path. That backup was written before some update began, not necessarily right before this stop: if the "-journal" was left by another program (an SQLite editor, for example), the backup may come from an earlier update and lack what was added since.
  2. To pick another backup, `db:backups` lists the backups folder. It reads only that folder and does not open the database, so it works at this point.
  3. Close the Agent conversations that run the Work Intelligence MCP, set the environment variable `WORK_INTELLIGENCE_DB` to the path on the stopped-database line, then run `db:restore` followed by the backup's path (`pnpm db:restore` from the root of a checkout, `work-intelligence db restore` in the standalone package). `db:restore` has no option that picks the database: it restores the one `WORK_INTELLIGENCE_DB` names, or the default location's when it is not set, so when your Agent's MCP settings set `WORK_INTELLIGENCE_DB` and your terminal does not, leaving it unset restores another database. The current database and its "-journal" are kept, unchanged, under a new name; nothing is undone or deleted.

  Work Intelligence builds a new database in a staging folder beside it (named like `.wi-<number>-<number>-<letters>.tmp`), already in WAL mode, and only then puts it at the database's location, so a creation cut off leaves nothing at that location; a staging folder left by one is removed by the next creation. So this usually comes from a file copied from a backup or an export (not yet in WAL mode) whose first open was cut off, a 1.7 database file whose update was cut off, or a file another program wrote. When there is no database file at its location, only a "-journal" or similar file, files a restore kept (names containing ".replaced-"), or a staging copy left by an older version's restore (a name containing ".restoring"), Agents and the command line stop the same way and do not create a new database there; to get your data back, restore from a backup as above. If you are sure you do not need those files and want to start from an empty database, you can move them to another folder yourself (an Agent does not move them for you); the next open then creates a new database. Meanwhile "Maintain the database…" and "Check integrity" on the Data tab are off, because maintenance opens the database for writing. "Restore from backup" does not back up a database it cannot read; it renames it, with its "-journal", unchanged, to a name containing ".replaced-" in the same folder. If a failed restore cannot rename those files back, they usually stay together under that name, and the App gives the name; if even moving them together fails (an antivirus scanner keeps holding a file, for example), the App gives the database file's name and the side files still under the old name separately; do not delete or move the files whose names start with the database's file name, and restore again once the program holding them is closed.
- "Not enough disk space" can mean the disk that holds the database, the backups folder or SQLite's temporary folder (usually the system's temporary folder).
- Retrying a failed update of the same data does not add backups or delete old ones. When data was written between two attempts, one more is kept, up to 2: after that, a failed update that is shown to have left the database unchanged takes back the one it just wrote. Pre-migration backups keep their own last 2 copies, rotated only after an update succeeds, so they never push out manual, pre-delete or pre-maintenance backups.
- Backups made before maintenance and before a restore are each kept apart, the same number of each as manual backups (3 by default). They push out neither manual backups nor each other.
- Backups made before a project deletion are kept apart from manual backups, the same number of them (3 by default). A manual backup does not push one out; it still holds the deleted project's data and is replaced only by a later project deletion's backup, so delete it under Backup and restore to remove it sooner.
- To go back to an older App, use the Data tab, "Restore from backup", and pick the pre-migration backup.
- "Unsupported version" means the database was made by a newer App. Update the App.

### 狀態頁出現「上次被中斷的操作」

上次執行時若被強制結束（例如斷電或系統當機），下次啟動時「狀態」分頁會顯示「上次被中斷的操作」，說明 App 已經做了什麼復原。按「知道了」即可關閉，不影響之後的操作。

### 連接埠被占用，狀態頁說明已改用「上次正常運作的連接埠」

設定的連接埠被其他程式占用時，App 會改用上次驗證過的連接埠啟動，並在「狀態」分頁說明。你的設定不會被改寫。原本的連接埠釋放後，重新啟動 App 就會再使用它。上次的連接埠也無法使用時，App 停在「狀態」分頁等你處理，資料不會被更動。

### 偵測到舊的登入服務也在使用同一份資料庫

如果曾在命令列安裝過登入服務，App 會提醒兩個後端同時使用同一份資料庫可能造成問題。在「狀態」分頁按「停用舊的登入服務…」可以停用它，資料庫與備份都會保留。細節見[登入自動啟動服務](service.md#改用桌面-app-時)。

### 還原前提示「請先關閉 Claude Code / Codex 等 Agent 再還原」

還原會取代目前的資料庫，Agent 還開著時可能仍在使用資料庫，所以 App 會拒絕開始。

1. 關閉所有會啟動 Work Intelligence MCP 的 Codex 或 Claude Code 對話。
2. 回到「資料」分頁，再按一次「還原這份備份…」。

還原前，請先關閉直接開啟此資料庫的外部程式，例如 sqlite3、資料庫瀏覽器或自訂腳本，也請關閉更新前還在執行的舊版 Work Intelligence（例如還沒重開的 Agent 對話）。目前版本的 App 與 Agent 開啟資料庫之前就會先登記，還原一定看得到它們在用，會停下並顯示資料庫正在使用中，什麼都不動。外部程式與舊版不會登記：還原開始搬動前會檢查一次，看得到它們開著資料庫時同樣停下、什麼都不動；但這次檢查不保證抓得到，檢查之後才開啟的程式，還原無法保護它看到或寫入的資料。

還原在動到目前的資料庫之前停下時，資料庫留在原位，內容不變。在 Windows 上，開著的檔案不能改名：防毒軟體、索引程式或資料庫瀏覽器還開著它時，還原會在搬動任何檔案之前停下，顯示資料庫檔案被其他程式鎖定。稍等一下再還原一次即可。動到之後才停下時，App 不會把它改回原名：它留在同一個資料夾，名稱含「.replaced-」，內容沒有被更動，App 會寫出這個名稱。目前的資料庫不是資料庫、已損壞或有沒完成的變更時，App 不會備份它，同樣原樣改名留在旁邊，還原照常完成。已搬到旁邊的資料庫若因為磁碟錯誤或被其他程式占住而讀不出內容，還原會停下並寫出它的名稱，不會當作空的資料庫繼續。確認沒有其他程式在用這個資料庫後再還原一次即可。

還原時，App 在資料庫旁一個只屬於這次還原的暫存資料夾（名稱像 `.wi-<數字>-<數字>-<亂碼>.tmp`）裡準備新的資料庫，完成檢查後才換上，結束時刪掉這個資料夾。準備期間 Agent 或 hook 寫入的資料不會遺失：換上時，連同那些寫入的整個資料庫會寫進安全備份（寫不成時留在名稱含「.replaced-」的檔案裡）。另一次還原或建立資料庫正在進行時，還原會立刻停下並顯示資料庫正在使用中，什麼都不動；等那一次結束、確認資料庫後再還原。暫存資料夾刪不掉時（例如防毒軟體正在掃描），會在之後的還原或建立資料庫時自動清掉。

資料庫旁有一個名稱以「.name-lock」結尾的空檔：這是還原、建立資料庫與匯出用來互相排隊的鎖檔，一直留在資料庫旁。它存在不代表有人正在使用資料庫。不要刪除或移動它。

目前的使用者不能寫入資料庫檔案時（檔案設成唯讀、由別的帳號建立，或在 Windows 上設了唯讀屬性），還原會在搬動任何檔案之前停下，顯示資料庫檔案無法取代，原本的資料庫不變。這時還原無法確認沒有其他程式正在寫入它，所以一律不繼續。請把資料庫檔案改成目前的使用者可以寫入，或自己把它移到別的資料夾，再還原一次。名稱以「.name-lock」結尾的鎖檔由別的帳號建立、目前的使用者不能寫入時（例如曾以系統管理員身分執行過 Work Intelligence），還原、建立資料庫與匯出也會停下，錯誤訊息會寫出鎖檔的位置；讓目前的使用者可以寫入那個檔案即可。開啟與讀取資料庫不受影響。

資料庫旁有名稱含「.restoring」的檔案：這是舊版 App 還原時的暫存副本，現在的版本不會再產生，也不會自動刪除它。資料庫能正常開啟、內容是你要的時，這個檔案已經不需要，可以自己刪除或移到別的資料夾。資料庫檔案不在原位時不要刪它，先從備份還原；還原不會動到這個檔案。

### 還原說「比較之後有變動」，或確認視窗沒有筆數

確認還原之前，App 會比較備份和目前的資料。比較之後有 Agent 寫入了資料、備份檔被換掉，或 App 改用了另一個資料庫時，確認過的內容已經不是實際會發生的事；App 發現時會停下，目前的資料庫與備份的資料都沒有變更（資料庫旁原有尚未併回的變更，可能會併進主檔）。比較時可能在資料庫或備份旁留下沒有資料的「-wal」「-shm」「.name-lock」檔。比較看不到一種情況：備份檔剛好在複製的那一刻被換成另一份、又立刻換回來；還原期間請不要讓其他程式改寫備份檔。請重新按「還原這份備份…」並確認新的數字；如果一直出現，先關閉會寫入的 Agent 對話再試。

還原會取代目前整份資料庫。「列得出哪些差異」和「確認後還查不查得到變動」是兩件事。App 能完成比較時列三項差異；三項都是 0，正文、知識與其他資料仍可能不同。確認視窗寫「明細無法確認」表示這次列不出差異，後面是原因：沒有目前的資料庫、目前的資料庫讀不出來或正被其他程式使用、備份來自另一個資料庫、備份或目前的資料庫不是這一版的格式（較舊或較新），或比較沒有完成。這時仍可還原，安全備份與原有的檢查照常進行。

確認視窗寫「確認後的變動不會被檢查」時，代表比較沒有完成，或目前的資料庫格式太舊、沒有可以核對的變動編號。先停下所有可能寫入目前資料庫的工作，再重新選備份；這種情況下，比較之後才寫入的資料仍可能被取代（能讀取的資料庫在還原前有安全備份）。沒有那句提示時，App 發現目前資料或備份檔變動就停止還原；請重新選備份、看新的結果再確認。

### 還原顯示目前資料庫的位置不能直接更新

還原舊版備份時，App 會把它更新到目前版本。目前的資料庫在雲端同步資料夾、網路磁碟或卸除式磁碟，或檔案有其他硬連結時，這個位置不能更新資料庫，所以 App 在你確認之前就會拒絕，目前的資料庫與備份都不變。目前版本的備份不需要更新，在這些位置照常還原。

1. 按同一個畫面上的「複製到本機資料夾後更新」並確認。App 會把這份備份還原成本機預設資料夾裡的新資料庫，再改用它。
2. 關閉並重新開啟 Agent 對話，讓 Agent 改用新的資料庫。

先前的資料庫留在原來的位置，不會被改動或刪除；備份之後才寫入那裡的資料，不會出現在新的資料庫裡。專案資料夾的路徑維持備份裡的記錄。

如果 App 說備份含有讀不出來的時間，它會把備份原樣複製到本機並寫出複本的路徑，設定維持原樣。照[升級停在「The database upgrade stopped before changing anything or writing a backup」](#升級停在the-database-upgrade-stopped-before-changing-anything-or-writing-a-backup)的步驟修正那份複本，再按「選擇備份檔…」還原它。

**給開發者與 CLI 使用者**：`db:restore` 在這些位置同樣會拒絕舊版備份。請先建立一個本機資料夾，把要還原的備份檔複製進去，把環境變數 `WORK_INTELLIGENCE_DB` 設成那個資料夾裡的另一個新檔案（例如 `work-intelligence.sqlite`），再對複製出來的備份檔執行還原指令。之後 API server 與 Agent 的 MCP 設定也要用同一個 `WORK_INTELLIGENCE_DB`。

### 選取的備份檔被拒絕

App 在你確認還原之前就會檢查備份檔。以下檔案會被拒絕，並說明原因：來自較新版本的備份（請先更新 App）、不是 Work Intelligence 的資料庫檔案，或已損壞、無法讀取。被拒絕時目前的資料庫不會被更動，請改選其他備份。

### 換新電腦還原後，專案找不到

還原時，App 會列出備份記錄的專案資料夾中，這台電腦上不存在的資料夾，並請你指定它們現在的位置。若你保留原路徑或取消，那些專案會保留舊路徑，之後可以在「管理 → 專案」逐一重新指定。選擇資料夾時，App 只檢查資料夾是否存在，不會讀取資料夾內的內容。

### 整理資料庫沒有開始

整理資料庫需要獨占資料庫。以下情況會拒絕開始，請等它們結束，或關閉 Agent 對話後再試：

- 有 Agent 連線中（Agent 對話仍開著會啟動 MCP）；
- 匯入、備份或還原正在進行；
- 另一個操作（例如更換資料庫）正在進行；
- 資料庫旁有一筆沒有完成的變更：「整理資料庫…」與「檢查完整性」都會停用，卡片會說明原因。整理要以寫入方式開啟資料庫，而那會讓 SQLite 直接撤銷這筆變更。先照「資料庫」卡片的說明處理，或從備份還原。

- 目前的使用者不能寫入資料庫檔案（檔案設為唯讀、在唯讀磁碟上，或由別的使用者建立）：App 顯示整理沒有開始、也沒有建立備份。這時既有的備份不會被輪替。確認檔案與所在資料夾可以寫入後再試。

整理前 App 會先自動備份。若整理失敗，備份仍保留在備份資料夾。

### 更換備份位置後，舊備份不見了

更換備份位置只影響之後建立的備份。既有的備份不會被移動，仍留在原來的資料夾。若要找回它們，請到原資料夾查看；App 的「設定」分頁會顯示目前的備份位置。

### Agent 卡片顯示「需要重新連線」

升級 App 後，Agent 需要重新連線才會載入新版的 MCP 工具。關閉並重新開啟該 Agent 的對話即可。

### Agent 卡片顯示「設定衝突」

App 無法安全地改寫其中某個項目。按「預覽變更」會在「因衝突保留未動的項目」列出是哪一項和原因；其他項目仍可按「套用變更」寫入。同一個 Agent 的 MCP 註冊與 hooks 是一個項目，其中一個檔案有衝突時兩個都不寫。畫面寫「整批衝突」時什麼都不會寫入。卡片會列出是哪些項目。常見情況與處理方式如下：

- **「含有不是 UTF-8 的位元組」「有重複的鍵」**：改寫這個檔案會改到你自己的內容，所以 App 不動它。用文字編輯器把檔案改存成 UTF-8、移除重複的鍵，再按「預覽變更」。
- **「有一個數字，改寫後會和原本寫的不一樣」**：例如很大的整數、小數位很多的數字、`1e-400` 或 `-0`。App 重新寫入檔案時會改掉它，所以不動這個檔案。任選一種做法：
  - 移除或改短那個數字（例如 `-0` 改成 `0`），再按「預覽變更」。
  - 使用這個檔案的程式接受字串時，把數字改成字串，再按「預覽變更」。不確定就不要改。
  - 不改數字，自己把 Work Intelligence 的 MCP 加進 `~/.claude.json`（設了 `CLAUDE_CONFIG_DIR` 時是那個資料夾裡的 `.claude.json`）：照[「Claude Desktop 一般對話（手動設定）」](agent-setup.md#一般對話手動設定)第 1 步找到 launcher 路徑，在 `mcpServers` 加入第 3 步那一段。這樣只有 MCP，沒有保存提醒 hook。
- **「資料夾無法寫入」**：訊息指出擋住寫入的那個資料夾。開放目前使用者對它的寫入權限；如果它是指向不存在位置的連結，修好或移除那個連結。再按「預覽變更」。
- **有手動加入的 Work Intelligence 註冊**：按「改由桌面 App 管理…」。App 會先顯示差異，確認後把註冊改由 App 管理；復原後檔案會與接手前完全相同。
- **「……已經有一個指向另一個位置（…）的提醒」**：設定檔裡有一個保存提醒指向別的資料夾（例如舊的安裝位置），安裝紀錄裡沒有它。那個位置不再使用時，刪掉訊息指出的設定檔裡那個 hook，再按「預覽變更」。
- **「……同時有指向這次位置和另一個位置（…）的提醒」**：兩個提醒都會執行。另一個位置不再使用時，刪掉指向它的 hook，再按「預覽變更」。
- **「……matcher 被改過」**：這不是衝突，App 保留你的 matcher，但那個 hook 不會在該觸發的時候執行。要讓它觸發，把訊息指出的設定檔裡那個 hook 的 matcher 改成訊息寫的值。
- **註冊指向另一份資料庫**：App 不會悄悄換成另一份資料庫。卡片會列出那份資料庫，並提供「改用這份資料庫」，由你決定。
- **設定檔已被其他工具改寫**：App 不會覆蓋不認得的內容。依卡片說明手動整理該段設定後，在 App 的 Agent 分頁按「預覽變更」，再按「套用變更」。
- **「Codex config.toml 的 mcp_servers.work-intelligence.command（或 .args）已在設定後被修改」**：這個值不是 App 寫入的值，App 不會覆蓋。若改動不是你要的，把 `~/.codex/config.toml` 裡 `[mcp_servers.work-intelligence]` 的這個值刪掉，App 會在下次「套用變更」時補回；若是你刻意改的，保留即可。Codex 自己換引號、調整排版、加上工具核准或其他表格，都不會造成這個衝突。
- **「……寫法無法安全改寫」或「……無法解析」**：App 找不到唯一的一處可以只替換這個值，或整個 `config.toml` 不是有效的 TOML（例如這個伺服器寫成同一行的 `{ … }` 而且需要更新）。把 `[mcp_servers.work-intelligence]` 改寫成一般的表格形式，或修正檔案的語法後，再預覽並套用。
- **「Codex config.toml 已有手動寫的 mcp_servers.work-intelligence，其中……」**：沒有安裝紀錄，而 `config.toml` 裡已經有你或其他工具寫的這個伺服器（有 `command`，或有 `enabled`、`env` 等設定卻沒有 `command`）。訊息會寫明哪個值與 App 的設定不同、哪個值缺少。若這個註冊是舊的手動設定，按「改由桌面 App 管理…」；若不需要它，把 `[mcp_servers.work-intelligence]` 整段刪掉，再預覽並套用。
- **「……mcp_servers.work-intelligence 用 url 連線」**：這個伺服器設成透過網路位址連線，不是 App 設定的本機程序。App 不會覆蓋。若要改回由 App 管理，刪掉 `url` 這一行（或整段 `[mcp_servers.work-intelligence]`），再預覽並套用。
- **「……env.WORK_INTELLIGENCE_DB（或 WORK_INTELLIGENCE_HOME、WORK_INTELLIGENCE_CONFIG_DIR）讓 MCP 不使用 App 的資料庫」**：這個伺服器的 `env` 指定了別的資料庫或設定位置，MCP 會讀寫那裡，hook 仍然寫進 App 的資料庫。若要由 App 管理，刪掉訊息指出的那一行，再預覽並套用；MCP 之後跟隨 App 的資料庫。App 管理的 MCP 與 hook 一律使用 App 的資料庫，不支援只讓 MCP 換到另一個資料庫。`WORK_INTELLIGENCE_DB` 若是 App 自己的值，App 會自己刪掉這一行，不會出現這則訊息：指向 App 目前的資料庫，或是 1.6.54 到 1.6.60 接手手動註冊時寫入、安裝紀錄留有原值的那一行（即使 App 之後換了資料庫或舊檔案已刪除）。
- **「……mcp_servers.work-intelligence 不是表格」**：`mcp_servers.work-intelligence` 被寫成一般的值或 `[[mcp_servers.work-intelligence]]`，不是一張表。把它改成 `[mcp_servers.work-intelligence]` 表格，或整段刪掉，再預覽並套用。
- **「……寫法無法安全移除」**：三個點裡的「移除 Agent 設定」找不到可以只刪掉這個伺服器的位置，例如整個 `mcp_servers` 寫在同一行的 `{ … }` 裡。把它改寫成 `[mcp_servers.work-intelligence]` 表格後再移除，或自己刪掉這個伺服器。
- **「Work Intelligence 安裝紀錄的 Codex MCP 項目無法讀取」**：家目錄的 `.work-intelligence-agent-setup.json` 被改壞，App 讀不出它當初寫進 `config.toml` 的值，所以不修改任何設定。從備份還原這個檔案；或刪掉這個檔案裡 `codexMcp` 那一項，App 之後會把 `config.toml` 裡的註冊當成手動寫的處理。
- **「Codex MCP 的安裝區塊已被修改；保留且拒絕覆寫。」**：這是 1.7.29 以前的訊息。那些版本用註解標記判斷這段設定，Codex 改寫檔案時刪掉標記就會誤報。更新到 1.7.30 以上後重新預覽即可，`config.toml` 不需要手動修改。

### Claude Code 找不到 App 寫的設定

Claude Code 卡片會顯示 App 使用的設定資料夾。你設了 `CLAUDE_CONFIG_DIR`、而卡片顯示的是別的資料夾時，App 寫的位置 Claude Code 不會讀。處理方式見[「Claude Code 的設定資料夾」](agent-setup.md#claude-code-的設定資料夾)。

### Agent 卡片顯示「已設定，待確認」

App 已寫入設定，但 Agent 還沒有實際使用過 MCP 工具。在 Agent 對話中問一句「這個專案有在 Work Intelligence 記錄嗎？」，之後卡片會更新為「已連線」。

### Windows 上 Claude Code 的保存提醒沒有出現

也可能看到 `work_finalize_session` 被擋下，訊息提到 `Git Bash wasn't found`。舊版 App 寫入的 hook 指令在 Windows 上不一定能啟動。

1. 更新 Work Intelligence 桌面 App。
2. 在「Agent」分頁按「預覽變更」，確認後按「套用變更」。
3. 關閉並重新開啟 Claude Code。

套用後卡片仍顯示「需要更新」，而且預覽沒有變更時，這些 hook 是你以「改由桌面 App 管理…」接手的項目：按右上角三個點裡的「移除 Agent 設定」，再重新預覽並套用；重新套用的 hook 不會保留你原本設定的 `timeout`。預覽列出衝突時，是手動寫的舊 hook：刪掉衝突訊息指出的項目，再預覽並套用。

仍然沒有出現時，請確認 Claude Code 是 2.1.84 以上，並更新到最新版。舊版可能顯示的情況：

- hook 錯誤訊息提到 `PowerShell hooks are not available in this build of Claude Code`（2.1.81 到 2.1.83）。
- 沒有提醒，也沒有錯誤（2.1.80 以前）。

### 系統狀態的「Agent 的即時連線」看不到 Agent

Dashboard 的「管理 → 系統狀態」展開「Agent 的即時連線」，會說明為什麼看不到：

- **升級前就開著的 Agent 對話不會被計入。** 它們仍使用舊版 MCP。關閉並重新開啟該 Agent 對話，就會出現。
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
4. 確認 Agent 的 `PATH` 找得到 `node`，而且版本符合 `package.json` 的 `engines.node`（24.24.0 以上的 24.x，或 26.15.1 以上）。`pnpm setup:agents` 寫入的 hook 指令是 `node <腳本>`，用的是 Agent 當下 `PATH` 裡的 Node.js，不是安裝時的那一個。版本太舊時 hook 不會阻擋 Agent（結束碼仍是 0），但會在 SessionStart、UserPromptSubmit 與 PreCompact 把原因交給 Agent（Stop 保持安靜，因為每一輪的 UserPromptSubmit 已經說過，再阻擋只會多強迫續跑一輪）；找不到 `node` 時，把 hook 指令中的 `node` 改成 Node.js 執行檔的絕對路徑，升級 Node.js 後再重新執行 `pnpm setup:agents` 確認。
5. 出現 `hook timed out` 時，把 hook 的 `timeout` 調成 `10`。Windows 上防毒掃描可能讓每次啟動 `node` 超過 3 秒。
6. 只用 Bash 改檔不會觸發 Codex 的改檔標記。

hook 只在 Work Intelligence 正在記錄的專案中作用，讀不到狀態時會放行。`pnpm check` 只讀取全域設定與 hook 檔案，不會修改任何 Agent 設定。

### Node.js 版本太舊，啟動時被拒絕

訊息是「Work Intelligence 需要 Node.js >=24.24.0 <25 || >=26.15.1，目前是 …」。從 1.7.34 起，`pnpm start`、登入啟動服務、MCP server、備份與資料庫命令、`pnpm bootstrap` 與獨立套件在範圍之外的 Node.js 上都直接拒絕，沒有略過的開關；原因是 2026-12 的 Node.js 安全公告（24 線要 24.24.0，26 線的 JSON.parse 記憶體破壞漏洞要 26.15.1）。

1. 執行 `node --version`，升級到 24.24.0 以上的 24.x，或 26.15.1 以上。22、23、25 不支援。
2. 升級後重新執行 `pnpm service:install`（服務保存安裝當時的 Node.js 路徑），再執行 `pnpm check`：它會檢查終端機的 Node.js 與服務設定檔裡的 Node.js。
3. Agent 啟動的 MCP 與 hook 用的是 Agent 自己 `PATH` 裡的 `node`，不一定和終端機相同；同一個終端機升級後，仍要確認 Agent 讀到的版本。

## 資料與時間

### 工作記錄的時間不對

常見原因是 Agent 自己估計時間，或把本地時間加上 `Z` 當成 UTC（台北時間會差 8 小時）。

- 新的記錄：`completedAt` 晚於伺服器時間超過 5 分鐘會被拒絕；看起來像估計的值會在結果中附上 `timestampWarnings`。
- 修正既有記錄：請 Agent 用 `work_update_session_metadata` 的 `startedAt`、`completedAt` 填入有依據的時間，並帶時區（例如 `+08:00`）。不需要作廢再重建。

### 搜尋找不到明明存在的字

搜尋不分大小寫，也不分全形與半形的英數字和符號。下面兩種寫法仍算不同的字，請照原文的寫法再找一次：

- 半形片假名 `ｶﾞ` 與全形片假名 `ガ`。
- 看起來相同、但一個是單一字元，另一個由字母加上音標組成的字，例如兩種 `é`。

> **English:** Search ignores case, and full-width and half-width letters, digits and symbols match each other. Half-width katakana (`ｶﾞ`) does not match full-width katakana (`ガ`), and a character stored as one code point does not match the same character stored as a letter plus a combining mark (the two forms of `é`). Search again with the spelling in the original text.

### 資料寫「讀不出來」，但不知道為什麼

一般使用不會遇到這一節的情況。它們只出現在資料庫檔或匯入檔被其他工具改過的時候。

- **巢狀超過 1,000 層，或同一層有兩個同名欄位的 JSON**：篩選與計數可能把它算成讀不出來，打開那一筆卻看得到內容，也可能相反。
- **用其他工具改資料庫，而且移除或停用了裡面的觸發程序（trigger）**：畫面上讀不出來的筆數會少算，甚至不出現，因為索引不知道資料變了。

畫面上怎麼換掉讀不出來的內容，見使用手冊的[畫面寫「讀不出來」時](user-guide.md#畫面寫讀不出來時)。

> **English:** You will not meet this in ordinary use; it appears only when another tool has changed the database file or an import file. JSON nested more than 1,000 levels deep, or with the same field name twice at one level, may count as unreadable in filters and counts while the opened record still shows it, or the other way round. If another tool changed the database with its triggers removed or disabled, the number of unreadable records shown is too low, or missing, because the indexes never learn of the change.

### 舊紀錄的先後順序不對

1.7.36 與更早的版本直接採用電腦當時的時間。那時如果電腦的時鐘被往回調，調整前後存下的紀錄，排列的先後可能和實際不同。

> **English:** Version 1.7.36 and earlier stored the computer's clock as it was. If the clock was set back at the time, records saved around that moment may be listed in a different order from the one they were saved in.

### 存檔說檔案路徑不在專案裡

改動的檔案要在專案資料夾裡。位在另一個磁碟機（專案在 `C:`，檔案在 `D:`）或另一個網路共用資料夾的檔案不算在專案內，Agent 存檔時列出它會被拒絕，訊息是 `Changed file path must remain inside the tracked project root`。請 Agent 從清單拿掉那個檔案，再存一次。

> **English:** Changed files must be inside the project folder. A file on another drive (the project on `C:`, the file on `D:`) or on another network share is not in the project, and a save that lists it is refused with `Changed file path must remain inside the tracked project root`. Ask the Agent to leave that file out and save again.

### 資料庫忙碌、唯讀或磁碟已滿

這三種錯誤都表示這次寫入沒有保存、已保存的資料沒有變更，不需要從備份還原。

| 代碼 | 原因 | 處理方式 |
| --- | --- | --- |
| `database_busy` | 另一個程序（另一個 Agent 的 MCP 或維護）正在寫入 | 稍候再試；持續發生時在「診斷」分頁查看 |
| `database_read_only` | 資料庫檔案、資料夾或磁碟目前唯讀，或被同步工具鎖定 | 讓檔案與資料夾恢復可寫入後重試；讀取仍可使用 |
| `database_disk_full` | 資料庫所在磁碟沒有空間 | 釋放空間後重試；也可以到 Web 的「管理 → 備份與還原」處理較舊的備份 |

### 匯入有衝突

先在 Dashboard 的「管理 → 備份與還原」查看匯入預覽。匯入會新增缺少的資料、略過完全相同的項目，並依原因彙總衝突。合併策略預設是「較新者優先」；「只新增」不覆寫既有資料。兩邊內容不同、判斷不出先後的紀錄不算衝突，預覽上方會列出來讓你選要留哪一邊：「兩邊都改過」表示同一筆在兩台電腦上各自改過，「順序未知」表示這筆在升級到 1.8.0 之前就不同，或是兩台各自建立的。選了的一邊會成為新的內容，另一台下次匯入就不會再問；沒選的保留這台電腦的內容，下次匯入再列出。用「只新增」依序匯入幾個檔案時，同一對工作紀錄的關聯會留下先匯入的那一份，後來較新的列為衝突；要留較新的，請選「較新者優先」。衝突類別「匯入檔缺少上層資料」表示檔案被手動刪改過，請從來源電腦重新匯出完整檔案。

- **被問要留哪一邊：** 每個選項的後果與整批選擇見使用手冊的[兩台都改過同一筆資料](user-guide.md#兩台都改過同一筆資料)。
- **看不到「確認並匯入」：** 一筆都沒選，檔案也沒有其他要寫入的資料。在清單裡選一邊後按鈕就會出現；不想改就按「完成」。
- **「確認並匯入」按不下去：** 不同紀錄的清單還沒載入。顯示「無法載入清單。」時按「重試」。
- **顯示「確認前資料已變動」，或選擇被清掉：** 預覽之後這台的資料變了，這次沒有寫入任何東西。畫面已重新預覽，檢查後重新選，再按一次「確認並匯入」。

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

`pnpm db:restore` 與 `pnpm db:maintain` 需要獨占資料庫。請先停止 `pnpm start` 或 `pnpm dev`，關閉會啟動 `work-intelligence` MCP 的 Agent 對話，等待 Node 程序退出後再重試。CLI 沒有 `--force` 略過這項檢查，也不要手動覆蓋 SQLite 檔案。還原前也請關閉直接開啟此資料庫的外部程式，例如 sqlite3、資料庫瀏覽器或自訂腳本。

`pnpm db:export <path>` 寫出 SQLite 檔案時，目標名稱正被還原或建立資料庫使用，或旁邊留有沒完成的還原檔案（名稱含「.replaced-」「.leaving」）或 `-wal`／`-shm` 等側檔，匯出會拒絕並說明原因，不寫入任何東西；目標名稱已有檔案時也拒絕，不覆蓋。匯出成功後，檔案旁會多一個「.name-lock」空檔，原因同上。

### 升級停在「The database upgrade stopped before changing anything or writing a backup」

1.8 的資料庫升級把每個時間欄位（Session、事件、Knowledge、候選、審查、回饋、稽核、知識頁等的時間）存成同一種格式：UTC 的 `YYYY-MM-DDTHH:mm:ss.SSSZ`，年份 0000 到 9999。其他寫法（例如帶時差、沒有毫秒）會改寫成同一個時間。有兩種值無法保存，遇到時升級在建立備份之前就停止，資料庫一個位元組都不會改：

- `outside`：一個有效的時間，但在 UTC 西元 0000 年之前或 9999 年之後。1.7 接受過這種值，例如輸入「0000 年 1 月 1 日、正時差」會存成 `-000001-12-31T23:00:00.000Z`。1.8 不把它搬進範圍內，因為範圍內沒有位置能保留它和其他時間的先後。
- `unreadable`：不是時間的文字，例如 `2026-02-30T12:00:00Z` 或手動編輯過的內容。

終端機（`pnpm start`、`db:repair-instants`）的訊息逐行列出欄位、原文、筆數與類別（Agent 的 MCP 只看到值的個數與要執行 `db:repair-instants` 的一句指引）；`outside` 另外寫出它代表的確切時間。最後是補上時間的命令，每段原文都已帶上引號，在 macOS／Linux 的終端機、Windows 的命令提示字元與 PowerShell 都能直接貼上，只要把每個 `<time>` 換成時間。原文含引號、`$`、`%`、`\` 這類會被 shell 改寫的字元時，命令改用 `--read-hex=<十六進位>` 寫出同一段原文。值若顯示為 BLOB 或數字，它不是文字，沒有原文可以指定；訊息會改說明處理方式：用 SQLite 工具把那一欄改成時間，或還原它寫入之前的備份。

**給開發者與 CLI 使用者**：以下命令在 checkout 目錄執行（standalone 版本用對應的 `work-intelligence db:repair-instants`）。

1. 停止 `pnpm start` 與桌面 App，關閉會啟動 MCP 的 Agent 對話。資料庫在雲端同步資料夾、網路或卸除式磁碟，或是硬連結時，先把資料庫檔案連同同名的 `-wal` 檔（如果有）複製到一個本機資料夾，把環境變數 `WORK_INTELLIGENCE_DB` 設成那份複本，再做下面的步驟；第 4 步會一併更新資料庫，而那些位置不適合直接更新。完成後在桌面 App 選擇這份複本作為資料庫，或讓 API server 與 Agent 用同一個 `WORK_INTELLIGENCE_DB`。App 已經替你複製到本機時，直接用它寫出的路徑。
2. 執行 `pnpm db:repair-instants`，列出升級無法保存的原文。
3. 為每段原文指定它代表的時間，一次給完：`pnpm db:repair-instants "--read=<原文>" "--as=<時間>" "--read=<原文>" "--as=<時間>" …`，每個 `--read` 後面緊接它自己的 `--as`。最方便的做法是複製第 2 步列出的命令再填入時間。時間要帶時區，例如 `2026-01-31T09:30:00+08:00`，且必須在 UTC 0000 到 9999 年內。同一段原文在每個欄位都會存成同一個時間，所以 Session 與它的事件、搜尋資料保持一致。空白的原文寫成 `"--read="`。同一段原文給了兩個不同的時間時，命令拒絕（`TIME_READING_CONFLICT`），不改動檔案；重複給同一個時間沒有影響。
4. 每段原文都有時間時，命令直接完成升級（升級前照常建立備份）；還有沒給的原文時，命令列出它們，不改動檔案。只接受清單中的原文。指定的時間讓某個 Session 的開始晚於完成、或完成早於建立時，升級照樣完成，並以「警告：」逐行列出這些 Session，方便確認時間是否填錯；填錯時可從升級前的備份還原後重做。

桌面 App 會顯示「資料庫裡有這個版本讀不出來的時間」，不提供「先備份再更新資料庫」，因為再更新一次也會停在同一處；在命令列完成上面的步驟後再開啟 App。從 1.7 匯出的檔案若含這兩種值，匯入會拒絕並列出同樣的行；請先在原本的資料庫升級並補上時間，再重新匯出。

### `pnpm db:restore` 顯示 `RESTORE_VERIFY_FAILED`

備份在取代資料庫之前未通過完整性檢查。目前的資料庫沒有被取代，已保存的資料都還在。請改用其他備份檔再執行一次。

### 更新後 API 或 MCP 顯示 `server_restart_required`

另一個程序把資料庫升級到較新的 schema 後，舊的 API server 會拒絕寫入。重新啟動 server 即可，不需要還原。

匯入也一樣：舊 server 回同一個錯誤，不會寫入任何資料。

### `pnpm db:redact --apply`、`pnpm db:maintain` 或 `pnpm db:repair-instants` 顯示 schema 版本比此程式支援的版本新

資料庫已被較新版本的 Work Intelligence 升級。這些指令在取得資料庫的獨佔鎖之後、寫備份與改任何資料之前就停下，資料庫與備份資料夾都沒有變更。請改用最新版本執行。`pnpm db:redact` 的唯讀預覽不寫入，仍會列出遮蔽數量。

### 開發模式看到 `Unexpected end of JSON input`

較舊的開發 server 在 Vite／API 重啟期間，proxy 可能回傳空的錯誤本文。請更新程式碼、執行 `pnpm build`，重新啟動 `pnpm dev` 後重試；一般使用可改用 `pnpm start`。

## 仍然無法解決

到桌面 App 的「診斷」分頁按「匯出診斷資訊…」，並附上發生時間與操作步驟。分享前請檢查內容，移除你不希望公開的專案名稱或路徑。
