// Wrong squashes: texts of squash.mjs replaced in memory. The named ones are the mistakes question F asks for and the
// ones this prototype made or could make; the others are made from the source itself, one for each index, column and
// row rewrite left out, so nothing in the squash can be there without a file that needs it.
import { readFileSync } from "node:fs";
import { URL } from "node:url";

const SQUASH = "squash.mjs";
const source = readFileSync(new URL("./squash.mjs", import.meta.url), "utf8");
const named = (question, patches) => ({ question, patches: patches.map((patch) => [SQUASH, ...patch]) });

const NUMBERED = "  let counter = value(";
const OPEN = "db.exec(OPEN_REQUESTS);";

export const MUTANTS = {
  // The five of question F.
  "F1 index missing": named("F", [
    ["  CREATE INDEX idx_outstanding_cleanup_evidence_session\n        ON outstanding_cleanup_proposal_evidence(session_id, project_id);\n", ""],
  ]),
  "F2 respelled before the rows are numbered": named("F", [
    [NUMBERED, `kept.beforeStoredTimes(db, { ...context, timeHashes: null }); kept.afterStoredTimes(db);\n${NUMBERED}`],
  ]),
  "F2 requests numbered before the respelling": named("F", [
    ["  db.exec(EARLY_INDEXES);\n", '  counter += value(`SELECT COUNT(*) FROM (${kept.FOREIGN_SESSION_CITATIONS_SQL})`);\n  number("outstanding_cleanup_requests", "requested_at, id");\n  db.exec(EARLY_INDEXES);\n'],
    ["  counter += cleared; // 61, written below\n  number(\"outstanding_cleanup_requests\", \"requested_at, id\"); // 64\n", ""],
  ]),
  "F3 trigger missing": named("F", [["    kept.voidAuditStampTriggersSql(),\n", ""]]),
  "F4 other default of origin": named("F", [["origin TEXT DEFAULT 'unverified'", "origin TEXT DEFAULT 'server'"]]),
  "F4 other default of change_seq": named("F", [
    ["ALTER TABLE knowledge ADD COLUMN change_seq INTEGER NOT NULL DEFAULT 0", "ALTER TABLE knowledge ADD COLUMN change_seq INTEGER NOT NULL DEFAULT 1"],
  ]),
  ...Object.fromEntries(
    [
      ["w.before_json", " AND json_valid(w.before_json)"],
      ["w.after_json", " AND json_valid(w.after_json)"],
      ["a.after_json", " AND json_valid(a.after_json)"],
      ["a.changed_fields_json", " AND json_valid(a.changed_fields_json)"],
      ["a.before_json", " OR NOT json_valid(a.before_json)"],
    ].map(([column, guard]) => [`F5 broken JSON not handled in ${column}`, named("F", [[guard, ""]])]),
  ),

  // Question E.
  "E1 oldest ledger row dated again": named("E", [
    [OPEN, `${OPEN} db.exec("UPDATE schema_migrations SET applied_at = '2032-01-02T03:04:05.678Z' WHERE version = (SELECT MIN(version) FROM schema_migrations)");`],
  ]),
  "E2 released rows folded into one": named("E", [
    [OPEN, `${OPEN} db.exec("DELETE FROM schema_migrations WHERE version BETWEEN 2 AND 46");`],
  ]),
  "E3 ledger name in another case": named("E", [
    [OPEN, `${OPEN} db.exec("UPDATE schema_migrations SET name = upper(name) WHERE version = 46");`],
  ]),

  // The counter and the numbers taken from it.
  "C1 cancelled zone not counted (50)": named("counter", [
    ['  counter += rows("report_synthesis_requests"); // 50', "  // 50"],
  ]),
  "C2 closed requests counted one by one (56)": named("counter", [
    ['  counter += rows("report_synthesis_requests"); // 56', "  counter += value(\"SELECT COUNT(*) FROM report_synthesis_requests WHERE status IN ('pending', 'processing')\"); // 56"],
  ]),
  "C3 links numbered after the Sessions": named("counter", [
    ['  number("session_links", "created_at, rowid");\n  number("sessions", "id");\n', '  number("sessions", "id");\n  number("session_links", "created_at, rowid");\n'],
  ]),
  "C4 links numbered by id": named("counter", [['number("session_links", "created_at, rowid")', 'number("session_links", "id")']]),
  "C5 evidence numbered by id": named("counter", [['number("evidence", "rowid")', 'number("evidence", "id")']]),
  "C6 requests numbered before the clearing": named("counter", [["  counter += cleared; // 61, written below\n", ""], ["  setCounter.run(counter);\n", "  setCounter.run(counter + cleared);\n"]]),
  "C7 clearing with the last counter": named("counter", [["  setCounter.run(atClearing);\n", "  setCounter.run(counter);\n"]]),
  "C8 page positions counted": named("counter", [["  db.exec(PAGE_POSITIONS); // 72\n", '  db.exec(PAGE_POSITIONS); counter += 1; // 72\n']]),

  // Order and context.
  "O1 columns in another order": named("order", [
    [
      "  ALTER TABLE knowledge ADD COLUMN change_seq INTEGER NOT NULL DEFAULT 0;\n  ALTER TABLE knowledge ADD COLUMN walk_seq INTEGER;\n",
      "  ALTER TABLE knowledge ADD COLUMN walk_seq INTEGER;\n  ALTER TABLE knowledge ADD COLUMN change_seq INTEGER NOT NULL DEFAULT 0;\n",
    ],
  ]),
  "O2 hashes over times not carried": named("order", [
    ["  kept.beforeStoredTimes(db, context);", "  kept.beforeStoredTimes(db, { ...context, timeHashes: null });"],
  ]),
  "O3 named index made after the respelling": named("order", [
    ["  CREATE INDEX idx_session_links_to_walk ON session_links(related_session_id, relation, walk_seq)\n        WHERE removed_at IS NULL;\n", ""],
    ["const LATE_INDEXES = `\n", "const LATE_INDEXES = `\n  CREATE INDEX idx_session_links_to_walk ON session_links(related_session_id, relation, walk_seq)\n        WHERE removed_at IS NULL;\n"],
  ]),
  "O4 items placed before the times are respelled": named("order", [
    ["  db.exec(EARLY_INDEXES);\n", "  db.exec(kept.LIST_MEMBERSHIP_SQL);\n  db.exec(EARLY_INDEXES);\n"],
  ]),
  "O5 archived before the citations are cleared": named("order", [
    ["  setCounter.run(atClearing);\n", "  setCounter.run(atClearing);\n  kept.archiveBehindSuperseding(db, context);\n"],
  ]),
  "O6 clock written into a row": named("order", [
    ["reviewed_at = o.at", "reviewed_at = '2032-01-02T03:04:05.678Z'"],
  ]),
};

