# 任務書：升級三件合併，修紅隊找到的問題（#676、#736、#666，雲端）

輪次：upgrade-fixes 第 1 輪｜產品改動：有
不變式範圍：全部（占位專案的每一個讀者；升級失敗時留下的每一份備份）
先前 WI：S/wi-q/q-upg-ctx.out、S/wi-q/q-upg-rec.out（已看過；先前決定：只在證明檔案未變時收回本次備份，無法確認就保留，失敗不刪較早的備份）
前例研究：S/redesign/research-backup-identity.md；S/redesign/research-old-database-agent-prior.md；S/redesign/research-orphan-session-inventory.md 第 6 題（外部前例）；S/redesign/rt-upgrade-joint.md（資料倉儲的 inferred member：真資料到達時覆蓋占位列）；盤點：S/redesign/research-orphan-session-inventory.md
設計紅隊：S/redesign/rt-upgrade-joint-design.md（獨立會話，H 0 M 2 L 5；主會話已重現 M1、M2）；顧問逐項處置：S/redesign/advice-upgrade-joint.md（全文在同一個資料夾的 upgrade-joint-advice.md）

基準：a11feebea50c3e1c34c6d0f2260deff2ec89b54a（GitHub 分支 claude/orphan-project）。
分支：claude/upgrade-fixes（從基準開，只推這個分支）。先依序 `git cherry-pick bcce10671 df8c8f576c0b9684da823d8a8de56d6c44eeedd5`（在 claude/mcp-late-open 上），歷史保持直線，不用合併提交。
S/ 開頭的檔案你讀不到；紅隊報告全文在 claude/exit-gate-scripts 分支的 tools/session-workflow/briefs/upgrade-joint-redteam.md，M1、M2、L1 到 L5 的重現程式都在裡面。
盤點處置：盤點的四個查詢在新基準重算，數字相同，沒有項目變動。

## 裁定
1. **M1 備份無上界（採顧問意見，實測過）。** 升級沒提交、原檔證實未變、這份是本次新發布，而且同一待升版本另有至少 `MIGRATION_BACKUP_KEEP` 份屬於本庫又通過檢查的備份時，收回本次這份；其他任何檔案都不刪。
   ```
   收回(b) ⟸ 失敗 ∧ 原檔未變 ∧ 本次新建(b) ∧ |{b' ≠ b : 同版本 ∧ own(b') ∧ healthy(b')}| ≥ K，K = MIGRATION_BACKUP_KEEP
   ⟹ 原檔證實未變的失敗：N_後 ≤ max(N_前, K)
   ```
   - 門檻「另有 1 份」已被否決：會在舊備份有暗傷時只留下壞的那份。
   - 「本次新建」由 `backup.ts` 直接給事實；重用分支的 `discard()` 現在會刪掉原有那份，改成重用時只關閉。
   - 收回後的訊息不能再說「更新前的備份已保留」。
   - 「另有」用 `isOwnBackup` 加 `assertHealthy`，數到 K 就停。無法證實未變時照舊保留。
   - 兩個行程的空窗：收回前用不等待的 `BEGIN IMMEDIATE` 重拿寫鎖、再讀一次已套用版本，拿不到就不收回。先試做得到且簡單才採用；否則寫出為什麼不做。
   - 顧問說會有 3 條既有案例要改佈置方式（「holds no backup open…」兩條、「keeps two after the upgrade commits」）：它們靠連續失敗堆出 3、4 份，改成直接呼叫備份函式種資料；守的事情不變。除此之外不得改任何既有期望。
2. **M2 真專案蓋過占位（採顧問意見）。** 根目錄等於 `MISSING_PROJECT_ROOT + id` 才算占位。匯入同 ID 的真專案時逐欄取代：
   ```
   欄位_後 = 欄位仍是產生值 ? 檔案值 : 本機值
   ```
   - 狀態維持 `paused`。使用者改過名稱就保留他的名稱，只換根目錄與時間。`created_at` 取檔案的，`updated_at` 取較晚的。
   - 使用者已重新指定資料夾：根目錄不是占位了，走現有分支，不寫新程式碼。
   - 檔案根目錄已被本機另一個專案使用：根目錄保持占位，只換名稱與時間，仍列在需要指定資料夾的清單，快照路徑不改寫。
   - 要在現有 `byId` 分支之前分流，否則檔案裡的路徑會被改寫成占位路徑。
   - 檔案與本機都是占位：略過。檔案是占位、本機是真專案：不動本機。
