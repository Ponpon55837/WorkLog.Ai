// A copy of the built storage package (`pnpm build` first) in a temporary folder, with the prototype put in by exact
// text replacements. Each text must occur exactly as often as stated, so a changed product fails here, not silently.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { isMainThread, workerData } from "node:worker_threads";

const here = fileURLToPath(new URL(".", import.meta.url));
const storage = join(here, "../../../packages/storage");
export const productUrl = pathToFileURL(join(storage, "dist/index.js")).href;
/** A worker uses its parent's folder and the replica already in it. */
export const directory = isMainThread
  ? mkdtempSync(join(realpathSync(tmpdir()), "p30-feedback-"))
  : workerData.directory;
if (isMainThread) process.on("exit", () => rmSync(directory, { recursive: true, force: true }));

export const PROTOTYPE_VERSION = 76;
const SQL_COLUMNS = ["last_confirmed_at", "last_confirmed_session_id", "review_json"];
/** `k.<column>` inside a template literal becomes the derived expression. */
const derive = (text, columns = SQL_COLUMNS, named = false) =>
  columns.reduce(
    (sql, column) =>
      sql.replace(
        new RegExp(`\\bk\\.${column}\\b`, "g"),
        `\${derivedColumn("k", "${column}")}${named ? ` AS ${column}` : ""}`,
      ),
    text,
  );
const IMPORT_RULE = (names) => `import { ${names} } from "./p30-feedback.js";\n`;

/** file -> [text, replacement, occurrences = 1][]; `head` is put before the file. */
const EDITS = {
  "session-record-codecs.js": {
    head: IMPORT_RULE("derivedColumn, DERIVED_COLUMNS"),
    edits: [
      [
        'return [...KNOWLEDGE_COLUMNS, ...stamps].map((column) => `${alias}.${column}`).join(", ");',
        'return [...KNOWLEDGE_COLUMNS, ...stamps].map((column) => DERIVED_COLUMNS.includes(column) ? `${derivedColumn(alias, column)} AS ${column}` : `${alias}.${column}`).join(", ");',
      ],
    ],
  },
  "knowledge-repository.js": {
    head: IMPORT_RULE("derivedColumn"),
    edits: [
      ["COALESCE(k.review_json, '') <> '' AS needs_review`", derive("k.review_json IS NOT NULL AS needs_review`")],
    ],
  },
  "knowledge-review-hint.js": {
    head: IMPORT_RULE("derivedColumn"),
    edits: [
      [
        "k.last_confirmed_at, k.last_confirmed_session_id",
        derive("k.last_confirmed_at, k.last_confirmed_session_id", undefined, true),
      ],
    ],
  },
  "schema-migrations.js": {
    head: IMPORT_RULE("migrateReports"),
    edits: [
      [
        "        after: archiveBehindSuperseding,\n    },\n];",
        `        after: archiveBehindSuperseding,\n    },\n    { version: ${PROTOTYPE_VERSION}, name: "p30-prototype", sql: "", after: migrateReports },\n];`,
      ],
    ],
  },
  "version-rank.js": {
    edits: [
      [`knowledge: ["created_at", "updated_at", "last_confirmed_at"]`, `knowledge: ["created_at", "updated_at"]`],
    ],
  },
  "search-repository.js": {
    head: IMPORT_RULE("validSql, conflictedSql"),
    edits: [
      [
        'WHERE f.knowledge_id IN (SELECT value FROM json_each(?)) AND ${LIVE_FEEDBACK_SQL("f")}',
        'WHERE f.knowledge_id IN (SELECT value FROM json_each(?)) AND ${validSql("f")} AND NOT ${conflictedSql("f")}',
      ],
    ],
  },
  "knowledge-service.js": {
    head: IMPORT_RULE(
      "derivedColumn, inDoubtSql, validSql, conflictedSql, personsTime, reportOfSession, USED_SENTENCE, CORRECTED_SENTENCE",
    ),
    edits: [
      [
        "k.last_confirmed_at, k.last_confirmed_session_id, k.review_json`;",
        derive("k.last_confirmed_at, k.last_confirmed_session_id, k.review_json`;", undefined, true),
      ],
      ["OR k.review_json IS NOT NULL", 'OR ${inDoubtSql("k")}', 2],
      ["AND k.review_json IS NULL", derive("AND k.review_json IS NULL"), 2],
      [
        '         WHERE ${LIVE_FEEDBACK_SQL("f")}\n         GROUP BY',
        '         WHERE ${validSql("f")} AND NOT ${conflictedSql("f")}\n         GROUP BY',
      ],
      ["const audit = {\n        id: randomUUID(),", "const audit = {\n        id: input.id ?? randomUUID(),"],
      // A person's confirmation: its report is written, no column is.
      [
        "...(input.confirm ? { lastConfirmedAt: updatedAt } : {}),",
        "...(input.confirm ? { lastConfirmedAt: personsTime(this.db, current.id, updatedAt) } : {}),",
      ],
      [
        "               last_confirmed_at = @lastConfirmedAt,\n               last_confirmed_session_id = @lastConfirmedSessionId,\n               review_json = @review,\n",
        "",
      ],
      [
        "                    lastConfirmedAt: next.lastConfirmedAt ?? null,\n                    lastConfirmedSessionId: next.lastConfirmedSessionId ?? null,\n                    review: next.review ? JSON.stringify(next.review) : null,\n",
        "",
      ],
      [
        'this.insertFeedback(auditId, next, "manual_confirm", updatedAt);',
        'this.insertFeedback(auditId, next, "manual_confirm", next.lastConfirmedAt);',
      ],
      // A Session's report: the fact is written, and what it changed is read back.
      ["if (applied ? row.reported_applied : row.reported_contradicted)\n                continue;\n", ""],
      ['            counts[applied ? "applied" : "contradicted"] += 1;\n', ""],
      [
        /const confirmationMoves = applied && [\s\S]*?this\.insertFeedback\(auditId, after, applied \? "applied" : "contradicted", completedAt, sessionId\);/,
        `const auditId = randomUUID();
            const now = nowIso();
            const said = reportOfSession(this.db, { id: auditId, knowledge: id, project: projectId, session: sessionId,
                kind: applied ? "applied" : "contradicted", at: completedAt, now });
            if (said === "used") {
                warn(id, applied ? "applied_already_corrected" : "contradicted_already_corrected", USED_SENTENCE);
                continue;
            }
            counts[applied ? "applied" : "contradicted"] += 1;
            if (said === "repeated") continue;
            if (said === "corrected") warn(id, "opposite_report_withdrawn", CORRECTED_SENTENCE);
            const after = toKnowledge(knowledgeRowById(this.db, id));
            const conventionWithdrawn = !before.review && after.review && withdrawConvention(after, "needs_review", "system", completedAt);
            if (conventionWithdrawn)
                this.db.prepare("UPDATE knowledge SET convention_confirmed_at = ?, convention_withdrawal_json = ? WHERE id = ?")
                    .run(after.conventionConfirmedAt ?? null, JSON.stringify(after.conventionWithdrawal), id);
            this.insertKnowledgeAudit({ id: auditId, knowledge: after, before, action: "updated", occurredAt: completedAt,
                changedFields: [
                    ...(before.lastConfirmedAt !== after.lastConfirmedAt ? ["lastConfirmedAt"] : []),
                    ...(JSON.stringify(before.review) !== JSON.stringify(after.review) ? ["review"] : []),
                    ...(conventionWithdrawn ? ["convention"] : []),
                ] });`,
      ],
      // A withdrawal only marks the report: no snapshot to put back, so it needs no audit row to exist.
      ["`SELECT f.id, f.occurred_at, a.before_json,", "`SELECT f.id, f.occurred_at,"],
      [
        "FROM knowledge_feedback f JOIN knowledge_audit a ON a.id = f.id\n           WHERE f.knowledge_id = ?",
        "FROM knowledge_feedback f\n           WHERE f.knowledge_id = ?",
      ],
      ["            const before = priorConfirmation(confirmation?.before_json);\n", ""],
      ["if (!before || !stillLatest) {", "if (!stillLatest) {"],
      [
        /const next = revertConfirmation\(this\.db, current, before, updatedAt\);\n[^\n]*\n([^\n]*)\n/,
        `$1
            const next = toKnowledge(knowledgeRowById(this.db, knowledgeId));
            this.insertKnowledgeAudit({ knowledge: next, before: current, action: "updated", changedFields: ["lastConfirmedAt",
                ...(JSON.stringify(current.review) !== JSON.stringify(next.review) ? ["review"] : [])], occurredAt: updatedAt });\n`,
      ],
    ],
  },
  "project-data-transfer.js": {
    head: IMPORT_RULE("convertFile, sameReport, planSameReport, derivedColumn"),
    edits: [
      [
        "    const deletedSessions = applyDeletedSessions(db, selectedBundle.tables);\n",
        "    convertFile(selectedBundle.tables, hydrateRow);\n    const deletedSessions = applyDeletedSessions(db, selectedBundle.tables);\n",
      ],
      [
        "            const unique = existingUniqueRow(db, table, row, undefined, decisionSets.released);\n",
        `            const local = table === "knowledge_feedback" ? sameReport(db, row) : undefined;
            if (local) {
                planSameReport(local, row, addPlan);
                continue;
            }
            const unique = existingUniqueRow(db, table, row, undefined, decisionSets.released);\n`,
      ],
      // The state is derived, so no row can show a confirmation its report withdrew.
      [/const reversed = reversedConfirmations\([\s\S]*?\}\);\n/, "const reversed = [];\n"],
      [
        "AND status = 'active' AND review_json IS NULL GROUP BY project_id\"",
        "AND status = 'active' GROUP BY project_id\"",
      ],
    ],
  },
};

