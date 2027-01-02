/*
 * The path projection (#659): `session_paths` holds what each live Session changed, one row per spelling, and
 * `path_stats` counts them per project and `pathKey`. A Session's rows are a function of its own `sessions` row, so a
 * voided or deleted Session has none and nothing depends on the project's name or root. `knowledge_applies`
 * (`knowledge-applies.ts`) and `knowledge_waiting` (`knowledge-waiting.ts`) are kept here too, so both sides of "which
 * paths" share one checkpoint.
 *
 * A row's id names its Session, its place in it and its spelling (`session-path-rows.ts`), and by (completed_at, id) the
 * rows of a path are in display order. The project is its `walk_seq`. `session_path_sets` holds, per Session, what
 * finds its rows and tells that they changed. A text is stored once: the key only where it is not the spelling.
 *
 * A row counts in `path_stats` when it is the key's first spelling of its Session (`key_head`), names a changed file
 * rather than only the other end of a rename, and its Session is not broad. At rest:
 *   path_stats = SELECT project, path_key, COUNT(*), SUM(failed), SUM(not_run), MAX(completed_at)
 *                FROM session_paths WHERE counted GROUP BY project, path_key
 * `graph-file-counts.ts` keeps `graph_file_totals`, which count the same lists by the name as stored.
 * Readers seek by `key_hash` and must check the project and the text: a hash only narrows.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MAX_CHANGED_PATH_LENGTH,
  parseInstant,
  pathExact,
  pathKey,
  type VerificationStatus,
  decode,
  type Cell,
} from "@work-intelligence/core";
import { byRowid, throughIndex } from "../database-schema.js";
import { knowledgeOfSession } from "../knowledge-feedback.js";
import { prepared, rebound, type PrepareOnce } from "../prepared-statements.js";
import { PROJECT_COLUMN_SQL } from "../query/single-candidate.js";
import { SESSION_VERIFICATION_SQL } from "../query/validity.js";
import { FAILED, NOT_RUN, pathRowId, STATUS_NAMES, pathsOfSession, spellingTag } from "../session-path-rows.js";
import { compareSqlText } from "../sql-text-order.js";
import { maintainGraphFiles, storedAs } from "./graph-file-counts.js";
import { deriveKnowledge } from "./knowledge-applies.js";
import { afterSessionPaths, afterWaitingRow, findAgain, LATEST_COLUMNS } from "./knowledge-waiting.js";
import { pathHash, type PathHash } from "./path-hash.js";
import {
  deletedIds,
  PROJECT_OF_RECORD,
  type Derived,
  type EntityRef,
  type OwnerBatch,
  type ProjectionDefinition,
  type ProjectionRead,
  type ProjectionRow,
  skipReasonOf,
  type SkipReason,
} from "./projector.js";
import { KeptCountError, signedRows } from "./row-difference.js";
import { CELLS } from "../stored-cells.js";
import type { StoredVerificationState } from "../session-verification.js";

export { pathHash, type PathHash };

/** K: a Session with more distinct paths has no rows and an `oversized` skip. It is below the places a row's id has. */
const SESSION_PATH_LIMIT = 2_000;
/** A Session listing more names than this is a broad change: left out of `path_stats` and of co-change. */
export const BROAD_FILE_COUNT = 20;
/** The longest JSON text of one path and its comma, every character escaped. */
const PATH_JSON_BYTES = 6 * MAX_CHANGED_PATH_LENGTH + 3;
// The longest stored JSON that K such paths can make. Longer text is not read.
const FILES_BYTES = SESSION_PATH_LIMIT * PATH_JSON_BYTES + 2;
const CHANGES_BYTES = SESSION_PATH_LIMIT * (2 * PATH_JSON_BYTES + 64) + 2;
const VERIFICATION_BYTES = 1024 * 1024;

