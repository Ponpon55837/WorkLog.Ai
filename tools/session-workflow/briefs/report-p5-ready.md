# 第五階段 開工盤點

**結論：可以開工，但要先讓第四階段合併。** 193 個檔一次搬完，搬移造成的 7 個測試紅燈都有小修正，修後已重跑通過。真正的工作量在清空剩下的 290 筆清單和切開 `finalizeSession`。推估 5–7 個工作天（推論，算式在第 7 題），比先前的 9–13 天短。

基準：545867144e9c61e13d8a271b76ad2b1b29fd106a

開工前要先知道三件事：

- **基準本身有 2 個紅燈。** `tests/storage/evidence-correction.test.ts` 的「refuses a correction of evidence this computer lacks」在 bundle、stream 兩種 merge 都失敗。6a60a7efc 的前一個提交 18/18 通過，到它本身就變成 2 紅 16 過。
- **清單要和搬移同一個提交落地，或在搬移之後落地。** 先落清單再搬，會有 39 個新鍵被判為 `grown` 而變紅。
- **等價比對會讀舊版建置。** 固定的比對基準 3028c80aa 用的是舊的檔案位置，搬移後不能把新路徑寫死（見第 3 題第 1 列）。

```inv
I1	172	git ls-files "packages/storage/src/*.ts" | grep -vc "src/.*/"
I2	26	git ls-files "packages/storage/src/**/*.ts" | wc -l
I3	18	git ls-files "packages/storage/src/query/*.ts" | wc -l
I4	8	git ls-files "packages/storage/src/projector/*.ts" | wc -l
I5	5483	cat packages/core/src/index.ts | wc -l
I6	3851	cat packages/storage/src/store.ts | wc -l
I7	12	grep -rhoE "\"(projector|query)\", \"[a-z-]+\.js\"" packages/storage/bench | wc -l
I8	2	grep -c "UPDATE knowledge_candidates" packages/storage/src/agent-review-service.ts
I9	0	ls scripts/move-modules.mjs scripts/storage-boundaries 2>/dev/null | wc -l
```

I1＋I2＝198 個檔。扣掉 5 個必須留在根目錄的（`index`、`store`、`backup-export`、`database-open`、`followed-checkout`），就是 193 個。

## 1. 工具接到新基準

兩支工具都能跑。`move-modules.mjs` 改 9 處，原因是它只認得平放的檔案，而新基準已有 `query/`、`projector/`。`scan.mjs` 改四件事：

- 新表的歸屬。
- 資料夾優先於推導出的基礎層。
- 基礎層與 app 也要受判。
- 擁有方在 `queries`/`commands` 公開的 SQL 文字，不算讀取方的帳。

| 種類 | 舊 | 新基準（原規則） | 新規則、未搬 | 已搬 | 示範卡後 |
|---|---:|---:|---:|---:|---:|
| 匯入 | 71 | 94 | 94 | 37 | 33 |
| SQL 讀＋寫 | 186 | 212（204＋8） | 216 | 218（215＋3） | 199 |
| 動態表名 | 29 | 33 | 33 | 33 | 33 |
| 回呼 | 17 | 14 | 15 | 25 | 25 |
| **合計** | **303** | **353** | **358** | **313** | **290** |

和舊的 303 筆比是 +63 −13，主要來源如下：

| 來源 | 增減 |
|---|---|
| Knowledge 確認狀態 c539a5721（#603、#623） | +17 |
| 作廢影響 ab90c06a4（#571） | +15 |
| 提醒 #725：d02ac4e67、f2c6a3c4b、f73288dd0、d68795724 | +12、+1、+13 −9、+2 −21 |
| 檔案歷史 a50d875f2 | +8 −2 |
| #659 圖、a3d28b758 | +4、+4 |
| 熱點 3214adf6d、a52539c17 | +3 −4、+3 −1 |
| fa06c42e5 | +1 −5 |
| a1f39fc9d、c13a00a13 | 各 +2 |
| ebd71f69f、42e2dc063、#582、7f1d6a633、5e2ff8349 | 各 +1 |
| 02387c61d | +1 −1 |
| 783b3aca2、81540d789 | 各 −1 |

上表是逐提交累計，起點是 305，不是 303：舊原始碼用新的資料庫結構重量時多 2 筆。所以逐列加總會和 +63 −13 略有出入。

工具測試：搬檔 14/14、邊界加棘輪 12/12，eslint 通過。

### 工具修正 diff：`scripts/move-modules.mjs`（接在 53e75d3b0 後，`git apply --unidiff-zero`）

```diff
diff --git a/scripts/move-modules.mjs b/scripts/move-modules.mjs
index a0d4fefa4..8ca4bd9e2 100644
--- a/scripts/move-modules.mjs
+++ b/scripts/move-modules.mjs
@@ -3 +3 @@
- * Moves flat source files of one package into folders and rewrites every reference to them (#659, phase 5).
+ * Moves source files of one package into folders and rewrites every reference to them (#659, phase 5).
@@ -77 +76,0 @@ function readTable(root, src, tablePath, files) {
-    if (found[0] !== `${src}/${name}`) throw new UsageError(`${found[0]} is not a flat file of ${src}`);
@@ -125,2 +124,2 @@ function respellRooted(context, text) {
-  return text.replace(context.rooted, (whole, output, name, extension) => {
-    const to = context.moves.get(`${context.src}/${name}.ts`);
+  return text.replace(context.rooted, (whole, output, path, extension) => {
+    const to = context.moves.get(`${context.src}/${path}.ts`);
@@ -128,2 +127,2 @@ function respellRooted(context, text) {
-    const folder = posix.relative(context.src, posix.dirname(to));
-    return `${posix.basename(posix.dirname(context.src))}/${output}/${folder}/${name}.${extension}`;
+    const next = posix.relative(context.src, to).replace(/\.ts$/, "");
+    return `${posix.basename(posix.dirname(context.src))}/${output}/${next}.${extension}`;
@@ -138 +137 @@ function respellBare(context, text, isKey) {
-  const match = /^([\w-]+)\.(ts|js)(?=$|[ #|])/.exec(text);
+  const match = /^([\w-]+(?:\/[\w-]+)*)\.(ts|js)(?=$|[ #|])/.exec(text);
@@ -141 +140 @@ function respellBare(context, text, isKey) {
-  return to ? `${posix.relative(context.src, posix.dirname(to))}/${text}` : text;
+  return to ? `${posix.relative(context.src, to).replace(/\.ts$/, "")}${text.slice(match[1].length)}` : text;
@@ -245 +244 @@ function apply(root, src, tablePath) {
-    rooted: new RegExp(`(?<![\\w-])${folder}(src|dist)/([\\w-]+)\\.(ts|js)(?![\\w-])`, "g"),
+    rooted: new RegExp(`(?<![\\w-])${folder}(src|dist)/([\\w-]+(?:/[\\w-]+)*)\\.(ts|js)(?![\\w-])`, "g"),
```

### 工具修正 diff：`scripts/storage-boundaries/`（接在 b990ba0c6 後）