3. **一個判斷式。** 占位專案只由一個 `isMissingProjectRoot(root)` 辨認，SQL 端也由同一個常數組成。先用 `git grep -nE "root_path|rootPath" -- packages apps` 列出所有會拿根目錄去「找資料夾、詢問、改寫、比對、組路徑」的地方，逐一寫處置；L1（db:import 與網頁匯入不詢問占位）、L2（還原對應不改寫占位根）都從這裡解。不需要處理的說明原因。
4. **L3、L4。** 沒有 rowid 的表要算對筆數；訊息裡的 ID 截到 64 字並去掉控制字元，用現有的截字函式。
5. **L5。** 五個沒被抓到的錯版各補一個案例。
6. `upgradeNotCommitted` 的說明註解被 `missingParentsBehind` 隔開，搬回它自己的函式上面。
7. MCP 的重試計時預設改用 `performance.now`（不受系統時鐘調整影響），附一條測試。

## 不做
- 不加欄位、不加遷移、不改備份保留份數的設定。
- 不碰 `context-recall-service.ts`、`knowledge-page-service.ts`。

欄位讀者：用 `git grep -nE "MISSING_PROJECT_ROOT|missing-project:|backup\.discard|findMigrationBackup" -- packages apps tests docs` 列出並逐一核對。
共用狀態：無（不新增欄位、資料表或跨連線的狀態）。獨立產品項目，不屬 Phase 2–4。

## 驗收（貼實際輸出）
### #736 驗收清單
- [ ] 盤點：每個 schema 版本的觸發器、會更新 `sessions` 的遷移、靠連鎖刪除的遷移（已完成，重跑數字）
- [ ] schema 31 到 43 的樣本，各放一筆專案不存在的紀錄，直接升級與還原都成功，其他資料逐列相同（重跑）
- [ ] 升級後的違規不比升級前多（重跑）
- [ ] 沒有這種紀錄的資料庫，升級結果與現在相同（重跑）

- M1：同一個卡住的庫，舊版寫入與重試 12 次，份數不增加；內容沒變時重用同一份；原因排除後升級成功，原有保留份數不變；兩個行程同時失敗；重用的備份失敗後仍在；另一個資料庫的備份一份都不少。
- M2：merge 與 newer-wins 各一；根目錄衝突；檔案也是占位；先追蹤占位再匯入；匯入兩次結果相同；匯出再匯回同一庫。
- 紅隊的重現程式修前紅、修後綠，全部貼出；紅隊 23 個錯版在最終提交全部重跑，都要抓到；另外自己寫至少 6 種。
- 10 個 SIGKILL 點重跑，另加「收回備份的前後」兩點。
- Node 26.15.1：build、typecheck、lint、format:check、未使用匯出、storage／mcp／server／web 的測試套件、`pnpm test:response-size`。每個提交單獨 build、typecheck、lint、它改到的測試都過；先看到紅再修。
- 文件：更新說明與使用者指南改到的句子列出（中英）。
- 登記值會變的列出新舊與原因，不改登記值檔案。

## 原則與證據
照 S/redesign/brief-principles.md（全文附在最後；每個主張附指令與輸出）。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。長的套件分份在背景同時跑。
- 只推 `claude/upgrade-fixes`。不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 提交署名用兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交與檔案不寫模型名稱。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。

## 交回方式（全文：資料安全）
報告全文放在最後一則回覆。

## 輸出
最後一則回覆，繁體中文，標題「# 升級三件修正 第一輪回報」：第一行寫結論與最後提交的完整 SHA；每項修前修後；驗收輸出；改過的既有測試逐條說明；「## 四問」；「## 同類」（附指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。完成時用 send_message 通知派工的會話一句話。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
