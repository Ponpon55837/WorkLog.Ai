/*
 * The newest change after a rule (#659), for the path projection. For a Knowledge record k with patterns:
 *   latest(k) = max (completed_at, walk_seq) over the counted `session_paths` rows of k's project that one of its
 *               patterns matches, k's own source Session left out
 *   possibly stale(k) <=> latest(k).completed_at > baseline(k)
 * latest(k) does not depend on the baseline, so a confirmation, its withdrawal or a moved baseline writes nothing.
 *
 * `knowledge_match` holds what k is matched by, project name and root included, as the projection last derived it; a
 * Session's change is compared with these rows and never with the facts, which may be ahead of the queue. `knowledge_latest`
 * is the aggregate of `session_paths` and `knowledge_match`:
 *   a Session's rows changed: latest = max(latest, its value) for the records it matches; only a record whose latest it
 *   was and that it no longer holds at least as high is found again.
 *   k's row changed: found again.
 */
import type { DatabaseSync } from "node:sqlite";
import { pathKey } from "@work-intelligence/core";
import { appliesToColumnSql, compileAppliesTo, type AppliesToMatcher } from "../applies-to-match.js";
import { throughIndex } from "../database-schema.js";
import { normalizePath, type PathContext } from "../search-text.js";
import type { Derived, EntityRef, ProjectionRow } from "./projector.js";

type PathHash = (projectId: string, text: string) => number;

/** A Session's place in the order of `session_paths`: its completion time, then its `walk_seq`. */
interface Change {
  readonly at: number;
  readonly seq: number;
  readonly sessionId: string;
}

interface MatchRow {
  readonly knowledge_id: string;
  readonly project_id: string;
  readonly own_session_id: string | null;
  readonly project_name: string;
  readonly root_path: string;
  readonly patterns_json: string;
}

/** One record ready to be compared; `matches` takes a path key. */
interface Subject {
  readonly id: string;
  readonly projectId: string;
  readonly ownSessionId: string | null;
  readonly matches: (key: string) => boolean;
}

const COUNTED = "key_head = 1 AND role = 'changed' AND file_count <= 20";

/** Both sides of the comparison take this one form: the path key, then the search's rules for root, name and anchor. */
function comparable(text: string, contexts: PathContext[]): string {
  return normalizePath(pathKey(text), contexts);
}

const newer = (a: Change, b: Change | undefined): boolean => !b || a.at > b.at || (a.at === b.at && a.seq > b.seq);

/**
 * A list that is above the load bound or is no list matches nothing and leaves no skip: a skip says that the project's
 * paths are incomplete, which every reader of `session_paths` would report. A read that returns the record names the bound.
 */
export function deriveMatch(db: DatabaseSync, { id }: EntityRef): Derived {
  const row = db
    .prepare(
      `SELECT k.project_id, k.session_id, ${appliesToColumnSql("k.applies_to_json")} AS patterns, p.name, p.root_path
       FROM knowledge AS k JOIN projects AS p ON p.id = k.project_id WHERE k.id = ?`,
    )
    .get(id) as
    | { project_id: string; session_id: string | null; patterns: string | null; name: string; root_path: string }
    | undefined;
  const rows = (match: ProjectionRow[]) => ({ session_paths: [], knowledge_match: match });
  if (!row) return { rows: rows([]) };
  let list: unknown;
  try {
    list = JSON.parse(row.patterns ?? "[]");
  } catch {
    return { rows: rows([]) };
  }
  if (!Array.isArray(list)) return { rows: rows([]) };
  const context = { name: pathKey(row.name), rootPath: pathKey(row.root_path) };
  const patterns = new Set(
    list.filter((item) => typeof item === "string").map((item: string) => comparable(item, [context])),
  );
  patterns.delete("");
  if (patterns.size === 0) return { rows: rows([]) };
  return {
    rows: rows([
      {
        knowledge_id: id,
        project_id: row.project_id,
        own_session_id: row.session_id,
        project_name: context.name,
        root_path: context.rootPath,
        patterns_json: JSON.stringify([...patterns].sort()),
      },
    ]),
  };
}

function toSubject(row: MatchRow): Subject {
  const contexts = [{ name: row.project_name, rootPath: row.root_path }];
  const matchers: AppliesToMatcher[] = (JSON.parse(row.patterns_json) as string[]).map((item) =>
    compileAppliesTo(item),
  );
  return {
    id: row.knowledge_id,
    projectId: row.project_id,
    ownSessionId: row.own_session_id,
    matches: (key) => {
      const path = comparable(key, contexts);
      return matchers.some((matches) => matches(path));
    },
  };
}

/** Stand-in for the pattern index (card 4): the records of a project that match one of the paths. O(records x paths). */
function candidates(db: DatabaseSync, projectId: string, keys: readonly string[]): Subject[] {
  if (keys.length === 0) return [];
  const rows = db.prepare("SELECT * FROM knowledge_match WHERE project_id = ?").all(projectId);
  return (rows as unknown as MatchRow[]).map(toSubject).filter((subject) => keys.some(subject.matches));
}

