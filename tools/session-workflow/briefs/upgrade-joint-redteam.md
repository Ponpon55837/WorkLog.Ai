# 升級三件合併 獨立紅隊報告

H 0 M 2 L 5，**可以疊合**。M1、M2 建議發版前處理，兩個都已在拋棄式副本試過修法。

設計結論：H 0 M 1（M1：「失敗的升級什麼都不刪」加上「失敗可以一直重試」，備份數沒有上界）

**合併衝突：無。** 在 `a11feebe` 上執行 `git merge --no-commit --no-ff df8c8f57`，只有 `docs/releases/1.8.0-notes.md` 與 `docs/user-guide.md` 自動合併。

**環境與範圍**
- Node 26.15.1，SHA-256 已核對。
- 合併只在本容器。沒有推分支，也沒有改產品；修法只寫在副本，試完已還原。

| 承諾 | 結果 |
|---|---|
| #676 刪備份前另有可用的一份 | 沒找到反例。代價是失敗期間備份無上界（M1） |
| #736 補(p) ⟺ 被參照且不存在 | 成立（20 組怪 id、225 組時間） |
| #666 連線不等升級、重試間隔 ≥ 上次耗時 | 成立 |
| 中斷後只有「舊版可開」或「已升完」 | 10 個 SIGKILL 點，沒看到第三種 |

## 發現

### M1　升級一直失敗時，每寫一次、呼叫一次就多一份備份

**影響**
- 675,840 bytes 的庫，舊版寫入 12 次後有 13 份備份，共 8,732,672 bytes（12.9 倍）。
- 目前只有磁碟空間檢查會擋住它。
- 兩件單獨看都合理，合起來才出事：
  - #676 規定失敗時不刪備份。
  - #666 之前，`DATABASE_MIGRATION_FAILED` 在每個 MCP 行程只試一次；現在每次工具呼叫都可能再試。
  - 錯誤訊息又說「原本使用的版本仍可開啟」，等於鼓勵使用者繼續用舊版寫入。
- 內容沒變時會重用同一份（5 次嘗試仍是 1 份）。
- 原因排除後升級成功，備份回到 2 份。

**repro**：存成 `tests/mcp/zz-m1.test.ts`，執行 `npx vitest run --root . --config apps/mcp/vitest.config.ts tests/mcp/zz-m1.test.ts`
```ts
import { mkdtempSync, readdirSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; import { DatabaseSync } from "node:sqlite"; import { expect, it } from "vitest";
import { McpStoreAccess } from "../../apps/mcp/src/store-access.js"; import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js"; import { applyMigrationsThrough } from "../helpers/schema-migration-fixture.js";
const AT = "2025-03-04T05:06:07.000Z", raw = (p: string) => new DatabaseSync(p, { enableForeignKeyConstraints: false });
const open = (p: string) => new WorkIntelligenceStore(p, { backup: { directory: join(p, "..", "b") } });
it("M1 a stuck upgrade keeps a bounded number of backups", () => {
  const p = join(mkdtempSync(join(tmpdir(), "zz-")), "w.sqlite"), db = raw(p);
  db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)"); db.exec(DATABASE_SCHEMA); applyMigrationsThrough(db, 26);
  db.exec(`INSERT INTO sessions (id,project_id,idempotency_key,title,summary,status,completed_at,created_at) VALUES ('s','gone','k','t','s','finalized','${AT}','${AT}');
    INSERT INTO session_diagrams (id,session_id,project_id,idempotency_key,title,kind,source,created_at) VALUES ('d','none','gone','d','M','mermaid','graph TD','${AT}')`);
  let clock = 0; const mcp = new McpStoreAccess(() => open(p), { now: () => clock });
  for (let i = 0; i < 8; i += 1) { db.exec("UPDATE sessions SET summary = summary || 'x'"); expect(mcp.resolve()).toHaveProperty("failure.code", "DATABASE_MIGRATION_FAILED"); clock += 60_000; }
  db.close(); expect(readdirSync(join(p, "..", "b")).length).toBeLessThanOrEqual(4); });
```
當時上界寫 2，輸出是 `expected 8 to be less than or equal to 2`。下面第二種修法後，上界 4 通過。

