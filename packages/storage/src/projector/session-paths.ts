/*
 * The path projection (#659): `session_paths` holds what each live Session changed, one row per spelling, and
 * `path_stats` counts them per project and `pathKey`. A Session's rows are a function of its own `sessions` row, so a
 * voided or deleted Session has none and nothing depends on the project's name or root. `knowledge_applies`
 * (`knowledge-applies.ts`) and `knowledge_waiting` (`knowledge-waiting.ts`) are kept here too, so both sides of "which
 * paths" share one checkpoint.
 *
 * `path_stats` counts the rows of `counted-paths.ts`. At rest:
 *   path_stats = SELECT project_id, path_key, COUNT(*), SUM(failed), SUM(not_run), MAX(completed_at)
 *                FROM session_paths WHERE counted GROUP BY project_id, path_key
 * `graph-file-counts.ts` keeps `graph_files`, the same Sessions' lists by the name as stored.
 * Readers key by `key_hash` and `exact_hash` and must check the text: a hash only narrows.
 */
import type { DatabaseSync } from "node:sqlite";
import {
  MAX_CHANGED_PATH_LENGTH,
  parseInstant,
  pathExact,
  pathKey,
  VERIFICATION_STATUSES,
  type VerificationStatus,
} from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { reportedKnowledgeIds } from "../knowledge-feedback.js";
import { compareSqlText } from "../sql-text-order.js";
import { COUNTED_PATH_SQL, isCountedPath } from "./counted-paths.js";
import { maintainGraphFiles, storedAs } from "./graph-file-counts.js";
import { deriveKnowledge } from "./knowledge-applies.js";
import {
  afterSessionPaths,
  afterWaitingRow,
  findAgain,
  forgetDeletedSources,
  LATEST_COLUMNS,
} from "./knowledge-waiting.js";
import { pathHash, type PathHash } from "./path-hash.js";
import {
  PROJECT_OF_RECORD,
  type Derived,
  type EntityRef,
  type OwnerBatch,
  type PrepareOnce,
  type ProjectionDefinition,
  type ProjectionRow,
  type SkipReason,
} from "./projector.js";
import { KeptCountError, signedRows } from "./row-difference.js";

export { pathHash, type PathHash };

/** K: a Session with more distinct paths has no rows and an `oversized` skip. */
const SESSION_PATH_LIMIT = 2_000;
/** The longest JSON text of one path and its comma, every character escaped. */
const PATH_JSON_BYTES = 6 * MAX_CHANGED_PATH_LENGTH + 3;
// The longest stored JSON that K such paths can make. Longer text is not read.
const FILES_BYTES = SESSION_PATH_LIMIT * PATH_JSON_BYTES + 2;
const CHANGES_BYTES = SESSION_PATH_LIMIT * (2 * PATH_JSON_BYTES + 64) + 2;
const VERIFICATION_BYTES = 1024 * 1024;

interface SessionRow {
  readonly project_id: string;
  readonly completed_at: string;
  readonly walk_seq: number;
  readonly voided_at: string | null;
  readonly changed_files_confirmed: number;
  readonly oversized: number;
  readonly files: unknown;
  readonly changes: unknown;
  readonly verification: unknown;
}

function readList(text: unknown, skips: Set<SkipReason>): unknown[] {
  let value: unknown;
  try {
    value = typeof text === "string" ? JSON.parse(text) : undefined;
  } catch {
    value = undefined;
  }
  if (Array.isArray(value)) return value;
  skips.add(value === null ? "json_null" : "invalid_json");
  return [];
}

/** One of the known statuses, so that no stored text is copied into every row of a Session. */
function verificationStatus(text: unknown, skips: Set<SkipReason>): VerificationStatus | "not_supplied" {
  if (text === null) return "not_supplied";
  try {
    const status = typeof text === "string" ? (JSON.parse(text) as { status?: unknown } | null)?.status : undefined;
    if (VERIFICATION_STATUSES.some((known) => known === status)) return status as VerificationStatus;
  } catch {
    // Unreadable, as a status that is none of the known ones is.
  }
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
  for (const item of readList(files, skips)) {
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
  for (const item of readList(changes, skips)) {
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
      return { exact, key: pathKey(exact), role: names ? "changed" : "rename", names: names ?? [exact] };
    });
  return { paths, fileCount };
}

