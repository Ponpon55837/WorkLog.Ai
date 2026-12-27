/*
 * How much later work changed what one Knowledge covers (#659), for a record opened by itself. For a Knowledge k with
 * baseline b, M = the paths it matches that have a counted change after b:
 *   sessions = |{ s after b, not k's own : some counted path of s is in M }|
 *   direct   = |{ s of those : some counted path of s is in M and named by k }|
 *   broad    = |{ s after b, not k's own : s lists too many files to count, some changed path of s matches k }|
 * M is found among the project's distinct paths (P of them after b). With c(p) the changes of p and S the Sessions
 * after b, `sessions` is found over the changes of M or over the Sessions, whichever are fewer: a Session is asked only
 * for its first path in M. SQLite counts them; no change is returned. Cost: O(P + S + min(sum of c over M, paths the
 * Sessions are asked for) + sum of c over the paths k names, whose number its text bounds + the files of the broad
 * Sessions).
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { knowledgeTextRows } from "./knowledge-mentions.js";
import { directPathsOf, STALE_SQL } from "./knowledge-staleness.js";
import { COUNTED_PATH_SQL, OVER_COUNTED_LIMIT_SQL } from "./projector/counted-paths.js";
import {
  comparable,
  matchedPaths,
  PATTERN_ROW_SQL,
  toSubject,
  type PatternRow,
  type Subject,
} from "./projector/knowledge-waiting.js";
import { pathHash } from "./projector/session-paths.js";

export interface LaterCounts {
  readonly sessions: number;
  /** Of `sessions`; absent when there was too much text to compare. */
  readonly direct?: number;
  /** The Sessions that list too many files to count. They flag nothing. */
  readonly broad: number;
}

/** The path keys the subject matches that changed after its baseline, each in the form it is compared in. */
function matchedKeys(db: DatabaseSync, subject: Subject): Map<string, string> {
  const keys = new Map<string, string>();
  for (const { key, path } of matchedPaths(db, [subject], ({ baseline }, bound) => bound > baseline)) {
    keys.set(key, path);
  }
  return keys;
}

/** The changes after the baseline of the listed keys, a JSON list of `[key_hash, path_key]`, for a FROM with them as `s`. */
const CHANGES_BY_KEY_SQL = `json_each(?) AS wanted CROSS JOIN ${throughIndex("idx_session_paths_narrow", "s")}
  ON s.key_hash = wanted.value ->> 0 AND ${COUNTED_PATH_SQL("s")} AND s.completed_at > ?`;

function hashedKeys(projectId: string, keys: Iterable<string>): string {
  return JSON.stringify(Array.from(keys, (key) => [pathHash(projectId, key), key]));
}

/** Whether `keys` have at most as many changes after the baseline as there are Sessions: it reads no more than that. */
function fewerChangesThanSessions(db: DatabaseSync, subject: Subject, keys: ReadonlyMap<string, string>): boolean {
  const { projectId, baseline } = subject;
  const { sessions } = db
    .prepare(
      `SELECT COUNT(*) AS sessions FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
       WHERE s.project_id = ? AND s.voided_at IS NULL AND s.completed_at > ?`,
    )
    .get(projectId, new Date(baseline).toISOString()) as { sessions: number };
  // Each key has a change.
  if (keys.size > sessions) return false;
  const { changes } = db
    .prepare(`SELECT COUNT(*) AS changes FROM (SELECT 1 FROM ${CHANGES_BY_KEY_SQL} LIMIT ?)`)
    .get(hashedKeys(projectId, keys.keys()), baseline, sessions + 1) as { changes: number };
  return changes <= sessions;
}

const CHANGED_ONE_OF_SQL = `EXISTS (
  SELECT 1 FROM ${throughIndex("sqlite_autoindex_session_paths_1", "p")}
  WHERE p.session_id = s.id AND ${COUNTED_PATH_SQL("p")} AND p.path_key IN (SELECT value FROM json_each(?)))`;

/** One walk of the Sessions after the baseline: which are too broad to count and, of the others, how many changed one of `keys`. */
function walkSessions(
  db: DatabaseSync,
  { projectId, baseline, ownSessionId }: Subject,
  keys: Iterable<string> | undefined,
): { broadIds: string; sessions?: number } {
  return db
    .prepare(
      `SELECT json_group_array(s.id) FILTER (WHERE ${OVER_COUNTED_LIMIT_SQL("s.id")}) AS broadIds
         ${keys ? `, COUNT(*) FILTER (WHERE ${CHANGED_ONE_OF_SQL}) AS sessions` : ""}
       FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
       WHERE s.project_id = ? AND s.voided_at IS NULL AND s.completed_at > ? AND s.id IS NOT ?`,
    )
    .get(...(keys ? [JSON.stringify([...keys])] : []), projectId, new Date(baseline).toISOString(), ownSessionId) as {
    broadIds: string;
    sessions?: number;
  };
}

