# 紅隊：還原與升級都看位置（#666 第一批的實作）

輪次：#666 實作紅隊 第 1 輪｜產品改動：無

不變式範圍：全部（這一批守住的每個升級入口：App 還原、CLI 還原、App 更新、切換資料庫、首次設定沿用、複製到本機、出路）

本任務不屬 Phase 2–4。

基準：ae004f712575585340ee7476751f85cbdd6b2e3a
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-666-restore，六個提交，起點 8f4dd2ffc20ba85dbbe58b9fc05f9a67eb5cc0e3。

## 退一步
結論三選一並說理由：可以合併；修後合併；停止並改設計。

## 要打破的主張
```
migrate(x) 放到 d ∧ U(x) ⟹ P(d)，P 在動手當下計算
拒絕 ⟺ U(備份) ∧ T(p) ≠ a      a = 當下獲准的位置名稱，或 null
T(p) = p 是連結 ? T(resolve(realpath(dirname p), readlink p)) : resolve(p)
拒絕或失敗 ⟹ 原檔不變 ∧ 沒有留下自己建的新檔 ∧ 沒有刪掉別人的檔
```
1. 找任何一條路，讓舊版資料庫在同步資料夾、網路或外接磁碟、有其他硬連結的檔案上被升級，而入口屬於這一批。
2. 找任何一條路，讓目前版本的備份、或允許的位置被誤擋（退步）。
3. 出路與「複製到本機」：中斷、子程序沒有回覆、磁碟滿、時間存不下、目標名稱中途被別的程式佔走、切換後啟動失敗。每種結果檢查：原檔的雜湊、有沒有殘留新檔、有沒有刪到或挪走不是自己建的檔、操作記錄開著還是關了、下次啟動的復原會不會誤刪已經在使用的資料庫。
4. 兩個版本並存：舊版 App 或舊版 CLI 開著同一份資料庫時，新的名稱算法會不會讓兩邊拿到不同的鎖而同時寫。
5. 一次性編號：被拒後同一個編號走出路、走兩次、換視窗、逾時。
6. 每次決定都重新判斷位置：量一般路徑啟動多花的時間；找慢探測（逾時、離線的網路磁碟）會不會卡住啟動或畫面。
7. 訊息照著做走得通嗎：照 CLI 的中英文訊息一步一步做，確認結果。

已知、不當成發現：API server、MCP、CLI 其他指令一開就升級（已寫明後續守住）；最後一次判斷到開檔之間的毫秒級視窗；兩個鎖名只在舊算法本來就算錯的配置出現；備份在檢查完到還原之間被替換；沒有 Electron 畫面與 Windows、macOS 實機。

## 必讀清單
packages/shared/src/{storage-risk,storage-risk-node,storage-policy,database-path}.ts；packages/storage/src/backup.ts 的 restoreDatabase；apps/desktop/src/main/{restore,restore-to-local,local-copy,first-run,recovery-startup,approve-migration}.ts；packages/desktop-core 的 runCopyToLocal 與操作記錄；apps/server/src/{cli-core,backup-restore,desktop-child}.ts；docs/experiments/restore-location/README.md；docs/architecture.md 的入口表。
不做前例研究：設計與前例已定案，這輪只找反例。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己。沒有反例就說沒有，不要湊數。
- 遮蔽或安全相關的發現只寫在最後一則回覆，不寫進任何檔案、提交或公開處。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 90 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 666-restore」：第一行「H <n> M <n> L <n>」與結論；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令；路徑寫資料夾本身，搜中文先 export LC_ALL=C.UTF-8）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
