# 雲端紅隊 備份身分

H 0 M 4 L 7。**結論：修後合併。**

- 一般情況下主張成立：我的 260 組隨機歷史、110 個中斷點、84 輪多行程競爭，都沒有找到資料遺失。
- M1、M2、M3 是這次造成的退步。M4 是原本就有的限制，但它讓驗收第三條不成立。
- M1 的反例會讓資料庫索引損壞，合併前必須修。沒有列為 H，因為它需要一個不尋常的連結。

基準 `20c12781a`，起點 `cc89b5496`，Node 26.15.1（SHASUMS 已核對），Linux，以 root 執行。

## 發現

### M1 備份資料夾裡的檔案就是現用資料庫時，升級寫鎖會掉（這次造成）
- **打破的主張**：行程內不開啟再關閉現用資料庫檔。
- **位置**：`packages/storage/src/backup.ts` 的 `findMigrationBackup`，先 `openSync` 再 `closeSync`。

| 情況（DELETE 模式） | 起點 | 修正後 |
|---|---|---|
| `wi.sqlite` 是指向某份備份的符號連結，第二個行程在升級中寫入 | 被擋 | 寫得進去；升級回 `disk I/O error`，`integrity_check` 報索引缺列 |
| 備份名稱是現用檔的硬連結 | 被擋 | 同上 |
| 備份資料夾裡的符號連結指向現用檔 | 被擋 | 被擋 |
| 符號連結，兩個產品行程同時升級，10 輪 | 0 輪失敗 | 10 輪失敗 |

- WAL 模式的四種情況都仍被擋。直接複製出來的備份正好是 DELETE 模式。
- `live-file-handles.test.ts` 只列出有哪些開檔呼叫，看不出路徑其實是現用檔。
- **最小修法**：`findMigrationBackup` 與 `holdStale` 在開檔前加一行 `if (pathsReferToSameFile(path, databasePath)) continue;`。這個函式已經匯入。我在草稿副本試過，M1 與 L1 的反例都消失。

### M2 `serialize()` 的記憶體用量，會讓升級每次都被系統殺掉（這次造成）
- **位置**：`backup-source.ts` 的 `readBackupSource`。

| 資料庫大小 | 起點峰值 | 修正後（Node） | 修正後（Electron 45.8.2） |
|---|---|---|---|
| 900 MiB | 131 MiB | 1,026 MiB | 1,945 MiB |
| 1 GiB | 129 MiB | 1,150 MiB | 未測 |
| 1.9 GiB | 未測 | 2,027 MiB | 3,946 MiB |
| 2.1 GiB | 未測 | 136 MiB（SQLite 拒絕，改走比對副本） | 未測 |

- 在 1,200 MiB 記憶體限制下升級 1.5 GiB 的資料庫：起點成功，峰值 129 MiB。修正後被 SIGKILL（結束碼 137）。
- `try/catch` 接不到這種終止，所以不會回 `undefined`。
- 被殺時還沒寫備份，資料完好。但每次重試都從同一步開始，在同樣的記憶體下永遠升不上去。
- **最小修法**：`page_count × page_size` 超過一個小上限（例如 256 MiB）就直接回 `undefined`。更徹底的做法見逐項 3。

### M3 狀態無法命名時（超過 2 GiB），重試會因空間不足被拒，而訊息說不會再寫一份（這次造成）
- **位置**：`database-initialization.ts` 的 `backUp`。`source` 是 `undefined` 時，`reuse` 一定是 `undefined`，空間檢查就會再算一份備份。
- **反例**：磁碟剛好放得下一份備份加升級。
  - 起點：三次重試都進得了升級。
  - 修正後：第一次失敗後留下備份，第二、三次都回 `DATABASE_DISK_FULL`。
- 第一次的訊息寫「下次更新會直接沿用它」，在這裡不成立。使用者要自己刪掉那份備份，才能繼續。
- 我用讓 `serialize` 拋錯來代表超過 2 GiB。真的 2.1 GiB 檔案已確認會被拒絕，並走同一條路。
- **最小修法**：狀態沒有名字時不要說「不會再寫一份」。空間不足的訊息要指出已有哪一份升級前備份、刪掉可以釋放多少。
- 採用 M2 的上限後，會有更多資料庫走到這條路，所以兩個要一起修。

