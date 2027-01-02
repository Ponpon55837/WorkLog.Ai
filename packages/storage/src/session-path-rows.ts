/*
 * The id of a row of `session_paths`, and how a read (alias `sp`) finds rows by it: a Session's, a path's newest first
 * and one spelling's among those of its path.
 *   id = walk_seq(Session) * 2^16 + the row's place in the Session * 2^5 + the tag of its spelling
 * A path's order is (completed_at, id) descending, which is display order; a cursor keeps the `walk_seq` alone. An index
 * holds the id of its rows, so the tag passes over another spelling of the path without reading the row.
 * An id is an exact JavaScript number while walk_seq < 2^37. `walk_seq` counts the rows a store was ever given, so 137
 * billion are out of reach and nothing checks it: past it an id would lose its tag, and reading one would throw.
 */
import type { ReportVerificationStatus } from "@work-intelligence/core";
import type { PathHash } from "./projector/path-hash.js";
import { keyBoundsSql, type KeyRange } from "./query/keyset.js";

const TAGS = 2 ** 5;
/** More than `SESSION_PATH_LIMIT`, the places a Session can have. */
const PLACES = 2 ** 11;
const IDS_PER_SESSION = PLACES * TAGS;

/** What the `status` of a row stands for: its place here. The order is that of the names. */
export const STATUS_NAMES: readonly ReportVerificationStatus[] = [
  "failed",
  "in_progress",
  "not_run",
  "not_supplied",
  "passed",
];
export const FAILED = STATUS_NAMES.indexOf("failed");
export const IN_PROGRESS = STATUS_NAMES.indexOf("in_progress");
export const NOT_RUN = STATUS_NAMES.indexOf("not_run");
export const NOT_SUPPLIED = STATUS_NAMES.indexOf("not_supplied");

const NEWEST_FIRST = [
  { sql: "sp.completed_at", direction: "desc", kind: "integer" },
  { sql: "sp.id", direction: "desc", kind: "integer" },
] as const;
export const NEWEST_FIRST_SQL = "ORDER BY completed_at DESC, id DESC";

/** The tag of a spelling, of the hash that also makes its `key_hash`. */
export function spellingTag(hash: PathHash, projectId: string, exact: string): number {
  return hash(projectId, exact) % TAGS;
}

export function pathRowId(walkSeq: number, place: number, tag: number): number {
  return walkSeq * IDS_PER_SESSION + place * TAGS + tag;
}

export function ofPathRowId(id: number): { walkSeq: number; tag: number } {
  return { walkSeq: Math.floor(id / IDS_PER_SESSION), tag: id % TAGS };
}

/** The rows of one spelling among those of its key, by the SQL of its tag and of its text: the tag narrows. */
export function rowsOfSpelling(tag: string, exact: string): string {
  return `sp.id & ${TAGS - 1} = ${tag} AND sp.path_exact = ${exact}`;
}

/** The rows of one Session, by the SQL of its `walk_seq`: the range of ids that holds them. */
export function pathsOfSession(walkSeq: string): string {
  const first = `${walkSeq} * ${IDS_PER_SESSION}`;
  return `sp.id >= ${first} AND sp.id < ${first} + ${IDS_PER_SESSION}`;
}

/** The rows of a path inside `range` and after the row of Session `walkSeq` completed at `completedAt`, as SQL. */
export function pathRowBounds(
  range: KeyRange | undefined,
  after: readonly [completedAt: number, walkSeq: number] | undefined,
): ReturnType<typeof keyBoundsSql> {
  return keyBoundsSql(NEWEST_FIRST, range, after && [after[0], pathRowId(after[1], 0, 0)]);
}
