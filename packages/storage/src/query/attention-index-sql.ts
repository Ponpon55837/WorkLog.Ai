/** The conditions and indexes of the waiting list (migration 86), frozen with it. It imports nothing, as `session-index-sql.ts`. */

/** A live Session some detail of which was never supplied. */
export const MISSING_DETAILS_SQL = (row: string) =>
  `${row}voided_at IS NULL AND (${row}changed_files_confirmed = 0 OR ${row}verification_json IS NULL)`;
/** An Agent's decision nobody has settled, still in its Session's summary. */
export const OPEN_DECISION_SQL = (row: string) =>
  `${row}origin = 'agent_autonomous' AND ${row}review_status = 'pending' AND ${row}retired_at IS NULL`;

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
