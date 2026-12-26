# 任務：待複查改由回報推導，第二輪——把讀取成本壓回來並補齊驗證（雲端，第三階段 ⑤，#659）

輪次：p33-feedback 第 2 輪｜產品改動：有

不變式範圍：全部（每一個寫入知識回報的入口，以及每一個顯示確認時間、使用次數、待複查的讀者）

基準：c1b482a214341aaac3d984cc722ec05f26a2977b（GitHub 分支 claude/p33-feedback）
分支：claude/p33-feedback-2（從基準開，只推這個分支）

共用狀態：有（knowledge_feedback 的有效列與 seen_json）。入口對照表 S/redesign/p3-seen-feedback-state.md；模型 S/redesign/p3-seen-feedback.model.out。S/ 開頭的檔案你讀不到，重點在下面；第一輪完整報告在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/rep-impl-p33-feedback.md`，先讀完。
設計：S/redesign/rt-p30-feedback-design-disposition.md；裁定：S/redesign/ruling-p3-whole.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；研究：S/redesign/research-p33-feedback-r2.md、S/redesign/research-p3-derived.md；盤點：S/redesign/research-p3-derived-inventory.md；先前 WI：S/wi-q/q-seen-a.out。
欄位讀者：`git grep -nE "review_json|last_confirmed_at|last_confirmed_session_id|LIVE_FEEDBACK_SQL|knowledge_feedback|SELECT \*" -- packages apps` 逐一核對。
盤點處置：第一輪已逐列處置，本輪不新增寫入點。整合線 cc89b549 上另外多出幾處（APPLIES-IN、PROJECT-WRITE、TRUST-CALC、TRUST-STORED、FEEDBACK-LIVE、SESSION-WRITE、ATTN-CALC、ATTN-HUMAN、ATTN-SOURCE-WRITE、PAGE-HUMAN、IMPORT-DYNAMIC），不在本基準：其中讀寫舊欄位或回報有效性的（TRUST-CALC、TRUST-STORED、FEEDBACK-LIVE、IMPORT-DYNAMIC）疊上去時要改成推導式，由工作 5 列清單；其餘與回報無關，不影響。

## 使用者的裁決（不能打破）
- 資料正確性優先。藏過的提醒升級後出現一次，不做換算。帳本與上限不可改。

## 式子（第一輪已證明，不變）
```
有效(f) ⟺ 沒撤回 ∧ 來源 Session 沒作廢、沒刪除
待複查(k) ⟺ ∃ 有效反駁 d : 沒有有效本人確認看過 d ∧ 沒有別的 Session 在 d 之後（含同時）有效且無衝突地用過
```

## 工作
1. **待複查改寫成「一個時間」加「沒人看過」**，並加只收未撤回反駁的部分索引。主會話試過下面的草稿：規則測試與隨機歷史全過，搜尋的成長消失。草稿只是起點；索引併進同一個遷移 78，遷移還原工具（tests/helpers/schema-migration-fixture.ts 等）同步。
```diff
diff --git a/packages/storage/src/database-schema.ts b/packages/storage/src/database-schema.ts
index 4c31e7443..b79d44959 100644
--- a/packages/storage/src/database-schema.ts
+++ b/packages/storage/src/database-schema.ts
@@ -455,6 +455,10 @@ export const NAMED_READ_INDEXES = {
     table: "agent_read_audit",
     sql: "CREATE INDEX idx_agent_read_audit_project ON agent_read_audit(project_id, created_at)",
   },