const STORED_COLUMNS = [
  "id",
  "project",
  "path_exact",
  "folded_key",
  "key_hash",
  "completed_at",
  "key_head",
  "changed",
  "broad",
  "confirmed",
  "status",
  "stored_as",
] as const;
const PATHS_HASH_BYTES = 8;

/** A row of `session_paths` as it is written, with what its virtual columns read as. */
export interface PathRow extends Record<(typeof STORED_COLUMNS)[number], string | number | null> {
  readonly id: number;
  readonly project: number;
  readonly key_hash: number;
  readonly completed_at: number;
  readonly path_exact: string;
  readonly path_key: string;
  readonly status: number;
  readonly changed: number;
  readonly counted: number;
  readonly stored_as: string | null;
}

/** The rows a derived `session_path_sets` row stands for: `writePaths` gets the row, which holds their hash only. */
const pathsOfSet = new WeakMap<ProjectionRow, readonly PathRow[]>();

interface SessionRow {
  readonly project_id: string;
  readonly project: number;
  readonly completed_at: string;
  readonly walk_seq: number;
  readonly voided_at: string | null;
  readonly changed_files_confirmed: number;
  readonly oversized: number;
  readonly files: unknown;
  readonly changes: unknown;
  readonly verification: StoredVerificationState | null;
}

function readList<T>(cell: Cell<T[]>, text: unknown, skips: Set<SkipReason>): T[] {
  const stored = typeof text === "string" ? text : null;
  const read = decode(cell, stored);
  if (read.kind === "value") return read.value as T[];
  skips.add(skipReasonOf(stored));
  return [];
}

/** The status the index holds: a pass with gaps is held as passed, and one nobody can read is a skip. */
function indexedStatus(
  state: StoredVerificationState | null,
  skips: Set<SkipReason>,
): VerificationStatus | "not_supplied" {
  if (state === null) return "not_supplied";
  if (state === "partial") return "passed";
  if (state !== "unreadable") return state;
  skips.add("invalid_json");
  return "not_supplied";
}

/** A rename list element's two ends, or undefined when either is no path: then neither is taken. */
export function renameEnds(item: unknown): { to: string; from?: string; renamed: boolean } | undefined {
  const { path, status, ...rest } = (item ?? {}) as { path?: unknown; previousPath?: unknown; status?: unknown };
  const previousPath = rest.previousPath ?? undefined;
  if (typeof path !== "string" || (previousPath !== undefined && typeof previousPath !== "string")) return undefined;
  const to = pathExact(path);
  const from = previousPath === undefined ? undefined : pathExact(previousPath);
  if (to === undefined || (previousPath !== undefined && from === undefined)) return undefined;
  return { to, from, renamed: status === "renamed" && from !== undefined && from !== to };
}

/**
 * The paths of a Session: those it lists as changed, then the ends of its renames that the list does not hold. Of the
 * spellings of one key the head is the first by (changed, not the old end of a rename, byte order). Undefined past
 * `SESSION_PATH_LIMIT`, before any of them is sorted or hashed. O(n log n).
 */
function pathsOf(files: unknown, changes: unknown, skips: Set<SkipReason>) {
  const changed = new Map<string, string[]>();
  let fileCount = 0;
  for (const item of readList(CELLS.sessions.changed_files_json, files, skips)) {
    if (typeof item !== "string") {
      skips.add("invalid_path");
      continue;
    }
    fileCount += 1;
    const exact = pathExact(item);
    if (exact === undefined) skips.add("invalid_path");
    else if (!changed.get(exact)?.push(item)) changed.set(exact, [item]);
    if (changed.size > SESSION_PATH_LIMIT) return undefined;
  }
  const all = new Set(changed.keys());
  const oldEnds = new Set<string>();
  for (const item of readList(CELLS.sessions.changed_file_changes_json, changes, skips)) {
    const ends = renameEnds(item);
    if (!ends) {
      skips.add("invalid_path");
      continue;
    }
    all.add(ends.to);
    if (ends.from !== undefined) all.add(ends.from);
    if (ends.renamed) oldEnds.add(ends.from!);
    if (all.size > SESSION_PATH_LIMIT) return undefined;
  }
  const rank = (path: string): number => (changed.has(path) ? 0 : 2) + (oldEnds.has(path) ? 1 : 0);
  const paths = [...all]
    .sort((a, b) => rank(a) - rank(b) || compareSqlText(a, b))
    .map((exact) => {
      const names = changed.get(exact);
      return { exact, key: pathKey(exact), changed: names !== undefined, names: names ?? [exact] };
    });
  return { paths, fileCount };
}