```diff
diff --git a/scripts/storage-boundaries/scan.mjs b/scripts/storage-boundaries/scan.mjs
index 6b4e409a8..47b738a2e 100644
--- a/scripts/storage-boundaries/scan.mjs
+++ b/scripts/storage-boundaries/scan.mjs
@@ -28,0 +29,2 @@ const ASSEMBLY = new Set(["store.ts", "index.ts"]);
+/** The categories whose SQL on another category's domain tables is a ledger entry. */
+const JUDGED = new Set(["base", ...DOMAINS, "app"]);
@@ -37 +39 @@ const TABLE_RULES = [
-    /^(schema_|database_|change_revisions$|project_data_|migration_|import_|page_anchors$|record_changes$|projection_state$|work_intelligence_)/,
+    /^(schema_|database_|change_revisions$|project_data_|migration_|import_|page_anchors$|record_changes$|projection_|path_stats$|work_intelligence_|projects$|project_location_audit$)/,
@@ -39 +41 @@ const TABLE_RULES = [
-  ["work-record", /^(sessions?($|_)|work_events$|raw_snapshots$|evidence$|void_audit$)/],
+  ["work-record", /^(sessions?($|_)|work_events$|raw_snapshots$|evidence$|void_audit$|metadata_backfill_requests$)/],
@@ -42,0 +45 @@ const TABLE_RULES = [
+  ["app", /^(agent_read_audit|project_deletion_audit$)/],
@@ -67,0 +71,3 @@ const PUBLIC_BY_NAME = new Set(["sessions.status", "evidence.kind", "sessions.ag
+/** The domain whose published interface `file` is: SQL text a reader takes from there is the owner's own text. */
+const publisher = (file) => DOMAINS.find((domain) => new RegExp(`^${domain}/(queries|commands)\\b`).test(file));
+
@@ -254 +260 @@ function expand(files, file, node, state) {
-    if (isText(inner)) state.parts.push(inner.text);
+    if (isText(inner)) put(state, inner.text);
@@ -256 +262 @@ function expand(files, file, node, state) {
-      state.parts.push(inner.head.text);
+      put(state, inner.head.text);
@@ -259 +265 @@ function expand(files, file, node, state) {
-        state.parts.push(span.literal.text);
+        put(state, span.literal.text);
@@ -283,0 +290,2 @@ function expand(files, file, node, state) {
+        const outer = state.publisher;
+        state.publisher ??= publisher(imports.get(name)[0]);
@@ -284,0 +293 @@ function expand(files, file, node, state) {
+        state.publisher = outer;
@@ -306 +315,13 @@ function findMethod(node, name) {
-const newState = () => ({ parts: [], pairs: [], open: new Set(), seen: new Set(), depth: 0 });
+const put = (state, text) => {
+  state.parts.push(text);
+  state.by.push(state.publisher);
+};
+const newState = () => ({
+  parts: [],
+  by: [],
+  publisher: undefined,
+  pairs: [],
+  open: new Set(),
+  seen: new Set(),
+  depth: 0,
+});
@@ -417 +438 @@ function statementsOf(files, schema) {
-        return state.parts;
+        return state;
@@ -419 +440 @@ function statementsOf(files, schema) {
-      const text = raw.replace(new RegExp(HOLE, "g"), (_, i) => ` ${holes[Number(i)].join(" ")} `);
+      const text = raw.replace(new RegExp(HOLE, "g"), (_, i) => ` ${holes[Number(i)].parts.join(" ")} `);
@@ -436 +457 @@ function statementsOf(files, schema) {
-      for (const table of tablesIn(holes.flat())) used.add(table);
+      for (const table of tablesIn(holes.flatMap((hole) => hole.parts))) used.add(table);
@@ -438 +459 @@ function statementsOf(files, schema) {
-        const found = tablesIn(holes[index]);
+        const found = tablesIn(holes[index].parts);
@@ -441 +462 @@ function statementsOf(files, schema) {
-        if (found.size === 0 && !holes[index].some((part) => known.test(part)))
+        if (found.size === 0 && !holes[index].parts.some((part) => known.test(part)))
@@ -447 +468,16 @@ function statementsOf(files, schema) {
-      // The superset reading.
+      // The superset reading. A table is judged by the statement's text without what the table's owner published.
+      const ownParts = (hole, owner) => hole.parts.filter((_, i) => hole.by[i] === undefined || hole.by[i] !== owner);
+      const ownTexts = new Map();
+      const own = (table) => {
+        const owner = tableDomain(table);
+        if (!ownTexts.has(owner)) {
+          const parts = holes.map((hole) => ownParts(hole, owner));
+          const ownText = raw.replace(new RegExp(HOLE, "g"), (_, i) => ` ${parts[Number(i)].join(" ")} `);
+          const named = new Set([
+            ...positions(ownText).names.filter((name) => tables.has(name)),
+            ...tablesIn(parts.flat()),
+          ]);
+          ownTexts.set(owner, { text: ownText, words: new Set(ownText.match(/[A-Za-z_]\w*/g)), named });
+        }
+        return ownTexts.get(owner);
+      };
@@ -457 +493,2 @@ function statementsOf(files, schema) {
-          if (/\b(INTO|UPDATE|DELETE\s+FROM)\s*$/.test(lead)) for (const t of tablesIn(holes[index])) write.add(t);
+          if (/\b(INTO|UPDATE|DELETE\s+FROM)\s*$/.test(lead))
+            for (const t of tablesIn(holes[index].parts)) write.add(t);
@@ -459,2 +496,2 @@ function statementsOf(files, schema) {
-      const words = new Set(text.match(/[A-Za-z_]\w*/g));
-      for (const table of used) read.set(table, new Set([...tables.get(table).keys()].filter((c) => words.has(c))));
+      for (const table of used)
+        read.set(table, new Set([...tables.get(table).keys()].filter((c) => own(table).words.has(c))));
@@ -465 +502,2 @@ function statementsOf(files, schema) {
-        if (from !== "(" && !commonTables.has(from)) for (const table of used) star.add(table);
+        if (from !== "(" && !commonTables.has(from))
+          for (const table of used) if (own(table).text.includes(match[0])) star.add(table);
@@ -473 +511,2 @@ function statementsOf(files, schema) {
-        for (const table of named.size > 0 ? named : used) star.add(table);
+        for (const table of named.size > 0 ? named : used)
+          if (new RegExp(`\\b${alias}\\.\\*`).test(own(table).text)) star.add(table);
@@ -479 +518,2 @@ function statementsOf(files, schema) {
-        statements.push({ file, line, compiled: false, read, write, star, open: [...whole.open] });
+        const published = new Set([...used].filter((table) => !own(table).named.has(table)));
+        statements.push({ file, line, compiled: false, read, write, star, open: [...whole.open], published });
@@ -482 +522,10 @@ function statementsOf(files, schema) {
-      const real = { file, line, compiled: true, read: new Map(), write: new Set(), star: new Set(), open: [] };
+      const real = {
+        file,
+        line,
+        compiled: true,
+        read: new Map(),
+        write: new Set(),
+        star: new Set(),
+        open: [],
+        published: new Set(),
+      };
@@ -515 +564 @@ function nameDomain(file) {
- * category(f) = assembly ?? base ?? folder ?? name ?? the one domain whose tables f writes ?? the one category that
+ * category(f) = assembly ?? folder ?? base ?? name ?? the one domain whose tables f writes ?? the one category that
@@ -545,0 +595 @@ function classify(files, statements, dynamic) {
+    else if (["base", ...DOMAINS, "app", "platform"].includes(folder)) set(file, folder, "folder");
@@ -547 +596,0 @@ function classify(files, statements, dynamic) {
-    else if ([...DOMAINS, "app", "platform"].includes(folder)) set(file, folder, "folder");
@@ -661 +710,2 @@ export function scan(source, schema) {
-    if (!DOMAINS.includes(reader)) {
+    // Platform moves and rebuilds every table by its nature; every other reader is judged, or a folder would hide its SQL.
+    if (!JUDGED.has(reader)) {
@@ -677 +727 @@ export function scan(source, schema) {
-      if (statement.open.length > 0) {
+      if (statement.open.length > 0 && !statement.published.has(table)) {
diff --git a/tests/scripts/storage-boundaries.test.ts b/tests/scripts/storage-boundaries.test.ts
index d42552ca8..c9301fb3e 100644
--- a/tests/scripts/storage-boundaries.test.ts
+++ b/tests/scripts/storage-boundaries.test.ts
@@ -19,0 +20,3 @@ const SOURCES = {
+  "packages/storage/src/work-record/queries/plant-title.ts":
+    'export const TITLE = "(SELECT s.title FROM sessions s WHERE s.id = k.session_id)";\n',
+  "packages/storage/src/base/plant-reader.ts": 'export const BASE = "SELECT 1";\n',
@@ -99,0 +103,24 @@ describe("storage boundary check", () => {
+  it("leaves out the text the table's owner publishes, and nothing the reader writes beside it", commands(3), () => {
+    const imported = 'import { TITLE } from "./work-record/queries/plant-title.js";\n';
+    const reads = (own: string) => (text: string) =>
+      `${imported}${text}\nexport const PLANT = \`SELECT ${"${TITLE}"}${own} FROM knowledge k\`;\n`;
+    const before = readFileSync(join(root, FILE), "utf8");
+    try {
+      writeFileSync(join(root, FILE), reads("")(before));
+      expect(check().status).toBe(0);
+    } finally {
+      writeFileSync(join(root, FILE), before);
+    }
+    const beside = ", (SELECT x.summary FROM sessions x WHERE x.id = k.session_id)";
+    expect(planted({ [FILE]: reads(beside) })).toEqual(["FAIL new sql knowledge-plant.ts read sessions.summary"]);
+    expect(check().status).toBe(0);
+  });
+
+  it("is red on a domain's column read from the base folder", commands(2), () => {
+    const read = 'export const PLANT = "SELECT summary FROM sessions";';
+    expect(planted({ "packages/storage/src/base/plant-reader.ts": append(read) })).toEqual([
+      "FAIL new sql plant-reader.ts read sessions.summary",
+    ]);
+    expect(check().status).toBe(0);
+  });
+
```

## 2. 歸不了類的檔案

新基準有 33 個，現在是 0 個。

| 檔案 | 歸屬 | 理由與證據 |
|---|---|---|
| `agent-read-audit-service` | app | 擁有 `agent_read_audit` |
| `context-recall-service`、`inferred-task-paths`、`void-impact` | app | 組合多個領域的讀取結果 |
| 三支刪除服務、`read-probe`、`read-budget` | platform | 跨所有表，或量測整個程序 |
| `git-*`、`checkout-location`、`observation-stamp`、`project-repository` | base | 只碰 `projects`，而 `projects` 歸 platform 後不再算領域表 |
| `baseline-*`、`git-change-observation`、`changed-file-observation`、`segment-base`、`finalize-fingerprint`、`activity-repository`、`related-work-service`、`metadata-backfill-*` | work-record | 只碰 Session 相關表 |
| `request-settlement` | follow-up/queries | 只讀請求狀態，供其他檔使用 |
| `stored-times` | base | 純函式，沒有自己的表 |

真的跨領域、要拆的有六個：

| 檔案 | 拆法 |
|---|---|
| `single-candidate` | 通用部分留 base。`SESSION_COLUMN_SQL`、`SESSION_BY_KEY`、`SESSION_TITLE_SQL`、`LIVE_SESSION_SQL`、`SESSION_EVENTS_FROM` 移到 `work-record/queries/session-columns` |
| `request-lists` | 通用讀取器留 base，描述表分給 reporting 與 work-record |
| `validity` | 放 `work-record/queries`，`LIVE_FEEDBACK_SQL` 移到 `knowledge/queries` |
| `session-record-codecs` | Knowledge 的編解碼移到 `knowledge/queries` |
| `outstanding-item-membership` | 演算法進 base，SQL 分給各領域 |
| `loose-index-scan` | 同時碰 `sessions` 與 `agent_read_audit`，先放 `work-record/queries` |

### 搬移表全文（193 檔，檔名省略 `.ts`）

| 資料夾 | 數 | 檔名 |
|---|---:|---|
| app | 4 | agent-read-audit-service context-recall-service inferred-task-paths void-impact |
| base | 36 | applies-to-match attention-facts changed-files-confirmation checkout-location cites-sessions data-revision-cache database-schema diagram-source-redaction digest excerpt-window finalize-request-checks git-facts git-witness list-search-scan observation-stamp outstanding-item-matching pagination policy-helper project-data-spill project-git-source-service project-path-remap project-repository read-scope read-upkeep request-lists schema-write-gate search-text secret-redaction sql-text-order sqlite-errors sqlite-transaction stale-flags stored-json-shapes stored-json stored-times version-rank |
| base/projector | 4 | projector read-gate sqlite-fts sweep |
| base/query | 9 | applies-to-scan calendar-range cursor-codec keyset-specs keyset page-anchors scan-window single-candidate window-registry |
| work-record | 30 | activity-repository baseline-fingerprint baseline-reattribution changed-file-observation diagram-service finalize-fingerprint git-change-observation handoff-importer handoff-parser metadata-backfill-preview metadata-backfill-repository metadata-backfill-service private-tag-warnings project-location-service regular-file-read related-work-service segment-base session-agent-read-service session-decision-service session-links session-parts session-record-service session-repository session-threads session-walk start-source thread-reads transient-next-steps verification-gaps-hint work-timestamps |
| work-record/commands | 2 | server-facts session-content-time |
| work-record/queries | 7 | link-candidates loose-index-scan session-paths session-receipt session-record-codecs session-text-writes validity |
| knowledge | 18 | coded-warnings knowledge-breadth knowledge-candidate-backlog knowledge-candidate-pages knowledge-candidates knowledge-history-pages knowledge-mentions knowledge-page-search knowledge-page-service knowledge-page-transfer knowledge-page-versions knowledge-page-waiting knowledge-repository knowledge-review-hint knowledge-search-service knowledge-service later-change-index unreported-knowledge |
| knowledge/commands | 5 | knowledge-feedback knowledge-page-import knowledge-page-progress knowledge-page-source-landing knowledge-page-source-marks |
| knowledge/queries | 3 | knowledge-candidate-overlap knowledge-own-session knowledge-page-export |
| follow-up | 8 | agent-review-service agent-review-unchecked agent-reviewed-knowledge-pages attention-service outstanding-cleanup-requests outstanding-cleanup-service outstanding-item-relevance outstanding-item-service |
| follow-up/commands | 1 | outstanding-item-membership |
| follow-up/queries | 3 | agent-decision-order pending-decisions request-settlement |
| reporting | 13 | report-agent-view report-builder report-presentation-export report-presentation-history report-presentation-service report-service report-source-evidence report-source-states report-summary-text report-synthesis-request-repository report-synthesis-service report-utils report-wording |
| reporting/queries | 1 | report-versions |
| insight | 8 | file-history-paths file-history-service graph-builder graph-derivation graph-files graph-path-search hotspot-repository timeline-repository |
| platform | 37 | applies-to-file-index backup-compare backup-environment backup-export-store backup change-map change-revisions database-connection database-file-permissions database-initialization database-lineage database-maintenance database-redaction knowledge-page-deletion-service path-safety plan-digest pre-write-backup project-data-decision-sets project-data-export-stream project-data-export project-data-import-history project-data-import-stream project-data-item-sets project-data-stored-lists project-data-transfer project-deletion-service read-budget read-probe request-merge restore-keys schema-migrations search-documents search-repository session-deletion-service stored-time-hashes table-triggers upgrade-space |
| platform/projector | 4 | derived-tables maintenance projections search |

## 3. 試搬結果

搬 193 檔、改寫 493 檔共 1,881 處，花 39 秒。自我驗證檢查 10,122 個參照，0 個問題（406 個無法解析），花 12.5 秒。另有 579 處沒有改寫：138 處是歷史文件，其餘在一般文字行。

| 檢查 | 結果 | 時間 |
|---|---|---:|
| build | 過 | 29.5 秒 |
| typecheck（全部） | 過，修正後重跑也過 | 2 分 02 秒 |
| lint | 過，修正後重跑也過 | 51 秒 |
| 未使用匯出 | 過，修正後重跑也過 | 3 秒 |
| format:check | 過，修正後重跑也過 | 1 分 |
| standalone 建置＋冒煙 | 過，25/25 | 7＋19 秒 |
| 桌面打包（Linux，`--dir`） | 過，執行檔 182 個全部核對雜湊 | 25.5 秒 |

| 測試 | 基準 | 搬移後（修正前） |
|---|---|---|
| storage | 4 紅、6,634 過（1,996 秒） | 9 紅、6,629 過（1,407 秒） |
| mcp | 1,078 過 | 1,078 過（177 秒） |
| server | 1,329 過 | 1,329 過（142 秒） |
| scripts | 437 過 | 458 過（含新工具的測試） |

基準的 4 紅是上面那 2 個既有紅燈，加 2 個逾時（`outstanding-walk`、`list-filters`）。兩個逾時在搬移後的樹都通過；`outstanding-walk` 在基準單獨重跑也通過，`list-filters` 沒有單獨重跑。

搬移後的 9 紅是同樣那 2 個既有紅燈，加下列 7 個搬移造成的：

| 紅燈 | 原因 | 最小修正 |
|---|---|---|
| `equivalence-endpoint`（2 個） | 量測工具用分段字串拼路徑，搬檔工具看不到 | 新增 `bench/lib/built-storage.mjs`，用檔名在 `dist` 找模組。改 5 個量測檔 |
| `page-anchors` | 測試用 `join("src","query",…)` 拼路徑 | 加上 `"base"` |
| `query-contract-inventory` | 清單順序隨路徑改變 | 比對排序後的清單 |
| `search-projection` | 同上 | 調整 1 列順序 |
| `search-columns` | 工具改寫了測試資料裡的字串 | 還原該字串 |
| `window-registry` | `docs/architecture.md` 的表列出檔案位置 | 更新 28 列位置 |

修正後六個測試檔共 228/228 通過。沒有再跑一次完整 storage 套件。

量測工具不能只改寫路徑。把新路徑寫死後去比對舊版面的建置，會得到 `Cannot find module …/base/applies-to-match.js`。改用檔名尋找後，新舊版面都能讀，未證明的下降 0 筆，和未搬移的對照相同。核心如下：

```js
export function importBuiltStorage(buildRoot, name) {
  const dist = join(buildRoot, "packages", "storage", "dist");
  const found = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter((path) => basename(path) === name);
  if (found.length !== 1) throw new Error(`${name} occurs ${found.length} times in ${dist}`);
  return import(pathToFileURL(join(dist, found[0])).href);
}
```

## 4. `store.ts`

共 3,851 行。

| 類別 | 方法數 | 行數 |
|---|---:|---:|
| 只轉呼叫 | 126 | 484 |
| 含 SQL | 9 | 968 |
| 含流程 | 69 | 987 |
| 建構子 | 1 | 274 |

只轉呼叫與流程方法不逐一列名，本報告只給數量。含 SQL 的歸屬如下：

| 方法（行） | 領域 |
|---|---|
| `getChangeToken`（1087） | platform |
| `sessionFolder`（1229） | work-record/queries |
| `getDashboardSummary`（1608） | work-record/queries，或由 app 組合 |
| `trackedKnowledgeWithTrust`（2254）、`countKnowledgeBySession`（2288） | knowledge |
| `attachEvidence`（2407） | work-record |
| `prepareChangedFileObservation`（2535）、`prepareBaselineFingerprint`（2631） | work-record |
| `finalizeSession`（2713–3411） | 見下 |
| 建構子裡的 1 句（1034） | knowledge/queries |

**`finalizeSession` 的步驟：**

```
A 交易前   檢查專案路徑 → 定位 → 檔案路徑 → 文字與隱私 → 指紋 → 讀 handoff
           → 先查是否重送（是就直接回答，不讀 Git）→ 讀 Git → 遮蔽敏感內容