function edited(source, file, { head = "", edits }) {
  let text = source;
  for (const [from, to, times = 1] of edits) {
    const found =
      typeof from === "string" ? text.split(from).length - 1 : (text.match(new RegExp(from, "g")) ?? []).length;
    if (found !== times) throw new Error(`${file}: expected ${times} of ${String(from).slice(0, 80)}, found ${found}`);
    text = typeof from === "string" ? text.split(from).join(to) : text.replace(from, to);
  }
  return head + text;
}

let made;
/** The URL of the replica's index; one replica per process, wrong versions are switched by `globalThis.p30Mutant`. */
export function replicaUrl() {
  if (made) return made;
  const target = join(directory, "packages/storage");
  made = pathToFileURL(join(target, "dist/index.js")).href;
  if (!isMainThread) return made;
  mkdirSync(target, { recursive: true });
  // The build reads `scripts/` relative to the repository root.
  symlinkSync(join(storage, "../../scripts"), join(directory, "scripts"));
  cpSync(join(storage, "dist"), join(target, "dist"), { recursive: true });
  cpSync(join(storage, "package.json"), join(target, "package.json"));
  symlinkSync(join(storage, "node_modules"), join(target, "node_modules"));
  cpSync(join(here, "feedback.mjs"), join(target, "dist/p30-feedback.js"));
  for (const [file, change] of Object.entries(EDITS)) {
    const path = join(target, "dist", file);
    writeFileSync(path, edited(readFileSync(path, "utf8"), file, change));
  }
  return made;
}
export const ruleUrl = () => new URL("p30-feedback.js", replicaUrl()).href;
export const probeUrl = (base) => new URL("query/read-probe.js", base).href;
