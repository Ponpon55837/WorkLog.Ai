import type { DatabaseSync } from "node:sqlite";
import { VERSIONED_TABLES } from "../../packages/core/src/index.js";
import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import {
  applySchemaMigrations,
  changeTriggersSql,
  MIGRATION_76_CHANGES,
  MIGRATION_85_CHANGES,
  schemaMigrationSql,
  SESSION_COLUMN_CLASSES,
  stampedTableSql,
} from "../../packages/storage/src/schema-migrations.js";
import { NEXT_VERSION_SQL } from "../../packages/storage/src/row-versions.js";
import { migrationsAfter } from "./schema-versions.js";

/** What the triggers of migration 96 counted with, which fails on a version that is no JSON. */
const NEXT_VERSION_SQL_OF_96 = `CASE WHEN json_extract(vv, (SELECT '$."' || author || '"' FROM change_revisions WHERE singleton = 1)) IS NULL
  THEN (SELECT json_group_object(key, value ORDER BY key)
    FROM (SELECT key, value FROM json_each(vv) UNION ALL SELECT author, 1 FROM change_revisions WHERE singleton = 1))
  ELSE json_set(vv, (SELECT '$."' || author || '"' FROM change_revisions WHERE singleton = 1), json_extract(vv, (SELECT '$."' || author || '"' FROM change_revisions WHERE singleton = 1)) + 1) END`;

/** A table whose only stamp was `vv` as it was before it: its counting triggers, and the others without the condition. */
function dropOnlyStamp(db: DatabaseSync, table: string): void {
  const written = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?").all(table);
  for (const { name, sql } of written as Array<{ name: string; sql: string }>) {
    if (!sql.includes("NEW.vv")) continue;
    db.exec(`DROP TRIGGER ${name}`);
    if (name.startsWith("trg_stamp_")) continue;
    db.exec(
      sql.replace(/ WHEN NEW\.vv IS OLD\.vv(?: AND \(([\s\S]*?)\))? BEGIN/, (_, own) =>
        own ? ` WHEN ${own} BEGIN` : " BEGIN",
      ),
    );
  }
  for (const write of ["insert", "update"]) {
    db.exec(`DROP TRIGGER IF EXISTS trg_stamp_${table}_${write};
      CREATE TRIGGER trg_data_revision_${table}_${write} AFTER ${write.toUpperCase()} ON ${table} BEGIN
        UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1;
      END`);
  }
}

/** The counting triggers of a table before `version` made it queue: the generator's over its stamps, or its earlier ones. */
function queueNothing(db: DatabaseSync, version: number, table: string): void {
  for (const operation of ["insert", "update", "delete"]) db.exec(`DROP TRIGGER trg_queue_${table}_${operation}`);
  const stamps = (["walk_seq", "change_seq"] as const).filter((column) =>
    db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column),
  );
  if (stamps.length > 0) {
    // Stand-ins for the generator's own first DROP.
    for (const operation of ["insert", "update"]) {
      db.exec(`CREATE TRIGGER trg_stamp_${table}_${operation} BEFORE INSERT ON ${table} BEGIN SELECT 1; END;`);
    }
    db.exec(stampedTableSql(db, { table, stamps, previous: stamps }));
  }
  for (const operation of stamps.length > 0 ? ["delete"] : ["insert", "update", "delete"]) {
    db.exec(earlierDefinitionSql(db, version, "TRIGGER", `trg_data_revision_${table}_${operation}`));
  }
}