const generate = (kind, name, text, replacement = "") => {
  const patches = [[SQUASH, text, replacement]];
  if (source.split(text).length === 2) MUTANTS[`${kind} ${name}`] = { question: kind, patches };
  else throw new Error(`${kind} ${name} does not name one text`);
};
for (const [text, name] of source.matchAll(/^ +CREATE (?:UNIQUE )?INDEX (\w+)[^;]+;/gm)) generate("without index", name, text);
for (const [text, table, column] of source.matchAll(/^ +ALTER TABLE (\w+) ADD COLUMN (\w+)(?:[^;`])+;/gm))
  generate("without column", `${table}.${column}`, text);
for (const [text, name] of source.matchAll(/^ {2}"(idx_\w+)",\n/gm)) generate("kept index", name, text);
for (const name of ["PAGE_POSITIONS", "OPEN_REQUESTS", "OVERTURNED_TIMES"]) {
  const block = new RegExp(`const ${name} = \`([^\`]+)\``).exec(source)[1];
  [...block.matchAll(/ {2}UPDATE (\w+)[^;]+;/g)].forEach(([text, table], index) =>
    generate("without rewrite", `${name} ${index + 1} (${table})`, text),
  );
}
for (const text of [
  "  counter += write(WITHDRAWN_CONFIRMATIONS); // 48\n",
  "    close.run(closed.status, closed.failure_reason, row.id);\n",
  "      insert.run(from, to, from, to, ...kept.reportGroupParameters(group[0]));\n",
  "  kept.addMissingListRows(db);\n",
  "  kept.archiveBehindSuperseding(db, context);\n",
  "    ${kept.LIST_MEMBERSHIP_SQL}\n",
  '    ", decided_at = CASE WHEN status <> \'proposed\' AND decided_at IS NULL THEN created_at ELSE decided_at END",\n',
  "    RELATED_WORK_TRIGGER,\n",
  "    GRANT_TRIGGERS,\n",
  '    kept.projectDataRevisionTriggersSql(["report_summary_replacements"]),\n',
])
  generate("without step", text.trim().replace(/\s+/g, " ").slice(0, 60), text);
for (const [text, table] of source.matchAll(/^ {2}\["(\w+)", WALK(?:_AND_CHANGE)?\],\n/gm)) generate("without stamps", table, text);