function derive(db: DatabaseSync, hash: PathHash, { id }: EntityRef): Derived {
  const row = prepared(
    db,
    `SELECT project_id, ${PROJECT_COLUMN_SQL("s", "walk_seq")} AS project, completed_at, walk_seq, voided_at, changed_files_confirmed,
         octet_length(changed_files_json) > $files OR octet_length(changed_file_changes_json) > $changes
           OR COALESCE(octet_length(verification_json), 0) > $verification AS oversized,
         CASE WHEN octet_length(changed_files_json) <= $files THEN changed_files_json END AS files,
         CASE WHEN octet_length(changed_file_changes_json) <= $changes THEN changed_file_changes_json END AS changes,
         CASE WHEN octet_length(verification_json) <= $verification THEN ${SESSION_VERIFICATION_SQL("s")} END AS verification
       FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = $id`,
  ).get({ $id: id, $files: FILES_BYTES, $changes: CHANGES_BYTES, $verification: VERIFICATION_BYTES }) as
    SessionRow | undefined;
  const nothing = (...reasons: SkipReason[]): Derived => ({
    rows: { session_path_sets: [] },
    skips: reasons.map((reason) => ({ reason, projectId: row!.project_id })),
  });
  if (!row) return nothing();
  if (parseInstant(String(row.completed_at)) !== row.completed_at) return nothing("invalid_instant");
  if (row.oversized) return nothing("oversized");

  const skips = new Set<SkipReason>();
  const listed = pathsOf(row.files, row.changes, skips);
  if (!listed) return nothing("oversized");
  const { paths, fileCount } = listed;

  const shared = {
    project: row.project,
    completed_at: Date.parse(row.completed_at),
    broad: fileCount > BROAD_FILE_COUNT ? 1 : 0,
    confirmed: row.changed_files_confirmed,
    status: STATUS_NAMES.indexOf(indexedStatus(row.verification, skips)),
  };
  // A voided Session has no rows, but what nobody can read of it is a skip: `unsettledIds` answers for it too.
  if (row.voided_at !== null) return nothing(...skips);
  const keys = new Set<string>();
  const rows = paths.map(({ exact, key, changed, names }, position): PathRow => {
    const head = !keys.has(key);
    keys.add(key);
    return {
      ...shared,
      id: pathRowId(row.walk_seq, position, spellingTag(hash, row.project_id, exact)),
      path_exact: exact,
      folded_key: key === exact ? null : key,
      key_hash: hash(row.project_id, key),
      stored_as: storedAs(exact, names),
      key_head: head ? 1 : 0,
      path_key: key,
      changed: changed ? 1 : 0,
      counted: head && changed && !shared.broad ? 1 : 0,
    };
  });
  return {
    rows: { session_path_sets: rows.length === 0 ? [] : [setRow(id, row.walk_seq, rows)] },
    skips: [...skips].map((reason) => ({ reason, projectId: row.project_id })),
  };
}

const storedText = (row: PathRow): string => JSON.stringify(STORED_COLUMNS.map((column) => row[column]));

function setRow(sessionId: string, walkSeq: number, rows: readonly PathRow[]): ProjectionRow {
  const hash = createHash("sha256");
  for (const row of rows) hash.update(storedText(row), "utf8");
  const set = {
    session_id: sessionId,
    walk_seq: walkSeq,
    paths_hash: hash.digest().subarray(0, PATHS_HASH_BYTES),
  };
  pathsOfSet.set(set, rows);
  return set;
}