+  idx_knowledge_feedback_against: {
+    table: "knowledge_feedback",
+    sql: "CREATE INDEX idx_knowledge_feedback_against ON knowledge_feedback(knowledge_id, session_id) WHERE kind = 'contradicted' AND reversed_at IS NULL",
+  },
   idx_knowledge_feedback_person: {
     table: "knowledge_feedback",
     sql: "CREATE UNIQUE INDEX idx_knowledge_feedback_person ON knowledge_feedback(knowledge_id, occurred_at) WHERE session_id IS NULL",
diff --git a/packages/storage/src/knowledge-feedback.ts b/packages/storage/src/knowledge-feedback.ts
index e3f3fe23d..fdccdae1d 100644
--- a/packages/storage/src/knowledge-feedback.ts
+++ b/packages/storage/src/knowledge-feedback.ts
@@ -72,33 +72,38 @@ function reportsOf(knowledge: string, alias: string): string {
   return `${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", alias)} WHERE ${alias}.knowledge_id = ${knowledge}.id`;
 }
 
+/** The contradictions of `knowledge` not withdrawn, under `alias`: none for most records, known in one search. */
+function contradictionsOf(knowledge: string, alias: string): string {
+  return `${throughIndex("idx_knowledge_feedback_against", alias)}
+    WHERE ${alias}.knowledge_id = ${knowledge}.id AND ${alias}.kind = 'contradicted' AND ${alias}.reversed_at IS NULL`;
+}
+
+/** The latest use of `knowledge`: one that counts, or a person's report from before `seen_json`. */
+function latestUseSql(knowledge: string): string {
+  return `(SELECT MAX(${REPORT_TIME_SQL("used")}) FROM ${reportsOf(knowledge, "used")} AND ${LIVE_FEEDBACK_SQL("used")}
+      AND CASE WHEN used.session_id IS NULL THEN used.seen_json IS NULL
+        ELSE used.kind = 'applied' AND NOT (${CONFLICTED_FEEDBACK_SQL("used")}) END)`;
+}
+
 /**
- * The contradictions of `knowledge` that stand, as `standing.session_id` and `standing.at`. One time (the latest use,
- * the group without a Session) and one set (what people saw), all in one grouping, so the cost is O(n log n) in the
- * record's reports.
+ * The contradictions of `knowledge` that stand, as `standing.session_id` and `standing.at`: those after its latest use,
+ * one number read once, that no person saw. Linear in the record's reports, and what people saw is searched only for
+ * the contradictions after that use.
  */
 export function STANDING_CONTRADICTIONS_SQL(knowledge: string): string {
-  return `FROM (SELECT said.session_id, MAX(said.at) AS at, MAX(said.seen) AS seen, MAX(MAX(said.used_at)) OVER () AS latest_use
-      FROM (
-        SELECT against.session_id, ${REPORT_TIME_SQL("against")} AS at, 0 AS seen, NULL AS used_at
-          FROM ${reportsOf(knowledge, "against")} AND against.kind = 'contradicted' AND ${LIVE_FEEDBACK_SQL("against")}
-        UNION ALL
-        SELECT looked.value, NULL, 1, NULL FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "person")}
-          CROSS JOIN json_each(person.seen_json) AS looked
-          WHERE person.knowledge_id = ${knowledge}.id AND person.session_id IS NULL AND person.reversed_at IS NULL
-        UNION ALL
-        SELECT NULL, NULL, 0, CASE WHEN used.session_id IS NULL
-            THEN CASE WHEN used.seen_json IS NULL THEN used.occurred_at END ELSE ${REPORT_TIME_SQL("used")} END
-          FROM ${reportsOf(knowledge, "used")} AND ${LIVE_FEEDBACK_SQL("used")}
-            AND (used.session_id IS NULL OR (used.kind = 'applied' AND NOT (${CONFLICTED_FEEDBACK_SQL("used")})))
-      ) AS said GROUP BY said.session_id) AS standing
-    WHERE standing.at IS NOT NULL AND standing.seen = 0 AND standing.at > COALESCE(standing.latest_use, '')`;
+  return `FROM (SELECT against.session_id, ${REPORT_TIME_SQL("against")} AS at
+      FROM ${contradictionsOf(knowledge, "against")} AND ${LIVE_FEEDBACK_SQL("against")}
+    ) AS standing
+    WHERE standing.at > COALESCE(${latestUseSql(knowledge)}, '')
+      AND NOT EXISTS (SELECT 1 FROM ${throughIndex("idx_knowledge_feedback_person", "person")}
+        CROSS JOIN json_each(person.seen_json) AS looked
+        WHERE person.knowledge_id = ${knowledge}.id AND person.session_id IS NULL AND person.reversed_at IS NULL
+          AND looked.value = standing.session_id)`;
 }
 
 /** A record nothing contradicts is not in doubt, so its reports are not walked. */
 function reviewSql(knowledge: string): string {
-  return `CASE WHEN EXISTS (SELECT 1 FROM ${reportsOf(knowledge, "any_against")}
-      AND any_against.kind = 'contradicted' AND any_against.reversed_at IS NULL)
+  return `CASE WHEN EXISTS (SELECT 1 FROM ${contradictionsOf(knowledge, "any_against")})
     THEN (SELECT json_object('reason', 'contradicted', 'sessionId', standing.session_id, 'at', standing.at)
       ${STANDING_CONTRADICTIONS_SQL(knowledge)} ORDER BY standing.at DESC, standing.session_id LIMIT 1) END`;
 }
diff --git a/packages/storage/src/schema-migrations.ts b/packages/storage/src/schema-migrations.ts
index 51933f7a0..7fdf4839b 100644
--- a/packages/storage/src/schema-migrations.ts
+++ b/packages/storage/src/schema-migrations.ts
@@ -2933,7 +2933,9 @@ function deriveKnowledgeAnswers(db: DatabaseSync): void {
   convertStoredReports(db);
   db.exec(
     `CREATE UNIQUE INDEX idx_knowledge_feedback_person ON knowledge_feedback(knowledge_id, occurred_at)
-       WHERE session_id IS NULL`,
+       WHERE session_id IS NULL;
+     CREATE INDEX idx_knowledge_feedback_against ON knowledge_feedback(knowledge_id, session_id)
+       WHERE kind = 'contradicted' AND reversed_at IS NULL`,
   );
   withoutTableTriggers(db, "knowledge", () =>
     db.exec(
```
2. **上次確認改成一次取最大值**：`m = MAX(時間 || COALESCE(來源, '~'))`，時間固定 24 字，兩欄都由 m 拆出，一條列只走訪一次、不排序。先確認時間一定是標準寫法（資料庫有檢查），再確認同時間的取法兩台一致。能不能也在同一次走訪算出使用次數，量過再決定。
3. **knowledge.history 回到上限內**：登記 15,779，允許到 16,145；第一個提交就超過，查清楚是哪個式子每列多算（同一條知識的答案不可每列重算）。
4. 補第一輪沒驗的：
   - `tests/mcp/agent-answer-imported-row.test.ts` 刪掉的兩個超寬文字案例，改寫成等價案例（現在取自回報與 Session 的內容）。
   - 成對 3、6 寫測試；情境 22 在 85f92dde 上跑出結果。
   - 不可為了過關放寬任何期望值。
5. **列出疊上整合線時要改的地方**：`git diff 85f92dde cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb -- packages apps` 裡新增或改過、會讀寫 `review_json`、`last_confirmed_*`、`reversed_at`、回報有效性的每一處，寫檔案、行、要怎麼改。只列清單，不在這條分支改。
6. 摺好提交：每個單獨可建置、型別檢查、相關測試與 read-budgets 全過（第一輪第一個提交單獨看是紅的）。

## 驗收
- read-budgets、session-links-page、query-plan、cross-join 全綠，沒有新增允許清單、沒有改帳本。
- 與基準逐條比對答案：隨機歷史 300 段以上，基準與新版讀同一個資料庫，待複查、上次確認、使用次數、清單順序逐位元組相同。第一輪的 11 種錯版重跑，再加「最後使用用大於等於」「漏掉舊確認」「索引條件漏撤回」「同時間取法不一致」。
- 1.7.36 合成庫 200 個升級重跑（腳本自己寫，資料合成），無法解釋的差異 0。
- 成本表：第一輪六種操作在 1,000 與 20,000 筆，基準 85f92dde／第一輪／這一輪三欄；另量「沒有任何反駁」與「每條都有反駁」兩種分布。
- 全套：`pnpm build`、`typecheck`、`lint`、`format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit`；storage、server、mcp、schema、web 的 `test:coverage`；storage 與 mcp 用約 50 字元的 TMPDIR 再跑一次；Node 24.24.0 與 26.15.1。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 在 85f92dde 與本分支各一次，列出不同的案例。

## 四問（逐題有根據地回答）
根因、同類（還有哪裡用排序取一筆、或逐列重算同一個答案）、公式、有沒有為了過關動測試。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料；提交寫明式子、演算法與成本，結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）。

## 輸出
最後一則回覆，繁體中文，標題「# 待複查推導 第二輪回報」：結論；提交與完整 SHA；三欄成本表；read-budgets 前後；答案比對；升級；錯版表；改過的既有測試逐條；疊上整合線時要改的清單；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