### M4 schema 43 以前、有孤兒 Session 的備份仍然還原不了（原本就有）
- **打破的主張**：還原接受 ⟺ 完整性通過 ∧ 違規 ⊆ 備份當時的違規。
- **位置**：遷移 42 等會更新 `sessions`。觸發器 `trg_related_work_update` 接著插入一筆有外鍵的資料，於是回 `FOREIGN KEY constraint failed`。
- 我測了 13 個 schema 版本（31、32、34、36、38 到 46），每個版本對有資料的外鍵各弄壞一筆。44 到 46 全部接受。其餘版本只有 `sessions.project_id` 被拒。
- 同樣的資料庫直接升級，在起點與修正後都會失敗。
- **最小修法**：讓 `related_work_dirty` 的觸發器略過專案不存在的 Session，還原與直接升級會一起好。若這次不修，CHANGELOG 要寫明這個例外。

### 重現程式全文（M1 到 M4）
執行方式：`node --no-warnings m.mjs <已 build 的 checkout> m1|m2|m3|m4`，起點與修正後各跑一次。

```js
import fs from "node:fs"; import os from "node:os"; import { join } from "node:path"; import { spawn } from "node:child_process"; import { DatabaseSync } from "node:sqlite";
const [root, test, a, b] = process.argv.slice(2);
const L = (f) => import(`file://${fs.realpathSync(root)}/packages/storage/dist/${f}.js`);
const { openDatabaseConnection } = await L("database-connection"), { restoreDatabase } = await L("backup"), { initializeWorkIntelligenceDatabase: init } = await L("database-initialization");
const fixture = (n) => `${root}/tests/fixtures/upgrade/schema-${n}.sqlite`;
const dir = a ?? fs.mkdtempSync(join(os.tmpdir(), "m-")), db = join(dir, "wi.sqlite"), backups = join(dir, "backups");
const upgrade = (options) => { const c = openDatabaseConnection(db); try { init(c, db, { directory: backups }, options); return "committed"; } catch (e) { return `${e.code} ${(e.cause?.message ?? e.message).slice(0, 60)}`; } finally { try { c.close(); } catch {} } };
if (b === "child") { console.log(upgrade()); process.exit(); }
if (test === "m1") { // 名稱連到一份備份（rollback journal），兩個行程同時升級
  fs.mkdirSync(backups); const live = join(backups, "wi-pre-migration-v47-20250101T000000Z.sqlite"); fs.copyFileSync(fixture(46), live);
  const s = new DatabaseSync(live); s.exec("PRAGMA journal_mode=DELETE"); s.close(); fs.symlinkSync(live, db);
  console.log(await Promise.all([0, 1].map(() => new Promise((ok) => { let o = ""; const p = spawn(process.execPath, ["--no-warnings", process.argv[1], root, test, dir, "child"]); p.stdout.on("data", (d) => (o += d)); p.on("close", () => ok(o.trim())); }))));
}
if (test === "m2") { // 900 MiB 資料庫升級一次的記憶體峰值
  fs.copyFileSync(fixture(46), db); const s = new DatabaseSync(db); s.exec("PRAGMA synchronous=OFF; CREATE TABLE padding(x)"); for (let i = 0; i < 9; i++) s.prepare("INSERT INTO padding VALUES(zeroblob(104857600))").run(); s.close();
  console.log(upgrade(), /VmHWM.*/.exec(fs.readFileSync("/proc/self/status", "utf8"))[0]);
}
if (test === "m3") { // serialize 拒絕（等同超過 2 GiB）；磁碟放得下一份備份加升級，之後可用空間少掉那份備份
  fs.copyFileSync(fixture(46), db); DatabaseSync.prototype.serialize = () => { throw new Error("over 2 GiB"); };
  const { planUpgradeSpace } = await L("upgrade-space"); let free = 2 ** 34; const disk = { free: () => free, volume: () => "v", temporaryDirectory: () => "/tmp" };
  const c = openDatabaseConnection(db); let lo = 0, hi = free; while (hi - lo > 1) { free = Math.floor((lo + hi) / 2); planUpgradeSpace(c, db, backups, disk).fits ? (hi = free) : (lo = free); } c.close(); const room = hi;
  const exec = DatabaseSync.prototype.exec; DatabaseSync.prototype.exec = function (q) { if (q.includes("CREATE TABLE IF NOT EXISTS sessions")) throw new Error("injected"); return exec.call(this, q); };
  for (let i = 1; i <= 3; i++) { const used = fs.existsSync(backups) ? fs.readdirSync(backups).reduce((n, f) => n + fs.statSync(join(backups, f)).size, 0) : 0; free = room - used; console.log(i, upgrade({ disk })); }
}
if (test === "m4") for (const n of [40, 43, 44, 46]) { // 備份裡有一筆 Session 的專案不存在
  const source = join(dir, `s${n}.sqlite`); fs.copyFileSync(fixture(n), source); const s = new DatabaseSync(source, { enableForeignKeyConstraints: false }); s.exec("PRAGMA journal_mode=DELETE; UPDATE sessions SET project_id='gone' WHERE rowid=(SELECT min(rowid) FROM sessions)"); s.close();
  const databasePath = join(fs.realpathSync(dir), `r${n}.sqlite`); try { console.log(n, "restored, violations", restoreDatabase({ source, databasePath, upgradeAllowedAt: databasePath, initializeStaging: (d) => init(d, ":memory:") }).foreignKeyViolations); } catch (e) { console.log(n, e.code, e.cause?.message ?? ""); }
}
fs.rmSync(dir, { recursive: true });
```

| 測試 | 起點輸出 | 修正後輸出 |
|---|---|---|
| m1 | 兩個都 `committed` | 兩個都 `DATABASE_BUSY` |
| m2 | 134,060 kB | 1,050,572 kB |
| m3 | 三次都是 `injected` | 第 2、3 次 `DATABASE_DISK_FULL` |
| m4 | 四個版本都拒絕 | 40、43 拒絕；44、46 接受 |

### L
- **L1 清理時會刪掉現用資料庫（原本就有）**：現用名稱是指向最舊一份備份的符號連結時，提交後的清理把那個檔案刪掉。起點與修正後都會發生。M1 的同一行修法可以解決。
- **L2 讀取錯誤被當成全零（這次造成）**：`sqlite3_serialize` 讀不到某一頁時填零，不回報錯誤。
  - 反例：兩次嘗試之間改了某一頁，而那一頁兩次都在算指紋時暫時回 EIO。結果沿用了舊狀態的備份，提交後沒有升級前狀態的備份。
  - 需要兩次剛好的暫時錯誤，所以列 L。我用 `LD_PRELOAD` 注入錯誤重現。
- **L3 重試之間資料有變，備份會一直增加**：6 次失敗、每次之間寫一筆，就留下 6 份；起點是 0 份。這是「保留備份」與「提交前不刪」兩條裁決的直接結果。舊版 Agent 還在寫、新版 App 反覆失敗時會遇到，請確認這是你要的。
- **L4 沿用時不清理殘留的暫存資料夾（這次造成）**：行程在發布備份後、刪暫存前被殺，會留下一個硬連結。之後的沿用與提交都不會清掉它，使用者刪了備份也拿不回空間，要等下一次寫任何備份才會清。
- **L5 違規命名的邊角**：
  - 文字含 NUL 時，後半段不同也視為相同。
  - 沒有主鍵的表，修好一筆又壞一筆（值相同）會被接受。
  - 父表名稱大小寫不同，或父子欄位型別親和性不同，會直接拋錯而拒絕還原。
  - 都是用自造的表測出來的，沒有在現有 schema 上找到實例。
- **L6 測試缺口**：我挑的 11 種錯版全部沒被抓到，見逐項 10。
- **L7 兩個中間提交的測試是紅的**：見逐項 9。

## 逐項結果
1. **主張與隨機歷史**
   - 260 組（其中 40 組讓狀態無法命名），真值由我自己計算，不引用產品的指紋。
   - 有 3 次提交後超過 2 份，原因都是錯誤剛好注入在讀血統的那一步，讀不到就不刪，符合裁決。
   - 我的判準對 9 種已知錯版抓到 7 種。漏掉的是 `no-page-hash`、`reused-is-ranked`；前者另以逐位元測試涵蓋。
2. **鎖**：見 M1。沒有測大小寫別名。
3. **記憶體**
   - 見 M2。
   - Node 的 SQLite 編譯選項沒有 `dbpage`，無法逐頁讀取。
   - 可行的替代是一律先寫副本，再用現有的 `haveSamePages` 比對。這可以刪掉整個指紋與蓋章（`readBackupSource`、`sealBackup`、`isSealedCopyOf`、`findReusableBackup`、`UpgradeState`），也一併消除 M2 與 L2。
   - 代價是重試時暫時需要一份備份的空間，也就是 M3 會變成所有大小都要處理。
   - 速度差不多：1 GiB 沿用一次要 2.4 秒，起點重寫一份要 1.8 秒。
4. **時機**：110 個中斷點（檔案操作與主要 SQL 前後，蓋章寫到一半也包含），殺兩次再完成，0 個失敗。檔名時間倒退已測。唯讀資料夾與真正寫滿的磁碟沒有自己重測。
5. **兩個行程**：84 輪，兩個升級同時跑，部分輪次另外同時手動備份或刪備份，0 個失敗。沒有測升級中還原。
6. **指紋**
   - 頁大小 512 到 65536，每種 14 種損壞，沒有一次誤用。
   - 頁尾剛好在 1 GiB 鎖定頁之前、正好在邊界、之後，都正常沿用。
7. **舊版互通**
   - 1.7.36 可以列出、檢查、還原蓋過章的備份，命令列 `db:restore` 也成功。反向也成功。
   - 舊版失敗後新版重試會多寫一份，之後就沿用。
8. **還原**
   - 重建後列號改變、複合外鍵、WITHOUT ROWID 會接受；兩筆互換、修一筆壞一筆會拒絕，都正確。
   - `session_not_voided` 原本就有，起點相同。原因是作廢會先查專案，專案不存在就回 `skipped`，Session 從未作廢，所以刪除被拒。直接在資料庫標成作廢後可以刪除。
9. **逐提交**
   - `7f6fda9b4` 讓 `upgrade-kill-process` 失敗 1 條，`a3f6ac2f6` 讓 zh-TW 目錄測試失敗 1 條，都到 `3b6bfe415` 才修好。建議併入各自的提交。
   - 6 個改過期望值的測試檔，變動都是「保留並沿用」裁決或新增句子的直接結果，不是退步。
10. **錯版**：我改原始碼，跑 9 個相關的 storage 測試檔，兩個對照錯版都有被抓到。`backup-identity-histories` 測的是 `dist`，看不到原始碼的改動。缺的測試是：
    - 只沿用升級前這一類的備份
    - 沿用前確認是單檔資料庫（可能與蓋章檢查重複）
    - 開檔後名稱被換掉
    - 沿用時不要求備份空間
    - 超過 1 MiB 之後的位元損壞
    - 失敗後釋放檔案控制代碼
    - 相同違規出現多次時的筆數
    - 相同違規多一筆
    - 無法命名的違規要拒絕
    - 複合外鍵欄位換順序
    - 父表不存在

相關測試檔在修正後另有 1 條失敗：`keeps the backup when a failed upgrade's rollback leaves a hot journal`。起點也一樣失敗；它靠鎖住資料夾來製造狀況，我用 root 執行，應該是權限鎖不住。