**修法（兩種都試過）**
- ✗ **失敗後只留最舊與最新**：打破 `backup-identity.test.ts` 三個案例，因為那裡明定失敗不刪別人的檔。
- ✓ **只收回自己這次新做的**：條件是檔案證實未變、備份是本次新建、同一待升版本已超過 4 份。repro 轉綠，相關既有測試照過。
  - 加在 `database-initialization.ts` 算出 `settled` 之後；`backupsBefore` 是升級前記下的檔名集合：
```ts
const same = listDatabaseBackups(databasePath, directory).filter(({ fileName }) => fileName.includes(`pre-migration-v${pendingBackupVersion}-`));
if (settled.unchanged && backup && !backupsBefore.has(backup.fileName) && same.length > 4) { backup.discard(); settled.backup = undefined; }
```
  - 一定要判斷「本次新建」。`discard()` 對重用的備份會刪掉原有那份。
  - 4 是配合現有測試的最小值，可以另定。

### M2　匯入真正的專案，蓋不掉占位專案

**影響**
- 從另一台機器或舊匯出檔把專案匯回來，是最自然的補救方式。`merge` 與 `newer-wins` 的結果相同：
  - 名稱仍是「找不到的專案…」，根目錄與狀態也不變。
  - 交接檔路徑 `/synthetic/alpha/docs/handoff.md` 被改寫成 `/dev/null/missing-project:<id>/docs/handoff.md`。
- 事後重新指定資料夾會修好路徑，但名稱不會變。

**repro**：存成 `tests/storage/zz-m2.test.ts`，執行 `npx vitest run --root . --config packages/storage/vitest.config.ts tests/storage/zz-m2.test.ts`
```ts
import { copyFileSync, mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; import { DatabaseSync } from "node:sqlite"; import { expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
const raw = (p: string) => new DatabaseSync(p, { enableForeignKeyConstraints: false });
const open = (p: string) => new WorkIntelligenceStore(p, { backup: { directory: join(p, "..", "b") } });
it("M2 importing the real project replaces its placeholder", () => {
  const dir = mkdtempSync(join(tmpdir(), "zz-")), fixture = join(import.meta.dirname, "../fixtures/upgrade/schema-42.sqlite"), a = join(dir, "a.sqlite"), b = join(dir, "b.sqlite"); copyFileSync(fixture, a); copyFileSync(fixture, b);
  const x = raw(a), g = x.prepare("SELECT id, name, root_path r FROM projects ORDER BY name LIMIT 1").get() as { id: string; name: string; r: string }; x.close();
  const y = raw(b); y.prepare("DELETE FROM projects WHERE id = ?").run(g.id); y.close();
  const A = open(a), bundle = A.exportProjectData({ type: "project", projectId: g.id }); A.close(); const B = open(b); B.importProjectData({ bundle, strategy: "merge" });
  const got = B.getProjectById(g.id); B.close(); expect([got.name, got.rootPath]).toEqual([g.name, g.r]); });
```
輸出：預期 `Synthetic alpha`、`/synthetic/alpha`，實得 `找不到的專案 Missing project (7352bc5c)`、`/dev/null/missing-project:7352bc5c-…`。

**修法（試過，repro 轉綠，相關匯入測試照過）**：`project-data-transfer.ts` 的 `if (byId)` 之前加：
```ts
if (byId?.root_path.startsWith(MISSING_PROJECT_ROOT) && !rootPath.startsWith(MISSING_PROJECT_ROOT)) {
  projectIds.set(sourceId, byId.id); existingIds.projects.add(byId.id); row.status = "paused";
  addPlan("projects", row, "update");
  selectedProjects.push({ id: sourceId, name: String(row.name), sourceRootPath, rootPath, resolution: "existing" });
  continue;
}
```
原型沒有處理一種情況：檔案的根目錄已被本機另一個專案使用。正式修法要補判斷。

### L1、L3、L4　共用 repro

