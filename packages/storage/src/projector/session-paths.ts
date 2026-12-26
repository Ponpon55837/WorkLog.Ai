/*
 * The path projection (#659): `session_paths` holds what each live Session changed, one row per spelling, and
 * `path_stats` counts them per project and `pathKey`. A Session's rows are a function of its own `sessions` row, so a
 * voided or deleted Session has none and nothing depends on the project's name or root.
 *
 * A row counts in `path_stats` when it is the key's first spelling of its Session (`key_head`), names a changed file
 * rather than only the other end of a rename, and its Session lists at most `STATS_FILE_LIMIT` names. At rest:
 *   path_stats = SELECT project_id, path_key, COUNT(*), SUM(failed), SUM(not_run), MAX(completed_at)
 *                FROM session_paths WHERE counted GROUP BY project_id, path_key
 * `graph_files` counts the same Sessions' lists by the spelling as stored, which is what the graph calls a file. With
 * N(r) the names of a `changed` row r (`stored_as`, or `path_exact` once), at rest:
 *   graph_files = SELECT project_id, name, COUNT(*) FROM session_paths r, N(r) WHERE role = 'changed' GROUP BY 1, 2
 * so its rows are the graph's file nodes and their entries its changed-file edges, for Sessions without a skip.
 * Readers key by `key_hash` and `exact_hash` and must check the text: a hash only narrows.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  parseInstant,
  pathExact,
  pathKey,
  VERIFICATION_STATUSES,
  type VerificationStatus,
} from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { compareSqlText } from "../sql-text-order.js";
import type { Derived, EntityRef, ProjectionDefinition, ProjectionRow, SkipReason } from "./projector.js";

/** 48 bits of a text within a project. Part of the projection's version: another function means another version. */
export type PathHash = (projectId: string, text: string) => number;

/** K: a Session with more distinct paths has no rows and an `oversized` skip. */
const SESSION_PATH_LIMIT = 2_000;
/** A Session listing more names than this is left out of `path_stats`. */
const STATS_FILE_LIMIT = 20;
// The longest stored JSON that K paths of 1,000 characters can make, every character escaped. Longer text is not read.
const FILES_BYTES = SESSION_PATH_LIMIT * 6_003 + 2;
const CHANGES_BYTES = SESSION_PATH_LIMIT * (2 * 6_003 + 64) + 2;
const VERIFICATION_BYTES = 1024 * 1024;

/** The hash of `key_hash` and `exact_hash`; a reader seeks by it and checks the text. */
export const pathHash: PathHash = (projectId, text) =>
  createHash("sha256").update(`${projectId}\0${text}`, "utf8").digest().readUIntBE(0, 6);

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

