import { throughIndex } from "../database-schema.js";
import { GROUP_STANDS_SQL, SESSION_STANDS_SQL, SOURCE_STATE_SQL } from "./validity.js";

/** The Sessions (`ground`) the cleanup verdict `verdict` was submitted with that are still stored. Ends in a WHERE clause. */
function groundsOf(verdict: string): string {
  return `${throughIndex("idx_outstanding_cleanup_evidence_proposal", "cited")}
    CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "ground")} ON ground.id = cited.session_id
    WHERE cited.proposal_id = ${verdict}.id`;
}

/** Whether all the evidence of `verdict` stands, a piece (`ground`) of it where `standing` holds. */
function allGroundsSql(verdict: string, standing: string): string {
  return GROUP_STANDS_SQL(`(SELECT COUNT(*) FROM ${groundsOf(verdict)} AND ${standing})`, `${verdict}.evidence_count`);
}

/** Whether what `verdict` rests on still stands. One that only acknowledged an item may have been given no Session. */
export function CLEANUP_STANDS_SQL(verdict: string): string {
  return `(${verdict}.kind = 'acknowledged' AND ${verdict}.evidence_count = 0
    OR ${allGroundsSql(verdict, SESSION_STANDS_SQL("ground"))})`;
}

/** Whether `verdict`, which Session `session` is evidence of, stands or falls with that Session: the others all stand. */
export function CLEANUP_HANGS_ON_SQL(verdict: string, session: string): string {
  return allGroundsSql(verdict, `(ground.id = ${session} OR ${SESSION_STANDS_SQL("ground")})`);
}

/** What a reader says of the Sessions `verdict` rests on, `SOURCE_STATE_SQL` of them together: `voided` before a failure. */
export function CLEANUP_SOURCE_STATE_SQL(verdict: string): string {
  return `(SELECT MAX(${SOURCE_STATE_SQL("ground")}) FROM ${groundsOf(verdict)})`;
}