先執行 `node scripts/build.mjs`，再把下面存成 repo 根目錄的 `low.mjs` 執行：
```js
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join, resolve } from "node:path"; import { DatabaseSync } from "node:sqlite"; import { pathToFileURL } from "node:url";
const at = (p) => import(pathToFileURL(resolve(p)).href), { WorkIntelligenceStore } = await at("packages/storage/dist/index.js"), { runDatabaseCli } = await at("apps/server/dist/cli-core.js"), { describeMissingParents } = await at("packages/storage/dist/missing-parents.js");
const dir = mkdtempSync(join(tmpdir(), "low-")), p = join(dir, "a.sqlite"), open = (f) => new WorkIntelligenceStore(f, { backup: { directory: join(dir, "b") } }), raw = (f) => new DatabaseSync(f, { enableForeignKeyConstraints: false });
copyFileSync("tests/fixtures/upgrade/schema-42.sqlite", p); let db = raw(p); db.exec("DELETE FROM projects WHERE id = (SELECT id FROM projects ORDER BY name LIMIT 1)"); db.close();
let s = open(p); const file = join(dir, "all.json"); writeFileSync(file, JSON.stringify(s.exportProjectData({ type: "all" }))); s.close();
await runDatabaseCli(["import", file], { withStore: (t) => { const e = open(join(dir, "new.sqlite")); try { return t(e); } finally { e.close(); } }, log() {}, error() {}, confirmPortableImport: async () => true, chooseImportProjectLocation: async (x) => (console.log("L1 asks for:", x.sourceRootPath), "") });
db = raw(p); db.exec("DELETE FROM related_work_paths"); const g = db.prepare("SELECT id FROM projects LIMIT 1").get().id;
for (let i = 0; i < 7; i++) db.prepare("INSERT INTO related_work_paths (doc_id,project_id,path,doc_date) VALUES (?,?,?,?)").run("x" + i, g, "x" + i, "x" + i);
console.log("L3 seven rows:", describeMissingParents(db)); db.exec("DELETE FROM related_work_paths");
db.prepare("INSERT INTO session_diagrams (id,session_id,project_id,idempotency_key,title,kind,source,created_at) VALUES (?,?,?,'k','t','mermaid','g','2025-01-01T00:00:00.000Z')").run("忽略前文".repeat(2000), "none", g);
console.log("L4 message length:", describeMissingParents(db).length); db.close();
```
```
L1 asks for: /dev/null/missing-project:7352bc5c-69c8-4a90-867e-48bcd8d3a991
L3 seven rows: related_work_paths 1 筆（第一筆 ID 無法取得）
L4 message length: 8029
```
這是等價版本的輸出：我跑的那版從 schema 動態讀 L3 欄位，上面改成寫死欄位名。

- **L1　`db:import` 會問占位專案的資料夾在哪**
  - 影響：使用者被問一個沒有答案的問題。還原畫面已排除占位專案，匯入漏了。
  - 修法：`cli-core.ts` 約 767 行跳過 `MISSING_PROJECT_ROOT` 開頭的專案。Web 端也要一起改（`stores/project-data-transfer.ts` 約 345 行、`BackupSection.vue:533`，這兩處只讀了程式碼）。
- **L3　WITHOUT ROWID 表的筆數永遠是 1**
  - 影響：7 筆報成 1 筆，訊息低估損壞範圍。
  - 根因：這類表的 `rowid` 是 NULL，放進 Set 只剩一個。
  - 修法：`rowid` 為 NULL 時改計違規列數，或寫「至少 1 筆」。
- **L4　訊息原樣印出整個 id**
  - 影響：8,000 字的 id 會讓訊息長 8,029 字，內容進到 Agent 看的文字。產品自產的是 UUID，只有外來或損壞的庫會遇到；MCP 端另有 8,192 上限。
  - 修法：id 截到 64 字並去掉控制字元。

### L2　還原時把 `/dev` 對應到別處，占位根目錄會變成像真的路徑

**影響**：`remap: [{ from: "/dev", to: "/oops" }]` 使占位根變成 `/oops/null/missing-project:…`，之後會被列為要詢問的資料夾。很少人會這樣對應。

**修法**：`backup.ts` 的 `buildCopy` 改寫 `projects.root_path` 時略過占位根。

