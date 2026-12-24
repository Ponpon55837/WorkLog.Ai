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
}

/** R, the order this database had reached when the report's Agent started to read; NULL where it was not read here. */
interface ReportRead {
  read_revision: number | null;
}

/** Each cited Session as it is now, in the order of the report's list. */
export function readReportSourceRows(db: DatabaseSync, ids: readonly string[]): ReportSourceRow[] {
  return db
    .prepare(
      `SELECT ids.value AS id, s.id IS NOT NULL AS here, s.project_id, ${TRACKED_PROJECT_SQL("s")} AS tracked,
         s.voided_at IS NOT NULL AS voided, s.content_seq
       FROM json_each(?) ids
       LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
    )
    .all(idListJson(ids)) as unknown as ReportSourceRow[];
}

/**
 * The sources not confirmed unchanged since the report started to be read: `content_seq > R`, the order this database
 * wrote in, never a clock. Without R nothing says whether a source changed.
 */
export function reportSourceNotices(
  db: DatabaseSync,
  requestId: string,
  rows: readonly ReportSourceRow[],
): ReportSourceNotice[] {
  const read = db.prepare("SELECT read_revision FROM report_synthesis_requests WHERE id = ?").get(requestId) as
    ReportRead | undefined;
  const reasonOf = (row: ReportSourceRow): ReportSourceReason | undefined => {
    if (!row.here) return "missing";
    if (!row.tracked) return "untracked";
    if (row.voided) return "voided";
    if (read === undefined || read.read_revision === null) return "unknown";
    return row.content_seq! > read.read_revision ? "changed" : undefined;
  };
  return rows.flatMap((row) => {
    const reason = reasonOf(row);
    return reason ? [{ sessionId: row.id, reason }] : [];
  });
}