/**
 * latest(k) from the tables: the project's paths newest first (`path_stats.last_changed_at` bounds every change of the
 * path), up to the first path older than what is found: Fagin's threshold algorithm with one sorted list. O(paths
 * changed since latest(k)), and all of the project's distinct paths when nothing matches.
 */
function findLatest(db: DatabaseSync, hash: PathHash, subject: Subject): Change | undefined {
  // The newest row of the key, or the second when the first is the record's own: a Session has one counted row per key.
  const newestOf = db.prepare(
    `SELECT s.completed_at AS at, s.session_walk_seq AS seq, s.session_id AS sessionId
     FROM ${throughIndex("idx_session_paths_narrow", "s")}
     WHERE s.key_hash = ? AND ${COUNTED} AND s.project_id = ? AND s.path_key = ? AND s.session_id IS NOT ?
     ORDER BY s.completed_at DESC, s.session_walk_seq DESC LIMIT 1`,
  );
  const paths = db
    .prepare(
      `SELECT path_key, last_changed_at FROM ${throughIndex("idx_path_stats_newest", "p")}
       WHERE project_id = ? ORDER BY last_changed_at DESC`,
    )
    .iterate(subject.projectId) as Iterable<{ path_key: string; last_changed_at: number }>;
  let found: Change | undefined;
  for (const { path_key: key, last_changed_at: bound } of paths) {
    if (found && bound < found.at) break;
    if (!subject.matches(key)) continue;
    const change = newestOf.get(hash(subject.projectId, key), subject.projectId, key, subject.ownSessionId) as
      Change | undefined;
    if (change && newer(change, found)) found = change;
  }
  return found;
}

function store(db: DatabaseSync, id: string, projectId: string, change: Change | undefined): void {
  if (!change) {
    db.prepare("DELETE FROM knowledge_latest WHERE knowledge_id = ?").run(id);
    return;
  }
  db.prepare(
    `INSERT INTO knowledge_latest (knowledge_id, project_id, completed_at, session_walk_seq, session_id)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT (knowledge_id) DO UPDATE SET project_id = excluded.project_id,
       completed_at = excluded.completed_at, session_walk_seq = excluded.session_walk_seq, session_id = excluded.session_id
     WHERE completed_at <> excluded.completed_at OR session_walk_seq <> excluded.session_walk_seq
       OR session_id <> excluded.session_id OR project_id <> excluded.project_id`,
  ).run(id, projectId, change.at, change.seq, change.sessionId);
}

/** Also after a record's `knowledge_match` row changed. */
export function findAgain(db: DatabaseSync, hash: PathHash, id: string): void {
  const row = db.prepare("SELECT * FROM knowledge_match WHERE knowledge_id = ?").get(id) as unknown as
    MatchRow | undefined;
  store(db, id, row?.project_id ?? "", row && findLatest(db, hash, toSubject(row)));
}

/** After a Session's `session_paths` rows changed, `path_stats` already with them. */
export function afterSessionPaths(db: DatabaseSync, hash: PathHash, sessionId: string): void {
  const rows = db
    .prepare(
      `SELECT project_id, path_key, completed_at, session_walk_seq FROM session_paths
       WHERE session_id = ? AND ${COUNTED}`,
    )
    .all(sessionId) as Array<{ project_id: string; path_key: string; completed_at: number; session_walk_seq: number }>;
  const held = db
    .prepare(
      "SELECT knowledge_id, completed_at AS at, session_walk_seq AS seq FROM knowledge_latest WHERE session_id = ?",
    )
    .all(sessionId) as Array<{ knowledge_id: string; at: number; seq: number }>;
  const lost = new Map(held.map((row) => [row.knowledge_id, { ...row, sessionId }]));
  const first = rows[0];
  if (first) {
    const change = { at: first.completed_at, seq: first.session_walk_seq, sessionId };
    const latest = db.prepare(
      "SELECT completed_at AS at, session_walk_seq AS seq, session_id AS sessionId FROM knowledge_latest WHERE knowledge_id = ?",
    );
    for (const subject of candidates(
      db,
      first.project_id,
      rows.map((row) => row.path_key),
    )) {
      if (subject.ownSessionId === sessionId) continue;
      const before = latest.get(subject.id) as Change | undefined;
      const own = lost.get(subject.id);
      // Its own earlier value, now lower: another Session may be the newest.
      if (own && newer(own, change)) continue;
      lost.delete(subject.id);
      if (newer(change, before)) store(db, subject.id, subject.projectId, change);
    }
  }
  for (const id of lost.keys()) findAgain(db, hash, id);
}

/** The newest change of each record that has one; possibly stale <=> `at` is after the record's baseline. */
export function latestChanges(db: DatabaseSync, knowledgeIds: readonly string[]): Map<string, Change> {
  const rows = db
    .prepare(
      `SELECT l.knowledge_id AS id, l.completed_at AS at, l.session_walk_seq AS seq, l.session_id AS sessionId
       FROM json_each(?) AS i CROSS JOIN knowledge_latest AS l ON l.knowledge_id = i.value`,
    )
    .all(JSON.stringify(knowledgeIds)) as unknown as Array<Change & { id: string }>;
  return new Map(rows.map(({ id, ...change }) => [id, change]));
}