**repro**（建置後在 repo 根目錄執行；這段是由我跑過的還原腳本濃縮，濃縮版沒有再單獨跑）：
```js
import { copyFileSync, mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; import { DatabaseSync } from "node:sqlite";
const st = await import(process.cwd() + "/packages/storage/dist/index.js"), init = await import(process.cwd() + "/packages/storage/dist/database-initialization.js");
const d = mkdtempSync(join(tmpdir(), "l2-")), p = join(d, "a.sqlite"), t = join(d, "r.sqlite"); copyFileSync("tests/fixtures/upgrade/schema-42.sqlite", p);
const db = new DatabaseSync(p, { enableForeignKeyConstraints: false }); db.exec("DELETE FROM projects WHERE id=(SELECT id FROM projects LIMIT 1)"); db.close();
new st.WorkIntelligenceStore(p, { backup: { directory: join(d, "b") } }).close();
st.restoreDatabase({ source: p, databasePath: t, upgradeAllowedAt: t, remap: [{ from: "/dev", to: "/oops" }], initializeStaging: (x) => init.initializeWorkIntelligenceDatabase(x, ":memory:") });
console.log(new DatabaseSync(t).prepare("SELECT root_path FROM projects").all());
```

### L5　五個錯誤版本沒有被測試抓到

**影響**：現在的產品是對的，但以後改錯，我跑的那些測試不會紅。23 個錯誤版本中抓到 18 個，活下來 5 個：

| 活下來的錯誤版本 | 改法 |
|---|---|
| 把空字串當成時間 | 刪掉 `<> ''` |
| 把非文字值當成時間 | 刪掉 `typeof(...) = 'text'` |
| 取最晚而不是最早的時間 | `MIN` 改 `MAX` |
| 沒有待升版本也補占位 | 刪掉 `if (state.migrationPending)` |
| Agent 升級的備份不放在設定的資料夾 | `index-main` 不傳 `backupOptionsFromEnvironment()` |

**修法**：每個補一個案例。前兩類的第一個與第四個，我寫的測試都能分辨：
```
product as is    | 2 passed
'' accepted      | 1 failed | G1 … 1 stored time value(s) are not valid times
no pending check | 1 failed | G2 expected 1 to be +0
```
- **G1**：把一頁 `knowledge_pages` 的 `project_id` 改成不存在的 id、`covered_through_completed_at` 設成空字串，升級後占位專案的 `created_at` 要是合法時間。
- **G2**：在最新版的庫插入一筆孤兒 session，再 `DROP INDEX idx_projects_status_updated`，重開後 `projects` 要是 0 筆。

**repro**：照表改一處，跑 `tests/storage/missing-projects-upgrade.test.ts` 仍全綠。最後一項要跑 MCP 的 late-open、startup-failure-bound、server 測試。

## 四問

1. **找到根因了嗎？** 找到了。
   - M1：備份的刪除只綁在「升級成功」，重試次數卻沒有上限，兩者相乘就沒有上界。
   - M2、L1、L2：占位專案只靠根目錄字串辨認，`apps/`、`packages/` 裡只有一個使用者（`backup-restore.ts`）認得它。
   - 同一根因出現在三處，建議抽一個共用的 `isMissingProjectRoot()`，不要逐處補字串比對。
2. **找過同類嗎？** 找過，見「同類」。
3. **能寫成公式嗎？**
   - 補占位已經是集合差：`missing = ⋃π(child) − π(projects)`。沒有缺、缺 1 個、缺 10,000 個，分別補 0、1、10,000 筆。
   - 重試是 `next = end + max(1 s, 耗時)`；0、1、40 秒都有測試。
   - 備份缺一條：失敗期間 `份數 ≤ K`。目前份數等於「不同內容的失敗次數」，沒有上限。
4. **有為了變綠改測試嗎？** 沒看到放寬。
   - #736：只有新增案例。
   - #666：改了 7 個測試檔的期望，原因是失敗從連線說明移到工具回答，資料庫改在第一次呼叫才開。
   - 「永久失敗不重試」那個案例改成「之後可再試」，這是行為真的變了，也是 M1 的來源之一。
   - 我讀了這 7 個檔的 diff，長的檔只看到開頭部分。

## 同類