/** Removes one migration's schema objects; call in descending version order. */
export function undoSchemaMigration(db: DatabaseSync, version: number): void {
  if (version === 99) {
    db.exec("ALTER TABLE outstanding_cleanup_proposals DROP COLUMN evidence_count");
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 98) {
    const written = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND instr(sql, ', author = CASE') > 0")
      .all() as Array<{ name: string; sql: string }>;
    for (const { name, sql } of written) {
      db.exec(`DROP TRIGGER ${name}`);
      const counted = sql.replace(/, author = CASE[\s\S]*? ELSE author END/, "");
      db.exec(counted.replace(NEXT_VERSION_SQL, () => NEXT_VERSION_SQL_OF_96));
    }
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 97) {
    // The stamping triggers compare every column, so those that name this one are made again without it.
    const written = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND instr(sql, 'left_json') > 0")
      .all() as Array<{ name: string; sql: string }>;
    for (const { name } of written) db.exec(`DROP TRIGGER ${name}`);
    db.exec("ALTER TABLE session_decisions DROP COLUMN left_json");
    for (const { sql } of written) {
      db.exec(sql.replace(/ (?:AND|OR) NEW\.left_json IS (?:NOT )?OLD\.left_json/g, ""));
    }
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 94) {
    // The page holds the time of its newest waiting request again; the triggers that name its columns are made again.
    const present = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_knowledge_pages_%'")
      .all() as Array<{ name: string }>;
    for (const { name } of present) db.exec(`DROP TRIGGER ${name}`);
    db.exec(`DROP TRIGGER trg_stamp_knowledge_pages_alone;
    ALTER TABLE knowledge_pages ADD COLUMN update_requested_at TEXT;
    UPDATE knowledge_pages SET update_requested_at = asked.at FROM (
      SELECT page_id, MAX(requested_at) AS at FROM knowledge_page_update_requests WHERE answered_by IS NULL GROUP BY page_id
    ) asked WHERE asked.page_id = knowledge_pages.id;
    DROP TABLE knowledge_page_update_requests;
    CREATE INDEX idx_knowledge_pages_update_requested ON knowledge_pages(project_id, id, update_requested_at)
      WHERE update_requested_at IS NOT NULL;`);
    db.exec(
      stampedTableSql(db, {
        table: "knowledge_pages",
        stamps: ["walk_seq"],
        previous: ["walk_seq"],
        changes: MIGRATION_85_CHANGES.knowledge_pages,
      }),
    );
    for (const [trigger] of schemaMigrationSql(57, db)!.matchAll(
      /CREATE TRIGGER trg_instant_knowledge_pages_[\s\S]*?END;/g,
    )) {
      if (present.length > 0) db.exec(trigger);
    }
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 96) {
    for (const table of VERSIONED_TABLES) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      const stamps = (["walk_seq", "change_seq", "content_seq"] as const).filter((stamp) =>
        columns.some(({ name }) => name === stamp),
      );
      if (stamps.length === 0) dropOnlyStamp(db, table);
      else {
        db.exec(
          stampedTableSql(db, {
            table,
            stamps,
            previous: [...stamps, "vv"],
            ...(MIGRATION_85_CHANGES[table].length > 0 ? { changes: MIGRATION_85_CHANGES[table] } : {}),
            ...(table === "sessions" ? { content: SESSION_COLUMN_CLASSES } : {}),
          }),
        );
      }
      db.exec(`ALTER TABLE ${table} DROP COLUMN vv`);
    }
    db.exec("ALTER TABLE change_revisions DROP COLUMN author");
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 95) {
    // As for 93: the guard names every business column, so it goes before the column does.
    db.exec(`DROP TRIGGER trg_stamp_knowledge_alone;
    ALTER TABLE knowledge DROP COLUMN status_overridden;
    CREATE TRIGGER trg_stamp_knowledge_alone BEFORE UPDATE OF walk_seq ON knowledge BEGIN SELECT 1; END;`);
    db.exec(changeTriggersSql(db, { knowledge: MIGRATION_85_CHANGES.knowledge }));
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 93) {
    // As for 71: the guard names every business column, so it goes before the column does.
    db.exec(`DROP TRIGGER trg_stamp_sessions_alone;
    DROP INDEX idx_sessions_first_key;
    DROP INDEX idx_deletion_record_key;
    ALTER TABLE sessions DROP COLUMN first_idempotency_key;
    CREATE TRIGGER trg_stamp_sessions_alone BEFORE UPDATE OF walk_seq ON sessions BEGIN SELECT 1; END;`);
    db.exec(changeTriggersSql(db, { sessions: MIGRATION_85_CHANGES.sessions }));
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 92) {
    db.exec(`DROP INDEX idx_sessions_updated_later;
    DROP INDEX idx_knowledge_conventions;
    DROP INDEX idx_void_audit_target;`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 90) {
    const { schema_version: stored } = db.prepare("PRAGMA schema_version").get() as { schema_version: number };
    db.enableDefensive(false);
    db.exec(`PRAGMA writable_schema = ON;
    UPDATE sqlite_master SET sql = replace(sql, ', ''elsewhere''))', '))')
      WHERE name IN ('agent_review_requests', 'outstanding_cleanup_requests', 'knowledge_candidate_requests');
    PRAGMA schema_version = ${stored + 1};
    PRAGMA writable_schema = RESET;`);
    db.enableDefensive(true);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 82) {
    db.exec(`DROP INDEX idx_sessions_long_completed;
    DROP INDEX idx_sessions_project_voided_completed;
    CREATE INDEX idx_sessions_project_voided_completed ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC);`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 27) {
    db.exec(`CREATE TABLE session_diagrams_v26 (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, idempotency_key TEXT NOT NULL,
      title TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mermaid')), source TEXT NOT NULL,
      created_at TEXT NOT NULL, voided_at TEXT, void_reason TEXT, UNIQUE (session_id, idempotency_key)
    );
    INSERT INTO session_diagrams_v26 SELECT id, session_id, project_id, idempotency_key, title, kind, source, created_at, voided_at, void_reason FROM session_diagrams ORDER BY rowid;
    DROP TABLE session_diagrams;
    ALTER TABLE session_diagrams_v26 RENAME TO session_diagrams;
    CREATE INDEX idx_session_diagrams_session ON session_diagrams(session_id, created_at);`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 38) {
    const triggers = ["insert", "update", "delete"]
      .map(
        (operation) => `CREATE TRIGGER trg_data_revision_agent_review_request_items_${operation}
        AFTER ${operation.toUpperCase()} ON agent_review_request_items BEGIN
          UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1;
        END;`,
      )
      .join("\n");
    db.exec(`CREATE TEMP TABLE agent_review_request_items_v38 AS SELECT * FROM agent_review_request_items
      WHERE item_kind <> 'knowledge' AND (verdict IS NULL OR verdict NOT IN ('archive', 'supersede')) ORDER BY rowid;
    DROP TABLE agent_review_request_items;
    CREATE TABLE agent_review_request_items (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      item_kind TEXT NOT NULL CHECK (item_kind IN ('decision', 'candidate')), item_id TEXT NOT NULL,
      source_session_id TEXT, position INTEGER NOT NULL CHECK (position >= 0), fingerprint TEXT NOT NULL,
      submission_id TEXT, verdict TEXT CHECK (verdict IN ('confirm', 'reject', 'promote', 'accept')),
      outcome TEXT CHECK (outcome IN ('applied', 'skipped_stale', 'skipped_reviewed')), reason TEXT,
      knowledge_id TEXT REFERENCES knowledge(id) ON DELETE SET NULL, decided_at TEXT, overturned_at TEXT,
      UNIQUE (request_id, item_kind, item_id), UNIQUE (request_id, position),
      FOREIGN KEY (request_id, project_id) REFERENCES agent_review_requests(id, project_id) ON DELETE CASCADE
    );
    INSERT INTO agent_review_request_items SELECT * FROM temp.agent_review_request_items_v38 ORDER BY rowid;
    DROP TABLE temp.agent_review_request_items_v38;
    CREATE INDEX idx_agent_review_items_item ON agent_review_request_items(project_id, item_kind, item_id);
    CREATE INDEX idx_agent_review_items_source_session ON agent_review_request_items(source_session_id)
      WHERE source_session_id IS NOT NULL;
    ${triggers}`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 43) {
    const original = schemaMigrationSql(23, db)?.match(
      /CREATE TRIGGER trg_outstanding_cleanup_event_scope[\s\S]*END;/,
    )?.[0];
    if (!original) throw new RangeError("Missing the schema 23 cleanup audit trigger.");
    db.exec(`DROP TRIGGER trg_outstanding_cleanup_event_scope;
    ALTER TABLE outstanding_cleanup_proposals DROP COLUMN kind;
    ${original}`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 76) {
    // The triggers were dropped and made again under new names: stamped tables take them back from the generator, the
    // others and every delete trigger from their earlier definitions.
    for (const [table, entries] of Object.entries(MIGRATION_76_CHANGES)) {
      if (entries.length === 0) continue;
      queueNothing(db, version, table);
    }
    db.exec(`DROP TABLE projection_walks; DROP TABLE projection_skips; DROP TABLE projection_state;
    DROP TABLE record_changes;`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 84) {
    db.exec("DROP INDEX idx_path_stats_newest; DROP TABLE knowledge_waiting;");
    queueNothing(db, version, "knowledge_feedback");
    // The path projection of schema 83 is an earlier version.
    db.exec("UPDATE projection_state SET version = 3 WHERE name = 'session_paths' AND version > 3");
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 85) {
    // The pages had no stamp before, two tables had no queue trigger, and three were made again with more entries.
    for (const table of ["session_links", "knowledge_page_versions"]) queueNothing(db, version, table);
    const { projects, sessions, knowledge_pages } = MIGRATION_76_CHANGES;
    const changes = { projects, sessions, knowledge_pages };
    for (const table of Object.keys(changes)) {
      for (const operation of ["insert", "update", "delete"]) db.exec(`DROP TRIGGER trg_queue_${table}_${operation}`);
    }
    for (const name of ["given", "alone"]) db.exec(`DROP TRIGGER trg_stamp_knowledge_pages_${name}`);
    db.exec(`DROP INDEX idx_sessions_readable;
    DROP INDEX ux_knowledge_pages_walk_seq;
    DROP INDEX idx_knowledge_pages_position;
    DROP INDEX idx_knowledge_pages_project_walk;
    DROP TABLE knowledge_page_state;
    DROP TABLE knowledge_page_sources;
    DROP TABLE knowledge_page_projects;
    DROP TABLE knowledge_page_counts;
    ALTER TABLE knowledge_pages DROP COLUMN walk_seq;`);
    // Generated from the tables as they are now.
    db.exec(changeTriggersSql(db, changes));
    db.exec(`UPDATE projection_state SET version = 4 WHERE name = 'session_paths' AND version > 4;
    UPDATE projection_state SET version = 2 WHERE name = 'search' AND version > 2;`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 86) {
    // The choices had no stamp before; the triggers on other tables go by name, the table's own with it.
    for (const name of ["given", "alone", "insert", "update"])
      db.exec(`DROP TRIGGER trg_stamp_attention_preferences_${name}`);
    const triggers = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_open_%'")
      .all() as Array<{ name: string }>;
    for (const { name } of triggers) db.exec(`DROP TRIGGER ${name}`);
    db.exec(`DROP TABLE open_sessions;
    DROP INDEX idx_session_decisions_open;
    DROP INDEX idx_sessions_missing_details;
    DROP INDEX idx_attention_preferences_put_away;
    DROP INDEX ux_attention_preferences_walk_seq;
    ALTER TABLE attention_preferences DROP COLUMN walk_seq;`);
    for (const operation of ["insert", "update"])
      db.exec(earlierDefinitionSql(db, version, "TRIGGER", `trg_data_revision_attention_preferences_${operation}`));
    db.exec("DROP INDEX idx_report_synthesis_requests_scope");
    db.exec(earlierDefinitionSql(db, version, "INDEX", "idx_report_synthesis_requests_scope"));
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 78) {
    db.exec(
      "DROP TABLE graph_file_totals; DROP INDEX idx_session_paths_spelling; ALTER TABLE session_paths DROP COLUMN stored_as;",
    );
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 79) {
    db.exec(`DROP TABLE session_text_terms; DROP TABLE session_text_fts; DROP TABLE session_texts;
    DELETE FROM projection_walks WHERE name = 'session_text'; DELETE FROM projection_skips WHERE name = 'session_text';
    DELETE FROM projection_state WHERE name = 'session_text';
    ALTER TABLE projection_state DROP COLUMN owed_segments;`);
    // Migration 28 with the triggers as migrations 60 and 77 left them; every Session is marked, as 28 marks them.
    const related = schemaMigrationSql(28, db)!;
    db.exec(`${related.slice(0, related.indexOf("CREATE TRIGGER trg_related_work_update"))}
    CREATE TRIGGER trg_related_work_update AFTER UPDATE ON sessions WHEN NEW.walk_seq IS OLD.walk_seq AND NEW.change_seq IS OLD.change_seq AND NEW.content_seq IS OLD.content_seq BEGIN
        INSERT INTO related_work_dirty VALUES (NEW.id,NEW.project_id) ON CONFLICT(session_id) DO UPDATE SET project_id=excluded.project_id;
      END;
    ${schemaMigrationSql(60, db)!.replace("DROP TRIGGER trg_related_work_project_update;", "")}`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 81) {
    db.exec(`DROP INDEX IF EXISTS idx_knowledge_pages_update_requested;
    ALTER TABLE knowledge_pages DROP COLUMN source_marks_json;`);
    // The guard names the column; the empty one is the stand-in for the generator's own first DROP.
    db.exec(`DROP INDEX idx_knowledge_feedback_person;
    DROP INDEX idx_knowledge_feedback_against;
    DROP TRIGGER trg_stamp_knowledge_feedback_alone;
    ALTER TABLE knowledge_feedback DROP COLUMN seen_json;
    CREATE TRIGGER trg_stamp_knowledge_feedback_alone BEFORE UPDATE OF walk_seq ON knowledge_feedback BEGIN SELECT 1; END;`);
    db.exec(
      stampedTableSql(db, {
        table: "knowledge_feedback",
        stamps: ["walk_seq"],
        previous: ["walk_seq"],
      }),
    );
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 77) {
    // Schema 76 has the projection state tables and no projection.
    db.exec("DELETE FROM projection_walks; DELETE FROM projection_skips; DELETE FROM projection_state;");
    // The search tables and dirty marks of migrations 1 and 20, with the index of migration 64, then the sessions and
    // knowledge triggers over them again as the stamped tables made them.
    const search = schemaMigrationSql(1, db)!;
    const tables = search.slice(
      search.indexOf("CREATE TABLE IF NOT EXISTS search_chunks"),
      search.indexOf("INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT"),
    );
    db.exec(`DROP TABLE search_documents; DROP TABLE search_raw_chunks; DROP TABLE search_paths; DROP TABLE search_path_refs;
    DROP TABLE search_fts;
    ${tables}
    ALTER TABLE search_chunks ADD COLUMN content_hash TEXT;
    CREATE INDEX idx_search_chunks_raw_content_hash ON search_chunks(project_id, content_hash, doc_date, doc_id)
      WHERE field = 'raw' AND content_hash IS NOT NULL;
    DROP INDEX idx_search_paths_basename;
    CREATE INDEX idx_search_paths_basename ON search_paths(basename, doc_type);`);
    db.exec(
      stampedTableSql(db, {
        table: "knowledge",
        stamps: ["walk_seq", "change_seq"],
        previous: ["walk_seq", "change_seq"],
        changes: MIGRATION_76_CHANGES.knowledge,
      }),
    );
    db.exec(`DROP TABLE session_path_sets; DROP TABLE session_paths; DROP TABLE path_stats; DROP INDEX idx_sessions_walk_place;
    ${stampedTableSql(db, {
      table: "sessions",
      stamps: ["walk_seq", "change_seq"],
      previous: ["walk_seq", "change_seq", "content_seq"],
      changes: MIGRATION_76_CHANGES.sessions,
    })}
    ALTER TABLE sessions DROP COLUMN content_seq;
    DROP TRIGGER trg_stamp_report_synthesis_requests_alone;
    ALTER TABLE report_synthesis_requests DROP COLUMN read_revision;
    CREATE TRIGGER trg_stamp_report_synthesis_requests_alone BEFORE UPDATE OF walk_seq ON report_synthesis_requests
      BEGIN SELECT 1; END;`);
    db.exec(stampedTableSql(db, { table: "report_synthesis_requests", stamps: ["walk_seq"], previous: ["walk_seq"] }));
    db.exec(
      stampedTableSql(db, {
        table: "projects",
        stamps: [],
        previous: ["walk_seq"],
        changes: MIGRATION_76_CHANGES.projects,
      }),
    );
    // With no stamp the generator leaves the other update triggers as they are, and theirs name it.
    const grants = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_projects_grant_%'")
      .all() as Array<{ name: string; sql: string }>;
    const withoutStamp = (sql: string) =>
      sql.replace(/WHEN NEW\.walk_seq IS OLD\.walk_seq AND \(([\s\S]*)\) BEGIN/, "WHEN $1 BEGIN");
    db.exec(`${grants.map(({ name }) => `DROP TRIGGER ${name};`).join("\n")}
    DROP INDEX ux_projects_walk_seq;
    ALTER TABLE projects DROP COLUMN walk_seq;
    ${grants.map(({ sql }) => `${withoutStamp(sql)};`).join("\n")}`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 67) {
    // The inverse of the migration, from the same generator with its two lists exchanged: the generic path below would
    // generate migration 55's text on a database whose `sessions` triggers it has already dropped, and so lose their
    // business-write conditions. The `void_audit` triggers return to migration 31's text.
    db.exec(`DROP TRIGGER trg_stamp_void_audit_insert;
    DROP TRIGGER trg_stamp_void_audit_update;
    DROP TRIGGER trg_stamp_void_audit_delete;
    ${["insert", "update", "delete"].map((operation) => earlierDefinitionSql(db, version, "TRIGGER", `trg_data_revision_void_audit_${operation}`)).join("\n")}
    ${stampedTableSql(db, { table: "sessions", stamps: ["walk_seq"], previous: ["walk_seq", "change_seq"] })}
    ALTER TABLE sessions DROP COLUMN change_seq;`);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 68) {
    // The guard names every business column, `checkout` included, and SQLite refuses to drop a column a trigger still
    // names. So the guard goes first, a same-named empty one stands in for the generator's own first DROP, and the
    // generator then writes the guard again from the table without the column (its lists unchanged: the stamps are the same).
    db.exec(`DROP TRIGGER trg_projects_follow_root;
    DROP TRIGGER trg_stamp_sessions_alone;
    ALTER TABLE sessions DROP COLUMN checkout;
    ALTER TABLE projects DROP COLUMN follow_worktrees;
    CREATE TRIGGER trg_stamp_sessions_alone BEFORE UPDATE OF walk_seq ON sessions BEGIN SELECT 1; END;`);
    // The generator reads the table when it is called, so it is called after the column is gone.
    db.exec(
      stampedTableSql(db, {
        table: "sessions",
        stamps: ["walk_seq", "change_seq"],
        previous: ["walk_seq", "change_seq"],
      }),
    );
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 71) {
    // As for 68: the guard names every business column, so it goes before the column does.
    db.exec(`DROP TRIGGER trg_stamp_sessions_alone;
    ALTER TABLE sessions DROP COLUMN request_fingerprint;
    CREATE TRIGGER trg_stamp_sessions_alone BEFORE UPDATE OF walk_seq ON sessions BEGIN SELECT 1; END;`);
    db.exec(
      stampedTableSql(db, {
        table: "sessions",
        stamps: ["walk_seq", "change_seq"],
        previous: ["walk_seq", "change_seq"],
      }),
    );
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 72) {
    // As for 71 on the versions table, whose instant triggers name the new time too: they go first, and return as
    // migration 57 generates them from the columns that are left.
    // A fixture that plays a release before the instant triggers has dropped them all already.
    const present = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_knowledge_page_versions_%'",
      )
      .all() as Array<{ name: string }>;
    for (const { name } of present) db.exec(`DROP TRIGGER ${name}`);
    db.exec(`DROP TRIGGER trg_stamp_knowledge_page_versions_alone;
    ALTER TABLE knowledge_page_versions DROP COLUMN read_from_completed_at;
    ALTER TABLE knowledge_page_versions DROP COLUMN read_from_session_id;
    ALTER TABLE knowledge_pages DROP COLUMN review_basis_json;
    CREATE TRIGGER trg_stamp_knowledge_page_versions_alone BEFORE UPDATE OF walk_seq ON knowledge_page_versions BEGIN SELECT 1; END;`);
    db.exec(stampedTableSql(db, { table: "knowledge_page_versions", stamps: ["walk_seq"], previous: ["walk_seq"] }));
    const instants = schemaMigrationSql(57, db)!;
    for (const [trigger] of instants.matchAll(/CREATE TRIGGER trg_instant_knowledge_page_versions_[\s\S]*?END;/g)) {
      if (present.length > 0) db.exec(trigger);
    }
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 73) {
    // As for 71 on the items table, whose instant triggers name the new time too. The rows keep their places.
    const present = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_outstanding_items_%'")
      .all() as Array<{ name: string }>;
    for (const { name } of present) db.exec(`DROP TRIGGER ${name}`);
    db.exec(`DROP INDEX idx_outstanding_items_live_position;
    DROP TRIGGER trg_stamp_outstanding_items_alone;
    ALTER TABLE outstanding_items DROP COLUMN retired_at;
    CREATE TRIGGER trg_stamp_outstanding_items_alone BEFORE UPDATE OF walk_seq ON outstanding_items BEGIN SELECT 1; END;`);
    db.exec(stampedTableSql(db, { table: "outstanding_items", stamps: ["walk_seq"], previous: ["walk_seq"] }));
    const instants = schemaMigrationSql(57, db)!;
    for (const [trigger] of instants.matchAll(/CREATE TRIGGER trg_instant_outstanding_items_[\s\S]*?END;/g)) {
      if (present.length > 0) db.exec(trigger);
    }
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  if (version === 69) {
    // The column is its own CHECK's only name, so it can be dropped without touching a trigger.
    db.exec("ALTER TABLE work_events DROP COLUMN origin");
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
    return;
  }
  const sql = schemaMigrationSql(version, db);
  if (!sql) throw new RangeError(`Unknown schema migration: ${version}`);
  if (version === 56) {
    // Its `after` step replaced `is_current` by the group index; its `before` step added `calendar_json`. Every version
    // is flagged current again (the records it read them into are dropped below).
    db.exec(`DROP INDEX idx_report_summaries_group;
    ALTER TABLE report_summaries ADD COLUMN is_current INTEGER NOT NULL DEFAULT 1 CHECK (is_current IN (0, 1));
    ${earlierDefinitionSql(db, version, "INDEX", "idx_report_summaries_current_scope")}`);
  }

  for (const [, name] of sql.matchAll(/CREATE\s+TRIGGER\s+(?:IF NOT EXISTS\s+)?(\w+)/gi)) {
    db.exec(`DROP TRIGGER IF EXISTS "${name}"`);
  }
  for (const [, name] of sql.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF NOT EXISTS\s+)?(\w+)/gi)) {
    db.exec(`DROP INDEX IF EXISTS "${name}"`);
  }
  for (const [, table, column] of sql.matchAll(/ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)/gi)) {
    db.exec(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
  }
  for (const [, name] of [...sql.matchAll(/CREATE\s+TABLE\s+(?:IF NOT EXISTS\s+)?(\w+)/gi)].reverse()) {
    db.exec(`DROP TABLE IF EXISTS "${name}"`);
  }
  // A trigger or index the migration dropped is restored from its earlier definition, also one it defined again (its
  // new form was dropped above). A temporary object (`temp.`) lived only inside the migration's transaction.
  for (const [, kind, name] of sql.matchAll(/DROP\s+(TRIGGER|INDEX)\s+(?:IF EXISTS\s+)?(?!temp\.)(\w+)/gi)) {
    db.exec(earlierDefinitionSql(db, version, kind!.toUpperCase() as "TRIGGER" | "INDEX", name!));
  }
  if (version === 56) db.exec("ALTER TABLE report_synthesis_requests DROP COLUMN calendar_json");
  db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(version);
}

/**
 * Base-schema objects a migration dropped, as the base schema made them before that migration removed them from it:
 * undoing the migration puts them back as a database of that time had them.
 */
const RETIRED_BASE_SCHEMA = `
CREATE INDEX IF NOT EXISTS idx_sessions_project_completed ON sessions(project_id, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_completed ON sessions(completed_at DESC, id DESC);
`;

/** The newest definition of a trigger or index in the migrations before `version`, to restore one `version` dropped. */
function earlierDefinitionSql(db: DatabaseSync, version: number, kind: "TRIGGER" | "INDEX", name: string): string {
  const pattern =
    kind === "TRIGGER"
      ? new RegExp(`CREATE\\s+TRIGGER\\s+(?:IF NOT EXISTS\\s+)?${name}\\b[\\s\\S]*?\\bEND;`)
      : new RegExp(`CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF NOT EXISTS\\s+)?${name}\\b[^;]*;`);
  for (let earlier = version - 1; earlier > 0; earlier--) {
    const found = schemaMigrationSql(earlier, db)?.match(pattern)?.[0];
    if (found) return found;
  }
  // Objects of the base schema every database starts from.
  const base = `${DATABASE_SCHEMA}${RETIRED_BASE_SCHEMA}`.match(pattern)?.[0];
  if (base) return base;
  throw new RangeError(`No earlier definition of ${kind.toLowerCase()} ${name}.`);
}

/** The text of `knowledge_pages` with the cell undoing 94 adds where that can put it, last; a release had it earlier. */
export const requestCellLast = (sql: string): string =>
  sql.replace(/^(CREATE TABLE knowledge_pages .*) update_requested_at TEXT,(.*)\)$/, "$1$2, update_requested_at TEXT)");

export function undoMigrationsAfter(db: DatabaseSync, version: number): void {
  const applied = db
    .prepare("SELECT version FROM schema_migrations WHERE version > ? ORDER BY version DESC")
    .all(version) as Array<{ version: number }>;
  // Each DROP commits and fsyncs on its own outside a transaction; one transaction makes the rewind a single commit.
  const ownsTransaction = !db.isTransaction;
  if (ownsTransaction) db.exec("BEGIN");
  try {
    for (const migration of applied) undoSchemaMigration(db, migration.version);
    if (ownsTransaction) db.exec("COMMIT");
  } catch (error) {
    if (ownsTransaction && db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/** Applies the pending migrations up to `version` only, in one transaction: later ones are held back while it runs. */
export function applyMigrationsThrough(db: DatabaseSync, version: number): void {
  db.exec("BEGIN IMMEDIATE");
  const later = migrationsAfter(version);
  const hold = db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'held back', '')");
  for (const pending of later) hold.run(pending);
  applySchemaMigrations(db, { timeHashes: null });
  db.prepare(`DELETE FROM schema_migrations WHERE name = 'held back'`).run();
  db.exec("COMMIT");
}
