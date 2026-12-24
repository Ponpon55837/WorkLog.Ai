// The report rule put into the compiled copy (from docs/experiments/p30-feedback-backfill/replica.mjs at ff497a90), and
// what joins it to the reminders, the projections and the indexes. Each text must occur exactly as often as stated, so a
// changed product fails here, not silently.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
  // The proposed revision of a decision: the row's counter and the answer the person saw, which a report moves alone.
  "agent-decision-order.js": {
    head: IMPORT_RULE("derivedColumn, DERIVED_COLUMNS") + `import { createHash } from "node:crypto";\n`,
    edits: [
      [
        "return `${hashDatabase(databaseId)}.${changeSeq}`;",
        "const seen = typeof changeSeq === 'number' ? { change_seq: changeSeq } : changeSeq;\n    return `${hashDatabase(databaseId)}.${seen.change_seq}${globalThis.p30Mutant?.includes('the revision names the answer') ? '.' + createHash('sha256').update(JSON.stringify(DERIVED_COLUMNS.map((column) => seen[column] ?? null))).digest('hex').slice(0, 16) : ''}`;",
      ],
      [
        '"SELECT change_seq FROM knowledge WHERE id = ?"',
        '`SELECT change_seq, ${DERIVED_COLUMNS.map((column) => `${derivedColumn("k", column)} AS ${column}`).join(", ")} FROM knowledge k WHERE id = ?`',
      ],
      ["knowledgeRevision(readConnectionDatabaseId(db), row.change_seq)", "knowledgeRevision(readConnectionDatabaseId(db), row)"],
    ],
  },
  "agent-review-service.js": {
    edits: [["knowledge.get(row.item_id).change_seq)", "knowledge.get(row.item_id))"]],
  },
  // One index, two lower bounds: SQLite starts from the first one written.
  "knowledge-page-progress.js": {
    edits: [
      [
        "s.receipt_revision > 0 AND s.receipt_revision > ? AND",
        "${globalThis.p30Mutant?.includes('the reviewed revision first') ? 's.receipt_revision > ? AND s.receipt_revision > 0' : 's.receipt_revision > 0 AND s.receipt_revision > ?'} AND",
      ],
    ],
  },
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
    head: IMPORT_RULE("migrateReports") + `import { wholeSql } from "./p30-whole.js";\n`,
    edits: [
      [
        "const MIGRATIONS = [",
        `const MIGRATIONS_AFTER = [{ version: 79, name: "p30-reports", sql: "", after: migrateReports },
    { version: 80, name: "p30-whole", sql: (db) => wholeSql(db) }];\nconst MIGRATIONS = [`,
      ],
      [
        "export const LATEST_SCHEMA_VERSION =",
        "MIGRATIONS.push(...MIGRATIONS_AFTER);\nexport const LATEST_SCHEMA_VERSION =",
      ],
    ],
  },
  "version-rank.js": {
    edits: [
      [`knowledge: ["created_at", "updated_at", "last_confirmed_at"]`, `knowledge: ["created_at", "updated_at"]`],
      // The proposed rule for a Session: only a write of its content is a version of it.
      [
        `sessions: ["created_at", "updated_at", "voided_at"]`,
        `sessions: globalThis.p30Mutant?.includes("a Session's version is its content's") ? ["created_at", "content_updated_at", "voided_at"] : ["created_at", "updated_at", "voided_at"]`,
      ],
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
      "derivedColumn, inDoubtSql, validSql, conflictedSql, personsTime, rememberSeen, reportOfSession, USED_SENTENCE, CORRECTED_SENTENCE",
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
        'this.insertFeedback(auditId, next, "manual_confirm", next.lastConfirmedAt);\n                rememberSeen(this.db, auditId, next.id);',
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
  // The settled contradictions are left out of the fingerprint by the derived time; the column is empty now.
  "attention-service.js": {
    head: `import { standingSql as p30Standing } from "./p30-feedback.js";\n`,
    edits: [
      [
        /SELECT f\.knowledge_id AS id, json_group_array\(f\.session_id\) AS sessions FROM json_each\(\?\) ids[\s\S]*?GROUP BY f\.knowledge_id/,
        `\${globalThis.p30Mutant?.includes("fingerprint reads the empty column")
            ? \`SELECT f.knowledge_id AS id, json_group_array(f.session_id) AS sessions FROM json_each(?) ids
                 CROSS JOIN knowledge_feedback f ON f.knowledge_id = ids.value
                 WHERE f.kind = 'contradicted' AND f.reversed_at IS NULL
                   AND f.occurred_at > COALESCE((SELECT last_confirmed_at FROM knowledge WHERE id = f.knowledge_id), '')
                 GROUP BY f.knowledge_id\`
            : \`SELECT k.id, json_group_array(x.session_id) AS sessions FROM json_each(?) ids
                 CROSS JOIN knowledge k ON k.id = ids.value CROSS JOIN knowledge_feedback x ON x.knowledge_id = k.id
                 WHERE \${p30Standing("k")} GROUP BY k.id\`}`,
      ],
      [
        "WHERE s.voided_at IS NULL AND ${condition}",
        'WHERE ${globalThis.p30Mutant?.includes("the items of a voided Session stay open") ? "1" : "s.voided_at IS NULL"} AND ${condition}',
      ],
    ],
  },
  // The proposed fingerprint: the whole sets already say what the times and the one shown Session said.
  "attention-facts.js": {
    edits: [
      [
        "item.review.at, item.review.sessionId ?? null, setOf(item.conflicts)",
        '...(globalThis.p30Mutant?.includes("no times in the fingerprint") ? [] : [item.review.at, item.review.sessionId ?? null]), ...(globalThis.p30Mutant?.includes("the fingerprint leaves the set out") ? [] : [setOf(item.conflicts)])',
      ],
      [
        "item.since, setOf(item.hits)",
        '...(globalThis.p30Mutant?.includes("no times in the fingerprint") ? [] : [item.since]), setOf(item.hits)',
      ],
    ],
  },
  "../../core/dist/project-data-columns.js": {
    edits: [
      [
        'knowledge_feedback: ["id", "knowledge_id", "project_id", "session_id", "kind", "occurred_at", "reversed_at"]',
        'knowledge_feedback: ["id", "knowledge_id", "project_id", "session_id", "kind", "occurred_at", "reversed_at", "seen_json"]',
      ],
    ],
  },
  "projector/projections.js": {
    head: `import { PAGE_SOURCES } from "../p30-whole.js";\n`,
    edits: [["[SESSION_PATHS]", "[SESSION_PATHS, PAGE_SOURCES]"]],
  },
  "projector/derived-tables.js": { edits: [['"session_paths",', '"session_paths",\n    "page_sources",']] },
  "database-schema.js": {
    head: `import { WIDE_SQL, LENGTH_INDEX_SQL } from "./p30-whole.js";\n`,
    edits: [
      [
        '"CREATE INDEX idx_sessions_project_voided_completed ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC)"',
        "WIDE_SQL",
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


export function applyEdits(dist) {
  for (const [file, change] of Object.entries(EDITS)) {
    const path = join(dist, file);
    writeFileSync(path, edited(readFileSync(path, "utf8"), file, change));
  }
}