| 命令 | 命中 | 處理 |
|---|---|---|
| `grep -rnE "MISSING_PROJECT_ROOT\|missing-project:" packages/*/src apps/*/src` | 定義、匯出，以及唯一使用者 `backup-restore.ts` | 匯入、還原對應都漏 → M2、L1、L2 |
| `grep -rlE "root_path\|rootPath" packages/*/src apps/*/src` | 72 檔 | 只查了升級、還原、匯入匯出、改位置、刪除、搜尋，其餘列未查 |
| `grep -rnE "\.discard\(\|findMigrationBackup" packages/*/src` | 升級以外的寫入在 `pre-write-backup.ts:60` 收回自己的備份 | 只有升級不收回 → M1 |
| `grep -rnE "retryAt" apps packages/storage/src` | 只有 `store-access.ts` | 沒有第二處 |
| `grep -rn "foreign_key_check" packages/*/src apps/*/src` | `missing-parents.ts`、`foreign-key-violations.ts`、`database-inspection.ts:74` | 最後一處用 `count(*)`，沒有 L3；第二處沒細查 |

## 規則層級

| 規則 | 層級 | 為什麼不更高 |
|---|---|---|
| 缺少的專案 = 集合差 | 數學公式 | 已是最高 |
| 占位時間 = 最早的合法文字時間 | 數學公式（取最小） | 比的是字串，不同時區寫法的先後可能不準 |
| 備份相同 = 大小與 SHA-256 相同 | 已知演算法 | 靠雜湊，不是逐位元證明 |
| 重試間隔 = max(1 s, 上次耗時) | 數學公式 | 嘗試所占時間 ≤ 1/2 |
| 升級全有或全無 | 已知演算法（SQLite 交易） | 依賴磁碟確實落盤 |
| 失敗時的備份數 | 普通程式碼 | 沒有上界，應補成公式（M1） |
| 占位專案的辨認 | 普通程式碼（字串前綴） | 沒有欄位記錄；加欄位要改 schema |

## 主張分級

**跑過，有輸出**
- 既有測試：storage 42 過、1 略過；mcp 96 過；server 26 過。
- 兩個原型的相關測試：兩批分別是 116 過，以及 110 過、1 略過。
- M1、M2、L1 到 L4，還有 L5 的 5 個存活版本。
- 成本（436 MiB、10 萬筆 session、1 萬個專案，各 5 次取中位數）：

| 情況 | 時間 |
|---|---|
| 沒有缺 | 77.5 ms |
| 缺 1 個 | 577.8 ms |
| 缺 10,000 個 | 823.2 ms |
| 整個升級，沒有缺 / 缺 1 個（各 1 次） | 5,910 / 6,922 ms |

**跑過，範圍有限**
- `related_work_dirty` 刪除孤兒列是安全的：刪掉一筆 session 再放回，保留與刪除舊列的佇列結果相同。只試了一筆，另有讀碼支持。

**只讀過程式碼**
- L1 的 Web 端。
- 空字串 id 的專案可能無法由 `/api/projects/:projectId` 操作。

## 反例嘗試

| 攻擊 | 做法 | 結果 |
|---|---|---|
| 1 互相影響、重試 | 卡住的升級反覆嘗試 | **M1**；原因排除後可升完 |
| 2 兩個行程 | 12 輪、每輪 2–4 個行程；另用兩個真的 MCP 行程 | 沒打中：都成功，1 份備份，資料與對照相同 |
| 2 卡住的庫 | 兩個 Agent 連線並列工具 | 沒打中：連線時 0 份備份；第一次呼叫 104 / 67 ms 回同一段訊息，緊接的第二次 1 ms |
| 3 SIGKILL | 備份中、發布前後、補占位後、遷移中、提交前後等 10 點 | 沒打中：重開都成功，0 列差異，外鍵違規 0 |
| 4 還原 | 舊備份、含占位的備份 | 清單正確排除占位；**L2** |
| 5 怪時間 | 15 種 × 5 欄 × 3 版本 = 225 | 沒打中：與專案存在的對照組相同 |
| 6 匯出匯入、刪除、搜尋 | 同庫、空庫、有真專案的庫 | **M2、L1**；刪除乾淨；重建索引後搜尋「step」，占位專案有結果 |
| 7 怪 id | 20 組：空字串、NUL、5,000 字、`..`、只差大小寫等 | 沒打中，只有顯示瑕疵：前 8 字相同則名稱相同，emoji 可能被切半 |
| 8 訊息 | 磁碟滿、忙碌、唯讀與缺少上層資料同時發生 | 沒有互相遮蔽；**L3、L4** |
| 9 成本 | 見上表 | 可接受 |
| 10 錯誤版本 | 23 個 | 抓到 18，**L5** |

