# 素材重跑結果

產品退步 0、素材壞掉 12、README 過時 2、相同 21、沒跑 2

- **計數單位**：`docs/experiments/` 的 22 個資料夾加 15 支頂層腳本，共 37。`knowledge-health-analyzer.mjs` 是 health-probe 的模組，不另計。一個單位有多種結果時取最重的。
- **基準**：`3489c7ec`，Node 26.15.1。
- **修法**：12 份壞掉的素材，修法都在未追蹤複本上驗證過，沒有寫進儲存庫。
- **仍是紅的**：`exit-upgrade-writes` 的 `run-compare` 差異表缺 534 處，我沒有補。

## 總表

指令省略 `node docs/experiments/`。「→」後面是套修法後的結束碼。沒有 README 的腳本，與腳本自檢或已提交的結果檔比對。

### 素材壞掉（12）

| 資料夾 | 指令 | 結束碼 | 依據 |
|---|---|---|---|
| exit-request-revival | `run-product-cases.mjs --table knowledge_candidate --baseline` | 2 → 0 | `c3329928` 改了回傳，結案請求不再帶 `sessions`。修後 180 綠 0 紅 5 未涵蓋，同 baseline |
| 同上，其餘 12 次執行 | model、join、references、upgrade、mutants、product-references、其他 3 表的 cases、4 表的 sequences | 0 | README 數字也過時：product-references 122 綠（寫 90 綠 32 紅 1 未涵蓋）、upgrade 69 綠（寫 39 綠 3 未涵蓋）、mutants 57（寫 56，`5d73b839`）；前兩項出自 b3 的 `cf3dc2f6`、`031c93a4`、`cdf681b8`、`587286ce` |
| exit-upgrade-writes | `run-invariants.mjs --samples 31-38`、`39-46`；`run-prints.mjs`；`run-mutants.mjs` | 2 → 0 | `0ef33e22` 把 MCP 回條改成計數；`4e908562`（#706）規定沒有指紋的完成紀錄不算重播。修後依序 10、10、11、13 綠 |
| 同上 | `run-compare.mjs --old <v1.7.36>` | 1（未修） | 4 綠 1 紅，534 處沒有對應的 `differences.json` 列。抽看分類後都對得到刻意改動，未逐列確認 |
| 同上 | `run-transfer.mjs --old …` | 1 | 13 綠 2 紅，與 README 更新段相同。README 沒寫原因：`0f56cd81` 匯入補位置、`c6ecf0da` 移動已退場列 |
| 同上 | interrupt ×2、chains、roundtrip、readers、origins | 0 | 相同 |
| p20-record-refs | `run-inventory.mjs` | 1 → 0 | 欄位 493 → 498，新欄未登記：`0f56cd81` 3 欄、`409ee416` 1 欄、`030b7279` 1 欄 |
| 同上 | cases、sequences、writes、current-readers、mutants 1/4–4/4 | 0 | 相同 |
| retrieval-baseline | `runner.mjs` | 1 → 0 | P2：`reason` 改成 `reasons`，v1.7.36 已紅。P3、P5：`0f56cd81` 要求帶 `reviewToken`。30 題通過率 93%；C3、E4 沒過，與 v1.7.36 相同 |
| knowledge-health-probe | `--self-check` | 1 → 0 | `0bb052f5` 起產品拒絕還原已被取代的 Knowledge，v1.7.36 已紅。原版不帶 `--self-check` 時結束碼 0，但 lifecycle 植入只剩 10／60 |
| knowledge-reuse-attribution | `--self-check` | 1 → 0 | both、paths：bisect 到 `d277df9f`，被標記 contradicted 的 Knowledge 會前移，擠掉一筆只有 id 的指標。task：見「反例嘗試」 |
| outstanding-items-probe | `--self-check` | 1 → 0 | `c6ecf0da`（#718）讓清單位置唯一 |
| value-metrics-probe | `--self-check` | 1 → 0 | 同上 |
| related-query-probe | `<5000 筆合成庫> <輸出>` | 1 → 0 | `78590b59` 起 `walk_seq` 由資料庫指定。修後中位數 1.69 ms（5,000 筆）與 11.45 ms（50,000 筆），舊結果檔為 2.61 與 27.85；機器不同，只供參考 |
| retrieval-trust-probe | `--self-check` | 1 → 0 | `43dc7166` 拒絕開始晚於完成，v1.7.36 已紅 |
| task-path-replay | `--self-check` | 1 → 0 | `inferredKnowledge` 回傳形狀改變，`git log -S` 指向 `fcff4a2d` |
| standalone-distribution-spike | 直接執行 | 1 → 0 | `e9ab744a` 搬走 agent-setup 並改用 `launcher.js`；另缺 `engines`。原型在 Linux 也只殺父行程。修後 22 PASS |