── 開始立即交易 ─────────────────────────────
B1 專案此刻仍允許寫入
B2 以冪等鍵查既有紀錄、是否被別的專案占用
B3 重送／內容不同 → 直接回答，不寫
B4 前後矛盾、隱私選擇的版本
B5 Git 提交查證、觀察值仍成立
B6 計算檔案變更、開始時間、區段（只讀與純計算）
B7 寫入：Session → 決策 → 未完成事項 → 事件 → 原始快照 → 專案時間
         → 連結 → Knowledge 回饋 → 圖 → 頁面確認 → 隱藏副本 → 內容時間 → 重讀
── 提交 ──────────────────────────────────
C 提交後   各種提醒，每個各自攔截錯誤，失敗只是少一則提醒
```

**切法（不改行為）：**

| 新檔 | 內容 |
|---|---|
| `app/finalize-session.ts` | 順序與唯一一個交易 |
| `work-record/finalize-observation.ts` | A |
| `work-record/finalize-decision.ts` | 純函式：`重送 ?? 衝突 ?? 請求不合 ?? Git 不合 ?? 寫入計畫`（B3–B6） |
| `work-record/commands/finalize-write.ts` | B7 中屬於 work-record 的寫入 |
| follow-up、knowledge 的 `commands` | 由 app 在同一交易內依原順序呼叫 |
| `app/finalize-reminders.ts` | C |

B1–B7 連同最後的重讀都必須留在交易內；C 全部在提交後。這個切法只是設計，沒有試做。

## 5. 清單清空的分卡

搬移後共約 156 句跨領域 SQL。行數以示範卡推估：每句約新增 15 行介面，連同搬走的程式碼約 45 行。

| 讀取方 → 擁有方 | SQL 句 | 清單筆數（匯入／讀／寫／回呼） | 要新增的介面 | 新增行數（推估） |
|---|---:|---|---|---:|
| knowledge → work-record | 54 | 0／39／0／0 | `work-record/queries`：Session 欄位、檔案、事件 | 810–2,430 |
| follow-up → work-record | 32 | 2／51／2／1 | 同上，加 `commands/session-decisions` | 480–1,440 |
| insight → work-record | 22 | 0／21／0／0 | `queries/session-paths` 擴充 | 330–990 |
| reporting → work-record | 13 | 2／24／0／1 | `queries/report-sources` | 195–585 |
| follow-up → knowledge | 9 | 5／19／1／4 | **示範卡，已做** | 實際 +527 −387 |
| insight → knowledge | 8 | 0／9／0／0 | `knowledge/queries` | 120–360 |
| base → work-record、reporting | 8 | 0／14／0／0 | 拆 `single-candidate`、`request-lists` | 120–360 |
| 其餘小組（app、work-record → 其他、follow-up → reporting、insight → follow-up） | 10 | 5／35／0／8 | 各領域 `queries` | 150–450 |
| 只有匯入或回呼的組 | 0 | 餘數 | 搬型別與常數 | 少量 |

**先定介面，其他卡才能動：**

- Session 欄位與 `SessionRow`、`toDecision`、`readReviewStatus` 放進 `work-record/queries`。
- `CHANGED_FILES_NORMAL` 與搜尋型別放進 base。
- 把 Knowledge 編解碼從 `session-record-codecs` 移走。

**會互撞的檔案：**

- `agent-review-service`：follow-up 的兩張卡都改它。
- `attention-service`：follow-up → reporting 與 → work-record。
- `context-recall-service`：所有 app 卡。
- 所以按讀取方領域分人，同一領域的卡依序做。

### 示範卡量測（follow-up → knowledge）

| 項目 | 結果 |
|---|---|
| 清單 | 313 → 290（清掉 25 筆，2 筆換位置） |
| 改動 | 13 檔，+527 −387 |
| 寫程式到型別、lint、格式、清單都過 | 約 3 分 15 秒 |
| 含建置與相關測試 | 約 15 分鐘 |
| 測試 | storage 57 檔 678/679；mcp 與 server 相關檔全過 |

唯一的紅燈是 `version-rank-scan` 的位置登記，移到新檔名、分類不變後，與 `version-rank-writes` 一起重跑 29/29 通過。

### 示範卡 diff 全文（接在搬移之後，`git apply --unidiff-zero`）

```diff
diff --git a/packages/storage/src/follow-up/agent-review-service.ts b/packages/storage/src/follow-up/agent-review-service.ts
index b3e3d9475..83488e2f5 100644
--- a/packages/storage/src/follow-up/agent-review-service.ts
+++ b/packages/storage/src/follow-up/agent-review-service.ts
@@ -62,0 +63,2 @@ import { nowIso, truncateAtCodeUnitLimit, sliceWholeCharacters } from "@work-int
+import { decideCandidateByAgent, reproposeCandidate } from "../knowledge/commands/knowledge-candidate-review.js";
+import { capExistingKnowledge, loadExistingKnowledge } from "../knowledge/queries/existing-knowledge.js";
@@ -64,3 +66,3 @@ import {
-  CANDIDATE_SELECT,
-  capExistingKnowledge,
-  loadExistingKnowledge,
+  readCandidate,
+  readCandidates,
+  sourceBlocksAcceptance,
@@ -69,2 +71,11 @@ import {
-  sourceBlocksAcceptance,
-} from "../knowledge/knowledge-candidates.js";
+} from "../knowledge/queries/knowledge-candidate-rows.js";
+import {
+  joinProposedCandidateSql,
+  proposedCandidateCountSql,
+  readCandidateReview,
+  readKnowledgeInCreationOrder,
+  readKnowledgeRows,
+  readKnowledgeStatus,
+  readPagesSavedAt,
+  readProposedCandidates,
+} from "../knowledge/queries/knowledge-review-reads.js";
@@ -82 +93,5 @@ import { redactStored, redactStoredCopy } from "../base/stored-json-shapes.js";
-import { CONVENTION_WITHDRAWN_WARNING, type WithdrawnConfirmation } from "../knowledge/knowledge-service.js";
+import {
+  CONVENTION_WITHDRAWN_WARNING,
+  type InDoubtResult,
+  type WithdrawnConfirmation,
+} from "../knowledge/queries/in-doubt-knowledge.js";
@@ -85 +100 @@ import { readReviewStatus, toDecision, type SessionDecisionRow } from "../work-r
-import { knowledgeColumns, toKnowledge, type KnowledgeRow } from "../work-record/queries/session-record-codecs.js";
+import { toKnowledge, type KnowledgeRow } from "../work-record/queries/session-record-codecs.js";
@@ -96 +110,0 @@ import { uncheckedOf } from "./agent-review-unchecked.js";
-import type { InDoubtResult } from "../knowledge/knowledge-service.js";
@@ -100 +114 @@ import { throughIndex } from "../base/database-schema.js";
-import { byIdList, ofProject, perTrackedProjectRow, PROJECT_NAME_SQL } from "../base/query/single-candidate.js";
+import { ofProject, perTrackedProjectRow, PROJECT_NAME_SQL } from "../base/query/single-candidate.js";
@@ -290,6 +303,0 @@ const GIVEN_PROJECT_DECISIONS_SQL = `${trackedPendingDecisionsSql(true)} ${notOv
-/** One project's proposed Knowledge candidates in creation order, none overturned by a review. */
-function candidatesOf(projectRef: string): string {
-  return `FROM ${throughIndex("idx_knowledge_candidates_project_status", "c")}
-    WHERE c.project_id = ${projectRef} AND c.status = 'proposed' ${notOverturned("candidate", "c")}`;
-}
-
@@ -307,2 +315 @@ function liveCountsOf(projectRef: string): { decisions: string; candidates: stri
-    candidates: `(SELECT COUNT(*) FROM ${throughIndex("idx_knowledge_candidates_project_status", "c")}
-        WHERE c.project_id = ${projectRef} AND c.status = 'proposed')
+    candidates: `${proposedCandidateCountSql(projectRef)}
@@ -311,3 +318 @@ function liveCountsOf(projectRef: string): { decisions: string; candidates: stri
-        CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_candidates_1", "c")}
-          ON c.id = i.item_id AND c.project_id = i.project_id
-        WHERE c.status = 'proposed')`,
+        ${joinProposedCandidateSql("i.item_id", "i.project_id")})`,
@@ -558 +563 @@ export class AgentReviewService {
-    const knowledge = new Map(this.knowledgeRows(projectId, ids).map((row) => [row.id, row]));
+    const knowledge = new Map(readKnowledgeRows(this.db, projectId, ids).map((row) => [row.id, row]));
@@ -778 +783 @@ export class AgentReviewService {
-          ? { candidate: toCandidate(this.candidateRow(projectId, itemId)!) }
+          ? { candidate: toCandidate(readCandidate(this.db, projectId, itemId)!) }
@@ -782 +787 @@ export class AgentReviewService {
-                  toKnowledge(this.knowledgeRows(projectId, [itemId])[0]!),
+                  toKnowledge(readKnowledgeRows(this.db, projectId, [itemId])[0]!),
@@ -808 +813 @@ export class AgentReviewService {
-    if (itemKind === "knowledge") return this.knowledgeRows(projectId, [itemId]).length > 0;
+    if (itemKind === "knowledge") return readKnowledgeRows(this.db, projectId, [itemId]).length > 0;
@@ -811 +816 @@ export class AgentReviewService {
-      : this.candidateRow(projectId, itemId) !== undefined;
+      : readCandidate(this.db, projectId, itemId) !== undefined;
@@ -839,8 +844 @@ export class AgentReviewService {
-      this.db
-        .prepare(
-          `UPDATE knowledge_candidates
-           SET status = 'proposed', decided_at = ${advancedAtSql("knowledge_candidates", "@now")},
-               knowledge_id = NULL, reviewed_by = NULL, review_reason = NULL, review_request_id = NULL
-           WHERE id = ?`,
-        )
-        .run({ now: nowIso() }, itemId);
+      reproposeCandidate(this.db, itemId, nowIso());
@@ -920,6 +918,6 @@ export class AgentReviewService {
-    const candidates = this.db
-      .prepare(
-        `SELECT c.*, NULL AS project_name, NULL AS session_title ${candidatesOf("?")}
-         ORDER BY c.created_at ASC, c.id ASC LIMIT ?`,
-      )
-      .all(projectId, Math.max(MAX_SNAPSHOT_ITEMS - decisions.length, 0)) as CandidateRow[];
+    const candidates = readProposedCandidates(
+      this.db,
+      projectId,
+      Math.max(MAX_SNAPSHOT_ITEMS - decisions.length, 0),
+      notOverturned("candidate", "c"),
+    );
@@ -955 +953 @@ export class AgentReviewService {
-   * The Knowledge the attention reader holds in doubt, read from its ID list like `knowledgeRows`: one primary-key seek
+   * The Knowledge the attention reader holds in doubt, read from its ID list like `readKnowledgeRows`: one primary-key seek
@@ -965,8 +963 @@ export class AgentReviewService {
-    const rows = this.db
-      .prepare(
-        `SELECT ${knowledgeColumns("k")}, p.name AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
-         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = k.project_id
-         WHERE TRUE ${notOverturned("knowledge", "k")}
-         ORDER BY k.created_at ASC, k.id ASC`,
-      )
-      .all(JSON.stringify([...sessionCounts.keys()])) as KnowledgeRow[];
+    const rows = readKnowledgeInCreationOrder(this.db, [...sessionCounts.keys()], notOverturned("knowledge", "k"));
@@ -1492,7 +1483,7 @@ export class AgentReviewService {
-    this.db
-      .prepare(
-        `UPDATE knowledge_candidates
-         SET status = ?, decided_at = ?, knowledge_id = ?, reviewed_by = 'agent', review_reason = ?, review_request_id = ?
-         WHERE id = ?`,
-      )
-      .run(verdict.verdict === "accept" ? "accepted" : "rejected", at, knowledgeId, reason, request.id, row.id);
+    decideCandidateByAgent(this.db, row.id, {
+      status: verdict.verdict === "accept" ? "accepted" : "rejected",
+      at,
+      knowledgeId,
+      reason,
+      requestId: request.id,
+    });
@@ -1607,5 +1598,2 @@ export class AgentReviewService {
-    const table = kind === "decision" ? "session_decisions" : "knowledge_candidates";
-    const row = this.db
-      .prepare(`SELECT reviewed_by, knowledge_id, review_request_id FROM ${table} WHERE id = ? AND project_id = ?`)
-      .get(itemId, projectId) as
-      { reviewed_by: string | null; knowledge_id: string | null; review_request_id: string | null } | undefined;
+    const row =
+      kind === "decision" ? this.decisionRow(projectId, itemId) : readCandidateReview(this.db, projectId, itemId);
@@ -1622,5 +1610 @@ export class AgentReviewService {
-    const current = knowledgeId
-      ? (this.db
-          .prepare("SELECT id, status FROM knowledge WHERE id = ? AND project_id = ?")
-          .get(knowledgeId, projectId) as { id: string; status: KnowledgeStatus } | undefined)
-      : undefined;
+    const current = knowledgeId ? readKnowledgeStatus(this.db, projectId, knowledgeId) : undefined;
@@ -1652 +1636 @@ export class AgentReviewService {
-    const knowledge = this.knowledgeRows(projectId, [knowledgeId])[0]!;
+    const knowledge = readKnowledgeRows(this.db, projectId, [knowledgeId])[0]!;
@@ -1660 +1644 @@ export class AgentReviewService {
-    const [row] = this.knowledgeRows(projectId, [knowledgeId]);
+    const [row] = readKnowledgeRows(this.db, projectId, [knowledgeId]);
@@ -1706 +1689,0 @@ export class AgentReviewService {
-    const candidateIds = idsOf("candidate");
@@ -1716,5 +1699 @@ export class AgentReviewService {
-    const candidates = candidateIds.length
-      ? (this.db
-          .prepare(`${CANDIDATE_SELECT} WHERE c.project_id = ? AND c.id IN (SELECT value FROM json_each(?))`)
-          .all(projectId, JSON.stringify(candidateIds)) as CandidateRow[])
-      : [];
+    const candidates = readCandidates(this.db, projectId, idsOf("candidate"));
@@ -1725 +1704,4 @@ export class AgentReviewService {
-        this.trusted(this.knowledgeRows(projectId, idsOf("knowledge"))).map((trusted) => [trusted.row.id, trusted]),
+        this.trusted(readKnowledgeRows(this.db, projectId, idsOf("knowledge"))).map((trusted) => [
+          trusted.row.id,
+          trusted,
+        ]),
@@ -1730,16 +1711,0 @@ export class AgentReviewService {
-  /**
-   * One primary-key seek per ID and one for its project, in a fixed order. Written as `k.id IN (...) AND k.project_id = ?`, the planner walked
-   * the whole project's Knowledge through a project index on a file without statistics, and scanned the table when the
-   * statistics claimed one row per table.
-   */
-  private knowledgeRows(projectId: string | undefined, ids: readonly string[]): KnowledgeRow[] {
-    if (ids.length === 0) return [];
-    return this.db
-      .prepare(
-        `SELECT ${knowledgeColumns("k", ["change_seq"])}, p.name AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
-         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = k.project_id
-         ${projectId ? "WHERE k.project_id = ?" : ""}`,
-      )
-      .all(JSON.stringify([...new Set(ids)]), ...(projectId ? [projectId] : [])) as KnowledgeRow[];
-  }
-
@@ -1793,5 +1758,0 @@ export class AgentReviewService {
-  private candidateRow(projectId: string, id: string): CandidateRow | undefined {
-    return this.db.prepare(`${CANDIDATE_SELECT} WHERE c.id = ? AND c.project_id = ?`).get(id, projectId) as
-      CandidateRow | undefined;
-  }
-
@@ -1894,15 +1855 @@ export class AgentReviewService {
-      (slugs.length === 0
-        ? []
-        : (this.db
-            .prepare(
-              `SELECT kp.project_id AS project_id, kp.slug AS slug, MAX(v.created_at) AS saved_at
-                 FROM knowledge_page_versions v JOIN knowledge_pages kp ON kp.id = v.page_id
-                 WHERE kp.project_id IN (SELECT value FROM json_each(?)) AND kp.slug IN (SELECT value FROM json_each(?))
-                 GROUP BY kp.project_id, kp.slug`,
-            )
-            .all(JSON.stringify(projectIds), JSON.stringify(slugs)) as Array<{
-            project_id: string;
-            slug: string;
-            saved_at: string;
-          }>)
-      ).map((row) => [`${row.project_id}\u0000${row.slug}`, row.saved_at]),
+      readPagesSavedAt(this.db, projectIds, slugs).map((row) => [`${row.project_id}\u0000${row.slug}`, row.saved_at]),
diff --git a/packages/storage/src/follow-up/agent-review-unchecked.ts b/packages/storage/src/follow-up/agent-review-unchecked.ts
index 2b46fef8e..124a4c97d 100644
--- a/packages/storage/src/follow-up/agent-review-unchecked.ts
+++ b/packages/storage/src/follow-up/agent-review-unchecked.ts
@@ -2 +2 @@ import type { AgentReviewUnchecked } from "@work-intelligence/core";
-import type { InDoubtResult } from "../knowledge/knowledge-service.js";
+import type { InDoubtResult } from "../knowledge/queries/in-doubt-knowledge.js";
diff --git a/packages/storage/src/follow-up/agent-reviewed-knowledge-pages.ts b/packages/storage/src/follow-up/agent-reviewed-knowledge-pages.ts
index df2238e01..abb6bb360 100644
--- a/packages/storage/src/follow-up/agent-reviewed-knowledge-pages.ts
+++ b/packages/storage/src/follow-up/agent-reviewed-knowledge-pages.ts
@@ -3,0 +4 @@ import { effectiveDecisionIdSql } from "./queries/agent-decision-order.js";
+import { KNOWLEDGE_PROJECT_SQL } from "../knowledge/queries/knowledge-review-reads.js";
@@ -24 +25 @@ const STANDING_SQL = `i.project_id = ? AND i.item_kind = 'knowledge' AND i.outco
-  AND (SELECT k.project_id FROM knowledge k WHERE k.id = i.item_id) = i.project_id
+  AND ${KNOWLEDGE_PROJECT_SQL("i.item_id")} = i.project_id
diff --git a/packages/storage/src/follow-up/attention-service.ts b/packages/storage/src/follow-up/attention-service.ts
index 6a93e9d27..19c0bd4f0 100644
--- a/packages/storage/src/follow-up/attention-service.ts
+++ b/packages/storage/src/follow-up/attention-service.ts
@@ -21 +21 @@ import { createPageInfo } from "../base/pagination.js";
-import type { InDoubtKnowledge, InDoubtResult } from "../knowledge/knowledge-service.js";
+import type { InDoubtKnowledge, InDoubtResult } from "../knowledge/queries/in-doubt-knowledge.js";
diff --git a/packages/storage/src/knowledge/commands/knowledge-candidate-review.ts b/packages/storage/src/knowledge/commands/knowledge-candidate-review.ts
new file mode 100644
index 000000000..0b02dbe8a
--- /dev/null
+++ b/packages/storage/src/knowledge/commands/knowledge-candidate-review.ts
@@ -0,0 +1,31 @@
+/** An Agent review's writes to a candidate, in the caller's transaction. */
+import type { DatabaseSync } from "node:sqlite";
+import { advancedAtSql } from "../../base/version-rank.js";
+
+export function decideCandidateByAgent(
+  db: DatabaseSync,
+  id: string,
+  decision: {
+    status: "accepted" | "rejected";
+    at: string;
+    knowledgeId: string | null;
+    reason: string;
+    requestId: string;
+  },
+): void {
+  db.prepare(
+    `UPDATE knowledge_candidates
+     SET status = ?, decided_at = ?, knowledge_id = ?, reviewed_by = 'agent', review_reason = ?, review_request_id = ?
+     WHERE id = ?`,
+  ).run(decision.status, decision.at, decision.knowledgeId, decision.reason, decision.requestId, id);
+}
+
+/** Puts a decided candidate back to proposed. */
+export function reproposeCandidate(db: DatabaseSync, id: string, now: string): void {
+  db.prepare(
+    `UPDATE knowledge_candidates
+     SET status = 'proposed', decided_at = ${advancedAtSql("knowledge_candidates", "@now")},
+         knowledge_id = NULL, reviewed_by = NULL, review_reason = NULL, review_request_id = NULL
+     WHERE id = ?`,
+  ).run({ now }, id);
+}
diff --git a/packages/storage/src/knowledge/knowledge-candidate-pages.ts b/packages/storage/src/knowledge/knowledge-candidate-pages.ts
index 8b34eeec1..efe1ab207 100644
--- a/packages/storage/src/knowledge/knowledge-candidate-pages.ts
+++ b/packages/storage/src/knowledge/knowledge-candidate-pages.ts
@@ -10 +10 @@ import {
-import type { CandidateRow } from "./knowledge-candidates.js";
+import type { CandidateRow } from "./queries/knowledge-candidate-rows.js";
diff --git a/packages/storage/src/knowledge/knowledge-candidates.ts b/packages/storage/src/knowledge/knowledge-candidates.ts
index debff94a9..94fdbd05a 100644
--- a/packages/storage/src/knowledge/knowledge-candidates.ts
+++ b/packages/storage/src/knowledge/knowledge-candidates.ts
@@ -13 +12,0 @@ import type {
-  ExistingKnowledge,
@@ -24 +22,0 @@ import type {
-  KnowledgeCandidateStatus,
@@ -28 +25,0 @@ import type {
-  ReviewActor,
@@ -50 +47 @@ import {
-import { nowIso, truncateAtCodeUnitLimit, sliceWholeCharacters } from "@work-intelligence/shared";
+import { nowIso, truncateAtCodeUnitLimit } from "@work-intelligence/shared";
@@ -68,0 +66,14 @@ import {
+import {
+  CANDIDATE_SELECT,
+  liveSourceIds,
+  parseList,
+  sourceBlocksAcceptance,
+  toCandidate,
+  type CandidateRow,
+} from "./queries/knowledge-candidate-rows.js";
+import {
+  capExistingKnowledge,
+  EXISTING_KNOWLEDGE_CHAR_CAP,
+  loadExistingKnowledge,
+  loadProposedKnowledge,
+} from "./queries/existing-knowledge.js";
@@ -78,10 +88,0 @@ const MAX_SOURCE_SESSIONS = 10;
-const EXISTING_KNOWLEDGE_LIMITS = { active: 300, archived: 100, rejected: 50, proposed: 30 } as const;
-const KNOWLEDGE_TITLES = { index: "idx_knowledge_project_status_updated_walk", order: "updated_at" } as const;
-const PENDING_CANDIDATE_TITLES = { index: "idx_knowledge_candidates_project_status", order: "created_at" } as const;
-const DECIDED_CANDIDATE_TITLES = {
-  index: "idx_knowledge_candidates_project_status_decided",
-  order: "decided_at",
-} as const;
-const EXISTING_KNOWLEDGE_CHAR_CAP = 12_000;
-const EXISTING_TITLE_LIMIT = 120;
-const EXISTING_STATUS_ORDER: readonly ExistingKnowledgeStatus[] = ["active", "archived", "rejected", "proposed"];
@@ -131,49 +131,0 @@ type SourceSessionRow = {
-type TitleRow = { kind: KnowledgeKind; title: string };
-/** Where one status's titles live and the time its index orders them by (migrations 47 and 49). */
-interface TitleSource {
-  index:
-    | "idx_knowledge_project_status_updated_walk"
-    | "idx_knowledge_candidates_project_status"
-    | "idx_knowledge_candidates_project_status_decided";
-  order: "updated_at" | "created_at" | "decided_at";
-}
-type ExistingKnowledgeStatus = keyof ExistingKnowledge;
-interface ExistingKnowledgeEntry {
-  status: ExistingKnowledgeStatus;
-  kind: KnowledgeKind;
-  title: string;
-}
-
-export type CandidateRow = {
-  id: string;
-  request_id: string;
-  project_id: string;
-  project_name: string | null;
-  session_id: string | null;
-  session_title: string | null;
-  kind: KnowledgeKind;
-  title: string;
-  body: string;
-  tags_json: string;
-  references_json: string;
-  applies_to_json: string;
-  rationale: string;
-  status: KnowledgeCandidateStatus;
-  knowledge_id: string | null;
-  created_at: string;
-  decided_at: string | null;
-  overlaps_json: string | null;
-  reviewed_by: ReviewActor | null;
-  review_reason: string | null;
-  review_request_id: string | null;
-};
-
-function parseList(value: string | null): string[] {
-  try {
-    const parsed: unknown = JSON.parse(value ?? "[]");
-    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
-  } catch {
-    return [];
-  }
-}
-
@@ -207,26 +158,0 @@ function nextField(next: NextRequest | undefined): { next: NextRequest } | Recor
-export function toCandidate(row: CandidateRow): KnowledgeCandidate {
-  return {
-    id: row.id,
-    requestId: row.request_id,
-    projectId: row.project_id,
-    ...(row.project_name ? { projectName: row.project_name } : {}),
-    ...(row.session_id ? { sessionId: row.session_id } : {}),
-    ...(row.session_title ? { sessionTitle: row.session_title } : {}),
-    kind: row.kind,
-    title: row.title,
-    body: row.body,
-    tags: parseList(row.tags_json),
-    references: parseList(row.references_json),
-    appliesTo: parseList(row.applies_to_json),
-    rationale: row.rationale,
-    status: row.status,
-    ...(row.knowledge_id ? { knowledgeId: row.knowledge_id } : {}),
-    createdAt: row.created_at,
-    // A decision an Agent's review took back leaves its time in the row, which the version comparison of an import reads.
-    ...(row.status !== "proposed" && row.decided_at ? { decidedAt: row.decided_at } : {}),
-    ...(row.status !== "proposed" ? { reviewedBy: row.reviewed_by ?? "user" } : {}),
-    ...(row.review_reason ? { reviewReason: row.review_reason } : {}),
-    ...(row.review_request_id ? { reviewRequestId: row.review_request_id } : {}),
-  };
-}
-
@@ -387,123 +312,0 @@ function fitSession(session: KnowledgeCandidateSourceSession, room: number): Kno
-export function loadExistingKnowledge(
-  db: DatabaseSync,
-  projectId: string,
-): { entries: ExistingKnowledgeEntry[]; omitted: number } {
-  const groups = [
-    { status: "active", ...loadTitles(db, projectId, KNOWLEDGE_TITLES, "active", EXISTING_KNOWLEDGE_LIMITS.active) },
-    {
-      status: "archived",
-      ...loadTitles(db, projectId, KNOWLEDGE_TITLES, "archived", EXISTING_KNOWLEDGE_LIMITS.archived),
-    },
-    {
-      status: "rejected",
-      ...loadTitles(db, projectId, DECIDED_CANDIDATE_TITLES, "rejected", EXISTING_KNOWLEDGE_LIMITS.rejected),
-    },
-  ] as const;
-  return {
-    entries: groups.flatMap(({ status, rows }) => rows.map((row) => toEntry(status, row))),
-    omitted: groups.reduce((sum, { omitted }) => sum + omitted, 0),
-  };
-}
-
-/** Drops repeated titles per status and kind, shortens them, and orders them for fitting: the strongest duplicate guards first. */
-function prepareExistingKnowledge(entries: readonly ExistingKnowledgeEntry[]): ExistingKnowledgeEntry[] {
-  const seen = new Set<string>();
-  const unique = entries.filter((entry) => {
-    const key = JSON.stringify([entry.status, entry.kind, entry.title]);
-    if (seen.has(key)) return false;
-    seen.add(key);
-    return true;
-  });
-  return [...EXISTING_STATUS_ORDER]
-    .reverse()
-    .flatMap((status) =>
-      unique
-        .filter((entry) => entry.status === status)
-        .map((entry) => ({ ...entry, title: shortenTitle(entry.title) })),
-    );
-}
-
-function groupExistingKnowledge(entries: readonly ExistingKnowledgeEntry[]): ExistingKnowledge {
-  const grouped: ExistingKnowledge = {};
-  for (const status of EXISTING_STATUS_ORDER) {
-    for (const entry of entries) {
-      if (entry.status !== status) continue;
-      const kinds = (grouped[status] ??= {});
-      (kinds[entry.kind] ??= []).push(entry.title);
-    }
-  }
-  return grouped;
-}
-
-/** The grouped shape with empty titles: what the group and kind keys cost, whichever titles are kept. */
-function reserveExistingKnowledge(entries: readonly ExistingKnowledgeEntry[]): ExistingKnowledge {
-  const reserved: ExistingKnowledge = {};
-  for (const { status, kind } of entries) (reserved[status] ??= {})[kind] = [""];
-  return reserved;
-}
-
-function existingKnowledgeWeight(entry: ExistingKnowledgeEntry): number {
-  return JSON.stringify(entry.title).length + 1;
-}
-
-/**
- * The grouped titles within `characters` (the candidate handoff's `EXISTING_KNOWLEDGE_CHAR_CAP` unless given), strongest
- * duplicate guards first, and how many were left out.
- */
-export function capExistingKnowledge(
-  entries: readonly ExistingKnowledgeEntry[],
-  omitted: number,
-  characters: number = EXISTING_KNOWLEDGE_CHAR_CAP,
-): { existingKnowledge: ExistingKnowledge; omitted: number } {
-  const prepared = prepareExistingKnowledge(entries);
-  let remaining = characters - JSON.stringify(reserveExistingKnowledge(prepared)).length;
-  const kept = prepared.filter((entry) => (remaining -= existingKnowledgeWeight(entry)) >= 0);
-  return { existingKnowledge: groupExistingKnowledge(kept), omitted: omitted + prepared.length - kept.length };
-}
-
-function toEntry(status: ExistingKnowledgeStatus, row: TitleRow): ExistingKnowledgeEntry {
-  return { status, kind: row.kind, title: row.title };
-}
-
-function shortenTitle(title: string): string {
-  return sliceWholeCharacters(title, 0, EXISTING_TITLE_LIMIT);
-}
-
-/**
- * The newest titles of one status, read in the order of the source's (project, status, time, id) index so the read stops
- * at the limit. The rest are counted only when the page is full, on that index's (project, status) prefix.
- */
-function loadTitles(
-  db: DatabaseSync,
-  projectId: string,
-  source: TitleSource,
-  status: string,
-  limit: number,
-): { rows: TitleRow[]; omitted: number } {
-  const rows = db
-    .prepare(
-      `SELECT t.kind, t.title FROM ${throughIndex(source.index, "t")} WHERE t.project_id = ? AND t.status = ?
-       ORDER BY t.${source.order} DESC, t.id DESC LIMIT ?`,
-    )
-    .all(projectId, status, limit) as TitleRow[];
-  if (rows.length < limit) return { rows, omitted: 0 };
-  const { count } = db
-    .prepare(`SELECT COUNT(*) AS count FROM ${throughIndex(source.index, "t")} WHERE t.project_id = ? AND t.status = ?`)
-    .get(projectId, status) as { count: number };
-  return { rows, omitted: count - rows.length };
-}
-
-function loadProposedKnowledge(
-  db: DatabaseSync,
-  projectId: string,
-): { entries: ExistingKnowledgeEntry[]; omitted: number } {
-  const { rows, omitted } = loadTitles(
-    db,
-    projectId,
-    PENDING_CANDIDATE_TITLES,
-    "proposed",
-    EXISTING_KNOWLEDGE_LIMITS.proposed,
-  );
-  return { entries: rows.map((row) => toEntry("proposed", row)), omitted };
-}
-
@@ -527,29 +329,0 @@ function trackedOpenRequestsSql(given: boolean): string {
-export const CANDIDATE_SELECT = `SELECT c.*, p.name AS project_name, s.title AS session_title
-  FROM knowledge_candidates c
-  JOIN projects p ON p.id = c.project_id
-  LEFT JOIN sessions s ON s.id = c.session_id`;
-
-/**
- * The Sessions among `ids` a candidate may be stored or accepted from: stored, not void, and of the project. Read it in
- * the transaction that writes. One primary-key seek per distinct id.
- */
-function liveSourceIds(db: DatabaseSync, projectId: string, ids: readonly (string | undefined)[]): Set<string> {
-  const live = db.prepare(
-    `SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
-     WHERE s.id = ? AND s.project_id = ? AND s.voided_at IS NULL`,
-  );
-  return new Set([...new Set(ids)].filter((id): id is string => id !== undefined && !!live.get(id, projectId)));
-}
-
-/**
- * Whether a candidate's source stops it being accepted: it names a Session that is not live. One whose source was
- * permanently deleted names none and is still accepted. Both accept paths, by hand and by Agent review, ask this.
- */
-export function sourceBlocksAcceptance(
-  db: DatabaseSync,
-  projectId: string,
-  sessionId: string | null | undefined,
-): boolean {
-  return !!sessionId && !liveSourceIds(db, projectId, [sessionId]).size;
-}
-
diff --git a/packages/storage/src/knowledge/knowledge-service.ts b/packages/storage/src/knowledge/knowledge-service.ts
index c7adf6153..ab7747709 100644
--- a/packages/storage/src/knowledge/knowledge-service.ts
+++ b/packages/storage/src/knowledge/knowledge-service.ts
@@ -104,0 +105,7 @@ import { writeFor } from "../base/observation-stamp.js";
+import {
+  CONVENTION_WITHDRAWN_WARNING,
+  type InDoubtKnowledge,
+  type InDoubtResult,
+  type StalenessSubject,
+  type WithdrawnConfirmation,
+} from "./queries/in-doubt-knowledge.js";
@@ -113,5 +119,0 @@ export interface KnowledgeFeedbackResult {
-export interface WithdrawnConfirmation {
-  knowledge: KnowledgeRecord;
-  withdrawn: boolean;
-}
-
@@ -129,20 +130,0 @@ export type KnowledgeCursorQueryResult =
-type StalenessSubject = Pick<
-  KnowledgeRecord,
-  "id" | "projectId" | "appliesTo" | "createdAt" | "lastConfirmedAt" | "lastConfirmedSessionId" | "sessionId"
->;
-
-export type InDoubtKnowledge = StalenessSubject &
-  Pick<KnowledgeRecord, "projectName" | "title" | "updatedAt" | "review" | "possiblyStale"> & {
-    /** Every Session `possiblyStale.sessionCount` counts, each as `<id>@<completed>`. */
-    laterSessions?: readonly string[];
-    /** The comparison with later Sessions ran out of budget even for this record alone. */
-    stalenessUnchecked?: true;
-  };
-
-export interface InDoubtResult {
-  items: InDoubtKnowledge[];
-  available: number;
-  /** Knowledge whose staleness was not computed: the comparison budget ran out. */
-  unchecked: number;
-}
-
@@ -203,3 +184,0 @@ const ACTIVE_SUCCESSOR_SQL = (alias: string) => `SELECT 1 FROM ${throughIndex("i
-export const CONVENTION_WITHDRAWN_WARNING =
-  "This Knowledge was a user-confirmed project convention and this change withdrew it. Tell the user; they can confirm it again in the Web UI.";
-
diff --git a/packages/storage/src/knowledge/queries/existing-knowledge.ts b/packages/storage/src/knowledge/queries/existing-knowledge.ts
new file mode 100644
index 000000000..7ead9bbac
--- /dev/null
+++ b/packages/storage/src/knowledge/queries/existing-knowledge.ts
@@ -0,0 +1,154 @@
+import type { DatabaseSync } from "node:sqlite";
+import type { ExistingKnowledge, KnowledgeKind } from "@work-intelligence/core";
+import { sliceWholeCharacters } from "@work-intelligence/shared";
+import { throughIndex } from "../../base/database-schema.js";
+
+const EXISTING_KNOWLEDGE_LIMITS = { active: 300, archived: 100, rejected: 50, proposed: 30 } as const;
+const KNOWLEDGE_TITLES = { index: "idx_knowledge_project_status_updated_walk", order: "updated_at" } as const;
+const PENDING_CANDIDATE_TITLES = { index: "idx_knowledge_candidates_project_status", order: "created_at" } as const;
+const DECIDED_CANDIDATE_TITLES = {
+  index: "idx_knowledge_candidates_project_status_decided",
+  order: "decided_at",
+} as const;
+export const EXISTING_KNOWLEDGE_CHAR_CAP = 12_000;
+const EXISTING_TITLE_LIMIT = 120;
+const EXISTING_STATUS_ORDER: readonly ExistingKnowledgeStatus[] = ["active", "archived", "rejected", "proposed"];
+
+type TitleRow = { kind: KnowledgeKind; title: string };
+/** Where one status's titles live and the time its index orders them by (migrations 47 and 49). */
+interface TitleSource {
+  index:
+    | "idx_knowledge_project_status_updated_walk"
+    | "idx_knowledge_candidates_project_status"
+    | "idx_knowledge_candidates_project_status_decided";
+  order: "updated_at" | "created_at" | "decided_at";
+}
+type ExistingKnowledgeStatus = keyof ExistingKnowledge;
+interface ExistingKnowledgeEntry {
+  status: ExistingKnowledgeStatus;
+  kind: KnowledgeKind;
+  title: string;
+}
+
+export function loadExistingKnowledge(
+  db: DatabaseSync,
+  projectId: string,
+): { entries: ExistingKnowledgeEntry[]; omitted: number } {
+  const groups = [
+    { status: "active", ...loadTitles(db, projectId, KNOWLEDGE_TITLES, "active", EXISTING_KNOWLEDGE_LIMITS.active) },
+    {
+      status: "archived",
+      ...loadTitles(db, projectId, KNOWLEDGE_TITLES, "archived", EXISTING_KNOWLEDGE_LIMITS.archived),
+    },
+    {
+      status: "rejected",
+      ...loadTitles(db, projectId, DECIDED_CANDIDATE_TITLES, "rejected", EXISTING_KNOWLEDGE_LIMITS.rejected),
+    },
+  ] as const;
+  return {
+    entries: groups.flatMap(({ status, rows }) => rows.map((row) => toEntry(status, row))),
+    omitted: groups.reduce((sum, { omitted }) => sum + omitted, 0),
+  };
+}
+
+/** Drops repeated titles per status and kind, shortens them, and orders them for fitting: the strongest duplicate guards first. */
+function prepareExistingKnowledge(entries: readonly ExistingKnowledgeEntry[]): ExistingKnowledgeEntry[] {
+  const seen = new Set<string>();
+  const unique = entries.filter((entry) => {
+    const key = JSON.stringify([entry.status, entry.kind, entry.title]);
+    if (seen.has(key)) return false;
+    seen.add(key);
+    return true;
+  });
+  return [...EXISTING_STATUS_ORDER]
+    .reverse()
+    .flatMap((status) =>
+      unique
+        .filter((entry) => entry.status === status)
+        .map((entry) => ({ ...entry, title: shortenTitle(entry.title) })),
+    );
+}
+
+function groupExistingKnowledge(entries: readonly ExistingKnowledgeEntry[]): ExistingKnowledge {
+  const grouped: ExistingKnowledge = {};
+  for (const status of EXISTING_STATUS_ORDER) {
+    for (const entry of entries) {
+      if (entry.status !== status) continue;
+      const kinds = (grouped[status] ??= {});
+      (kinds[entry.kind] ??= []).push(entry.title);
+    }
+  }
+  return grouped;
+}
+
+/** The grouped shape with empty titles: what the group and kind keys cost, whichever titles are kept. */
+function reserveExistingKnowledge(entries: readonly ExistingKnowledgeEntry[]): ExistingKnowledge {
+  const reserved: ExistingKnowledge = {};
+  for (const { status, kind } of entries) (reserved[status] ??= {})[kind] = [""];
+  return reserved;
+}
+
+function existingKnowledgeWeight(entry: ExistingKnowledgeEntry): number {
+  return JSON.stringify(entry.title).length + 1;
+}
+
+/**
+ * The grouped titles within `characters` (the candidate handoff's `EXISTING_KNOWLEDGE_CHAR_CAP` unless given), strongest
+ * duplicate guards first, and how many were left out.
+ */
+export function capExistingKnowledge(
+  entries: readonly ExistingKnowledgeEntry[],
+  omitted: number,
+  characters: number = EXISTING_KNOWLEDGE_CHAR_CAP,
+): { existingKnowledge: ExistingKnowledge; omitted: number } {
+  const prepared = prepareExistingKnowledge(entries);
+  let remaining = characters - JSON.stringify(reserveExistingKnowledge(prepared)).length;
+  const kept = prepared.filter((entry) => (remaining -= existingKnowledgeWeight(entry)) >= 0);
+  return { existingKnowledge: groupExistingKnowledge(kept), omitted: omitted + prepared.length - kept.length };
+}
+
+function toEntry(status: ExistingKnowledgeStatus, row: TitleRow): ExistingKnowledgeEntry {
+  return { status, kind: row.kind, title: row.title };
+}
+
+function shortenTitle(title: string): string {
+  return sliceWholeCharacters(title, 0, EXISTING_TITLE_LIMIT);
+}
+
+/**
+ * The newest titles of one status, read in the order of the source's (project, status, time, id) index so the read stops
+ * at the limit. The rest are counted only when the page is full, on that index's (project, status) prefix.
+ */
+function loadTitles(
+  db: DatabaseSync,
+  projectId: string,
+  source: TitleSource,
+  status: string,
+  limit: number,
+): { rows: TitleRow[]; omitted: number } {
+  const rows = db
+    .prepare(
+      `SELECT t.kind, t.title FROM ${throughIndex(source.index, "t")} WHERE t.project_id = ? AND t.status = ?
+       ORDER BY t.${source.order} DESC, t.id DESC LIMIT ?`,
+    )
+    .all(projectId, status, limit) as TitleRow[];
+  if (rows.length < limit) return { rows, omitted: 0 };
+  const { count } = db
+    .prepare(`SELECT COUNT(*) AS count FROM ${throughIndex(source.index, "t")} WHERE t.project_id = ? AND t.status = ?`)
+    .get(projectId, status) as { count: number };
+  return { rows, omitted: count - rows.length };
+}
+
+export function loadProposedKnowledge(
+  db: DatabaseSync,
+  projectId: string,
+): { entries: ExistingKnowledgeEntry[]; omitted: number } {
+  const { rows, omitted } = loadTitles(
+    db,
+    projectId,
+    PENDING_CANDIDATE_TITLES,
+    "proposed",
+    EXISTING_KNOWLEDGE_LIMITS.proposed,
+  );
+  return { entries: rows.map((row) => toEntry("proposed", row)), omitted };
+}
diff --git a/packages/storage/src/knowledge/queries/in-doubt-knowledge.ts b/packages/storage/src/knowledge/queries/in-doubt-knowledge.ts
new file mode 100644
index 000000000..06e4f0af1
--- /dev/null
+++ b/packages/storage/src/knowledge/queries/in-doubt-knowledge.ts
@@ -0,0 +1,29 @@
+import type { KnowledgeRecord } from "@work-intelligence/core";
+
+export const CONVENTION_WITHDRAWN_WARNING =
+  "This Knowledge was a user-confirmed project convention and this change withdrew it. Tell the user; they can confirm it again in the Web UI.";
+
+export interface WithdrawnConfirmation {
+  knowledge: KnowledgeRecord;
+  withdrawn: boolean;
+}
+
+export type StalenessSubject = Pick<
+  KnowledgeRecord,
+  "id" | "projectId" | "appliesTo" | "createdAt" | "lastConfirmedAt" | "lastConfirmedSessionId" | "sessionId"
+>;
+
+export type InDoubtKnowledge = StalenessSubject &
+  Pick<KnowledgeRecord, "projectName" | "title" | "updatedAt" | "review" | "possiblyStale"> & {
+    /** Every Session `possiblyStale.sessionCount` counts, each as `<id>@<completed>`. */
+    laterSessions?: readonly string[];
+    /** The comparison with later Sessions ran out of budget even for this record alone. */
+    stalenessUnchecked?: true;
+  };
+
+export interface InDoubtResult {
+  items: InDoubtKnowledge[];
+  available: number;
+  /** Knowledge whose staleness was not computed: the comparison budget ran out. */
+  unchecked: number;
+}
diff --git a/packages/storage/src/knowledge/queries/knowledge-candidate-rows.ts b/packages/storage/src/knowledge/queries/knowledge-candidate-rows.ts
new file mode 100644
index 000000000..5146ccd4b
--- /dev/null
+++ b/packages/storage/src/knowledge/queries/knowledge-candidate-rows.ts
@@ -0,0 +1,103 @@
+import type { DatabaseSync } from "node:sqlite";
+import type { KnowledgeCandidate, KnowledgeCandidateStatus, KnowledgeKind, ReviewActor } from "@work-intelligence/core";
+import { throughIndex } from "../../base/database-schema.js";
+
+export type CandidateRow = {
+  id: string;
+  request_id: string;
+  project_id: string;
+  project_name: string | null;
+  session_id: string | null;
+  session_title: string | null;
+  kind: KnowledgeKind;
+  title: string;
+  body: string;
+  tags_json: string;
+  references_json: string;
+  applies_to_json: string;
+  rationale: string;
+  status: KnowledgeCandidateStatus;
+  knowledge_id: string | null;
+  created_at: string;
+  decided_at: string | null;
+  overlaps_json: string | null;
+  reviewed_by: ReviewActor | null;
+  review_reason: string | null;
+  review_request_id: string | null;
+};
+
+export function parseList(value: string | null): string[] {
+  try {
+    const parsed: unknown = JSON.parse(value ?? "[]");
+    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
+  } catch {
+    return [];
+  }
+}
+
+export function toCandidate(row: CandidateRow): KnowledgeCandidate {
+  return {
+    id: row.id,
+    requestId: row.request_id,
+    projectId: row.project_id,
+    ...(row.project_name ? { projectName: row.project_name } : {}),
+    ...(row.session_id ? { sessionId: row.session_id } : {}),
+    ...(row.session_title ? { sessionTitle: row.session_title } : {}),
+    kind: row.kind,
+    title: row.title,
+    body: row.body,
+    tags: parseList(row.tags_json),
+    references: parseList(row.references_json),
+    appliesTo: parseList(row.applies_to_json),
+    rationale: row.rationale,
+    status: row.status,
+    ...(row.knowledge_id ? { knowledgeId: row.knowledge_id } : {}),
+    createdAt: row.created_at,
+    // A decision an Agent's review took back leaves its time in the row, which the version comparison of an import reads.
+    ...(row.status !== "proposed" && row.decided_at ? { decidedAt: row.decided_at } : {}),
+    ...(row.status !== "proposed" ? { reviewedBy: row.reviewed_by ?? "user" } : {}),
+    ...(row.review_reason ? { reviewReason: row.review_reason } : {}),
+    ...(row.review_request_id ? { reviewRequestId: row.review_request_id } : {}),
+  };
+}
+
+export const CANDIDATE_SELECT = `SELECT c.*, p.name AS project_name, s.title AS session_title
+  FROM knowledge_candidates c
+  JOIN projects p ON p.id = c.project_id
+  LEFT JOIN sessions s ON s.id = c.session_id`;
+
+export function readCandidates(db: DatabaseSync, projectId: string, ids: readonly string[]): CandidateRow[] {
+  if (ids.length === 0) return [];
+  return db
+    .prepare(`${CANDIDATE_SELECT} WHERE c.project_id = ? AND c.id IN (SELECT value FROM json_each(?))`)
+    .all(projectId, JSON.stringify(ids)) as CandidateRow[];
+}
+
+export function readCandidate(db: DatabaseSync, projectId: string, id: string): CandidateRow | undefined {
+  return db.prepare(`${CANDIDATE_SELECT} WHERE c.id = ? AND c.project_id = ?`).get(id, projectId) as
+    CandidateRow | undefined;
+}
+
+/**
+ * The Sessions among `ids` a candidate may be stored or accepted from: stored, not void, and of the project. Read it in
+ * the transaction that writes. One primary-key seek per distinct id.
+ */
+export function liveSourceIds(db: DatabaseSync, projectId: string, ids: readonly (string | undefined)[]): Set<string> {
+  const live = db.prepare(
+    `SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
+     WHERE s.id = ? AND s.project_id = ? AND s.voided_at IS NULL`,
+  );
+  return new Set([...new Set(ids)].filter((id): id is string => id !== undefined && !!live.get(id, projectId)));
+}
+
+/**
+ * Whether a candidate's source stops it being accepted: it names a Session that is not live. One whose source was
+ * permanently deleted names none and is still accepted. Both accept paths, by hand and by Agent review, ask this.
+ */
+export function sourceBlocksAcceptance(
+  db: DatabaseSync,
+  projectId: string,
+  sessionId: string | null | undefined,
+): boolean {
+  return !!sessionId && !liveSourceIds(db, projectId, [sessionId]).size;
+}
diff --git a/packages/storage/src/knowledge/queries/knowledge-review-reads.ts b/packages/storage/src/knowledge/queries/knowledge-review-reads.ts
new file mode 100644
index 000000000..994831272
--- /dev/null
+++ b/packages/storage/src/knowledge/queries/knowledge-review-reads.ts
@@ -0,0 +1,122 @@
+/** What an Agent review reads of Knowledge and its candidates. A review passes what it leaves out as `except` (SQL). */
+import type { DatabaseSync } from "node:sqlite";
+import type { KnowledgeStatus } from "@work-intelligence/core";
+import { throughIndex } from "../../base/database-schema.js";
+import { byIdList } from "../../base/query/single-candidate.js";
+import { knowledgeColumns, type KnowledgeRow } from "../../work-record/queries/session-record-codecs.js";
+import type { CandidateRow } from "./knowledge-candidate-rows.js";
+
+/** One project's (`projectRef`) proposed candidates, under `c`. */
+const PROPOSED_CANDIDATES_SQL = (
+  projectRef: string,
+) => `FROM ${throughIndex("idx_knowledge_candidates_project_status", "c")}
+        WHERE c.project_id = ${projectRef} AND c.status = 'proposed'`;
+
+/** How many proposed candidates one project has: its entries of the (project, status) index. */
+export function proposedCandidateCountSql(projectRef: string): string {
+  return `(SELECT COUNT(*) ${PROPOSED_CANDIDATES_SQL(projectRef)})`;
+}
+
+/** Joins the candidate `idRef` names in `projectRef` by its key, and keeps it while proposed. Ends in a WHERE clause. */
+export function joinProposedCandidateSql(idRef: string, projectRef: string): string {
+  return `CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_candidates_1", "c")}
+          ON c.id = ${idRef} AND c.project_id = ${projectRef}
+        WHERE c.status = 'proposed'`;
+}
+
+/** The project of the Knowledge `idRef` names, NULL when it is gone. */
+export function KNOWLEDGE_PROJECT_SQL(idRef: string): string {
+  return `(SELECT k.project_id FROM knowledge k WHERE k.id = ${idRef})`;
+}
+
+/** One project's proposed candidates in creation order, at most `limit`. */
+export function readProposedCandidates(
+  db: DatabaseSync,
+  projectId: string,
+  limit: number,
+  except: string,
+): CandidateRow[] {
+  return db
+    .prepare(
+      `SELECT c.*, NULL AS project_name, NULL AS session_title ${PROPOSED_CANDIDATES_SQL("?")} ${except}
+       ORDER BY c.created_at ASC, c.id ASC LIMIT ?`,
+    )
+    .all(projectId, limit) as CandidateRow[];
+}
+
+/** Who decided a candidate, and what the decision made. */
+export function readCandidateReview(
+  db: DatabaseSync,
+  projectId: string,
+  id: string,
+): { reviewed_by: string | null; knowledge_id: string | null; review_request_id: string | null } | undefined {
+  return db
+    .prepare(
+      "SELECT reviewed_by, knowledge_id, review_request_id FROM knowledge_candidates WHERE id = ? AND project_id = ?",
+    )
+    .get(id, projectId) as
+    { reviewed_by: string | null; knowledge_id: string | null; review_request_id: string | null } | undefined;
+}
+
+export function readKnowledgeStatus(
+  db: DatabaseSync,
+  projectId: string,
+  id: string,
+): { id: string; status: KnowledgeStatus } | undefined {
+  return db.prepare("SELECT id, status FROM knowledge WHERE id = ? AND project_id = ?").get(id, projectId) as
+    { id: string; status: KnowledgeStatus } | undefined;
+}
+
+/**
+ * One primary-key seek per ID and one for its project, in a fixed order. Written as `k.id IN (...) AND k.project_id = ?`, the planner walked
+ * the whole project's Knowledge through a project index on a file without statistics, and scanned the table when the
+ * statistics claimed one row per table.
+ */
+export function readKnowledgeRows(
+  db: DatabaseSync,
+  projectId: string | undefined,
+  ids: readonly string[],
+): KnowledgeRow[] {
+  if (ids.length === 0) return [];
+  return db
+    .prepare(
+      `SELECT ${knowledgeColumns("k", ["change_seq"])}, p.name AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
+       CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = k.project_id
+       ${projectId ? "WHERE k.project_id = ?" : ""}`,
+    )
+    .all(JSON.stringify([...new Set(ids)]), ...(projectId ? [projectId] : [])) as KnowledgeRow[];
+}
+
+/** The same seeks in creation order; the sort is over `ids` only. */
+export function readKnowledgeInCreationOrder(db: DatabaseSync, ids: readonly string[], except: string): KnowledgeRow[] {
+  if (ids.length === 0) return [];
+  return db
+    .prepare(
+      `SELECT ${knowledgeColumns("k")}, p.name AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
+       CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = k.project_id
+       WHERE TRUE ${except}
+       ORDER BY k.created_at ASC, k.id ASC`,
+    )
+    .all(JSON.stringify(ids)) as KnowledgeRow[];
+}
+
+/** When each page of `slugs` in `projectIds` was last saved. */
+export function readPagesSavedAt(
+  db: DatabaseSync,
+  projectIds: readonly string[],
+  slugs: readonly string[],
+): Array<{ project_id: string; slug: string; saved_at: string }> {
+  if (slugs.length === 0) return [];
+  return db
+    .prepare(
+      `SELECT kp.project_id AS project_id, kp.slug AS slug, MAX(v.created_at) AS saved_at
+         FROM knowledge_page_versions v JOIN knowledge_pages kp ON kp.id = v.page_id
+         WHERE kp.project_id IN (SELECT value FROM json_each(?)) AND kp.slug IN (SELECT value FROM json_each(?))
+         GROUP BY kp.project_id, kp.slug`,
+    )
+    .all(JSON.stringify(projectIds), JSON.stringify(slugs)) as Array<{
+    project_id: string;
+    slug: string;
+    saved_at: string;
+  }>;
+}
diff --git a/tests/storage/version-rank-scan.test.ts b/tests/storage/version-rank-scan.test.ts
index 80e9c02e6..06673057d 100644
--- a/tests/storage/version-rank-scan.test.ts
+++ b/tests/storage/version-rank-scan.test.ts
@@ -53,4 +52,0 @@ const LEDGER: Record<string, Classification[]> = {
-  "follow-up/agent-review-service.ts knowledge_candidates status": [
-    advances("overturn candidate"),
-    now("submit verdicts"),
-  ],
@@ -65,0 +62,4 @@ const LEDGER: Record<string, Classification[]> = {
+  "knowledge/commands/knowledge-candidate-review.ts knowledge_candidates status": [
+    now("submit verdicts"),
+    advances("overturn candidate"),
+  ],
```

## 6. `packages/core/src/index.ts`

可以拆，對外型別不變。5,483 行變成 33 行，693 個宣告移到 `contracts/`：

| 檔案 | 行數 |
|---|---:|
| work-record | 1,611 |
| knowledge | 1,345 |
| follow-up | 850 |
| reporting | 591 |
| platform | 544 |
| shared | 325 |
| insight | 317 |

新檔之間沒有執行期匯入。建置、core 測試、全專案型別檢查、lint、未使用匯出、格式都通過。

**證明方法**是比對新舊兩份的三樣東西：

| 比對 | 舊 | 新 |
|---|---:|---:|
| 型別檢查器看到的匯出名稱與種類 | 947 | 947 |
| 產生的宣告文字（正規化後） | 949 | 949 |
| 執行期匯出值（深度相等） | 215 | 215 |

差異為 0。把一個欄位改成可省略（`title?:`）後，比對回報 `text KnowledgeRecord` 並以 1 結束，所以它抓得到差異。

## 7. 結論與推估

| 順序 | 工作 | 平行寬度 | 天（推論） |
|---|---|---:|---:|
| 1 | 工具＋搬移＋清單，一個 PR | 1 | 1 |
| 2 | 定介面：work-record/queries、base 常數、拆六個跨領域檔 | 1 | 1 |
| 3 | 清單各卡 | 4（knowledge、follow-up、insight、reporting＋app） | 1–2 |
| 4 | `finalizeSession` 與其餘 `store.ts` | 1–2 | 1–2 |
| 5 | 清單收尾、完整驗證 | 1 | 1 |

關鍵路徑就是 1 → 2 → 3（最長的是 knowledge → work-record，54 句）→ 4 → 5。core 型別拆檔與它們無關，隨時可做。

**推算：** 示範卡清 25 筆花 15 分鐘，剩 290 筆約 11.6 張同大小的卡，也就是 2.9 小時的執行時間。其他卡的 JOIN 較多，乘 2–3 倍是 6–9 小時，四路平行約 2–3 小時。所以真正決定天數的是五個必須依序合併的關卡，以每關約一天計（審查與 CI 等待）。「每關一天」是假設，沒有量測；如果一天能合併兩關，總天數會更短。

**可以不做：**

- **把動態表名清到 0。** 33 筆中 21 筆在 platform 與 base，本來就要走訪所有表。保留並註記原因即可。
- **消除所有回呼。** 25 筆多半是組裝層注入，是合法的反向依賴做法。
- **拆掉 126 個轉呼叫方法。** 只有 484 行，拆了會改動對外介面。
- **另加 ESLint 規則。** 已定案不做，掃描已涵蓋。

## 四問

1. **是不是從根因處理？** 是。
   - 工具的根因是「假設檔案平放」，修的是路徑的寫法，不是替 `query/` 加例外。
   - 量測工具的根因是把版面寫死，改成用檔名找。
2. **同類的地方有沒有一起找過？** 有。
   - `grep -rhoE "\"(projector|query)\", \"[a-z-]+\.js\"" packages/storage/bench`：12 處、5 檔。
   - 分布在 `child.mjs`、`settle-projections.mjs`、`read-paths`、`upgrade-scale`、`session-paths`，全部改用同一個函式。其中 `read-paths` 沒有任何測試涵蓋。
   - `read-paths` 與 `session-paths` 修後實跑通過；`upgrade-scale` 只過了型別檢查與 lint，沒有實跑。
3. **能不能改成公式？** 邊界本身就是公式（見下）。模組尋找的不變式是「檔名在建置內恰好出現一次」。
   - 空（0 個）與重複（2 個以上）：丟出錯誤。
   - 單一：匯入。
   - 全部：目前 198 個檔名沒有重複。
   - 極大：成本隨檔案數線性增加。
4. **有沒有動測試？** 有，沒有放寬任何檢查。
   - 3 處位置或順序，因為檔案真的搬了：`page-anchors`、`query-contract-inventory`、`search-projection`。
   - 1 處還原被工具誤改的測試資料：`search-columns`。
   - 1 處登記換檔名，分類不變：`version-rank-scan`。
   - 新增 2 個掃描測試。
   - 既有的 2 個紅燈沒有動。

## 規則層級

| 規則 | 層級 | 不能往上的理由 |
|---|---|---|
| 匯入合法性（同領域 ∨ rank 較低且走公開介面） | 數學式 | — |
| 清單只減不增（目前 ⊆ 祖先的聯集） | 數學式（集合包含） | — |
| 模組名恰好出現一次 | 數學式（基數＝1） | — |
| core 型別不變（三個集合相等） | 數學式 | — |
| 檔案歸類 | 有序規則（依序取第一個有定義的值） | 領域是人的命名，無法從資料推出 |
| 表的歸屬 | 一般程式碼（對照表） | 同上 |
| 公開 SQL 文字的來源追蹤 | 演算法（語法樹走訪，與節點數成線性） | SQL 是拼接字串，要走訪才知道來源 |
| `finalizeSession` 的順序 | 一般程式碼；判斷部分可寫成 `??` 鏈 | 寫入有先後相依，不是單一算式 |

## 主張分級

| 主張 | 級別 | 證據 |
|---|---|---|
| 搬移可行，7 個紅燈可修 | 已驗證 | 六檔 228/228，型別、lint、格式重跑通過 |
| 基準有 2 個既有紅燈，由 6a60a7efc 引入 | 已驗證 | 該提交前 18/18，該提交 2 紅 |
| 寫死新路徑會弄壞跨版本比對 | 已驗證 | 重現 `Cannot find module` |
| core 對外型別不變 | 已驗證 | 三項比對差異 0，變異能被抓到 |
| 桌面與 standalone 可用巢狀 `dist` | 已驗證，限 Linux | 冒煙 25/25、打包通過 |
| 示範卡行為不變 | 部分驗證 | 只跑相關測試，沒跑完整 storage |
| 清單先落地會紅 39 次 | 已驗證 | 前後兩份清單的差集 |
| `finalizeSession` 的切法不改行為 | 推論 | 只讀程式碼，未試做 |
| 5–7 天、各卡行數 | 推論 | 由一張示範卡外推 |

## 反例嘗試

- **讀取方在公開文字旁邊自己多讀一欄：** 掃描會紅，已寫成測試。
- **把領域 SQL 藏進 base 資料夾：** 會紅，已寫成測試。
- **core 型別偷偷變寬：** 比對會紅。
- **新工具讀舊版面的建置：** 用檔名尋找能過，寫死路徑會失敗。

找到但沒有補的漏洞：

- `SESSION_COLUMN_SQL(alias, column)` 讓讀取方指定任意欄位，等於公開整張表。第 2 步定介面時應改成固定欄位的函式。
- 語句的外部表全部來自公開文字時，其中無法解析的片段不會列帳。
- `store.ts` 與 platform 的 SQL 不受判。

## 與前例的差異

| 前例 | 相同 | 不同 |
|---|---|---|
| [ArchUnit 的凍結規則](https://www.manning.com/preview/clean-applications-with-hexagonal-architecture/chapter-7)、[Flink 的用法](https://apache.googlesource.com/flink/+/refs/heads/master/flink-architecture-tests/) | 既有違規存檔，只能減少 | 這裡比對祖先版本，不能靠重新凍結放行 |
| [Packwerk](https://github.com/Shopify/packwerk/blob/main/USAGE.md) 與[其回顧](https://shopify.engineering/a-packwerk-retrospective) | 公開資料夾加待辦清單 | 這裡連 SQL 讀寫都查。回顧也提醒，有公開資料夾不等於介面設計得好 |
| [API Extractor](https://github.com/microsoft/rushstack/issues/5453)、[tsdiff](https://github.com/evrys/tsdiff) | 比對公開宣告 | 這裡是一次性證明，另加執行期值，不引入新依賴 |
| [純函式核心、外層寫入](https://www.destroyallsoftware.com/screencasts/catalog/functional-core-imperative-shell)、[ACM Queue 的討論](https://queue.acm.org/detail.cfm?id=3099561) | 先決定計畫再寫入 | 這裡的判斷必須在交易內讀取，不能整個移到交易外 |

## 前例搜尋紀錄

- 查詢：ArchUnit FreezingArchRule violation store existing violations only shrink｜領域：架構測試
- 查詢：Packwerk public API folder privacy dependency violations package_todo modular monolith lessons｜領域：模組化單體
- 查詢：API Extractor API report d.ts detect public type changes re-export split files｜領域：型別 API 相容
- 查詢：functional core imperative shell database transaction decide plan then apply writes after commit side effects｜領域：交易設計

## 未查

- Windows 與 macOS 的桌面打包。
- 修正 7 個紅燈後的完整 storage 套件；只重跑了相關六檔與全部靜態檢查。
- 示範卡的完整 storage 套件。
- web 測試、端對端測試、L 級規模測試。
- 等價比對只跑 W 級、以本基準的建置為對象，沒有跑 CI 固定的 3028c80aa。該指令在未搬移的對照上同樣以 1 結束，兩邊的非計時輸出相同。
- 既有 2 個紅燈該改測試還是改程式。6a60a7efc 把 Session 的比較改為看內容時間，測試的期望可能只是過時，需要該功能的作者判斷。
- 第四階段合併後的筆數；屆時清單要重算。
