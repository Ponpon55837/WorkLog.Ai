import type { DatabaseSync } from "node:sqlite";
import { byIdList, idListJson, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import { STORED_VERIFICATION_SQL } from "./query/validity.js";
import type { StoredVerificationState } from "./session-verification.js";
import { CELLS } from "./stored-cells.js";
import { storedCaseSql } from "./stored-cell-sql.js";

export interface ReportWorkRow {
  id: string;
  project_id: string;
  tracked: number;
  voided: number;
  walk_seq: number;
  content_seq: number;
  completed_at: string;
  verification: StoredVerificationState;
  /** Its verification names something that was not checked: the row whose details a work's gaps are read from. */
  gaps: number;
}

export interface ReportWorkDetail {
  id: string;
  verification_json: string | null;
  git_branch: string | null;
  changed_files_json: string;
}

export interface ReportWorkItem {
  sessionId: string;
  text: string;
}

/** Whether the verification names gaps; of one nobody can read, `verification` says so. */
const GAPS_SQL = storedCaseSql("s.verification_json", CELLS.sessions.verification_json, {
  value: "IFNULL(json_array_length(s.verification_json, '$.gaps'), 0) > 0",
  absent: "0",
  unreadable: "0",
});

export function readReportWorkRows(db: DatabaseSync, ids: Iterable<string>): ReportWorkRow[] {
  return db
    .prepare(
      `SELECT s.id, s.project_id, ${TRACKED_PROJECT_SQL("s")} AS tracked, s.voided_at IS NOT NULL AS voided,
         s.walk_seq, s.content_seq, s.completed_at, ${STORED_VERIFICATION_SQL("s")} AS verification,
         ${GAPS_SQL} AS gaps
       FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
    )
    .all(idListJson(ids)) as unknown as ReportWorkRow[];
}

export function readReportWorkTitles(db: DatabaseSync, ids: Iterable<string>): Map<string, string> {
  const rows = db
    .prepare(`SELECT s.id, s.title FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`)
    .all(idListJson(ids)) as Array<{ id: string; title: string }>;
  return new Map(rows.map((row) => [row.id, row.title]));
}

export function readReportWorkDetails(db: DatabaseSync, ids: Iterable<string>): Map<string, ReportWorkDetail> {
  const rows = db
    .prepare(
      `SELECT s.id, s.verification_json, s.git_branch, s.changed_files_json
       FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
    )
    .all(idListJson(ids)) as unknown as ReportWorkDetail[];
  return new Map(rows.map((row) => [row.id, row]));
}

export function readReportProjectNames(db: DatabaseSync, ids: Iterable<string>): Map<string, string> {
  const rows = db
    .prepare(`SELECT p.id, p.name FROM ${byIdList("sqlite_autoindex_projects_1", "p")} ON p.id = ids.value`)
    .all(idListJson(ids)) as Array<{ id: string; name: string }>;
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** The newest `limit` titles of the Sessions `filter` answers that are not `excluded`, and how many there are. */
export function readReportRunning(
  db: DatabaseSync,
  filter: { from: string; sql: string; parameters: string[] },
  excluded: Iterable<string>,
  limit: number,
): { titles: string[]; total: number } {
  const rows = db
    .prepare(
      `SELECT s.title, COUNT(*) OVER () AS total FROM ${filter.from}
       WHERE ${filter.sql} AND s.id NOT IN (SELECT value FROM json_each(?))
       ORDER BY s.completed_at DESC, s.walk_seq DESC
       LIMIT ?`,
    )
    .all(...filter.parameters, idListJson(excluded), limit) as Array<{ title: string; total: number }>;
  return { titles: rows.map((row) => row.title), total: rows[0]?.total ?? 0 };
}

/** The open items of the Sessions, each Session's in its own order. */
export function readReportWorkItems(db: DatabaseSync, ids: Iterable<string>): ReportWorkItem[] {
  return db
    .prepare(
      `SELECT i.source_session_id AS sessionId, i.text
       FROM ${byIdList("idx_outstanding_items_session", "i")} ON i.source_session_id = ids.value
       WHERE i.status = 'pending'
       ORDER BY i.source_session_id, i.position, i.id`,
    )
    .all(idListJson(ids)) as unknown as ReportWorkItem[];
}
