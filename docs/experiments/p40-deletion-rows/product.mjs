// The product with the two rules in it, made in memory: a load hook changes a few lines of the built modules when they
// are imported with `?rules`. No file of the product is written, and the unchanged product stays loadable beside it.
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, WorkIntelligenceStore } from "../p40-version-trigger/lib.mjs";
import { install } from "./rules.mjs";

const DIST = pathToFileURL(join(ROOT, "packages/storage/dist/")).href;
const R = "globalThis.p40Rules";

/** [text that occurs exactly once in the built module, what takes its place] */
export const PATCHES = {
  "project-data-transfer.js": [
    // The one set replaces both checks of today: deleted Sessions and deleted Knowledge pages.
    [
      /const deletedSessions = applyDeletedSessions\(db, selectedBundle\.tables\);/,
      `${R}.db = db; ${R}.filter(db, selectedBundle.tables); const deletedSessions = new Set();`,
    ],
    [
      /const deletedPageIds = deletedKnowledgePageIds\(db, selectedBundle\.tables\);/,
      "const deletedPageIds = new Set();",
    ],
    // A citation of a Session the file does not hold is kept as a logical value.
    [
      /new Map\(clearFileForeignSessionCitations\(.*\)\.map\(\(\{ item, emptied \}\) => \[String\(item\.id\), emptied\]\)\)/,
      "new Map()",
    ],
    [
      /const issueOf = \(table, row\) => dependencyIssue\(table, row, (.*)\);/,
      `const issueOf = (table, row) => { const seen = ${R}.withoutRefs(db, table, row); const issue = dependencyIssue(table, seen, $1); row.project_id = seen.project_id; if (seen.project_id === undefined) delete row.project_id; return issue; };`,
    ],
    [
      /new Map\(rowsByIds\(db, table, "id", selectedBundle\.tables\[table\]\.map\(\(row\) => String\(row\.id\)\)\)/,
      `new Map(${R}.overlay(db, table, rowsByIds(db, table, "id", selectedBundle.tables[table].map((row) => String(row.id))))`,
    ],
    [
      /const columns = citations\.map\(\(\{ column \}\) => column\);/,
      `const columns = [...citations.map(({ column }) => column), ...${R}.writeOnce(table, row, current)];`,
    ],
    // A kept row takes the write-once reference it lacks.
    [
      /( +)addPlan\(planned, plannedRow, disposition, reason, category\);\n( +)\};/,
      `$1const missing = disposition === "keep" && current ? ${R}.writeOnce(table, plannedRow).filter((c) => (current[c] ?? null) === null && (plannedRow[c] ?? null) !== null) : [];\n$1if (missing.length > 0) { addPlan(planned, { ...current, ...Object.fromEntries(missing.map((c) => [c, plannedRow[c]])) }, "update"); return; }\n$1addPlan(planned, plannedRow, disposition, reason, category);\n$2};`,
    ],
    [
      /statement\.run\(\.\.\.rowValues\(table, hydrateRow\(row\), projectDataExportTableColumns\[table\]\)\);/,
      `const split = ${R}.split(table, hydrateRow(row)); statement.run(...rowValues(table, split.row, projectDataExportTableColumns[table])); split.after();`,
    ],
    [
      /statement\.run\(\.\.\.rowValues\(table, full, updatableColumns\(table\)\), \.\.\.checkoutGuards, \.\.\.revisionValues, String\(row\.id\)\);/,
      `const split = ${R}.split(table, full); statement.run(...rowValues(table, split.row, updatableColumns(table)), ...checkoutGuards, ...revisionValues, String(row.id)); split.after();`,
    ],
    [/const transferred = plan\.pages\.imports\.settle\(plan\.pages\.transfers\);/, `${R}.putBack(this.db); $&`],
  ],
  "project-data-export.js": [
    [
      /for \(const row of exportRows\(db, source\)\)/,
      `for (const stored of exportRows(db, source)) { const row = ${R}.overlayExport(db, source.table, stored);`,
    ],
    [/(yield source\.table === "knowledge_pages" \? exportedPageRow\(db, row\) : row;)/, "$1 }"],
  ],
  // The page's own step after the rows writes the same reference once more.
  "knowledge-page-import.js": [
    [
      /checked_through_session_id = \?, reviewed_through_revision/,
      "checked_through_session_id = (SELECT id FROM sessions WHERE id = ?), reviewed_through_revision",
    ],
  ],
  "session-deletion-service.js": [
    [
      /this\.db\.prepare\("DELETE FROM void_audit WHERE session_id = \?"\)\.run\(sessionId\);/,
      `$& ${R}.beforeClearing(this.db, sessionId);`,
    ],
  ],
  "knowledge-service.js": [
    [
      /const current = toKnowledge\(row\);(\s+const currentSanitized)/,
      `const current = toKnowledge(row); const confirmed = ${R}.confirmationBefore(this.db, current);$1`,
    ],
    [/before: cleanCurrent,/, "before: { ...cleanCurrent, ...confirmed },"],
    [
      /next\.updatedAt = written\.updated_at;(\s+)db\.prepare\("UPDATE projects/,
      `next.updatedAt = written.updated_at; ${R}.afterRevert(db, current.id, before, Boolean(baselineSession));$1db.prepare("UPDATE projects`,
    ],
  ],
};

registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    return context.parentURL?.endsWith("?rules") && found.url.startsWith(DIST) && !found.url.endsWith("?rules")
      ? { ...found, url: `${found.url}?rules` }
      : found;
  },
  load(url, context, next) {
    if (!url.startsWith(DIST) || !url.endsWith("?rules")) return next(url, context);
    const loaded = next(url.slice(0, -"?rules".length), { ...context, format: "module" });
    let source = String(loaded.source);
    for (const [from, to] of PATCHES[url.slice(DIST.length, -"?rules".length)] ?? []) {
      const count = source.match(new RegExp(from.source, `${from.flags}g`))?.length ?? 0;
      if (count !== 1) throw new Error(`${url}: ${count} places match ${from}`);
      source = source.replace(from, to);
    }
    return { ...loaded, source, shortCircuit: true };
  },
});
const { WorkIntelligenceStore: RulesStore } = await import(`${DIST}index.js?rules`);

/** `now`: the product as it is. `rules`: with both rules, and their tables installed. */
export function openStore(file, mode = "rules") {
  if (mode === "now") return new WorkIntelligenceStore(file);
  const store = new RulesStore(file);
  install(store.db);
  return store;
}
