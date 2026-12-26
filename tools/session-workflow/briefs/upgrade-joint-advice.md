# 升級三件 顧問意見

結論：提案 1 的方向對（只收回自己這份），但門檻「另有 1 份」不要用，改成現有常數 `MIGRATION_BACKUP_KEEP`（2）；提案 2、3 可行，占位要改成逐欄判斷。

設計結論：H 0 M 0

## 三項裁定

**1. M1（備份份數）**

裁定句：升級沒提交、原檔證實未變、這份是本次新發布、而且同一待升版本另有至少 `MIGRATION_BACKUP_KEEP` 份屬於本庫又通過檢查的備份時，收回本次這份；其他任何檔案都不刪。

```
收回(b) ⟸ 失敗 ∧ unchanged ∧ 本次新建(b)
          ∧ |{b' ≠ b : migration ∧ 版本 = v ∧ own(b', P) ∧ healthy(b')}| ≥ K，K = MIGRATION_BACKUP_KEEP = 2
⟹ 原檔證實未變的失敗：N_後 ≤ max(N_前, K)
```

- 邊界：N_前 = 0 留 1 份；1 留 2 份；2 維持 2 份；舊版累積的 12 份維持 12 份（不刪別人的，成功後才降到 2）。
- 為什麼不是提案的「另有 1 份」：實測它讓 8 條既有案例轉紅，其中兩條是實質反例（見「反例嘗試」）。
- 為什麼是 2：這是產品已有的承諾（成功後留 2 份），意思是「失敗留下的不比成功多」，不必另造數字。
- 最容易做錯：
  - 「本次新建」要由 `backup.ts` 直接給事實。重用分支的 `discard()` 現在會刪掉原有那份，應讓它在重用時只做 `close`，不要靠檔名集合前後相減。
  - 收回後訊息不能再說「更新前的備份已保留；下次沿用這一份」，`settled.backup` 要清掉。
  - 「另有」要用 `isOwnBackup`（血緣）加 `assertHealthy`，不能只比檔名；數到 K 份就停。
  - 無法證實未變的失敗照舊保留，這條路徑仍然每次多一份（殘餘，L）。

**2. M2（匯入真專案）**

裁定句：本機專案的根目錄等於 `MISSING_PROJECT_ROOT + id` 時才算占位；匯入同 ID 的真專案只取代仍是產生值的欄位，狀態維持 `paused`。

- 狀態不跟檔案走：匯入新專案本來就一律寫成 `paused`（`project-data-transfer.ts` 新增分支的 `row.status = "paused"`），占位升格沿用同一條。
- 使用者已重新指定資料夾：根目錄不再是占位，走現有的 `if (byId)` 分支（跟隨本機根目錄、`skip`），不需要新程式碼。
- 使用者只改了名稱、根目錄仍是占位：名稱不等於產生的「找不到的專案 Missing project (id 前 8 字)」就保留使用者的名稱，只換根目錄與時間。
- 時間：`created_at` 取檔案的（占位的是用最早子列估的）；`updated_at` 取兩者較晚的。
- 檔案根目錄已被本機另一個專案使用：根目錄保持占位，只換名稱與時間，仍列在需要指定資料夾的清單。
- 最容易做錯：
  - 占位升格時不可走現有的自動改寫。現有 `byId` 分支會把檔案裡的路徑改成本機根目錄，也就是紅隊看到的 `/dev/null/missing-project:…/docs/handoff.md`。
  - 根目錄衝突時同樣不能改寫快照路徑。
  - 檔案與本機都是占位時是 `skip`。

**3. 占位只由一個判斷式辨認**

裁定句：`missing-parents.ts` 匯出一個 `isMissingProjectRoot(rootPath)` 與同一常數組出的 SQL 片段，匯入、`db:import` 詢問、Web 詢問清單、還原對應、`backup-restore.ts` 全部改用它。

- 最容易做錯：
  - 判斷要用存進去的原字串，在 `storedProjectRoot` / `projectRootKey` 正規化之前做（Windows 上的行為我沒查）。
  - L2 的還原對應要跳過占位根，不是對應完再認。
  - 「升格」比辨認嚴：要求根目錄等於常數加上自己的 id，只比前綴不夠。

## 四問

1. **根因**
   - M1：備份在第一筆寫入前就發布，收回只綁在「提交成功」。原檔證實未變時，新副本的內容仍在原檔，收回自己不損失任何資訊；刪別人的會，所以只收回自己。
   - 寫入前備份（`pre-write-backup.ts` 的 `discard`）已經用同一個「證實未變就收回」，只有升級沒有。
   - M2、L1、L2：占位沒有共用判斷式。
