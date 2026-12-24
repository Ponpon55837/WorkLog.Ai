/*
 * The prototypes of README part C, as replacements in a copy of the built product (`packages/storage/dist`). A
 * replacement whose text is not there exactly once stops the run, so a changed product cannot be measured by accident.
 * `wrong` is a version of the same idea with the mistake its check must catch.
 */
const INDEX_REBUILT_LATER = [
  "idx_sessions_project_completed_id",
  "idx_sessions_project_created_id",
  "idx_sessions_project_voided_completed",
  "idx_sessions_created_id",
  "idx_knowledge_feedback_knowledge_occurred_id",
  "idx_knowledge_audit_knowledge_occurred",
  "idx_knowledge_candidates_project_status",
  "idx_knowledge_candidates_project_status_decided",
  "idx_knowledge_candidates_reviewed_by",
  "idx_agent_review_items_project_kind_decided",
  "idx_knowledge_project_created_id",
  "idx_knowledge_project_superseding",
  "idx_knowledge_feedback_project_occurred_id",
  "idx_knowledge_project_status_updated_id",
  "idx_outstanding_items_project_status_id",
  "idx_session_links_from_created",
  "idx_session_links_to_created",
];

/** Takes the first CREATE INDEX of `name` out of the migrations and lets every later DROP of it find nothing. */
function withoutFirstIndex(text, name) {
  const create = new RegExp(`CREATE INDEX ${name} ON [^;]+;`);
  if (!create.test(text)) throw new Error(`No CREATE INDEX ${name}.`);
  return text.replace(create, "").replaceAll(`DROP INDEX ${name};`, `DROP INDEX IF EXISTS ${name};`);
}

function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`Not there exactly once: ${from.slice(0, 80)}`);
  return text.replace(from, () => to);
}

const HASHES = "stored-time-hashes.js";
const TIMES = "stored-times.js";
const SPACE = "upgrade-space.js";

function shareStaleness(text, clear) {
  let next = replaceOnce(
    text,
    "    const pages = new KnowledgePageService(db,",
    `    const computed = knowledge.computeStaleness.bind(knowledge);
    knowledge.computeStaleness = (byProject, limits) => {
        const missing = new Map();
        const results = new Map();
        for (const [projectId, group] of byProject)
            for (const item of group) {
                if (!passStaleness.has(item.id)) missing.set(projectId, [...(missing.get(projectId) ?? []), item]);
                else if (passStaleness.get(item.id) !== undefined) results.set(item.id, passStaleness.get(item.id));
            }
        const fresh = missing.size === 0 ? { results: new Map(), complete: true } : computed(missing, limits);
        for (const group of missing.values())
            for (const item of group) {
                const result = fresh.results.get(item.id);
                if (fresh.complete) passStaleness.set(item.id, result);
                if (result !== undefined) results.set(item.id, result);
            }
        return { results, complete: fresh.complete };
    };
    const pages = new KnowledgePageService(db,`,
  );
  next = replaceOnce(next, "function readers(db) {", "const passStaleness = new Map();\nfunction readers(db) {");
  next = replaceOnce(
    next,
    "current: (db) => HOLDERS.map((holder) => currentKeys(db, holder)),",
    "current: (db) => { passStaleness.clear(); return HOLDERS.map((holder) => currentKeys(db, holder)); },",
  );
  return clear
    ? replaceOnce(next, "carry(db, current) {", "carry(db, current) {\n        passStaleness.clear();")
    : next;
}

function onePreflightScan(text, narrowed) {
  return replaceOnce(
    text,
    "        for (const entry of presentTimeColumns(db, columns)) {\n            const column = quoteIdentifier(entry.column);\n            collect(entry,",
    `        const suspect = new Set();
        for (const [table, listed] of columnsByTable(presentTimeColumns(db, columns))) {
            const some = listed.map((entry) => {
                const column = quoteIdentifier(entry.column);
                const index = entries.push(entry) - 1;
                return \`(NOT \${storedTimeSql(column, entry)} AND stored_time_unread(\${index}, \${column}))\`;
            });
            if (db.prepare(\`SELECT 1 FROM \${quoteIdentifier(table)} WHERE \${some${narrowed ? ".slice(0, 1)" : ""}.join(" OR ")} LIMIT 1\`).get()) suspect.add(table);
        }
        for (const entry of presentTimeColumns(db, columns)) {
            if (!suspect.has(entry.table)) continue;
            const column = quoteIdentifier(entry.column);
            collect(entry,`,
  );
}