/** What one difference does to one (project, key): the counts it adds, and the newest time on each side. */
interface KeyChange {
  readonly project: number;
  readonly key: string;
  readonly keyHash: number;
  sessions: number;
  failed: number;
  notRun: number;
  added: number;
  removed: number;
}

function changesByKey(removed: readonly PathRow[], added: readonly PathRow[]): Iterable<KeyChange> {
  const keys = new Map<string, KeyChange>();
  for (const [row, sign] of signedRows(removed, added)) {
    if (!row.counted) continue;
    const { project, path_key: key } = row;
    const at = `${project}/${key}`;
    let change = keys.get(at);
    if (!change) {
      change = {
        project,
        key,
        keyHash: row.key_hash,
        sessions: 0,
        failed: 0,
        notRun: 0,
        added: -Infinity,
        removed: -Infinity,
      };
      keys.set(at, change);
    }
    change.sessions += sign;
    if (row.status === FAILED) change.failed += sign;
    if (row.status === NOT_RUN) change.notRun += sign;
    const side = sign === 1 ? "added" : "removed";
    change[side] = Math.max(change[side], row.completed_at);
  }
  return keys.values();
}

/** The newest time the counted rows of the key now hold: one index seek. */
function newestChange(prepare: PrepareOnce, { keyHash, project, key }: KeyChange): number {
  const row = prepare(
    `SELECT s.completed_at AS at FROM ${throughIndex("idx_session_paths_key", "s")}
       WHERE s.key_hash = ? AND s.counted = 1 AND s.project = ? AND s.path_key = ?
       ORDER BY s.completed_at DESC LIMIT 1`,
  ).get(keyHash, project, key) as { at: number } | undefined;
  if (!row) throw new KeptCountError("path_stats", "session_paths");
  return row.at;
}

/**
 * path_stats += Σ(added) − Σ(removed), per key; a key whose counts and newest time stay is not written. The newest time
 * is max(stored, added), read again (`newestChange`) only when a row holding it left and none as new arrived. A count
 * that would go below zero, or a counted path with no row, is a `KeptCountError`.
 */
function maintainPathStats(prepare: PrepareOnce, removed: readonly PathRow[], added: readonly PathRow[]): void {
  const stored = prepare(
    `SELECT session_count, failed_count, not_run_count, last_changed_at FROM path_stats
     WHERE project = ? AND path_key = ?`,
  );
  for (const change of changesByKey(removed, added)) {
    const { project, key } = change;
    const held = stored.get(project, key) as
      { session_count: number; failed_count: number; not_run_count: number; last_changed_at: number } | undefined;
    const sessions = (held?.session_count ?? 0) + change.sessions;
    const failed = (held?.failed_count ?? 0) + change.failed;
    const notRun = (held?.not_run_count ?? 0) + change.notRun;
    if (Math.min(sessions, failed, notRun) < 0 || (!held && change.removed > -Infinity)) {
      throw new KeptCountError("path_stats", "session_paths");
    }
    if (sessions === 0) {
      if (held) prepare("DELETE FROM path_stats WHERE project = ? AND path_key = ?").run(project, key);
      continue;
    }
    let last = Math.max(held?.last_changed_at ?? -Infinity, change.added);
    if (held && change.removed === held.last_changed_at && change.added < held.last_changed_at) {
      last = newestChange(prepare, change);
    }
    const unchanged = held && change.sessions === 0 && change.failed === 0 && change.notRun === 0;
    if (unchanged && last === held.last_changed_at) continue;
    prepare(
      `INSERT INTO path_stats (project, path_key, session_count, failed_count, not_run_count, last_changed_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project, path_key) DO UPDATE SET
         session_count = excluded.session_count, failed_count = excluded.failed_count,
         not_run_count = excluded.not_run_count, last_changed_at = excluded.last_changed_at`,
    ).run(project, key, sessions, failed, notRun, last);
  }
}