### README 過時（2）

| 資料夾 | 指令 | 結束碼 | 依據 |
|---|---|---|---|
| exit-equal-instants | `run-product.mjs`；`run-model.mjs` | 1；0 | 14 綠 7 紅，README 寫 13 綠 8 紅。`0f56cd81` 讓 attention fingerprint 轉綠；`baseline.json` 已在 `46426db4` 更新 |
| exit-open-requests | model、index、consolidation、product-cases、mutants、preview、scope、product-sequences | 全 0 | README 的紅全轉綠：product-cases 159（寫 96 綠 60 紅 1 未涵蓋）、sequences 8（4 綠 4 紅）、preview 92（76 綠 16 紅）、scope 10（6 綠 4 紅）。出自上列 b3 四個提交 |

### 相同（21）

| 資料夾 | 指令 | 結束碼 | 依據 |
|---|---|---|---|
| exit-context-budget | 7 支 `--baseline` | 0 | receipts 6 紅、wide-ids 9 紅、blank-previews 2 紅，都是 baseline 已記的 |
| exit-nested-write | trees、flows；savepoints、mutants | 1、1；0、0 | 21 綠 2 紅、25 綠 1 紅，同 README「今天」欄 |
| exit-page-review | model、cases、sequences、mutants | 0 | 13、344、13、30 綠 |
| exit-e2e-flaky | `run.mjs` 各案例，含 store 版本 | 0 | 都如宣告。Firefox ×5 與別支並行時碰到 52 秒上限（結束碼 2），單獨跑 0 |
| p20-adjacency | 6 支 | 0 | 錯版 10/10 抓到 |
| p20-cold-replay | interleave、processes、measure | 0 | `processes.mjs --mutants` 並行時紅過 1 次，單獨 3 次都是 0 |
| p20-sqlite-diff | 6 支 | 0 | verify 25 項通過 |
| p20-wake-crash | verify、mutants、mixed-versions | 0 | 19 項、22/22；mixed-versions 的紅同 README |
| p26-file-history | 5 次執行 | 0 | 相同 |
| restore-location | reproduce、entries、`acceptance --baseline`；acceptance | 0；1 | 13 綠 15 紅，README 註明是未修的既知問題 |
| code-health-audit | perf-seed、inspect-row-counts、check-revision-triggers、perf-micro、perf-sqlprof | 0 | 能跑完，耗時不比 |
| agent-review-candidates、reading-budget-ab | selfcheck | 0 | 只比 selfcheck |
| knowledge-omitted-titles | precheck、selfcheck | 0 | 11972、33、5 三個筆數相同 |
| lifecycle-probe、staleness-replay、task-recall-gap | `--self-check` | 0 | 自檢通過 |
| related-work-candidates、window-distance、observed-rules | 直接執行 | 0 | 相同 |
| attention-query-probe | `<5000 筆合成庫> <輸出>` | 0 | 中位數 23.63 ms（舊 45.82），計畫 24 條（舊 21） |

### 沒跑（2）

| 資料夾 | 原因 |
|---|---|
| agent-runner | 會啟動付費模型 |
| knowledge-scope-conflict | run 與 selfcheck 都要模型 |

## 每個退步的最小反例

沒有產品退步，所以沒有反例。

## 每個壞掉的最小修法

下面的 diff 在 `3489c7ec` 上通過 `git apply --check`。`knowledge-reuse-attribution` 的部分是更新預期值，不是修介面，採用前請確認接受這個新行為。

<details><summary>完整 diff（15 個檔案）</summary>

