import { throughIndex } from "../database-schema.js";
import { GROUP_STANDS_SQL, SESSION_STANDS_SQL, SOURCE_STATE_SQL } from "./validity.js";

/** The Sessions (`ground`) the cleanup verdict `verdict` was submitted with that are still stored. Ends in a WHERE clause. */
function groundsOf(verdict: string): string {
  return `${throughIndex("idx_outstanding_cleanup_evidence_proposal", "cited")}
    CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "ground")} ON ground.id = cited.session_id
    WHERE cited.proposal_id = ${verdict}.id`;
}

/** Whether what `verdict` rests on still stands. One that only acknowledged an item may have been given no Session. */
export function CLEANUP_STANDS_SQL(verdict: string): string {
  const standing = `(SELECT COUNT(*) FROM ${groundsOf(verdict)} AND ${SESSION_STANDS_SQL("ground")})`;
  return `(${verdict}.kind = 'acknowledged' AND ${verdict}.evidence_count = 0
    OR ${GROUP_STANDS_SQL(standing, `${verdict}.evidence_count`)})`;
}

/** What a reader says of the Sessions `verdict` rests on, `SOURCE_STATE_SQL` of them together: `voided` before a failure. */
export function CLEANUP_SOURCE_STATE_SQL(verdict: string): string {
  return `(SELECT MAX(${SOURCE_STATE_SQL("ground")}) FROM ${groundsOf(verdict)})`;
}