/** Replaces the rows of one Session that differ, then the counts of their paths. */
function writePaths(
  prepare: PrepareOnce,
  oldSet: ProjectionRow | undefined,
  newSet: ProjectionRow | undefined,
): { readonly removed: readonly PathRow[]; readonly added: readonly PathRow[] } {
  const held = oldSet
    ? (prepare(
        `SELECT ${STORED_COLUMNS.join(", ")}, path_key, counted
         FROM ${byRowid("session_paths", "sp")} WHERE ${pathsOfSession("?1")}`,
      ).all(oldSet.walk_seq!) as unknown as PathRow[])
    : [];
  const wanted = newSet ? pathsOfSet.get(newSet)! : [];
  const lacks = (rows: readonly PathRow[]) => {
    const texts = new Set(rows.map(storedText));
    return (row: PathRow) => !texts.has(storedText(row));
  };
  const removed = held.filter(lacks(wanted));
  const added = wanted.filter(lacks(held));
  const remove = prepare("DELETE FROM session_paths WHERE id = ?");
  for (const row of removed) remove.run(row.id);
  const insert = prepare(
    `INSERT INTO session_paths (${STORED_COLUMNS.join(", ")}) VALUES (${STORED_COLUMNS.map(() => "?").join(", ")})`,
  );
  for (const row of added) insert.run(...STORED_COLUMNS.map((column) => row[column]));
  maintainPathStats(prepare, removed, added);
  maintainGraphFiles(prepare, removed, added);
  return { removed, added };
}

/** The Knowledge of one project by `walk_seq`: whose rows hold the project's name and root. */
function knowledgeOfProject(db: DatabaseSync, project: EntityRef, after: string | null, limit: number): OwnerBatch {
  const rows = db
    .prepare(
      `SELECT k.id, k.walk_seq FROM ${throughIndex("ux_knowledge_walk_seq", "k")}
       WHERE k.walk_seq > ? AND k.project_id = ${rebound()} ORDER BY k.walk_seq LIMIT ${rebound()}`,
    )
    .all(Number(after ?? -1), project.id, limit) as unknown as Array<{ id: string; walk_seq: number }>;
  return {
    owners: rows.map(({ id }) => ({ type: "knowledge", id })),
    next: rows.length < limit ? null : String(rows.at(-1)!.walk_seq),
  };
}

/** Where the Knowledge of the first project after `id` starts, as a position of `owners`; null after the last project. */
function nextProject(db: DatabaseSync, id: string): string | null {
  const next = db.prepare("SELECT id FROM projects WHERE id > ? ORDER BY id LIMIT 1").get(id) as
    { id: string } | undefined;
  return next ? `k:-1:${next.id}` : null;
}

/**
 * The Sessions by id, then the Knowledge project by project, so that a slice finds its latest changes in few walks. A
 * position is `s:<id>` or `k:<walk_seq>:<project id>`: every owner of a part that exists past a position is in a later
 * batch, and a Session or Knowledge written meanwhile is queued.
 */
function owners(db: DatabaseSync, after: string | null, limit: number): OwnerBatch {
  if (after?.startsWith("k:")) {
    const [seq, id] = [after.slice(2, after.indexOf(":", 2)), after.slice(after.indexOf(":", 2) + 1)];
    const batch = knowledgeOfProject(db, { type: "project", id }, seq, limit);
    return { owners: batch.owners, next: batch.next === null ? nextProject(db, id) : `k:${batch.next}:${id}` };
  }
  const ids = db
    .prepare(`SELECT id FROM sessions WHERE id > ? ORDER BY id LIMIT ${rebound()}`)
    .all(after?.slice(2) ?? "", limit) as unknown as Array<{ id: string }>;
  return {
    owners: ids.map(({ id }) => ({ type: "session", id })),
    next: ids.length < limit ? nextProject(db, "") : `s:${ids.at(-1)!.id}`,
  };
}