## 四問
- **根因**：M1 是只憑檔名認定「這是備份」。M2 與 L2 是用整份讀進記憶體來命名狀態。M3 是空間檢查早於知道能不能沿用。M4 是觸發器假設專案一定存在。
- **同類**：M1 與 L1 是同一類，用同一個判斷解決。
- **公式**：可以沿用的條件要補上「檔案身分 ≠ 現用資料庫的檔案身分」。
- **有沒有動測試**：沒有。產品檔與既有測試都沒改，錯版與修法只在草稿副本。

## 同類
`git grep -nE "openSync\(|holdOwnBackup\(|listDatabaseBackups\(" -- packages/storage/src/backup.ts`

- `holdStale` 有同樣問題（L1）。
- `isBackupDue` 經 `isOwnBackup` 也會開關檔案，但只看自動備份，而且不在寫鎖內。
- 手動刪除備份時，現用檔若在清單裡也會被刪。這是讀程式的判斷，沒有實測。

## 主張分級
| 主張 | 結果 |
|---|---|
| 沿用的備份還原後等於當時狀態 | 成立，除了 L2 |
| 沒有提交就不刪不改既有檔案 | 成立 |
| 提交後同血統 ≤ 2 份，含這次用到的 | 成立；讀不到血統時不刪 |
| 不開關現用資料庫檔 | **不成立**（M1） |
| 還原接受的條件 | **不成立**（M4、L5） |
| 舊版讀得懂、還原得了 | 成立 |

## 反例嘗試
試過但沒有打破：
- `VACUUM INTO` 的結果再做一次會不同，所以現用檔不會被誤認成自己的備份。
- 2.1 GiB 的檔案重試仍只有一份備份。
- 蓋章被截掉、重複或改一個位元，都會另寫一份。
- WAL 模式下的所有連結情況。

## 與前例的差異
依任務書沒有做前例研究。

## 前例搜尋紀錄
無，任務書指定不做。只查了 Node 26.15.1 的 `node_sqlite.cc` 與 SQLite 編譯選項。

## 未查
- Windows 與 macOS 都沒有實測，包括強制鎖、大小寫別名、同步軟體改寫。
- 沒有硬連結的檔案系統（FAT、網路磁碟）。
- 打包後的 App 整體流程；Electron 只以 Node 模式跑過升級函式。
- 完整測試套件，以及作者的 `run-mutants.mjs`。
- 只貼了 M 的程式全文。L 與逐項的其他腳本在 `/tmp/claude-0/s/947732774200/scratchpad/rt`，容器回收後會消失，需要的話我可以貼出來。
