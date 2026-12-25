// The report rule put into the compiled copy (from docs/experiments/p30-feedback-backfill/replica.mjs at ff497a90), and
// what joins it to the reminders, the import and the indexes. Each text must occur exactly as often as stated, so a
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
  // The revision of a decision: the row's counter and the answer the person saw, which a report moves alone.
  "agent-decision-order.js": {
    head: IMPORT_RULE("derivedColumn, DERIVED_COLUMNS") + `import { createHash } from "node:crypto";\n`,
    edits: [
      [
        "return `${hashDatabase(databaseId)}.${changeSeq}`;",
        "const seen = typeof changeSeq === 'number' ? { change_seq: changeSeq } : changeSeq;\n    return `${hashDatabase(databaseId)}.${seen.change_seq}${!globalThis.p30Mutant?.includes('the revision is the counter alone') ? '.' + createHash('sha256').update(JSON.stringify(DERIVED_COLUMNS.map((column) => seen[column] ?? null))).digest('hex').slice(0, 16) : ''}`;",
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
        `const MIGRATIONS_AFTER = [{ version: 78, name: "p30-reports", sql: "", after: (db) => migrateReports(db, (db) => stampedTableSql(db, { table: "knowledge_feedback", stamps: ["walk_seq"], previous: ["walk_seq"], changes: MIGRATION_76_CHANGES.knowledge_feedback })) },
    { version: 79, name: "p30-whole", sql: (db) => wholeSql(db) }];\nconst MIGRATIONS = [`,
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
      // Only a write of its content is a version of it.
      [
        `sessions: ["created_at", "updated_at", "voided_at"]`,
        `sessions: globalThis.p30Mutant?.includes("a Session's version is any write") ? ["created_at", "updated_at", "voided_at"] : ["created_at", "content_updated_at", "voided_at"]`,
      ],
      // NULL there means "read updated_at" (migration 42).
      ["const value = row[field];", 'const value = row[field] ?? (field === "content_updated_at" ? row.updated_at : undefined);'],
      ["`COALESCE(${field}, '')`", "field === \"content_updated_at\" ? `COALESCE(${field}, updated_at, '')` : `COALESCE(${field}, '')`"],
    ],
  },
  "search-repository.js": {
    head: IMPORT_RULE("inDoubtSql, conflictedSql"),
    edits: [
      // The doubt is the one derived answer, not a second comparison of times; a conflict alone is a doubt too.
      [
        /SELECT knowledge_id,\n +SUM\(kind <> 'contradicted'\) AS confirmed,[\s\S]*?GROUP BY f\.knowledge_id/,
        `SELECT k.id AS knowledge_id, \${inDoubtSql("k")} AS disputed,
                (SELECT COUNT(*) FROM knowledge_feedback f INDEXED BY idx_knowledge_feedback_knowledge_occurred_walk
                 WHERE f.knowledge_id = k.id AND f.kind <> 'contradicted' AND \${LIVE_FEEDBACK_SQL("f")} AND NOT \${conflictedSql("f")}) AS confirmed
         FROM json_each(?) ids CROSS JOIN knowledge k INDEXED BY sqlite_autoindex_knowledge_1 ON k.id = ids.value`,
      ],
      [
        /const disputed = row\.last_contradicted_at[\s\S]*?;\n/,
        "const disputed = Boolean(row.disputed);\n",
      ],
    ],
  },
  // "Still counts" for every reader at once: not withdrawn, and its Session is stored and not voided (L1).
  "query/validity.js": {
    head: `import { validSql } from "../p30-feedback.js";\n`,
    edits: [["return `${alias}.reversed_at IS NULL`;", 'return globalThis.p30Mutant?.includes("a voided report is live to other readers") ? `${alias}.reversed_at IS NULL` : `(${validSql(alias)})`;']],
  },
  "session-record-service.js": {
    head: IMPORT_RULE("reportedItems, withdrawConventionsInDoubt"),
    edits: [
      [
        "                this.touchSession(input.sessionId, occurredAt, { content: true });\n                this.db.prepare(\"UPDATE projects",
        '                this.touchSession(input.sessionId, occurredAt, { content: true });\n                withdrawConventionsInDoubt(this.db, reportedItems(this.db, [input.sessionId]), occurredAt, "void");\n                this.db.prepare("UPDATE projects',
      ],
      [
        "                    .run(nextCompletedAt, nextCompletedAt, input.sessionId);\n",
        '                    .run(nextCompletedAt, nextCompletedAt, input.sessionId);\n                withdrawConventionsInDoubt(this.db, reportedItems(this.db, [input.sessionId]), updatedAt, "retime");\n',
      ],
    ],
  },
  "session-deletion-service.js": {
    head: IMPORT_RULE("reportedItems, withdrawConventionsInDoubt"),
    edits: [
      [
        'this.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);\n                const deletedAt = nowIso();\n',
        `const reported = reportedItems(this.db, [sessionId]);
                this.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
                const deletedAt = nowIso();
                withdrawConventionsInDoubt(this.db, reported, deletedAt, "delete");
                this.db.prepare(\`UPDATE knowledge_feedback SET seen_json = (SELECT json_group_array(value) FROM json_each(seen_json) WHERE value <> ?1)
                  WHERE seen_json IS NOT NULL AND knowledge_id IN (SELECT value FROM json_each(?2)) AND EXISTS (SELECT 1 FROM json_each(seen_json) WHERE value = ?1)\`)
                  .run(sessionId, JSON.stringify(reported));\n`,
      ],
    ],
  },
  "knowledge-service.js": {
    head: IMPORT_RULE(
      "derivedColumn, inDoubtSql, validSql, conflictedSql, atSql, personsTime, confirmByPerson, withdrawConventionsInDoubt, reportOfSession, USED_SENTENCE, CORRECTED_SENTENCE",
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
      // The times shown beside the counts are the reports' own (ruling 4).
      ["MAX(CASE WHEN kind <> 'contradicted' THEN occurred_at END)", 'MAX(CASE WHEN kind <> \'contradicted\' THEN ${atSql("f")} END)'],
      ["MAX(CASE WHEN kind = 'contradicted' THEN occurred_at END)", 'MAX(CASE WHEN kind = \'contradicted\' THEN ${atSql("f")} END)'],
      ["AND f.kind = 'applied' AND ${LIVE_FEEDBACK_SQL(\"f\")}", "AND f.kind = 'applied' AND ${LIVE_FEEDBACK_SQL(\"f\")} AND NOT ${conflictedSql(\"f\")}"],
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
        "confirmByPerson(this.db, { id: auditId, knowledge: next.id, project: next.projectId, at: next.lastConfirmedAt });",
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
            withdrawConventionsInDoubt(this.db, [id], completedAt, "report");
            const after = toKnowledge(knowledgeRowById(this.db, id));
            const conventionWithdrawn = Boolean(before.conventionConfirmedAt) && !after.conventionConfirmedAt;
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
            withdrawConventionsInDoubt(this.db, [knowledgeId], updatedAt, "withdraw");
            const next = toKnowledge(knowledgeRowById(this.db, knowledgeId));
            this.insertKnowledgeAudit({ knowledge: next, before: current, action: "updated", changedFields: ["lastConfirmedAt",
                ...(JSON.stringify(current.review) !== JSON.stringify(next.review) ? ["review"] : [])], occurredAt: updatedAt });\n`,
      ],
    ],
  },
  "project-data-transfer.js": {
    head: IMPORT_RULE("convertFile, dropDeletedSeen, sameReport, planSameReport, isSameReport, inDoubtSql, plannedDoubts, withdrawConventionsInDoubt"),
    edits: [
      // A report, a link or evidence moves `updated_at` alone and travels as its own row, so a copy that differs only there
      // is the same version; compared, it is refused as "the same id with other content" for good.
      [
        'sessions: ["redaction_count", "content_updated_at"],',
        `sessions: ["redaction_count", ...(globalThis.p30Mutant?.includes("a Session's other time is compared") || globalThis.p30Mutant?.includes("a Session's version is any write") ? ["content_updated_at"] : ["updated_at"])],`,
      ],
      ['!(table === "sessions" && field === "content_updated_at")', '!(table === "sessions" && (field === "content_updated_at" || field === "updated_at"))'],
      // The content time is a difference of its own, except to a copy from before the column.
      [
        "if (derived?.includes(column) || sameColumnValue(table, column, leftValue, rightValue))",
        'if (derived?.includes(column) || sameColumnValue(table, column, leftValue, rightValue) || (table === "sessions" && column === "content_updated_at" && !(leftValue && rightValue)))',
      ],
      [
        "    const deletedSessions = applyDeletedSessions(db, selectedBundle.tables);\n",
        "    convertFile(selectedBundle.tables, hydrateRow);\n    dropDeletedSeen(db, selectedBundle.tables.knowledge_feedback);\n    const deletedSessions = applyDeletedSessions(db, selectedBundle.tables);\n",
      ],
      // The same row on both computers is joined like the same report under two ids: what a confirmation saw differs once
      // one of them deleted a Session for good.
      [
        "if (current && table === \"knowledge_feedback\" && planFeedbackReversal(current, row, addPlan))",
        'if (current && table === "knowledge_feedback" && (isSameReport(current, row) ? (planSameReport(current, row, addPlan), true) : planFeedbackReversal(current, row, addPlan)))',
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
      // The state is derived, so no row can show a confirmation its report withdrew. What the tail still owes is the
      // marks of the items the reports and Sessions of the file put in doubt.
      [
        /const reversed = reversedConfirmations\([\s\S]*?\}\);\n/,
        'const doubts = globalThis.p30Mutant?.includes("the tail reads the empty column") ? new Set() : plannedDoubts(db, { knowledge: written, feedback, sessions: hydrated("sessions") });\n',
      ],
      ["const reversedIds = new Map(reversed.map((entry) => [entry.id, entry]));", ""],
      ["[...superseded, ...reversedIds.keys()]", "[...superseded, ...doubts]"],
      ["const revert = reversedIds.get(id);", ""],
      ["after.review_json === null && revert?.before.review !== undefined", "doubts.has(id)"],
      [
        'current.status === "active" && current.review_json === null;',
        'current.status === "active" && !db.prepare(`SELECT ${inDoubtSql("k")} AS doubt FROM knowledge k WHERE id = ?`).get(id).doubt;',
      ],
      [
        "    });\n    return { superseded, reversed, effects };",
        "    }).filter((effect) => effect.archived || effect.conventionWithdrawn);\n    const reversed = effects.filter((effect) => !effect.archived).map(({ id }) => ({ id }));\n    return { superseded, reversed, effects };",
      ],
      [
        "revertConfirmations(this.db, plan.reversedConfirmations);",
        `{
                const doubted = plan.reversedConfirmations.map(({ id }) => id);
                const withdrawn = withdrawConventionsInDoubt(this.db, doubted, nowIso(), "import");
                if (withdrawn.length !== doubted.length) throw new Error("The plan of the marks is not what the import wrote.");
            }`,
      ],
      [
        "\"SELECT project_id, COUNT(*) AS total FROM knowledge WHERE convention_confirmed_at IS NOT NULL AND convention_confirmed_at <> '' AND status = 'active' AND review_json IS NULL GROUP BY project_id\"",
        "`SELECT project_id, COUNT(*) AS total FROM knowledge k WHERE convention_confirmed_at IS NOT NULL AND convention_confirmed_at <> '' AND status = 'active' AND NOT ${inDoubtSql(\"k\")} GROUP BY project_id`",
      ],
    ],
  },
  // The settled contradictions are left out of the fingerprint by the derived time; the column is empty now.
  "attention-service.js": {
    head: `import { standingFrom as p30Standing } from "./p30-feedback.js";\n`,
    edits: [
      [
        /SELECT f\.knowledge_id AS id, json_group_array\(f\.session_id\) AS sessions FROM json_each\(\?\) ids[\s\S]*?GROUP BY f\.knowledge_id/,
        `\${globalThis.p30Mutant?.includes("fingerprint reads the empty column")
            ? \`SELECT f.knowledge_id AS id, json_group_array(f.session_id) AS sessions FROM json_each(?) ids
                 CROSS JOIN knowledge_feedback f ON f.knowledge_id = ids.value
                 WHERE f.kind = 'contradicted' AND f.reversed_at IS NULL
                   AND f.occurred_at > COALESCE((SELECT last_confirmed_at FROM knowledge WHERE id = f.knowledge_id), '')
                 GROUP BY f.knowledge_id\`
            : \`SELECT k.id, (SELECT json_group_array(x.session_id) \${p30Standing("k")}) AS sessions
                 FROM json_each(?) ids CROSS JOIN knowledge k ON k.id = ids.value\`}`,
      ],
      [
        "WHERE s.voided_at IS NULL AND ${condition}",
        'WHERE ${globalThis.p30Mutant?.includes("the items of a voided Session stay open") ? "1" : "s.voided_at IS NULL"} AND ${condition}',
      ],
    ],
  },
  // The fingerprint: the whole sets already say what the times and the one shown Session said.
  "attention-facts.js": {
    edits: [
      [
        "item.review.at, item.review.sessionId ?? null, setOf(item.conflicts)",
        '...(globalThis.p30Mutant?.includes("times in the fingerprint") ? [item.review.at, item.review.sessionId ?? null] : []), ...(globalThis.p30Mutant?.includes("the fingerprint leaves the set out") ? [] : [setOf(item.conflicts)])',
      ],
      [
        "item.since, setOf(item.hits)",
        '...(globalThis.p30Mutant?.includes("times in the fingerprint") ? [item.since] : []), setOf(item.hits)',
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
