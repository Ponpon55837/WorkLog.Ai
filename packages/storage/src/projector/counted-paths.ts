/*
 * Which `session_paths` rows count (#659): the first spelling of a path in its Session, changed rather than only the
 * other end of a rename, in a Session that lists few enough names. The SQL form is exactly the predicate of
 * `idx_session_paths_narrow`, so a statement that has it can read that index.
 */
import { throughIndex } from "../database-schema.js";
import type { ProjectionRow } from "./projector.js";

/** A Session listing more names than this counts for no path. */
const COUNTED_FILE_LIMIT = 20;

export function isCountedPath(row: ProjectionRow): boolean {
  return row.key_head === 1 && row.role === "changed" && (row.file_count as number) <= COUNTED_FILE_LIMIT;
}

export function COUNTED_PATH_SQL(alias: string): string {
  return `${alias}.key_head = 1 AND ${alias}.role = 'changed' AND ${alias}.file_count <= ${COUNTED_FILE_LIMIT}`;
}

/** Whether a Session, by its id, lists too many names to count: every row of a Session holds how many, so one is read. */
export function OVER_COUNTED_LIMIT_SQL(sessionId: string): string {
  return `(SELECT f.file_count FROM ${throughIndex("sqlite_autoindex_session_paths_1", "f")}
    WHERE f.session_id = ${sessionId} LIMIT 1) > ${COUNTED_FILE_LIMIT}`;
}
