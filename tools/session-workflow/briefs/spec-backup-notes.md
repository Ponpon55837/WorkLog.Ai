# 發行說明：備份份數以 1.7.36 為起點（併 claude/backup-bucket 時一起改，#659）

只改 docs/releases/1.8.0-notes.md 那一條的中英文（該分支第 635–636 行附近）。17 → 23 與舊公式 2K + 2A + 5 是開發途中的差額，刪掉；讀者從 1.7.36 升級。
核對過的依據：v1.7.36 packages/storage/src/backup.ts:75–76 與 319–322，整理前、還原前、刪專案前、升級前都算手動；上限 K + 2A + 3，預設 12。1.8.0：4K + 2A + 5，預設 23。

中文：
> 從 1.7.36 升級到 1.8.0 後，整理資料庫、還原、刪除專案和升級前建立的備份，各自保留，手動備份因此能留得更久。依預設設定，各類備份都存滿時，合計從 12 份增至 23 份。實際占用空間取決於資料庫大小與做過哪些操作。

English:
> Starting with 1.8.0, backups made before maintenance, a restore, a project deletion, or an upgrade each have their own retention group. These operations no longer displace manual backups. With the default settings and all groups full, Work Intelligence keeps 23 full database copies, up from 12 in 1.7.36. Disk usage depends on the size of your database and which operations you run.

同一條其餘事實保留（檔名 pre-restore-、更新時不改名不刪除、舊版命名成 manual- 的照手動計算、舊版程式不認得新檔名）。23 是正常輪替的合計，不寫成資料夾檔案數上限。
同一份說明裡更早的條目（刪專案前、升級前各自成組）若重複講份數，合成一處或連過去，不留互相矛盾的數字。
交回：改後的整條文字、`git grep -nE "17 份|instead of 17|2K \+ 2A"` 為空。