2. **同類**

   | 指令 | 命中 | 處理 |
   |---|---|---|
   | `git grep -nE "MISSING_PROJECT_ROOT\|missing-project:" -- 'packages/*/src' 'apps/*/src'` | `missing-parents.ts:14`、`:88`，`backup-restore.ts:16`、`:254`，`index.ts` 匯出 | 只有還原清單認得占位；匯入、詢問、還原對應併入裁定 3 |
   | `git grep -nE "\.discard\(\|unchangedSince" -- 'packages/storage/src'` | `pre-write-backup.ts` 收回自己；`backup.ts` 的 `discard` 定義 | 升級比照；重用分支的 `discard` 要改成不刪 |
   | `git grep -n "byId.root_path" -- packages/storage/src/project-data-transfer.ts` | `byId` 分支三處 | 占位升格必須在這之前分流 |

3. **公式**：見裁定 1 的式子與四個邊界。M2 是逐欄：`欄位_後 = 欄位仍是產生值 ? 檔案值 : 本機值`。
4. **動測試**：我沒有改任何測試，兩個原型跑完都已還原。建議設計需要改 3 條案例的做法：
   - 「holds no backup open…」兩條與「keeps two after the upgrade commits」用連續失敗堆出 3、4 份；新規則下失敗堆不過 2 份，要改用直接呼叫備份函式來種。
   - 其中「another state」的期望值 4 會變 3，這是新規則本身。
   - 它們守的是「失敗後不留開著的檔」與「成功後留 2 份且含用到的那份」，兩者都不受影響。

## 規則層級

| 規則 | 層級 | 為什麼不更高 |
|---|---|---|
| 失敗後份數 ≤ max(N_前, K) | 數學式 | 已是最高；只在原檔證實未變時成立 |
| 另一份「屬於本庫且可用」 | 已知演算法（血緣雜湊 + `quick_check`） | 備份不存自己的雜湊，內容暗傷看不出來 |
| 原檔未變 | 一般程式碼（無交易、已套用版本相同） | 逐位元證明要再做一次整份副本，重試成本加倍 |
| 占位辨認 | 數學式（字串相等） | 已是最高 |
| 占位升格取值 | 數學式（逐欄條件） | 已是最高 |

## 主張分級

**跑過，有輸出**（Node 24.24.0；紅隊用 26）
- 基準未改：`backup-identity.test.ts` 16 過、2 失敗、1 略過。2 個失敗是缺 `packages/storage/dist`（我沒建置），與提案無關。
- 門檻 1（提案原式，只比檔名）：另外 8 條轉紅。
  - 「only the WAL holds the change」
  - 「a stored letter of the backup changed」
  - 「a byte past the first block」
  - 「the name … given to another file」
  - 「holds no backup open」兩條
  - 「keeps two after the upgrade commits」
  - 「changed and changed back」
- 門檻 2：只有 3 條轉紅（「holds no backup open」兩條、「keeps two」）。
- 紅隊的 M1 重現：本機未提交地合併 `df8c8f57` 後，上界改成 2，1 passed。

**只讀過程式碼**
- 無論是否重用，每次嘗試都先做整份副本再比對，所以收回不增加副本成本；多的是最多 K 次 `quick_check`。
- M2 的全部判斷（沒有做原型，紅隊的原型我沒重跑）。

## 反例嘗試

| 攻擊 | 結果 |
|---|---|
| 舊備份有 `quick_check` 看不出的暗傷 | **打中提案原式**：新副本被收回，資料夾只剩壞的那份。門檻 2 時要兩份都壞才發生 |
| 內容變了、舊備份是更早的內容 | 成立但可接受：留下的是這段卡住期間最早的 K 份，會越來越舊。最新狀態靠原檔與自動備份 |
| 原檔之後才壞掉 | 同上；升級備份不是歷史服務，成功後本來也只留 2 份 |
| 重用的備份 | 提案有防；建議改由 `discard` 自己不刪 |
| 另一個資料庫的備份在同一資料夾 | 檔名前綴不夠，要用血緣。同一檔案複製出的兩個庫血緣相同、又共用資料夾時會互相算數，但收回仍不損失資料 |
| 兩個行程同時失敗 | 寫鎖讓它們排隊，第二個重用第一個的備份，不會多收回 |
| 甲收回前乙剛好重用同一份 | 理論上有（L）：收回發生在回滾放鎖之後。乙要先做完整份副本才看得到那份，甲得在兩行之間停住那麼久。要補的話：收回前用不等待的 `BEGIN IMMEDIATE` 重拿寫鎖並再讀一次已套用版本，拿不到就不收回 |
| 「可用」的驗證成本 | 每次到上界的失敗多最多 2 次 `quick_check`；重試間隔照上次耗時算，占比上限不變 |