function counted(row: ProjectionRow): boolean {
  return row.key_head === 1 && row.role === "changed" && (row.file_count as number) <= STATS_FILE_LIMIT;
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
  const { path, previousPath, status } = (item ?? {}) as { path?: unknown; previousPath?: unknown; status?: unknown };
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
      const asStored = names === undefined || (names.length === 1 && names[0] === exact);
      return {
        exact,
        key: pathKey(exact),
        role: names ? "changed" : "rename",
        storedAs: asStored ? null : JSON.stringify(names),
      };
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
  const rows = paths.map(({ exact, key, role, storedAs }) => {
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
      stored_as: storedAs,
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
  for (const [rows, sign] of [
    [removed, -1],
    [added, 1],
  ] as const) {
    for (const row of rows) {
      if (!counted(row)) continue;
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
  }
  return keys.values();
}

/**
 * path_stats += Σ(added) − Σ(removed), per key; a key whose counts and newest time stay is not written. The newest time
 * is max(stored, added), read again (one index seek in the new `session_paths`) only when a row holding it left and
 * none as new arrived. A count that would go below zero means the table lost an invariant: the slice fails.
 */
function maintainPathStats(
  db: DatabaseSync,
  _table: string,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): void {
  const stored = db.prepare(
    `SELECT session_count, failed_count, not_run_count, last_changed_at FROM path_stats
     WHERE project_id = ? AND path_key = ?`,
  );
  for (const change of changesByKey(removed, added)) {
    const { projectId, key } = change;
    const held = stored.get(projectId, key) as
      { session_count: number; failed_count: number; not_run_count: number; last_changed_at: number } | undefined;
    const sessions = (held?.session_count ?? 0) + change.sessions;
    if (sessions < 0 || (!held && change.removed > -Infinity)) {
      throw new Error("path_stats does not hold what session_paths lost.");
    }
    if (sessions === 0) {
      if (held) db.prepare("DELETE FROM path_stats WHERE project_id = ? AND path_key = ?").run(projectId, key);
      continue;
    }
    let last = Math.max(held?.last_changed_at ?? -Infinity, change.added);
    if (held && change.removed === held.last_changed_at && change.added < held.last_changed_at) {
      last = (
        db
          .prepare(
            `SELECT s.completed_at AS at FROM ${throughIndex("idx_session_paths_narrow", "s")}
             WHERE s.key_hash = ? AND s.key_head = 1 AND s.role = 'changed' AND s.file_count <= ${STATS_FILE_LIMIT}
               AND s.project_id = ? AND s.path_key = ?
             ORDER BY s.completed_at DESC, s.session_walk_seq DESC LIMIT 1`,
          )
          .get(change.keyHash, projectId, key) as { at: number }
      ).at;
    }
    const unchanged = held && change.sessions === 0 && change.failed === 0 && change.notRun === 0;
    if (unchanged && last === held.last_changed_at) continue;
    db.prepare(
      `INSERT INTO path_stats (project_id, path_key, session_count, failed_count, not_run_count, last_changed_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, path_key) DO UPDATE SET
         session_count = excluded.session_count, failed_count = excluded.failed_count,
         not_run_count = excluded.not_run_count, last_changed_at = excluded.last_changed_at`,
    ).run(
      projectId,
      key,
      sessions,
      (held?.failed_count ?? 0) + change.failed,
      (held?.not_run_count ?? 0) + change.notRun,
      last,
    );
  }
}

/**
 * A stored name as `graph_files` keys it. SQLite text holds no unpaired surrogate, so each is written as U+0000 and its
 * code: a name with U+0000 of its own has no row, so two names never share a key.
 */
function graphFileKey(name: string): string {
  return name.replace(/\p{Surrogate}/gu, (half) => `\0${half.charCodeAt(0).toString(16)}`);
}

/** graph_files += Σ N(added) − Σ N(removed), per (project, name); a name left with no entry has no row. */
function maintainGraphFiles(
  db: DatabaseSync,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): void {
  const changes = new Map<string, { projectId: string; name: string; entries: number }>();
  for (const [rows, sign] of [
    [removed, -1],
    [added, 1],
  ] as const) {
    for (const row of rows) {
      if (row.role !== "changed") continue;
      const projectId = row.project_id as string;
      const names =
        row.stored_as === null ? [row.path_exact as string] : (JSON.parse(row.stored_as as string) as string[]);
      for (const name of names.map(graphFileKey)) {
        const at = JSON.stringify([projectId, name]);
        const change = changes.get(at);
        if (change) change.entries += sign;
        else changes.set(at, { projectId, name, entries: sign });
      }
    }
  }
  const add = db.prepare(
    `INSERT INTO graph_files (project_id, path, entries) VALUES (?, ?, ?)
     ON CONFLICT (project_id, path) DO UPDATE SET entries = entries + excluded.entries RETURNING entries`,
  );
  const drop = db.prepare("DELETE FROM graph_files WHERE project_id = ? AND path = ?");
  for (const { projectId, name, entries } of changes.values()) {
    if (entries === 0) continue;
    const left = (add.get(projectId, name, entries) as { entries: number }).entries;
    if (left < 0) throw new Error("graph_files does not hold what session_paths lost.");
    if (left === 0) drop.run(projectId, name);
  }
}

/**
 * The definition, with the hash a parameter so that a test can force collisions.
 *
 * @internal test-only: the product runs `SESSION_PATHS`.
 */
export function sessionPathsProjection(hash: PathHash = pathHash): ProjectionDefinition {
  return {
    name: "session_paths",
    version: 2,
    entityTypes: ["session"],
    tables: ["session_paths"],
    aggregates: ["path_stats", "graph_files"],
    sourceKeys: { session: ["session_id"] },
    derive: (db, owner) => derive(db, hash, owner),
    enumerate(db, after, limit) {
      const ids = db
        .prepare("SELECT id FROM sessions WHERE id > ? ORDER BY id LIMIT ?")
        .all(after ?? "", limit) as unknown as Array<{ id: string }>;
      return {
        owners: ids.map(({ id }) => ({ type: "session", id })),
        next: ids.length === limit ? ids.at(-1)!.id : null,
      };
    },
    onDifference(db, table, removed, added) {
      maintainPathStats(db, table, removed, added);
      maintainGraphFiles(db, removed, added);
    },
  };
}

export const SESSION_PATHS: ProjectionDefinition = sessionPathsProjection();