```diff
diff --git a/docs/experiments/exit-request-revival/world.mjs b/docs/experiments/exit-request-revival/world.mjs
--- a/docs/experiments/exit-request-revival/world.mjs
+++ b/docs/experiments/exit-request-revival/world.mjs
@@ -66,4 +66,8 @@ const SERVICES = {
     submit(m, requestId) {
-      const { request, sessions } = m.store.getKnowledgeCandidateContext({ requestId });
-      const [sourceSessionId] = request?.sourceSessionIds ?? sessions.map(({ id }) => id);
+      m.store.getKnowledgeCandidateContext({ requestId });
+      // A closed request answers without its sources, so they come from the row.
+      const { ids } = m.db
+        .prepare("SELECT source_session_ids_json AS ids FROM knowledge_candidate_requests WHERE id = ?")
+        .get(requestId);
+      const [sourceSessionId] = JSON.parse(ids);
       const text = { title: FICTIONAL, body: FICTIONAL, rationale: FICTIONAL };
diff --git a/docs/experiments/exit-upgrade-writes/mutate.mjs b/docs/experiments/exit-upgrade-writes/mutate.mjs
--- a/docs/experiments/exit-upgrade-writes/mutate.mjs
+++ b/docs/experiments/exit-upgrade-writes/mutate.mjs
@@ -6,3 +6,3 @@ import { URL } from "node:url";
 
-const VERDICT = 'return this.sameSummaryText(input, text, stored.summary) ? "replay" : "differs";';
+const VERDICT = 'return "rewrite";\n        return "differs";';
 const PRINT_COLUMN = 'db.exec("ALTER TABLE sessions ADD COLUMN request_fingerprint TEXT;");';
@@ -26,3 +26,9 @@ const REPLACED =
 const PATCHES = {
-  "empty-print-conflicts": [["store.js", VERDICT, 'return "differs";']],
+  "finished-without-print-replays": [
+    [
+      "store.js",
+      VERDICT,
+      'return "rewrite";\n        return (stored.fingerprint ?? null) === null ? "replay" : "differs";',
+    ],
+  ],
   "empty-print-replays": [
diff --git a/docs/experiments/exit-upgrade-writes/operations.mjs b/docs/experiments/exit-upgrade-writes/operations.mjs
--- a/docs/experiments/exit-upgrade-writes/operations.mjs
+++ b/docs/experiments/exit-upgrade-writes/operations.mjs
@@ -237,3 +237,3 @@ function mcpOperations(world, roles) {
       "void: finalize of the voided record",
-      "replay",
+      KIND_OF_VERDICT[verdictOf({ print: false, inProgress: false, samePrint: false })],
       mcp("work_finalize_session", { projectRoot, ...seededRequest("alpha", 1, world.version) }),
diff --git a/docs/experiments/exit-upgrade-writes/run-mutants.mjs b/docs/experiments/exit-upgrade-writes/run-mutants.mjs
--- a/docs/experiments/exit-upgrade-writes/run-mutants.mjs
+++ b/docs/experiments/exit-upgrade-writes/run-mutants.mjs
@@ -9,3 +9,3 @@ const MUTANTS = [
   [undefined, ["mcp", "rest"], undefined],
-  ["empty-print-conflicts", ["mcp", "rest"], KIND],
+  ["finished-without-print-replays", ["mcp", "rest"], KIND],
   ["empty-print-replays", ["mcp", "rest"], KIND],
diff --git a/docs/experiments/exit-upgrade-writes/truth.mjs b/docs/experiments/exit-upgrade-writes/truth.mjs
--- a/docs/experiments/exit-upgrade-writes/truth.mjs
+++ b/docs/experiments/exit-upgrade-writes/truth.mjs
@@ -9,6 +9,10 @@ export function saysRefused({ ok, value }) {
   if (CONFLICT.test(value?.outcome ?? "")) return true;
-  if (value?.outcome === "imported") return value.imported.length === 0 && value.failures.length > 0;
+  if (value?.outcome === "imported") return (value.imported.length ?? value.imported) === 0 && Object.keys(value.failures ?? {}).length > 0;
   if (value?.outcome === "outstanding_items_resolved")
+    // REST lists the ids; the MCP receipt counts them.
     return (
-      !value.duplicate && value.resolvedOutstandingItemIds.length + value.supersededOutstandingItemIds.length === 0
+      !value.duplicate &&
+      (value.resolved ?? value.resolvedOutstandingItemIds.length) +
+        (value.superseded ?? value.supersededOutstandingItemIds.length) ===
+        0
     );
@@ -50,9 +54,7 @@ export function kindBreaches({ expected, answer, changes, committed }) {
  * The verdict of a finalize under the key of a stored record, from the record alone (docs/mcp-tools.md):
- *   print equal → replay;  in progress → rewrite;  print stored → differs;  no print → replay iff the summary is equal
+ *   print equal → replay;  in progress → rewrite;  otherwise → differs (no print proves no replay)
  */
-export function verdictOf({ print, inProgress, samePrint, sameSummary }) {
+export function verdictOf({ print, inProgress, samePrint }) {
   if (print && samePrint) return "replay";
-  if (inProgress) return "rewrite";
-  if (print) return "differs";
-  return sameSummary ? "replay" : "differs";
+  return inProgress ? "rewrite" : "differs";
 }
diff --git a/docs/experiments/knowledge-health-probe.mjs b/docs/experiments/knowledge-health-probe.mjs
--- a/docs/experiments/knowledge-health-probe.mjs
+++ b/docs/experiments/knowledge-health-probe.mjs
@@ -149,3 +149,9 @@ async function seed(databasePath, truthPath, sessionTotal, instances, benignTouc
     const badNew = record({ kind: "decision", title: title("Lifecycle bad"), body: body(), supersedesId: badOld });
-    later.push(() => store.updateKnowledge({ projectRoot: root, knowledgeId: badOld, status: "active" }));
+    // The product refuses this restore (superseded_by_active), so the row is written as an older release left it.
+    later.push(() => {
+      const db = new DatabaseSync(databasePath);
+      db.exec("DELETE FROM search_dirty");
+      db.prepare("UPDATE knowledge SET status = 'active' WHERE id = ?").run(badOld);
+      db.close();
+    });
     plant("lifecycle_supersede_conflict", badNew, { existingExpected: false });
diff --git a/docs/experiments/knowledge-reuse-attribution.mjs b/docs/experiments/knowledge-reuse-attribution.mjs
--- a/docs/experiments/knowledge-reuse-attribution.mjs
+++ b/docs/experiments/knowledge-reuse-attribution.mjs
@@ -1017,3 +1017,3 @@ function assertSelfCheck(report) {
     report.provisionRate.both,
-    { pairs: 33, full: 57.6, pointer_only: 33.3, absent: 9.1 },
+    { pairs: 33, full: 57.6, pointer_only: 30.3, absent: 12.1 },
     "provision rate (both)",
@@ -1022,3 +1022,3 @@ function assertSelfCheck(report) {
     report.provisionRate.paths,
-    { pairs: 33, full: 57.6, pointer_only: 33.3, absent: 9.1 },
+    { pairs: 33, full: 57.6, pointer_only: 30.3, absent: 12.1 },
     "provision rate (paths)",
@@ -1027,3 +1027,3 @@ function assertSelfCheck(report) {
     report.provisionRate.task,
-    { pairs: 33, full: 21.2, pointer_only: 18.2, absent: 60.6 },
+    { pairs: 33, full: 18.2, pointer_only: 18.2, absent: 63.6 },
     "provision rate (task)",
@@ -1033,4 +1033,4 @@ function assertSelfCheck(report) {
   expect(counts(variants.both.full), [19, 6, 13, 1], "full: reported, unreported and contradicted");
-  expect(counts(variants.both.pointer_only), [11, 0, 11, 0], "pointer_only");
-  expect(counts(variants.both.absent), [3, 0, 3, 0], "absent");
+  expect(counts(variants.both.pointer_only), [10, 0, 10, 0], "pointer_only");
+  expect(counts(variants.both.absent), [4, 0, 4, 0], "absent");
   // Paths alone reach Knowledge through appliesTo: appliesTo-only opportunities within the replayed paths are full
@@ -1044,6 +1044,6 @@ function assertSelfCheck(report) {
   expect(counts(absentCauses.ranked_behind), [1, 0, 1, 0], "ranked_behind");
-  expect(counts(absentCauses.no_match.applies_to_only), [1, 0, 1, 0], "no_match / applies_to_only");
+  expect(counts(absentCauses.no_match.applies_to_only), [2, 0, 2, 0], "no_match / applies_to_only");
   expect(counts(absentCauses.no_match.other), [1, 0, 1, 0], "no_match / other");
   expect(counts(absentChecks.in_recall), [0, 0, 0, 0], "absent but in default recall");
-  expect([absentChecks.in_file_history.pairs, absentChecks.not_in_file_history.pairs], [2, 1], "file history");
+  expect([absentChecks.in_file_history.pairs, absentChecks.not_in_file_history.pairs], [3, 1], "file history");
 
@@ -1052,3 +1052,3 @@ function assertSelfCheck(report) {
   const split = combined.appliesToOnly;
-  expect(counts(split.beyond_replayed_paths), [1, 0, 1, 0], "beyond_replayed_paths");
+  expect(counts(split.beyond_replayed_paths), [2, 0, 2, 0], "beyond_replayed_paths");
   expect(counts(split.applies_to_budget_or_scan), [0, 0, 0, 0], "applies_to_budget_or_scan");
@@ -1072,7 +1072,7 @@ function assertSelfCheck(report) {
   expect(pointers.total, variants.both.pointer_only.pairs, "pointer_only total");
-  expect(pointers.bySection, { "relevant.knowledge": 10, recentKnowledge: 1 }, "pointer sections");
-  expect(pointers.byReason, { budget: 1, beyond_limit: 10 }, "pointer reasons");
-  expect(pointers.possiblyStale, { not_stale: 8, possiblyStale: 3 }, "pointer staleness");
-  expect(pointers.withPath, { with_title_and_path: 7, id_only: 4 }, "pointer shape");
-  expect(pointers.inRecall20Top5, { not_in_top5: 11 }, "pointer recall top 5");
+  expect(pointers.bySection, { "relevant.knowledge": 10 }, "pointer sections");
+  expect(pointers.byReason, { beyond_limit: 10 }, "pointer reasons");
+  expect(pointers.possiblyStale, { not_stale: 8, possiblyStale: 2 }, "pointer staleness");
+  expect(pointers.withPath, { with_title_and_path: 7, id_only: 3 }, "pointer shape");
+  expect(pointers.inRecall20Top5, { not_in_top5: 10 }, "pointer recall top 5");
   // C: seven Sessions with one opportunity, two with six to nine, one with fourteen; buckets partition the pairs.
diff --git a/docs/experiments/outstanding-items-probe.mjs b/docs/experiments/outstanding-items-probe.mjs
--- a/docs/experiments/outstanding-items-probe.mjs
+++ b/docs/experiments/outstanding-items-probe.mjs
@@ -1052,3 +1052,5 @@ async function buildFixture(dir) {
     const oldId = itemIdOf(oldText);
-    writer.prepare("UPDATE outstanding_items SET status = 'not_needed', updated_at = ? WHERE id = ?").run(burstAt, oldId);
+    writer
+      .prepare("UPDATE outstanding_items SET status = 'not_needed', updated_at = ?, retired_at = ?, position = position + 100 WHERE id = ?")
+      .run(burstAt, burstAt, oldId);
     insertEvent.run(nextId("ev"), oldId, project.id, "pending", "not_needed", "agent", ids.J, burstAt);
@@ -1094,2 +1096,3 @@ async function perfCheck(dir) {
   );
+  const retireItem = writer.prepare("UPDATE outstanding_items SET retired_at = ?, position = position + 100 WHERE id = ?");
   const insertEvent = writer.prepare(
@@ -1125,2 +1128,3 @@ async function perfCheck(dir) {
           const replacement = `perf-item-r-${total}`;
+          retireItem.run(later, id);
           insertItem.run(replacement, session.id, project.id, position, `${text} again`, "pending", later, later);
diff --git a/docs/experiments/p20-record-refs/inventory.mjs b/docs/experiments/p20-record-refs/inventory.mjs
--- a/docs/experiments/p20-record-refs/inventory.mjs
+++ b/docs/experiments/p20-record-refs/inventory.mjs
@@ -49,2 +49,4 @@ export const REFERENCES = [
   ["knowledge_pages.covered_through_session_id", "exclude", "純 id，無外鍵", "knowledge-page-service.ts", "新 Session 數", "", "", CURSOR],
+  ["knowledge_page_versions.read_from_session_id", "exclude", "純 id，無外鍵", "knowledge-page-service.ts", "新 Session 數", "", "", CURSOR],
+  ["knowledge_pages.review_basis_json", "exclude", "JSON 內巢狀：cited[]、linked[]", "knowledge-page-progress.ts；knowledge-page-service.ts", "新 Session 數", "", "", CURSOR],
   ["knowledge_page_versions.page_id", "exclude", "純 id", "knowledge-page-service.ts", "版本清單", "", "", "頁面自己的歷史列"],
@@ -166,3 +168,3 @@ export const NOT_A_REFERENCE = {
   knowledge_page_versions:
-    "id project_id version title question author idempotency_key created_at walk_seq",
+    "id project_id version title question author idempotency_key created_at walk_seq read_from_completed_at",
   knowledge_pages:
@@ -184,3 +186,3 @@ export const NOT_A_REFERENCE = {
   outstanding_items:
-    "id project_id position status created_at updated_at walk_seq",
+    "id project_id position status created_at updated_at walk_seq retired_at",
   project_data_import_audits:
@@ -240,3 +242,3 @@ export const NOT_A_REFERENCE = {
   sessions:
-    "id project_id external_session_id idempotency_key title summary work_summary_json status execution_status completed_at created_at commit_sha git_branch changed_files_json changed_files_provenance_json changed_file_changes_json verification_json voided_at void_reason started_at updated_at changed_files_confirmed redaction_count agent_client agent_model content_updated_at receipt_revision walk_seq change_seq checkout",
+    "id project_id external_session_id idempotency_key title summary work_summary_json status execution_status completed_at created_at commit_sha git_branch changed_files_json changed_files_provenance_json changed_file_changes_json verification_json voided_at void_reason started_at updated_at changed_files_confirmed redaction_count agent_client agent_model content_updated_at receipt_revision walk_seq change_seq checkout request_fingerprint",
   void_audit:
diff --git a/docs/experiments/related-query-probe.mjs b/docs/experiments/related-query-probe.mjs
--- a/docs/experiments/related-query-probe.mjs
+++ b/docs/experiments/related-query-probe.mjs
@@ -30,3 +30,3 @@ for (const size of [5000,50000]) {
     if(size===50000){
-      const columns=db.prepare("PRAGMA table_info(sessions)").all().map(row=>row.name);
+      const columns=db.prepare("PRAGMA table_info(sessions)").all().map(row=>row.name).filter(name=>!['walk_seq','change_seq'].includes(name));
       db.exec("BEGIN");
diff --git a/docs/experiments/retrieval-baseline/questions.mjs b/docs/experiments/retrieval-baseline/questions.mjs
--- a/docs/experiments/retrieval-baseline/questions.mjs
+++ b/docs/experiments/retrieval-baseline/questions.mjs
@@ -252,3 +252,3 @@ export const policyCases = [
       const pending = order.slice(order.indexOf("s.waitlist-notify") + 1).map((key) => ids[key]);
-      const shown = context.sessions.filter((session) => session.reason === "new").map((session) => session.id);
+      const shown = context.sessions.filter((session) => session.reasons.includes("new")).map((session) => session.id);
       const omitted = pending.filter((id) => !shown.includes(id));
@@ -266,3 +266,3 @@ export const policyCases = [
       assert.equal(next.mode, "review");
-      const nextIds = next.sessions.filter((session) => session.reason === "new").map((session) => session.id);
+      const nextIds = next.sessions.filter((session) => session.reasons.includes("new")).map((session) => session.id);
       assert.equal(nextIds[0], omitted[0], "the first omitted Session must be the first new one");
@@ -287,3 +287,3 @@ export const policyCases = [
       // Page maintenance.
-      const checked = store.markKnowledgePageChecked({ projectRoot: root, slug: "architecture", throughSessionId: ids["s.pay-poll"] });
+      const checked = store.markKnowledgePageChecked({ projectRoot: root, slug: "architecture", throughSessionId: ids["s.pay-poll"], reviewToken: store.getKnowledgePageContext({ projectRoot: root, slug: "architecture" }).reviewToken });
       assert.equal(checked.outcome, "knowledge_page_checked");
@@ -344,3 +344,3 @@ export const policyCases = [
       const { store, root, ids, clock } = ctx;
-      const mark = (sessionId) => store.markKnowledgePageChecked({ projectRoot: root, slug: "in-progress", throughSessionId: sessionId });
+      const mark = (sessionId) => store.markKnowledgePageChecked({ projectRoot: root, slug: "in-progress", throughSessionId: sessionId, reviewToken: store.getKnowledgePageContext({ projectRoot: root, slug: "in-progress" }).reviewToken });
       assert.equal(mark(fakeId).outcome, "invalid_cursor");
diff --git a/docs/experiments/retrieval-trust-probe.mjs b/docs/experiments/retrieval-trust-probe.mjs
--- a/docs/experiments/retrieval-trust-probe.mjs
+++ b/docs/experiments/retrieval-trust-probe.mjs
@@ -2477,2 +2477,3 @@ function seedSynthetic(databasePath, base) {
     appliedKnowledgeIds: [rollback],
+    startedAt: new Date(Date.now() - 120_000).toISOString(),
     completedAt: new Date(Date.now() - 60_000).toISOString(),
diff --git a/docs/experiments/standalone-distribution-spike.mjs b/docs/experiments/standalone-distribution-spike.mjs
--- a/docs/experiments/standalone-distribution-spike.mjs
+++ b/docs/experiments/standalone-distribution-spike.mjs
@@ -65,3 +65,3 @@ if (!Number.isInteger(port) || port === 3210 || port < 1024 || port > 65535) {
 const SERVER_ENTRIES = ["index", "cli", "doctor", "setup-agents", "service-cli"];
-const MCP_ENTRIES = ["index", "finalize-reminder", "codex-finalize-reminder"];
+const MCP_ENTRIES = ["launcher", "index", "finalize-reminder", "codex-finalize-reminder"];
 const AGENT_RESOURCES = [
@@ -192,2 +192,3 @@ function externalImports(metafiles) {
 
+const ENGINES = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")).engines.node;
 async function buildBundle() {
@@ -217,3 +218,3 @@ async function buildBundle() {
     join(libexec, "package.json"),
-    `${JSON.stringify({ name: "work-intelligence-libexec", version, private: true, type: "module" }, null, 2)}\n`,
+    `${JSON.stringify({ name: "work-intelligence-libexec", version, private: true, type: "module", engines: { node: ENGINES } }, null, 2)}\n`,
   );
@@ -302,3 +303,3 @@ function killTree(child) {
   if (isWindows) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
-  else child.kill("SIGTERM");
+  else process.kill(-child.pid, "SIGTERM");
 }
@@ -333,2 +334,3 @@ function runSync(command, commandArgs, options = {}) {
     windowsHide: true,
+    detached: !isWindows,
     ...options,
@@ -372,2 +374,3 @@ async function startAndCheck(label, command, commandArgs, environment, results,
     windowsHide: true,
+    detached: !isWindows,
     shell,
@@ -401,3 +404,3 @@ async function startAndCheck(label, command, commandArgs, environment, results,
 async function mcpSession(nodeArgs, environment, projectRoot) {
-  const child = spawn(process.execPath, nodeArgs, { env: environment, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
+  const child = spawn(process.execPath, nodeArgs, { env: environment, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: !isWindows });
   let stderr = "";
@@ -569,3 +572,3 @@ async function verify(built) {
       stdin: {
-        contents: `import { createAgentSetupPlan, applyAgentSetupPlan } from ${JSON.stringify(join(repositoryRoot, "apps/server/src/agent-setup.ts"))};
+        contents: `import { createAgentSetupPlan, applyAgentSetupPlan } from ${JSON.stringify(join(repositoryRoot, "packages/agent-setup/src/index.ts"))};
 const plan = createAgentSetupPlan({ homeDirectory: ${JSON.stringify(home)}, repositoryRoot: ${JSON.stringify(libexec)}, codexHomeDirectory: ${JSON.stringify(join(home, ".codex"))}, claudeConfigDirectory: ${JSON.stringify(join(home, ".claude"))} });
@@ -589,3 +592,3 @@ console.log(JSON.stringify({ applied: result.applied, error: result.error }));`,
     const codexToml = existsSync(join(home, ".codex", "config.toml")) ? readFileSync(join(home, ".codex", "config.toml"), "utf8") : "";
