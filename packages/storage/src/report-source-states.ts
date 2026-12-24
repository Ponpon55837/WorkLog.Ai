import type { DatabaseSync } from "node:sqlite";
import type { ReportSourceNotice, ReportSourceReason } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { idListJson, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";

export interface ReportSourceRow {
  id: string;
  here: number;
  project_id: string | null;
  tracked: number | null;
  voided: number | null;
  content_seq: number | null;
  written_at: string | null;
}

/** What the request of a report knew when its Agent started to read: `read` is NULL where it was not read here. */
interface ReportRead {
  read_revision: number | null;
  started_at: string;
}

/** Each cited Session as it is now, in the order of the report's list. */
export function readReportSourceRows(db: DatabaseSync, ids: readonly string[]): ReportSourceRow[] {
  return db
    .prepare(
      `SELECT ids.value AS id, s.id IS NOT NULL AS here, s.project_id, ${TRACKED_PROJECT_SQL("s")} AS tracked,
         s.voided_at IS NOT NULL AS voided, s.content_seq, COALESCE(s.content_updated_at, s.updated_at) AS written_at
       FROM json_each(?) ids
       LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
    )
    .all(idListJson(ids)) as unknown as ReportSourceRow[];
}

/**
 * The sources not confirmed unchanged since the report started to be read: `content_seq > R`, the order this database
 * wrote in, never a clock. Without R a later content time proves a change and an earlier one proves nothing.
 */
export function reportSourceNotices(
  db: DatabaseSync,
  requestId: string,
  rows: readonly ReportSourceRow[],
): ReportSourceNotice[] {
  const read = db
    .prepare(
      `SELECT read_revision, COALESCE(started_at, requested_at) AS started_at
       FROM report_synthesis_requests WHERE id = ?`,
    )
    .get(requestId) as ReportRead | undefined;
  const reasonOf = (row: ReportSourceRow): ReportSourceReason | undefined => {
    if (!row.here) return "missing";
    if (!row.tracked) return "untracked";
    if (row.voided) return "voided";
    if (read === undefined) return "unknown";
    if (read.read_revision !== null) return row.content_seq! > read.read_revision ? "changed" : undefined;
    return row.written_at! >= read.started_at ? "changed" : "unknown";
  };
  return rows.flatMap((row) => {
    const reason = reasonOf(row);
    return reason ? [{ sessionId: row.id, reason }] : [];
  });
}
