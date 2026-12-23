# 處置：#666 還原位置顧問（主會話，12-23）

來源：advice-666-restore.md（H0 M3）。M-A、M-B、M-C 的程式依據我已讀碼核對成立（copy-to-local.ts 的 `!copy.identity` 分支不呼叫 removeCopy、mkdir 只在 database-copy.ts:72、三處 `last ?? classify`、databaseName 只在連結分支展開文字）。都沒有實跑。
優先序：本檔 > advice-666-restore.md > rt-restore-location-design-disposition.md > ruling-666-restore.md。

| 項 | 定案 |
|---|---|
| M-A 出路 | 採。`createCopyRunner` 收一個寫檔函式；出路的寫檔 = 建資料夾 → 還原到新檔 → 預覽取 identity → 失敗就移除自己剛建的新檔 → 整理成複製的回覆格式。`runCopyToLocal` 不改。狀態對照表寫進測試 |
| M-B 過期的結論 | 採根因，範圍比顧問大一點：**一條規則「做決定的一律 classify，last 只供顯示」**，套用所有決定點（approve-migration.ts:46、unfinished-change.ts:41、ipc 切換資料庫、還原兩次判斷）。不把其中兩處寫成限制，因為是同一個根因、同一種一行改法。同步介面（index.ts 的 storageRefused）由實作者先查它是決定還是顯示；若是決定又不能改成非同步，停下回報 |
| 第 2 題快取 | 採：拿掉分類器的結論快取。慢探測只共用「進行中的同一次」，而且要先量到多個候選真的太慢才加 |
| M-C databaseName | 採：只改連結分支，`T(p) = resolve(realpath(dirname p), readlink p)`；一般路徑一字不變（鎖名與開庫成本不變）。「資料夾連結在送出後約 0.25 秒內改指」寫限制 |
| 第 3 題兩個鎖名 | L，寫限制：只在舊算法本來就算錯的配置出現 |
| 第 4 題 | 還原以外的入口（CLI 其他指令、API server、MCP 一開就升級）是 #666 本身的範圍，與這批同一個不變式 `migrate(x) 在 d ⟹ P(d)`；實作任務書要把它們列成同一張表，逐列寫「這批守住／後續守住」，不可只寫已知限制 |
| commit | 採六個的切法；第 4 個不再拆 |

開工條件：Phase 1 出口後。開工前：以當時 HEAD 重列「會觸發遷移的入口」盤點，再寫任務書；兩個 M 以上的顧問發現已在此定案，不另開一輪顧問。