function derive(db: DatabaseSync, hash: PathHash, { id }: EntityRef): Derived {
  const row = db
    .prepare(
      `SELECT project_id, completed_at, walk_seq, voided_at, changed_files_confirmed,
         octet_length(changed_files_json) > $files OR octet_length(changed_file_changes_json) > $changes
           OR COALESCE(octet_length(verification_json), 0) > $verification AS oversized,
         CASE WHEN octet_length(changed_files_json) <= $files THEN changed_files_json END AS files,
         CASE WHEN octet_length(changed_file_changes_json) <= $changes THEN changed_file_changes_json END AS changes,
         CASE WHEN octet_length(verification_json) <= $verification THEN verification_json END AS verification
       FROM sessions WHERE id = $id`,
    )
    .get({ $id: id, $files: FILES_BYTES, $changes: CHANGES_BYTES, $verification: VERIFICATION_BYTES }) as
    SessionRow | undefined;
  const nothing = (...reasons: SkipReason[]): Derived => ({
    rows: { session_paths: [] },
    skips: reasons.map((reason) => ({ reason, projectId: row!.project_id })),
  });
  if (!row || row.voided_at !== null) return nothing();
  if (parseInstant(String(row.completed_at)) !== row.completed_at) return nothing("invalid_instant");
  if (row.oversized) return nothing("oversized");

  const skips = new Set<SkipReason>();
  const listed = pathsOf(row.files, row.changes, skips);
  if (!listed) return nothing("oversized");
  const { paths, fileCount } = listed;

  const status = verificationStatus(row.verification, skips);
  const completedAt = Date.parse(row.completed_at);
  const keys = new Set<string>();
  const rows = paths.map(({ exact, key, role, names }) => {
    const head = keys.has(key) ? 0 : 1;
    keys.add(key);
    return {
      session_id: id,
      project_id: row.project_id,
      path_exact: exact,
      path_key: key,
      key_hash: hash(row.project_id, key),
      exact_hash: hash(row.project_id, exact),
      key_head: head,
      role,
      file_count: fileCount,
      completed_at: completedAt,
      session_walk_seq: row.walk_seq,
      verification_status: status,
      confirmed: row.changed_files_confirmed,
      stored_as: storedAs(exact, names),
    };
  });
  return {
    rows: { session_paths: rows },
    skips: [...skips].map((reason) => ({ reason, projectId: row.project_id })),
  };
}

/** What one difference does to one (project, key): the counts it adds, and the newest time on each side. */
interface KeyChange {
  readonly projectId: string;
  readonly key: string;
  readonly keyHash: number;
  sessions: number;
  failed: number;
  notRun: number;
  added: number;
  removed: number;
}

function changesByKey(removed: readonly ProjectionRow[], added: readonly ProjectionRow[]): Iterable<KeyChange> {
  const keys = new Map<string, KeyChange>();
  for (const [row, sign] of signedRows(removed, added)) {
    if (!isCountedPath(row)) continue;
    const projectId = row.project_id as string;
    const key = row.path_key as string;
    const at = JSON.stringify([projectId, key]);
    let change = keys.get(at);
    if (!change) {
      change = {
        projectId,
        key,
        keyHash: row.key_hash as number,
        sessions: 0,
        failed: 0,
        notRun: 0,
        added: -Infinity,
        removed: -Infinity,
      };
      keys.set(at, change);
    }
    change.sessions += sign;
    if (row.verification_status === "failed") change.failed += sign;
    if (row.verification_status === "not_run") change.notRun += sign;
    const side = sign === 1 ? "added" : "removed";
    change[side] = Math.max(change[side], row.completed_at as number);
  }
  return keys.values();
}

/** The newest time the counted rows of the key now hold: one index seek. */
function newestChange(prepare: PrepareOnce, { keyHash, projectId, key }: KeyChange): number {
  const row = prepare(
    `SELECT s.completed_at AS at FROM ${throughIndex("idx_session_paths_narrow", "s")}
       WHERE s.key_hash = ? AND ${COUNTED_PATH_SQL("s")} AND s.project_id = ? AND s.path_key = ?
       ORDER BY s.completed_at DESC, s.session_walk_seq DESC LIMIT 1`,
  ).get(keyHash, projectId, key) as { at: number } | undefined;
  if (!row) throw new KeptCountError("path_stats", "session_paths");
  return row.at;
}

/**
 * path_stats += Σ(added) − Σ(removed), per key; a key whose counts and newest time stay is not written. The newest time
 * is max(stored, added), read again (`newestChange`) only when a row holding it left and none as new arrived. A count
 * that would go below zero, or a counted path with no row, is a `KeptCountError`.
 */
