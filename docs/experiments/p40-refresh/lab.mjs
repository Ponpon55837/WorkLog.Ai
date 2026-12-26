// 改過的產品：載入建置好的檔案時改字，磁碟上的產品不動。每一處寫明的字必須剛好出現一次，產品變了就停在這裡。
// WHOLE_PRODUCT：setup.mjs 建好的產品（基準＋request-rows.patch）。WHOLE_TODAY=1：不改任何一處，跑現在的產品。
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { patchedProduct } from "./setup.mjs";
import { assertComplete } from "./fields.mjs";
import { whole } from "./rules.mjs";

export const ROOT = await patchedProduct();
export const TODAY = process.env.WHOLE_TODAY === "1";
const W = "globalThis.whole";
const OWN = "CASE WHEN status_overridden THEN 'active' ELSE status END AS status";
const ownColumns = (list, table) =>
  `${list}.map((name) => (${table} === "knowledge" && name === "status" && !${W}.wrong.has("export the shown status") ? "${OWN}" : name)).join(", ")`;
const HELD = "(k.status = 'active' OR k.status_overridden = 1)";
const EDITS = {
  "/packages/core/dist/project-data-columns.js": [
    ['"kind", "occurred_at", "reversed_at"]', '"kind", "occurred_at", "reversed_at", "seen_json"]'],
  ],
  "/packages/schema/dist/index.js": [
    ["knowledge_feedback: { reversed_at: null },", "knowledge_feedback: { reversed_at: null, seen_json: null },"],
  ],
  "/packages/storage/dist/project-data-export.js": [
    [
      'PROJECT_DATA_EXPORT_COLUMNS[source.table].join(", ")',
      `${ownColumns("PROJECT_DATA_EXPORT_COLUMNS[source.table]", "source.table")} + (source.file ? "" : ${W}.localColumns(source.table))`,
    ],
    ['PROJECT_DATA_EXPORT_COLUMNS[table].join(", ")', ownColumns("PROJECT_DATA_EXPORT_COLUMNS[table]", "table")],
    [
      "for (const row of exportRows(db, source))",
      `for (const row of ${W}.exporting(db, source.table, exportRows(db, { ...source, file: true })))`,
    ],
  ],
  // 版本是 stamp 的一種：和到達順序同一個 trigger、同一句寫進去。匯入先說好這一列的版本，就不用再寫第二次。
  "/packages/storage/dist/schema-migrations.js": [
    [
      'content_seq: { definition: "INTEGER NOT NULL DEFAULT 0", unset: "0" },',
      `$&\n    vv: { definition: "TEXT NOT NULL DEFAULT '{}'", unset: "'{}'" },`,
    ],
    [
      "`${column} = ${CURRENT_REVISION_SQL}`).join",
      '`${column} = ${column === "vv" ? "COALESCE((SELECT incoming FROM version_local), json_object((SELECT replica FROM version_local), 1))" : CURRENT_REVISION_SQL}`).join',
    ],
  ],
  "/packages/storage/dist/knowledge-page-import.js": [
    [
      "checked_through_session_id = ?, reviewed_through_revision",
      "checked_through_session_id = (SELECT id FROM sessions WHERE id = ?), reviewed_through_revision",
    ],
  ],
  "/packages/storage/dist/session-record-service.js": [
    [
      'this.insertVoidAudit("session", input.sessionId, input.sessionId, projectId, input.voided, reason, occurredAt);',
      `$&\n ${W}.reported(this.db, ${W}.itemsOf(this.db, [input.sessionId]));`,
    ],
  ],
  "/packages/storage/dist/session-deletion-service.js": [
    [
      'this.db.prepare("DELETE FROM void_audit WHERE session_id = ?").run(sessionId);',
      `$&\n ${W}.beforeClearing(this.db, sessionId);\n const reportedOn = ${W}.itemsOf(this.db, [sessionId]);`,
    ],
    [
      'this.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);',
      `$&\n ${W}.reported(this.db, reportedOn);`,
    ],
  ],
  "/packages/storage/dist/project-deletion-service.js": [
    [
      'const sessionIds = ids(this.db, "SELECT id FROM sessions WHERE project_id = ?", projectId);',
      `${W}.deleting(this.db, projectId);\n $&`,
    ],
    ['this.db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);', `$&\n ${W}.deleting(this.db, null);`],
  ],
  "/packages/storage/dist/knowledge-service.js": [
    [
      'const CHAIN_COLUMNS = "k.id, k.project_id AS projectId, k.status, k.supersedes_id AS supersedesId";',
      "const CHAIN_COLUMNS = \"k.id, k.project_id AS projectId, CASE WHEN k.status_overridden THEN 'active' ELSE k.status END AS status, k.supersedes_id AS supersedesId\";",
    ],
    ["SET status = 'archived', updated_at", "SET status = 'archived', status_overridden = 0, updated_at"],
    [
      "               status = @status,\n",
      "$&               status_overridden = CASE WHEN @statusGiven THEN 0 ELSE status_overridden END,\n",
    ],
    [
      "                    status: next.status,\n                    updatedAt: next.updatedAt,",
      "                    statusGiven: input.status === undefined ? 0 : 1,\n$&",
    ],
    [
      "const cleanCurrent = { ...current, ...currentSanitized.value };",
      `$&\n if (input.status !== undefined) ${W}.begin(this.db, [current.id]);`,
    ],
    [
      'next.status === "archived" && current.status !== "archived"',
      `next.status === "archived" && (current.status !== "archived" || ${W}.isHeld(this.db, current.id))`,
    ],
    [
      ": 0;\n                const updated = {",
      `: 0;\n if (input.status !== undefined) ${W}.local(this.db, next.id);\n const updated = {`,
    ],
    ["knowledge.supersedesId = superseded.id;", `$&\n ${W}.begin(this.db, [superseded.id]);`],
    [
      "const archived = archiveKnowledge(this.db, supersededKnowledge(this.db, [knowledge.id]), createdAt);",
      `$&\n ${W}.local(this.db, knowledge.id);`,
    ],
    [
      "WHERE k.project_id = ? AND k.status = 'active' AND k.convention_confirmed_at IS NOT NULL\n                 AND",
      `WHERE k.project_id = ? AND ${HELD} AND k.convention_confirmed_at IS NOT NULL\n                 AND`,
    ],
    [
      ".run(auditId, knowledge.id, knowledge.projectId, sessionId ?? null, kind, occurredAt);",
      `$&\n ${W}.reported(this.db, [knowledge.id], auditId);`,
    ],
    [
      'this.db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE id = ?").run(updatedAt, confirmation.id);',
      `$&\n ${W}.reported(this.db, [knowledgeId]);`,
    ],
  ],
  "/packages/storage/dist/database-initialization.js": [
    // 升級步驟凍結在它當時的封存 SQL：那時還沒有旗標欄。
    [
      "timeHashes: STORED_TIME_HASHES, archiveKnowledge };",
      'timeHashes: STORED_TIME_HASHES, archiveKnowledge: () => { throw new Error("an old migration met Knowledge"); } };',
    ],
  ],
  "/packages/storage/dist/project-data-transfer.js": [
    // 版本
    ['const order = voidOrder === "update"', 'let order = voidOrder === "update"'],
    [
      '    if (order === "older" || (voidOrder',
      `    order = ${W}.order(table, row, order);\n    if (order === "older" || (voidOrder`,
    ],
    [
      'if (strategy !== "newer-wins" && !followsSession) {',
      `if (strategy !== "newer-wins" && !followsSession && !${W}.chosen(table, row)) {`,
    ],
    [
      'if (strategy !== "newer-wins") {\n        addPlan("knowledge_pages", row, "skip");',
      `if (strategy !== "newer-wins" && !${W}.chosen("knowledge_pages", row)) {\n        addPlan("knowledge_pages", row, "skip");`,
    ],
    // 頁的內文另有兩處看策略：只改標題那一處，選了檔案那邊的內文就不會寫。
    [
      'if (importedBody && strategy !== "newer-wins") {',
      `if (importedBody && strategy !== "newer-wins" && !${W}.chosen("knowledge_pages", row)) {`,
    ],
    [
      'const takes = adopted && strategy === "newer-wins";',
      `const takes = adopted && (strategy === "newer-wins" || ${W}.chosen("knowledge_pages", row));`,
    ],
    [
      "const importedRowIsNewer = laterTimestamp(current.updated_at, imported.updated_at);",
      `const importedRowIsNewer = ${W}.newerTitle(imported, laterTimestamp(current.updated_at, imported.updated_at));`,
    ],
    // 刪掉的兩條：keepLocalVerdict、overruled
    [
      '                    if (rowTable === "session_decisions" && disposition === "update")\n                        keepLocalVerdict(db, current, plannedRow);',
      "",
    ],
    [
      'const overruled = table === "outstanding_items" ? itemSets.overruled.get(id) : undefined;',
      "const overruled = undefined;",
    ],
    // 刪除紀錄：一個集合取代兩個檢查
    [
      "const deletedSessions = applyDeletedSessions(db, selectedBundle.tables);",
      `${W}.filter(db, selectedBundle.tables); const deletedSessions = new Set();`,
    ],
    ["const deletedPageIds = deletedKnowledgePageIds(db, selectedBundle.tables);", "const deletedPageIds = new Set();"],
    // 引用
    [
      /new Map\(clearFileForeignSessionCitations\(.*\)\.map\(\(\{ item, emptied \}\) => \[String\(item\.id\), emptied\]\)\)/,
      "new Map()",
    ],
    [
      /const issueOf = \(table, row\) => dependencyIssue\(table, row, (.*)\);/,
      `${W}.judge(db, existingRowsById); const issueOf = (table, row) => ${W}.withoutRefs(table, row, () => dependencyIssue(table, row, $1));`,
    ],
    [
      /new Map\(rowsByIds\(db, table, "id", selectedBundle\.tables\[table\]\.map\(\(row\) => String\(row\.id\)\)\)/,
      `new Map(${W}.overlay(db, table, rowsByIds(db, table, "id", selectedBundle.tables[table].map((row) => String(row.id))))`,
    ],
    [
      "const references = requestReferences(db);",
      `const references = ${W}.asRuled.has("two rules for a request") ? requestReferences(db) : new Map();`,
    ],
    [
      "const columns = citations.map(({ column }) => column);",
      `const columns = [...citations.map(({ column }) => column), ...${W}.writeOnce(table, row, current)];`,
    ],
    [
      /( +)addPlan\(planned, plannedRow, disposition, reason, category\);\n( +)\};/,
      `$1const missing = disposition === "keep" && current ? ${W}.writeOnce(table, plannedRow).filter((c) => (current[c] ?? null) === null && (plannedRow[c] ?? null) !== null) : [];\n$1if (missing.length > 0) { addPlan(planned, { ...current, ...Object.fromEntries(missing.map((c) => [c, plannedRow[c]])) }, "update"); return; }\n$1addPlan(planned, plannedRow, disposition, reason, category);\n$2};`,
    ],
    [
      "statement.run(...rowValues(table, hydrateRow(row), projectDataExportTableColumns[table]));",
      `const split = ${W}.split(table, hydrateRow(row)); statement.run(...rowValues(table, split.row, projectDataExportTableColumns[table])); split.after();`,
    ],
    [
      "statement.run(...rowValues(table, full, updatableColumns(table)), ...checkoutGuards, ...revisionValues, String(row.id));",
      `const split = ${W}.split(table, full); statement.run(...rowValues(table, split.row, updatableColumns(table)), ...checkoutGuards, ...revisionValues, String(row.id)); split.after();`,
    ],
    ["const transferred = plan.pages.imports.settle(plan.pages.transfers);", `$&\n ${W}.putBack(this.db);`],
    ["insertRow(table, entry.row, statement);", `${W}.adding(table, entry.row);\n $&`],
    ["updateRow(table, entry.row, statement);", `$&\n ${W}.updated(table, entry.row);`],
    ["const written = (table) =>", `${W}.placed();\n $&`],
    // 旗標
    ["const superseded = supersededKnowledge(db, [...written.keys()], planned);", "const superseded = [];"],
    [
      '...(table === "sessions" ? [CHECKOUT_KEPT_ASSIGNMENT, IMPORTED_REVISION_ASSIGNMENT] : []),',
      '$&\n ...(table === "knowledge" ? ["status_overridden = 0"] : []),',
    ],
    ["applyPageVersionRenumbers(this.db, plan.pageVersionRenumbers);", `$&\n ${W}.before(this.db, plan);`],
    ["applyDecisionSets(this.db, plan.decisionSets);", `${W}.sentReports(plan);\n $&`],
    ["archiveKnowledge(this.db, plan.supersededKnowledge);", `${W}.after(this.db);`],
    [
      "AND status = 'active' AND review_json IS NULL GROUP BY project_id\")",
      "AND (status = 'active' OR status_overridden = 1) AND review_json IS NULL GROUP BY project_id\")",
    ],
    // 推導的三欄：不比較、不採檔案的；檔案說的「待複查」是那台的推導
    [
      'knowledge: ["convention_confirmed_at", "convention_withdrawal_json"]',
      'knowledge: ["convention_confirmed_at", "convention_withdrawal_json", "last_confirmed_at", "last_confirmed_session_id", "review_json"]',
    ],
    ["const reversed = reversedConfirmations(", "const reversed = true ? [] : reversedConfirmations("],
    [
      '        : full.review_json !== null && full.review_json !== undefined\n            ? "needs_review"\n            : full.title',
      "        : full.title",
    ],
    [
      'if (!equalRows("knowledge_feedback", current, row, ["reversed_at"]))\n        return false;\n    addPlan("knowledge_feedback", row, (current.reversed_at ?? null) === row.reversed_at ? "skip" : "update");',
      `if (${W}.mergeFeedback(current, row)) { addPlan("knowledge_feedback", row, equalRows("knowledge_feedback", current, row) ? "skip" : "update"); return true; }\n    $&`,
    ],
  ],
};
let done = 0;
registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    const edits = TODAY ? undefined : Object.entries(EDITS).find(([path]) => url.endsWith(path))?.[1];
    if (!edits) return loaded;
    let source = String(loaded.source);
    for (const [from, to] of edits) {
      const count =
        typeof from === "string"
          ? source.split(from).length - 1
          : (source.match(new RegExp(from.source, "g"))?.length ?? 0);
      if (count !== 1) throw new Error(`${count} times in ${url}: ${from}`);
      source =
        typeof from === "string" ? source.replace(from, () => to.replace("$&", () => from)) : source.replace(from, to);
      done += 1;
    }
    return { ...loaded, source };
  },
});
const load = (path) => import(pathToFileURL(join(ROOT, path)).href);
export const { WorkIntelligenceStore } = await load("packages/storage/dist/index.js");
export const { PROJECT_DATA_EXPORT_COLUMNS, PROJECT_DATA_TABLES } = await load("packages/core/dist/index.js");
{
  const m = await load("packages/storage/dist/schema-migrations.js");
  Object.assign(whole, {
    stamped: m.stampedTableSql,
    changes: m.MIGRATION_76_CHANGES,
    sessionClasses: m.MIGRATION_77_SESSION_CLASSES,
  });
}
export const editsDone = () => done;
{
  const store = new WorkIntelligenceStore(":memory:");
  if (!TODAY)
    assertComplete(PROJECT_DATA_EXPORT_COLUMNS, (table) =>
      store.db
        .prepare(
          `SELECT "from" AS "column", "table" AS target, on_delete FROM pragma_foreign_key_list('${table}') WHERE "to" = 'id'`,
        )
        .all(),
    );
  store.close();
}
export const scratch = mkdtempSync(join(tmpdir(), "wi-whole-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
export { whole };