/** How many of the Sessions, a JSON list of ids, changed a path the subject matches. */
function countMatching(db: DatabaseSync, subject: Subject, sessionIds: string): number {
  const rows = db
    .prepare(
      `SELECT p.session_id AS id, p.path_key AS key
       FROM json_each(?) AS ids CROSS JOIN ${throughIndex("sqlite_autoindex_session_paths_1", "p")}
         ON p.session_id = ids.value
       WHERE p.role = 'changed' AND p.key_head = 1`,
    )
    .iterate(sessionIds) as Iterable<{ id: string; key: string }>;
  const matching = new Set<string>();
  for (const { id, key } of rows) {
    if (!matching.has(id) && subject.matches(comparable(key, subject.context))) matching.add(id);
  }
  return matching.size;
}

/** The path keys that after the baseline only the record's own Session changed: they are no later change. */
function keysOfOwnSessionAlone(db: DatabaseSync, { projectId, baseline, ownSessionId }: Subject): string[] {
  if (ownSessionId === null) return [];
  const rows = db
    .prepare(
      `SELECT o.path_key AS key FROM ${throughIndex("sqlite_autoindex_session_paths_1", "o")}
       WHERE o.session_id = ? AND ${COUNTED_PATH_SQL("o")} AND NOT EXISTS (
         SELECT 1 FROM ${throughIndex("idx_session_paths_narrow", "s")}
         WHERE s.key_hash = o.key_hash AND ${COUNTED_PATH_SQL("s")} AND s.completed_at > ?
           AND s.project_id = ? AND s.path_key = o.path_key AND s.session_id <> o.session_id)`,
    )
    .all(ownSessionId, baseline, projectId) as Array<{ key: string }>;
  return rows.map(({ key }) => key);
}

/** How many Sessions after the baseline changed one of `keys`: O(the changes of those paths). */
function countChanging(db: DatabaseSync, subject: Subject, keys: Iterable<string>): number {
  const { projectId, baseline, ownSessionId } = subject;
  const { count } = db
    .prepare(
      `SELECT COUNT(DISTINCT s.session_id) AS count FROM ${CHANGES_BY_KEY_SQL}
       WHERE s.project_id = ? AND s.path_key = wanted.value ->> 1 AND s.session_id IS NOT ?`,
    )
    .get(hashedKeys(projectId, keys), baseline, projectId, ownSessionId) as { count: number };
  return count;
}

function countDirect(db: DatabaseSync, subject: Subject, matched: ReadonlyMap<string, string>): number | undefined {
  if (matched.size === 0) return 0;
  const later = new Map(matched);
  for (const key of keysOfOwnSessionAlone(db, subject)) later.delete(key);
  const [text] = knowledgeTextRows(db, [subject.id]);
  const direct = directPathsOf(subject, text!, [...new Set(later.values())]);
  if (!direct) return undefined;
  const keys = [...later].filter(([, path]) => direct.has(path)).map(([key]) => key);
  return countChanging(db, subject, keys);
}

/** All zero for a record without a scope; `sessions` is above zero exactly for a stale one (`STALE_SQL`). */
export function laterCounts(db: DatabaseSync, id: string): LaterCounts {
  const row = db
    .prepare(
      `SELECT ${PATTERN_ROW_SQL}, ${STALE_SQL} AS stale
       FROM ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")} WHERE w.knowledge_id = ?`,
    )
    .get(id) as (PatternRow & { stale: number | null }) | undefined;
  const subject = row && toSubject(row);
  if (!subject || subject.patterns.length === 0) return { sessions: 0, direct: 0, broad: 0 };
  const matched = row.stale ? matchedKeys(db, subject) : new Map<string, string>();
  const byPath = fewerChangesThanSessions(db, subject, matched);
  const { broadIds, sessions = countChanging(db, subject, matched.keys()) } = walkSessions(
    db,
    subject,
    byPath ? undefined : matched.keys(),
  );
  const direct = countDirect(db, subject, matched);
  return { sessions, ...(direct === undefined ? {} : { direct }), broad: countMatching(db, subject, broadIds) };
}