const reorderedOnly = (text, where) =>
  replaceOnce(
    text,
    "       FROM ${table} ORDER BY ${session}, ${column}, rowid`);",
    `       FROM \${table} WHERE ${where} ORDER BY \${session}, \${column}, rowid\`);`,
  );

const boundBeforeDbstat = (text, room) =>
  replaceOnce(
    replaceOnce(
      text,
      "export function planUpgradeSpace(db, databasePath, backupDirectory, disk = SYSTEM_DISK) {",
      `export function planUpgradeSpace(db, databasePath, backupDirectory, disk = SYSTEM_DISK) {
    const bound = 2 * pragmaNumber(db, "page_count") * pragmaNumber(db, "page_size");
    const roomy = planWith(db, databasePath, backupDirectory, disk, () => bound);
    // Room for a file of three times the pages: the cap then stops nothing the exact figure would let through.
    if (${room}) return roomy;
    return planWith(db, databasePath, backupDirectory, disk, () => temporaryBytesFor(db));
}
function planWith(db, databasePath, backupDirectory, disk, temporaryBytesOf) {`,
    ),
    "const temporaryBytes = temporaryBytesFor(db);",
    "const temporaryBytes = temporaryBytesOf();",
  );

const largerCache = (text, restore) => {
  const next = replaceOnce(
    text,
    "previousBusyTimeout = readBusyTimeout(db);",
    `previousBusyTimeout = readBusyTimeout(db);
            previousCacheSize = db.prepare("PRAGMA cache_size").get().cache_size;
            db.exec("PRAGMA cache_size = -262144");`,
  );
  return replaceOnce(
    replaceOnce(next, "    let previousBusyTimeout;", "    let previousBusyTimeout;\n    let previousCacheSize;"),
    "        committed = true;",
    `        committed = true;${restore ? "\n        if (previousCacheSize !== undefined) db.exec(`PRAGMA cache_size = ${previousCacheSize}`);" : ""}`,
  );
};

export const PROTOTYPES = {
  "larger-cache": {
    what: "the upgrade's connection has a page cache of 256 MiB until it commits, then the one it had",
    apply: { "database-initialization.js": (text) => largerCache(text, true) },
    wrong: { "database-initialization.js": (text) => largerCache(text, false) },
  },
  "hash-reads-once": {
    what: "the staleness of a Knowledge record is computed once per reading of the stored hashes, not once per reader",
    apply: { [HASHES]: (text) => shareStaleness(text, true) },
    wrong: { [HASHES]: (text) => shareStaleness(text, false) },
  },
  "preflight-one-scan": {
    what: "the preflight reads each table once for all its time columns; only a table with a finding is read per column",
    apply: { [TIMES]: (text) => onePreflightScan(text, false) },
    wrong: { [TIMES]: (text) => onePreflightScan(text, true) },
  },
  "reorder-respelled-only": {
    what: "migration 57 checks the row order of the Sessions that have a respelled row, not of every Session",
    apply: {
      [TIMES]: (text) => reorderedOnly(text, "${session} IN (SELECT ${session} FROM ${table} WHERE NOT ${stored})"),
    },
    wrong: { [TIMES]: (text) => reorderedOnly(text, "NOT ${stored}") },
  },
  "no-index-built-twice": {
    what: "an index that migration 54 or 55 drops is not built by migration 47, 49 or 52 before it",
    apply: { "schema-migrations.js": (text) => INDEX_REBUILT_LATER.reduce(withoutFirstIndex, text) },
    wrong: {
      "schema-migrations.js": (text) =>
        [...INDEX_REBUILT_LATER, "idx_knowledge_candidate_requests_processing"].reduce(withoutFirstIndex, text),
    },
  },
  "file-size-before-dbstat": {
    what: "the file's size bounds its largest b-tree; dbstat reads every page only when that bound does not fit",
    apply: {
      [SPACE]: (text) =>
        boundBeforeDbstat(
          text,
          'roomy.fits && (roomy.maxPageCount === undefined || roomy.maxPageCount >= 3 * pragmaNumber(db, "page_count"))',
        ),
    },
    wrong: { [SPACE]: (text) => boundBeforeDbstat(text, "true") },
  },
};
