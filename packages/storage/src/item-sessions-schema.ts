/**
 * The order of the outstanding items is their Session's, a time on another row, so no index of the items holds it. The
 * derived rows are that order and nothing else, kept by triggers in the writing transaction (temporary migration 91):
 *
 *   item_sessions(S, status) exists <=> S is live and has an item of `status` in its own project
 *
 * It is `open_sessions` of the attention walk for every item status instead of the open one: one table serves both.
 */
const remains = (row: string) => `EXISTS (SELECT 1 FROM outstanding_items c INDEXED BY idx_outstanding_items_session
      WHERE c.source_session_id = ${row}.source_session_id AND c.status = ${row}.status AND c.project_id = ${row}.project_id)`;

const JOIN = `INSERT INTO item_sessions (session_id, status, project_id, completed_at, walk_seq)
    SELECT s.id, NEW.status, s.project_id, s.completed_at, s.walk_seq FROM sessions s
    WHERE s.id = NEW.source_session_id AND s.project_id = NEW.project_id AND s.voided_at IS NULL
    ON CONFLICT DO NOTHING;`;
const LEAVE = `DELETE FROM item_sessions WHERE session_id = OLD.source_session_id AND status = OLD.status
    AND NOT ${remains("OLD")};`;
const PLACE = (where: string) => `INSERT INTO item_sessions (session_id, status, project_id, completed_at, walk_seq)
    SELECT DISTINCT s.id, i.status, s.project_id, s.completed_at, s.walk_seq
    FROM sessions s CROSS JOIN outstanding_items i INDEXED BY idx_outstanding_items_session
      ON i.source_session_id = s.id AND i.project_id = s.project_id
    WHERE s.voided_at IS NULL AND ${where};`;

export const ITEM_SESSIONS_INDEXES = {
  idx_item_sessions_order: {
    table: "item_sessions",
    sql: "CREATE INDEX idx_item_sessions_order ON item_sessions(project_id, status, completed_at DESC, walk_seq DESC)",
  },
  sqlite_autoindex_item_sessions_1: { table: "item_sessions", origin: "pk" },
} as const;

/** `outstanding_items` and `sessions` are stamped, so their update triggers carry the business-write condition. */
export const ITEM_SESSIONS_SQL = `
  CREATE TABLE item_sessions (
    session_id TEXT NOT NULL,
    status TEXT NOT NULL,
    project_id TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    walk_seq INTEGER NOT NULL,
    PRIMARY KEY (session_id, status)
  );
  ${PLACE("TRUE")}
  ${ITEM_SESSIONS_INDEXES.idx_item_sessions_order.sql};
  CREATE TRIGGER trg_item_sessions_insert AFTER INSERT ON outstanding_items
  BEGIN ${JOIN} END;
  CREATE TRIGGER trg_item_sessions_update AFTER UPDATE OF status, source_session_id, project_id ON outstanding_items
    WHEN NEW.walk_seq IS OLD.walk_seq AND (NEW.status IS NOT OLD.status
      OR NEW.source_session_id IS NOT OLD.source_session_id OR NEW.project_id IS NOT OLD.project_id)
  BEGIN ${LEAVE} ${JOIN} END;
  CREATE TRIGGER trg_item_sessions_delete AFTER DELETE ON outstanding_items
  BEGIN ${LEAVE} END;
  CREATE TRIGGER trg_item_sessions_moved AFTER UPDATE OF completed_at, voided_at, project_id ON sessions
    WHEN NEW.walk_seq IS OLD.walk_seq AND NEW.change_seq IS OLD.change_seq AND NEW.content_seq IS OLD.content_seq
      AND (NEW.completed_at IS NOT OLD.completed_at OR NEW.voided_at IS NOT OLD.voided_at
        OR NEW.project_id IS NOT OLD.project_id)
  BEGIN DELETE FROM item_sessions WHERE session_id = NEW.id; ${PLACE("s.id = NEW.id")} END;
  CREATE TRIGGER trg_item_sessions_deleted AFTER DELETE ON sessions
  BEGIN DELETE FROM item_sessions WHERE session_id = OLD.id; END;
`;