-    const registered = /libexec(?:\\\\|\\|\/)+apps(?:\\\\|\\|\/)+mcp(?:\\\\|\\|\/)+dist(?:\\\\|\\|\/)+index\.js/.test(
+    const registered = /libexec(?:\\\\|\\|\/)+apps(?:\\\\|\\|\/)+mcp(?:\\\\|\\|\/)+dist(?:\\\\|\\|\/)+(?:index|launcher)\.js/.test(
       claudeJson + codexToml,
diff --git a/docs/experiments/task-path-replay.mjs b/docs/experiments/task-path-replay.mjs
--- a/docs/experiments/task-path-replay.mjs
+++ b/docs/experiments/task-path-replay.mjs
@@ -289,4 +289,4 @@ function replay(project, sessions, audits) {
         const result = servicePrototype.inferredKnowledge.apply(service, args);
-        capture.candidates = result.items;
-        capture.matched = result.matchedIds;
+        capture.candidates = result.matches.items;
+        capture.matched = result.matches.matchedIds;
         return result;
diff --git a/docs/experiments/value-metrics-probe.mjs b/docs/experiments/value-metrics-probe.mjs
--- a/docs/experiments/value-metrics-probe.mjs
+++ b/docs/experiments/value-metrics-probe.mjs
@@ -639,5 +639,5 @@ async function seedSynthetic(path) {
   // through an accepted cleanup proposal with evidence, then reopened in the Web and closed there by hand.
-  for (const [id, day] of [
-    ["o1", 5],
-    ["o2", 5],
+  for (const [id, day, position] of [
+    ["o1", 5, 0],
+    ["o2", 5, 1],
   ]) {
@@ -645,4 +645,4 @@ async function seedSynthetic(path) {
       `INSERT INTO outstanding_items (id, source_session_id, project_id, position, text, status, created_at, updated_at)
-       VALUES (?, 's2', 'p', 0, 'fictional', 'pending', ?, ?)`,
-    ).run(id, at(day, 3), at(day, 3));
+       VALUES (?, 's2', 'p', ?, 'fictional', 'pending', ?, ?)`,
+    ).run(id, position, at(day, 3), at(day, 3));
   }
```

</details>

`run-compare` 的修法是重新產生並逐列審過 `differences.json`，我沒有做。

## 四問

1. **是不是根因？** 11 份是素材依賴的介面、資料約束或規則改了，而素材沒跟著改。`knowledge-reuse-attribution` 是寫死的預期值過時，其中 task 那列的根因只到推論。
2. **同類有沒有一起找？** 有，見下節。
3. **能不能改成公式？** 作廢紀錄再 finalize 的預期已改由 `verdictOf` 算出。欄位盤點與 reuse 的預期值仍是人工清單，下次加欄或改排序還會再紅。
4. **有沒有為了過關動測試？** 儲存庫的測試與素材都沒動。複本裡有兩處改了預期：
   - 作廢紀錄再 finalize：依 #706 的規則推得。
   - reuse 的預期值：依實測結果填入，不能當作產品正確的證據。

## 同類

```bash
# 直接寫 outstanding_items／sessions，會碰到位置唯一與序號約束
git grep -n "INSERT INTO outstanding_items\|INSERT INTO sessions" -- docs/experiments
# 照抄全部欄位，新欄會帶進來
git grep -ln "PRAGMA table_info" -- docs/experiments
# 舊欄名與沒帶 reviewToken 的呼叫
git grep -n "session\.reason \|markKnowledgePageChecked(" -- docs/experiments
# 讀 MCP 回條陣列
git grep -n "resolvedOutstandingItemIds\|value\.imported" -- docs/experiments
# 攔截內部方法、匯入已搬走的檔案
git grep -n "servicePrototype\.\|apps/server/src/agent-setup" -- docs/experiments
```

- 第一條的其他命中，`knowledge-lifecycle-probe` 與 `p20-adjacency` 實跑都是 0。
- 正式打包走 `scripts/build-standalone.mjs`，不受 standalone 原型影響；這次沒有執行它。

## 主張分級

- **已證實（實跑）**：總表的結束碼與綠紅數；12 份修法修後為 0（`run-compare` 除外）；`d277df9f` 是 both 那列改變的第一個提交。
- **由程式與 `git log -S` 對上，沒有逐一 bisect**：其餘的原因提交。
- **推論**：
  - `run-compare` 的 534 處都是刻意改動，沒有看到資料遺失。
  - reuse 的 task 那列落在回應位元組上限的邊緣。
- **不確定**：`reasons` 改名是 `bb412a82` 還是 `26dd1e1a`；standalone 的 `engines` 檢查由哪個提交加入（`9dd50c65`／`75ad8f77` 一帶）。

## 反例嘗試

- **reuse 是不是退步？**
  - both 少一筆指標（33.3 → 30.3）：bisect 後確認是刻意的排序規則。實際效果是有一筆 Knowledge 從「只有 id」變成沒提供。
  - task 那列：同一舊提交 `cc662f29`，暫存路徑短（`/tmp`）時通過，路徑長時變成 18.2／21.2，所以先前的 bisect 結果不可用。定案版長短路徑結果相同。
- **transfer 的 2 紅是不是掉資料？** 對到兩個刻意改動，沒有找到遺失的例子。
- **`p20-cold-replay` 的紅**：負載高時 A 拿不到寫鎖，退成 PASSIVE，錯版因此沒被抓到。這是素材的競態，單獨重跑 3 次都抓到。
- **retrieval-baseline 的 C3、E4**：v1.7.36 同樣沒過，不是這次造成的。
- **遮蔽或安全相關**：沒有發現。

## 與前例的差異

沿用。本任務不做前例研究。

## 前例搜尋紀錄

沿用。

## 未查

- `run-compare` 的 534 處沒有逐列對提交。
- reuse 的 task 那列沒有找出是哪個提交讓回應變長。
- agent-review-candidates、knowledge-omitted-titles、reading-budget-ab 的 run／judge／review（付費模型）。
- 各 probe 的 `--db`（真實資料庫）；`exit-e2e-flaky/history.mjs`（要下載 CI 紀錄）；WebKit 案例。
- Windows 與 macOS；standalone 修法只在 Linux 驗證。
- 效能數字只跑一次、機器不同，不能當作變快或變慢的證據。

工作樹已還原乾淨，沒有推送、開 PR 或留言。