**更簡單的根因解法（第 2 問）**
- 檔案沒變就不再試：省掉無謂的副本，但 M1 發生在內容有變的時候，治不到；暫時性原因（磁碟、鎖）也不能跳過。不建議這輪做。
- 備份前先跑外鍵檢查：只擋已知原因，而且舊結構宣告的外鍵不等於遷移後的，會漏。和裁定 1 重疊，不建議。
- 提交前才發布備份：行程被殺時暫存會被清掉，正好丟掉唯一的副本。否決。

## 與前例的差異

- **Inferred member**：Kimball 與 Microsoft 的做法是真資料到了就原地覆寫占位列的描述欄位（[Kimball](https://www.kimballgroup.com/?p=19406)、[Microsoft](https://technet.microsoft.com/en-US/library/ms186969.aspx)）。這裡多一層：使用者可能已經手改過占位，所以逐欄判斷而不是整列覆寫。
- **使用者改過的欄位**：同步與主資料合併的前例把它們當受保護的一類（[Mozilla autofill sync](https://searchfox.org/mozilla-mobile/source/application-services/components/autofill/src/sync/mod.rs)、[Salesforce survivorship](https://trailhead.salesforce.com/zh-CN/content/learn/modules/match-merge-and-survivorship/resolve-data-conflicts-with-merge-and-unmerge)）。這裡沒有逐欄時間戳，改用「是否仍等於產生值」判斷。
- **失敗重試的備份**：沒找到「每次重試各留一份、證實回滾後收回」的直接前例。一般建議是備份留到回滾被驗證為止（[Prisma](https://www.prisma.io/docs/orm/migrations/rollbacks-and-recovery)、[Redgate](https://www.red-gate.com/hub/product-learning/flyway/failed-flyway-database-deployments-roll-back-or-fix-forward)），與裁定 1 同向。

以上來源只看了搜尋摘要，沒有逐頁讀原文。

## 前例搜尋紀錄

- 查詢：failed database migration retry pre-migration backup accumulates each attempt retention discard backup when rollback verified｜領域：資料庫遷移維運
- 查詢：Kimball inferred member late arriving dimension overwrite placeholder row which attributes replaced inferred flag cleared｜領域：資料倉儲
- 查詢：tombstone stub record import merge real entity same ID user-edited fields preserved field-level last-writer-wins｜領域：同步與主資料合併

## 參考資料對照

| 必讀項目 | 讀到什麼 | 支持或推翻 |
|---|---|---|
| 紅隊 M1、M2、L1、L2、與前例的差異 | 門檻 4 是配合測試的最小值；M2 原型沒處理根目錄衝突 | 支持提案「4 推導不出來」；紅隊的修法同樣有「收回在放鎖後」的空窗，報告沒提 |
| `database-initialization.ts` 的 `settled`、`upgradeNotCommitted` | 「未變」是由無交易加已套用版本相同推得；訊息在保留時說下次沿用 | 支持只在證實未變時收回；收回後訊息要改 |
| `backup.ts` 建立、比對、收回、保留 | 每次都先做副本再比雜湊；重用分支的 `discard` 會刪原檔；備份不存自己的雜湊 | 推翻「可用可以重新驗證」的強版本，只能到 `quick_check` |
| `project-data-transfer.ts` 位置決定 | 同 ID 一律跟隨本機根目錄並改寫路徑；新專案一律 `paused` | 支持「狀態維持暫停」；占位要在 `byId` 之前分流 |
| `backup-identity.test.ts` | 失敗後份數被當成「沒有誤用舊備份」的觀察值 | 推翻提案原式的門檻；紅隊說的三條在門檻 2 重現 |

## 未查

- 沒有為建議設計寫完整實作，原型只比檔名，沒有接血緣與健康檢查。
- M2、L1、L2 沒有重跑，Web 端只知道紅隊列的位置。
- Windows 上占位根目錄經正規化後的樣子。
- 「收回前重拿寫鎖」的補法沒有試。
- 無法證實未變的失敗反覆發生時的份數成長，只讀碼推論。
- 兩個同血緣的庫共用備份資料夾時 `backupPrefix` 是否相同。
- 整套測試、lint、型別檢查沒跑；缺 `dist` 的兩條案例沒驗。
