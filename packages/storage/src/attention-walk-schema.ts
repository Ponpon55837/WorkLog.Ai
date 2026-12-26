/**
 * Prototype of the storage of the attention walk (temporary migration number 90). Two of the seven kinds are ordered by
 * a time that is on another row (a decision or an item by its Session's completion), so no index of theirs can read
 * them in order. For those alone a row is derived, by triggers in the writing transaction:
 *
 *   open_sessions(kind, S) exists <=> S is live and has an open record of `kind`
 *
 * It holds no count and nothing a person chose. Every other kind reads an index of its own table.
 */
const REVISION = "(SELECT data_revision FROM change_revisions WHERE singleton = 1)";

const OPEN_CHILD = {
  decision: {
    table: "session_decisions",
    session: "session_id",
    columns: "review_status, retired_at, origin",
    business: "",
    index: "idx_session_decisions_session_position",
    open: (row: string) =>
      `${row}.origin = 'agent_autonomous' AND ${row}.review_status = 'pending' AND ${row}.retired_at IS NULL`,
  },
  outstanding: {
    table: "outstanding_items",
    session: "source_session_id",
    columns: "status",
    business: "NEW.walk_seq IS OLD.walk_seq AND ",
    index: "idx_outstanding_items_session",
    open: (row: string) => `${row}.status = 'pending'`,
  },
} as const;
type OpenKind = keyof typeof OPEN_CHILD;

const hasOpen = (kind: OpenKind, session: string) => {
  const { table, index, session: key, open } = OPEN_CHILD[kind];
  return `EXISTS (SELECT 1 FROM ${table} c INDEXED BY ${index} WHERE c.${key} = ${session} AND ${open("c")})`;
};

const place = (kind: OpenKind, where: string) => `INSERT INTO open_sessions
    (kind, session_id, project_id, completed_at, walk_seq, joined_revision)
  SELECT '${kind}', s.id, s.project_id, s.completed_at, s.walk_seq, ${REVISION} FROM sessions s
  WHERE ${where} AND s.voided_at IS NULL AND ${hasOpen(kind, "s.id")}
  ON CONFLICT(kind, session_id) DO UPDATE SET joined_revision = excluded.joined_revision`;

function childTriggers(kind: OpenKind): string {
  const { table, session, columns, business, open } = OPEN_CHILD[kind];
  const leave = `DELETE FROM open_sessions WHERE kind = '${kind}' AND session_id = OLD.${session}
    AND NOT ${hasOpen(kind, `OLD.${session}`)};`;
  return `
    CREATE TRIGGER trg_open_${kind}_insert AFTER INSERT ON ${table} WHEN ${open("NEW")}
    BEGIN ${place(kind, `s.id = NEW.${session}`)}; END;
    CREATE TRIGGER trg_open_${kind}_join AFTER UPDATE OF ${columns} ON ${table}
      WHEN ${business}(${open("NEW")}) AND NOT (${open("OLD")})
    BEGIN ${place(kind, `s.id = NEW.${session}`)}; END;
    CREATE TRIGGER trg_open_${kind}_leave AFTER UPDATE OF ${columns} ON ${table}
      WHEN ${business}(${open("OLD")}) AND NOT (${open("NEW")})
    BEGIN ${leave} END;
    CREATE TRIGGER trg_open_${kind}_delete AFTER DELETE ON ${table} WHEN ${open("OLD")}
    BEGIN ${leave} END;`;
}

const KINDS = Object.keys(OPEN_CHILD) as OpenKind[];
const MISSING = "(changed_files_confirmed = 0 OR verification_json IS NULL)";

/** `sessions` and `outstanding_items` are stamped, so their update triggers carry the business-write condition (`stampedTableSql`). */
const MIGRATION_90_TABLES = `
  CREATE TABLE open_sessions (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('decision', 'outstanding')),
    session_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    walk_seq INTEGER NOT NULL,
    joined_revision INTEGER NOT NULL,
    UNIQUE (kind, session_id)
  );
  ${KINDS.map((kind) => `${place(kind, "TRUE")};`).join("\n  ")}
  ${KINDS.map(childTriggers).join("\n  ")}
  CREATE TRIGGER trg_open_sessions_moved AFTER UPDATE OF completed_at, voided_at, project_id ON sessions
    WHEN NEW.walk_seq IS OLD.walk_seq AND NEW.change_seq IS OLD.change_seq AND NEW.content_seq IS OLD.content_seq
      AND (NEW.completed_at IS NOT OLD.completed_at OR NEW.voided_at IS NOT OLD.voided_at
        OR NEW.project_id IS NOT OLD.project_id)
  BEGIN
    DELETE FROM open_sessions WHERE kind IN ('decision', 'outstanding') AND session_id = NEW.id;
    ${KINDS.map((kind) => `${place(kind, "s.id = NEW.id")};`).join("\n    ")}
  END;
  CREATE TRIGGER trg_open_sessions_deleted AFTER DELETE ON sessions
  BEGIN DELETE FROM open_sessions WHERE kind IN ('decision', 'outstanding') AND session_id = OLD.id; END;
`;

/**
 * Stand-ins for what the cards of the rules (5) and the pages (7) hand over: one row per waiting record, exclusive of
 * every other reason of that record, with a unique integer that stays with the record.
 */
const STAND_IN_SQL = `
  CREATE TABLE knowledge_waiting (
    knowledge_id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('review', 'stale')), at TEXT NOT NULL, walk_seq INTEGER NOT NULL);
  CREATE TABLE page_waiting (
    page_id TEXT PRIMARY KEY, walk_seq INTEGER NOT NULL, project_id TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('review', 'requested', 'new_data')), at TEXT NOT NULL);
`;

/** The indexes the walk names, for `NAMED_READ_INDEXES`. */
export const ATTENTION_INDEXES = {
  idx_open_sessions_order: {
    table: "open_sessions",
    sql: `CREATE INDEX idx_open_sessions_order ON open_sessions(kind, project_id, completed_at DESC, walk_seq DESC)`,
  },
  idx_open_sessions_joined: {
    table: "open_sessions",
    sql: `CREATE INDEX idx_open_sessions_joined ON open_sessions(kind, project_id, joined_revision)`,
  },
  idx_sessions_missing_details: {
    table: "sessions",
    sql: `CREATE INDEX idx_sessions_missing_details ON sessions(project_id, completed_at DESC, walk_seq DESC)
    WHERE voided_at IS NULL AND ${MISSING}`,
  },
  idx_sessions_missing_details_change: {
    table: "sessions",
    sql: `CREATE INDEX idx_sessions_missing_details_change ON sessions(project_id, change_seq)
    WHERE voided_at IS NULL AND ${MISSING}`,
  },
  idx_attention_preferences_put_away: {
    table: "attention_preferences",
    sql: `CREATE INDEX idx_attention_preferences_put_away ON attention_preferences(project_id, updated_at DESC, walk_seq DESC)
    WHERE state <> 'visible'`,
  },
  idx_knowledge_waiting: {
    table: "knowledge_waiting",
    sql: `CREATE INDEX idx_knowledge_waiting ON knowledge_waiting(project_id, reason, at DESC, walk_seq DESC)`,
  },
  idx_page_waiting: {
    table: "page_waiting",
    sql: `CREATE INDEX idx_page_waiting ON page_waiting(project_id, reason, at DESC, walk_seq DESC)`,
  },
} as const;

export const MIGRATION_90_SQL = [
  MIGRATION_90_TABLES,
  STAND_IN_SQL,
  ...Object.values(ATTENTION_INDEXES).map(({ sql }) => sql),
].join(";\n");
