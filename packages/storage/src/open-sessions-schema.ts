/**
 * The storage of migration 86, frozen with it. Decisions and unfinished items are listed by their Session's completion,
 * which is on another row, so no index of theirs reads them in order. For those two alone a row is derived, by triggers
 * in the writing transaction:
 *
 *   open_sessions(kind, S) exists <=> S is live and has an open record of `kind`
 *
 * It holds no count and nothing a person chose. `joined_revision` is the counter when a record last joined, so a project's
 * greatest one moves when something new is open in it.
 */
import { CURRENT_REVISION_SQL } from "./table-triggers.js";

const OPEN_CHILD = {
  decision: {
    table: "session_decisions",
    session: "session_id",
    columns: "review_status, retired_at, origin",
    business: "",
    open: (row: string) =>
      `${row}origin = 'agent_autonomous' AND ${row}review_status = 'pending' AND ${row}retired_at IS NULL`,
  },
  outstanding: {
    table: "outstanding_items",
    session: "source_session_id",
    columns: "status",
    // The condition of every AFTER UPDATE trigger on a stamped table (`stampedTableSql`).
    business: "NEW.walk_seq IS OLD.walk_seq AND ",
    open: (row: string) => `${row}status = 'pending'`,
  },
} as const;
type OpenKind = keyof typeof OPEN_CHILD;
const KINDS = Object.keys(OPEN_CHILD) as OpenKind[];

const hasOpen = (kind: OpenKind, session: string) => {
  const { table, session: key, open } = OPEN_CHILD[kind];
  return `EXISTS (SELECT 1 FROM ${table} c WHERE c.${key} = ${session} AND ${open("c.")})`;
};

const place = (kind: OpenKind, where: string) => `INSERT INTO open_sessions
      (kind, session_id, project_id, completed_at, walk_seq, joined_revision)
    SELECT '${kind}', s.id, s.project_id, s.completed_at, s.walk_seq, ${CURRENT_REVISION_SQL} FROM sessions s
    WHERE ${where} AND s.voided_at IS NULL AND ${hasOpen(kind, "s.id")}
    ON CONFLICT(kind, session_id) DO UPDATE SET joined_revision = excluded.joined_revision;`;

function childTriggersSql(kind: OpenKind): string {
  const { table, session, columns, business, open } = OPEN_CHILD[kind];
  const leave = `DELETE FROM open_sessions WHERE kind = '${kind}' AND session_id = OLD.${session}
      AND NOT ${hasOpen(kind, `OLD.${session}`)};`;
  return `CREATE TRIGGER trg_open_${kind}_insert AFTER INSERT ON ${table} WHEN ${open("NEW.")} BEGIN
    ${place(kind, `s.id = NEW.${session}`)}
  END;
  CREATE TRIGGER trg_open_${kind}_join AFTER UPDATE OF ${columns} ON ${table}
    WHEN ${business}(${open("NEW.")}) AND NOT (${open("OLD.")}) BEGIN
    ${place(kind, `s.id = NEW.${session}`)}
  END;
  CREATE TRIGGER trg_open_${kind}_leave AFTER UPDATE OF ${columns} ON ${table}
    WHEN ${business}(${open("OLD.")}) AND NOT (${open("NEW.")}) BEGIN
    ${leave}
  END;
  CREATE TRIGGER trg_open_${kind}_delete AFTER DELETE ON ${table} WHEN ${open("OLD.")} BEGIN
    ${leave}
  END;`;
}

/** A live Session some detail of which was never supplied. */
export const MISSING_DETAILS_SQL = (row: string) =>
  `${row}voided_at IS NULL AND (${row}changed_files_confirmed = 0 OR ${row}verification_json IS NULL)`;
/** An Agent's decision nobody has settled, still in its Session's summary. */
export const OPEN_DECISION_SQL = OPEN_CHILD.decision.open;

/** The indexes the waiting list is read through, as `NAMED_READ_INDEXES` lists them. */
export const ATTENTION_INDEXES = {
  idx_session_decisions_open: {
    table: "session_decisions",
    sql: `CREATE INDEX idx_session_decisions_open ON session_decisions(session_id, position) WHERE ${OPEN_DECISION_SQL("")}`,
  },
  idx_open_sessions_order: {
    table: "open_sessions",
    sql: "CREATE INDEX idx_open_sessions_order ON open_sessions(kind, project_id, completed_at DESC, walk_seq DESC, session_id, joined_revision)",
  },
  idx_sessions_missing_details: {
    table: "sessions",
    sql: `CREATE INDEX idx_sessions_missing_details ON sessions(project_id, completed_at DESC, walk_seq DESC, change_seq, id)
        WHERE ${MISSING_DETAILS_SQL("")}`,
  },
  idx_attention_preferences_put_away: {
    table: "attention_preferences",
    sql: `CREATE INDEX idx_attention_preferences_put_away ON attention_preferences(project_id, updated_at DESC, walk_seq DESC)
        WHERE state <> 'visible'`,
  },
} as const;

export const OPEN_SESSIONS_SQL = `
  ${Object.values(ATTENTION_INDEXES)
    .filter(({ table }) => table !== "open_sessions")
    .map(({ sql }) => `${sql};`)
    .join("\n  ")}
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
  ${KINDS.map((kind) => place(kind, "TRUE")).join("\n  ")}
  ${ATTENTION_INDEXES.idx_open_sessions_order.sql};
  ${KINDS.map(childTriggersSql).join("\n  ")}
  CREATE TRIGGER trg_open_sessions_moved AFTER UPDATE OF completed_at, voided_at, project_id ON sessions
    WHEN NEW.walk_seq IS OLD.walk_seq AND NEW.change_seq IS OLD.change_seq AND NEW.content_seq IS OLD.content_seq
      AND (NEW.completed_at IS NOT OLD.completed_at OR NEW.voided_at IS NOT OLD.voided_at
        OR NEW.project_id IS NOT OLD.project_id) BEGIN
    DELETE FROM open_sessions WHERE kind IN ('decision', 'outstanding') AND session_id = NEW.id;
    ${KINDS.map((kind) => place(kind, "s.id = NEW.id")).join("\n    ")}
  END;
  CREATE TRIGGER trg_open_sessions_deleted AFTER DELETE ON sessions BEGIN
    DELETE FROM open_sessions WHERE kind IN ('decision', 'outstanding') AND session_id = OLD.id;
  END;`;