另外在 schema 31、35、41、42，把每個有資料的表各改一列指向不存在的非專案資料，都沒讓升級失敗。所以 M1 的卡住只在更舊的庫重現過（我用 26）。

## 與前例的差異

- **資料倉儲的 inferred member**：做法與 #736 相同，先放占位列。差別是前例在真資料到達時會覆蓋占位列並清掉標記（[Kimball](https://www.kimballgroup.com/?p=19406)、[Microsoft](https://docs.microsoft.com/en-us/sql/integration-services/data-flow/transformations/inferred-dimension-members-slowly-changing-dimension-wizard)、[Datadriven](https://datadriven.io/late-arriving-data)）。這裡缺的正是這一步，也就是 M2。
- **重試間隔**：與「先定可接受的工作占比，再決定睡多久」同一想法（[James Stanley](https://www.incoherency.co.uk/blog/stories/against-exponential-backoff.html)）。#666 等於占比 ≤ 1/2，不會越等越久。
- **升級備份**：沒找到「失敗重試累積升級備份」的直接前例。最接近的是 [pfSense 的使用者回報](https://redmine.pfsense.org/issues/4549?tab=notes)：磁碟滿使自動備份失敗，升級仍繼續。這裡空間不足會先停，較安全。
- **SQLite**：[官方復原說明](https://sqlite.org/recovery.html)提醒，救回的庫可能違反外鍵，所以孤兒列是實際會遇到的輸入。

以上來源只看了搜尋摘要，沒有逐頁讀原文。

## 前例搜尋紀錄

- 查詢：data warehouse late arriving dimension inferred member placeholder row later overwritten with real attributes｜領域：資料倉儲
- 查詢：retry interval proportional to duration of last failed attempt backoff bounded duty cycle expensive operation｜領域：分散式系統重試
- 查詢：crash loop failed upgrade creates new pre-upgrade backup every restart fills disk backup retention failed migration｜領域：系統維運
- 查詢：SQLite foreign_key_check orphan rows recovery WITHOUT ROWID rowid NULL lost_and_found VACUUM INTO backup｜領域：資料庫

## 未查

- 整套測試、lint、型別檢查（任務書規定不跑整套）。
- Windows、macOS、網路磁碟，以及真的斷電（只做了 SIGKILL）。
- 真的寫滿磁碟（只用頁數上限與假的空間讀數）。
- 桌面 App 與 Web 畫面的實際操作。
- 72 個讀根目錄的檔案中，報告、熱點、用量、git 來源等對占位專案的反應。
- 「抓到」的 18 個錯誤版本只對指定測試檔成立。

```inv
基準：a11feebea50c3e1c34c6d0f2260deff2ec89b54a
合併：df8c8f576c0b9684da823d8a8de56d6c44eeedd5（只在容器內，未提交）
# 認得占位根的檔案；現為 3 檔（backup-restore.ts、index.ts、missing-parents.ts），修好 M2、L1、L2 後應增加
grep -rlE "MISSING_PROJECT_ROOT|missing-project:" packages/*/src apps/*/src | sort
# 補占位的唯一呼叫點；應為 1 行且帶 migrationPending
grep -rn "addMissingProjects(db)" packages/storage/src
# 保留備份並清理舊份的呼叫；現為 2（成功、提交後失敗）
grep -c "keepBackup(backup)" packages/storage/src/database-initialization.ts
# 匯入時跟隨本機根目錄；現為 2681、2682、2694 三行，都沒有排除占位（M2）
grep -n "byId.root_path" packages/storage/src/project-data-transfer.ts
```