function maintainPathStats(
  prepare: PrepareOnce,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): void {
  const stored = prepare(
    `SELECT session_count, failed_count, not_run_count, last_changed_at FROM path_stats
     WHERE project_id = ? AND path_key = ?`,
  );
  for (const change of changesByKey(removed, added)) {
    const { projectId, key } = change;
    const held = stored.get(projectId, key) as
      { session_count: number; failed_count: number; not_run_count: number; last_changed_at: number } | undefined;
    const sessions = (held?.session_count ?? 0) + change.sessions;
    const failed = (held?.failed_count ?? 0) + change.failed;
    const notRun = (held?.not_run_count ?? 0) + change.notRun;
    if (Math.min(sessions, failed, notRun) < 0 || (!held && change.removed > -Infinity)) {
      throw new KeptCountError("path_stats", "session_paths");
    }
    if (sessions === 0) {
      if (held) prepare("DELETE FROM path_stats WHERE project_id = ? AND path_key = ?").run(projectId, key);
      continue;
    }
    let last = Math.max(held?.last_changed_at ?? -Infinity, change.added);
    if (held && change.removed === held.last_changed_at && change.added < held.last_changed_at) {
      last = newestChange(prepare, change);
    }
    const unchanged = held && change.sessions === 0 && change.failed === 0 && change.notRun === 0;
    if (unchanged && last === held.last_changed_at) continue;
    prepare(
      `INSERT INTO path_stats (project_id, path_key, session_count, failed_count, not_run_count, last_changed_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, path_key) DO UPDATE SET
         session_count = excluded.session_count, failed_count = excluded.failed_count,
         not_run_count = excluded.not_run_count, last_changed_at = excluded.last_changed_at`,
    ).run(projectId, key, sessions, failed, notRun, last);
  }
}

/** The Knowledge of one project by `walk_seq`: whose rows hold the project's name and root. */
function knowledgeOfProject(db: DatabaseSync, project: EntityRef, after: string | null, limit: number): OwnerBatch {
  const rows = db
    .prepare(
      `SELECT k.id, k.walk_seq FROM ${throughIndex("ux_knowledge_walk_seq", "k")}
       WHERE k.walk_seq > ? AND k.project_id = ? ORDER BY k.walk_seq LIMIT ?`,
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
    .prepare("SELECT id FROM sessions WHERE id > ? ORDER BY id LIMIT ?")
    .all(after?.slice(2) ?? "", limit) as unknown as Array<{ id: string }>;
  return {
    owners: ids.map(({ id }) => ({ type: "session", id })),
    next: ids.length < limit ? nextProject(db, "") : `s:${ids.at(-1)!.id}`,
  };
}

/**
 * The definition, with the hash a parameter so that a test can force collisions.
 *
 * @internal test-only: the product runs `SESSION_PATHS`.
 */
export function sessionPathsProjection(hash: PathHash = pathHash): ProjectionDefinition {
  return {
    name: "session_paths",
    version: 5,
    entityTypes: ["session", "knowledge", "project_path_inputs"],
    tables: ["session_paths", "knowledge_applies", "knowledge_waiting"],
    ownedTables: { session: ["session_paths"], knowledge: ["knowledge_applies", "knowledge_waiting"] },
    // Of `knowledge_applies`: a reader of `knowledge_waiting`, which Sessions and the project change too, names no type.
    changedBy: { session: ["session"], knowledge: ["knowledge"] },
    aggregates: ["path_stats", "graph_files"],
    maintained: { knowledge_waiting: LATEST_COLUMNS },
    sourceKeys: { session: ["session_id"], knowledge: ["knowledge_id"] },
    derive: (db, owner) => (owner.type === "knowledge" ? deriveKnowledge(db, owner.id) : derive(db, hash, owner)),
    projectOf: PROJECT_OF_RECORD,
    // A report counts from the completion of its Session, while that is not voided. A change of a report queues its Knowledge.
    dependents: (db, { type, id }) =>
      type === "session"
        ? reportedKnowledgeIds(db, [id]).map((knowledge) => ({ type: "knowledge", id: knowledge }))
        : [],
    enumerate: owners,
    expand: knowledgeOfProject,
    onDifference(_db, table, removed, added, prepare) {
      if (table === "knowledge_waiting") return afterWaitingRow(prepare, removed, added);
      if (table !== "session_paths") return [];
      maintainPathStats(prepare, removed, added);
      maintainGraphFiles(prepare, removed, added);
      return afterSessionPaths(prepare, removed, added);
    },
    finish: (db, knowledge) => findAgain(db, hash, [...knowledge]),
    afterDeletions: forgetDeletedSources,
  };
}

export const SESSION_PATHS: ProjectionDefinition = sessionPathsProjection();