/**
 * `session_path_sets` tells which rows are a Session's, so it goes after them, and only for a Session with none left.
 * With the project's rows gone its counts are zero: a count at zero has no row.
 */
function forgetProject(db: DatabaseSync, project: number): void {
  const ofDeleted = `st.session_id IN ${deletedIds("session")}`;
  db.prepare(
    `DELETE FROM session_paths WHERE id IN (
       SELECT sp.id FROM session_path_sets AS st CROSS JOIN ${byRowid("session_paths", "sp")}
         ON ${pathsOfSession("st.walk_seq")}
       WHERE ${ofDeleted} AND sp.project = ?)`,
  ).run(project);
  db.prepare(
    `DELETE FROM session_path_sets AS st WHERE ${ofDeleted}
       AND NOT EXISTS (SELECT 1 FROM ${byRowid("session_paths", "sp")} WHERE ${pathsOfSession("st.walk_seq")})`,
  ).run();
  db.prepare("DELETE FROM path_stats WHERE project = ?").run(project);
  db.prepare("DELETE FROM graph_file_totals WHERE project = ?").run(project);
  db.prepare(`DELETE FROM knowledge_applies WHERE knowledge_id IN ${deletedIds("knowledge")}`).run();
  db.prepare("DELETE FROM knowledge_waiting WHERE project = ?").run(project);
}

/**
 * The definition, with the hash a parameter so that a test can force collisions.
 *
 * @internal test-only: the product runs `SESSION_PATHS`.
 */
export function sessionPathsProjection(hash: PathHash = pathHash): ProjectionDefinition {
  return {
    name: "session_paths",
    version: 6,
    entityTypes: ["session", "knowledge", "project_path_inputs"],
    tables: ["session_path_sets", "knowledge_applies", "knowledge_waiting"],
    ownedTables: { session: ["session_path_sets"], knowledge: ["knowledge_applies", "knowledge_waiting"] },
    aggregates: ["session_paths", "path_stats", "graph_file_totals"],
    maintained: { knowledge_waiting: LATEST_COLUMNS },
    sourceKeys: { session: ["session_id"], knowledge: ["knowledge_id"] },
    derive: (db, owner) => (owner.type === "knowledge" ? deriveKnowledge(db, owner.id) : derive(db, hash, owner)),
    projectOf: PROJECT_OF_RECORD,
    rowless: { session: "SELECT 1 FROM sessions WHERE id = k.entity_id AND voided_at IS NOT NULL" },
    // A report counts from the completion of its Session, while that is not voided. A change of a report queues its Knowledge.
    dependents: (db, { type, id }) =>
      type === "session" ? knowledgeOfSession(db, id).map((knowledge) => ({ type: "knowledge", id: knowledge })) : [],
    enumerate: owners,
    expand: knowledgeOfProject,
    onDifference(_db, table, removed, added, prepare) {
      if (table === "knowledge_waiting") return afterWaitingRow(prepare, removed, added).map(String);
      if (table !== "session_path_sets") return [];
      const paths = writePaths(prepare, removed[0], added[0]);
      return afterSessionPaths(prepare, paths.removed, paths.added).map(String);
    },
    finish: (db, knowledge) => findAgain(db, hash, [...knowledge].map(Number)),
    forgetProject,
  };
}

export const SESSION_PATHS: ProjectionDefinition = sessionPathsProjection();

/** What Sessions changed: `session_paths`, `path_stats` and `graph_file_totals`, each a function of the Sessions alone. */
export const CHANGED_PATHS: ProjectionRead = { projection: SESSION_PATHS, types: ["session"] };

/**
 * `knowledge_applies`, a function of the Knowledge rows alone: what a project is called or where it is changes none. A
 * reader of `knowledge_waiting`, which Sessions and the project change too, names no type.
 */
export const APPLIES_TO_PATHS: ProjectionRead = { projection: SESSION_PATHS, types: ["knowledge"] };
