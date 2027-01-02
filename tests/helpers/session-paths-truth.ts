// What `session_paths`, `path_stats` and the path projection's skips should hold, from the `sessions` rows alone (#659):
// plain loops over whole lists with its own path functions, hash and JSON reading, sharing nothing with the projection.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { parseInstant } from "../../packages/core/src/instant.js";
import { all } from "./projector-toy.js";

const PATH_LIMIT = 2_000;
const MEBIBYTE = 1024 * 1024;

type Row = Record<string, string | number | null>;

/** Segment by segment instead of by replacement; undefined for what is no path. */
function exactOf(raw: string): string | undefined {
  const text = raw.replace(/\p{Surrogate}/gu, "\ufffd");
  const parts = text.split(/[/\\]+/);
  const absolute = parts.length > 1 && parts[0] === "";
  if (absolute) parts.shift();
  const named = parts.filter((part) => part !== ".");
  if (named.at(-1) === "") named.pop();
  const path = (absolute ? "/" : "") + named.join("/");
  return path === "" || path === "/" || path.includes("\u0000") ? undefined : path;
}

const keyOf = (exact: string): string => exact.normalize("NFC").toLowerCase().normalize("NFC");

export function hashOf(projectId: string, text: string, bits: number): number {
  const digest = createHash("sha256")
    .update(Buffer.concat([Buffer.from(projectId), Buffer.from([0]), Buffer.from(text)]))
    .digest();
  let value = 0n;
  for (let at = 0; at < 6; at += 1) value = value * 256n + BigInt(digest[at]!);
  return Number(value % (1n << BigInt(bits)));
}

function listOf(text: unknown, note: (reason: string) => void): unknown[] {
  let value: unknown;
  try {
    value = typeof text === "string" ? JSON.parse(text) : undefined;
  } catch {
    value = undefined;
  }
  if (Array.isArray(value)) return value;
  note(value === null ? "json_null" : "invalid_json");
  return [];
}

function statusOf(text: unknown, note: (reason: string) => void): string {
  // Nothing is stored, so nothing is unreadable.
  if (text === null || text === "" || text === "null") return "not_supplied";
  let value: unknown;
  try {
    value = typeof text === "string" ? JSON.parse(text) : undefined;
  } catch {
    value = undefined;
  }
  const status = typeof value === "object" && value !== null && "status" in value ? value.status : undefined;
  if (status === "passed" || status === "failed" || status === "in_progress" || status === "not_run") return status;
  note("invalid_json");
  return "not_supplied";
}

interface Session {
  id: string;
  project_id: string;
  completed_at: string;
  walk_seq: number;
  voided_at: string | null;
  changed_files_confirmed: number;
  changed_files_json: string | Uint8Array;
  changed_file_changes_json: string | Uint8Array;
  verification_json: string | null;
}

function sessionTruth(session: Session, bits: number): { rows: Row[]; skips: string[] } {
  const skips: string[] = [];
  const note = (reason: string): void => {
    if (!skips.includes(reason)) skips.push(reason);
  };
  const only = (reason: string) => ({ rows: [], skips: [reason] });
  if (parseInstant(String(session.completed_at)) !== session.completed_at) return only("invalid_instant");
  const bytes = (value: string | Uint8Array | null) =>
    value === null ? 0 : typeof value === "string" ? Buffer.byteLength(value) : value.length;
  if (
    bytes(session.changed_files_json) > PATH_LIMIT * 6_003 + 2 ||
    bytes(session.changed_file_changes_json) > PATH_LIMIT * (2 * 6_003 + 64) + 2 ||
    bytes(session.verification_json) > MEBIBYTE
  ) {
    return only("oversized");
  }

  const strings = listOf(session.changed_files_json, note).filter((item): item is string => {
    if (typeof item === "string") return true;
    note("invalid_path");
    return false;
  });
  const changed: string[] = [];
  for (const item of strings) {
    const exact = exactOf(item);
    if (exact === undefined) note("invalid_path");
    else if (!changed.includes(exact)) changed.push(exact);
  }
  const namesOf = (path: string): string[] => strings.filter((item) => exactOf(item) === path);
  const items: Array<{ to: string; from: string | null; renamed: boolean }> = [];
  const entries = listOf(session.changed_file_changes_json, note) as Array<Record<string, unknown> | null>;
  // One entry of another shape makes the whole list unreadable: what the rest of it says is not taken for the change.
  const shaped = (entry: Record<string, unknown> | null): boolean =>
    entry !== null &&
    typeof entry === "object" &&
    typeof entry.path === "string" &&
    ((entry.previousPath ?? null) === null || typeof entry.previousPath === "string");
  if (!entries.every(shaped)) note("invalid_json");
  else
    for (const entry of entries) {
      const to = exactOf(entry!.path as string);
      const from = typeof entry!.previousPath === "string" ? exactOf(entry!.previousPath) : null;
      if (to === undefined || from === undefined) note("invalid_path");
      else items.push({ to, from, renamed: entry!.status === "renamed" && from !== null && from !== to });
    }
  const paths = [...changed];
  for (const { to, from } of items) {
    for (const end of [to, from]) if (end !== null && !paths.includes(end)) paths.push(end);
  }
  if (paths.length > PATH_LIMIT) return only("oversized");

  const status = statusOf(session.verification_json, note);
  // A voided Session has no rows, and what nobody can read of it is noted all the same.
  if (session.voided_at !== null) return { rows: [], skips };
  const listed = new Set(changed);
  const oldEnds = new Set(items.filter((item) => item.renamed).map((item) => item.from));
  const found = paths.map((path) => ({
    path,
    key: keyOf(path),
    changed: listed.has(path),
    old: oldEnds.has(path),
  }));
  type Found = (typeof found)[number];
  const beats = (a: Found, b: Found): boolean =>
    a.changed !== b.changed
      ? a.changed
      : a.old !== b.old
        ? b.old
        : Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)) < 0;
  const heads = new Map<string, Found>();
  for (const each of found) {
    const head = heads.get(each.key);
    if (!head || beats(each, head)) heads.set(each.key, each);
  }
  return {
    skips,
    rows: found.map((each) => ({
      session_id: session.id,
      project_id: session.project_id,
      path_exact: each.path,
      path_key: each.key,
      key_hash: hashOf(session.project_id, each.key, bits),
      key_head: heads.get(each.key) === each ? 1 : 0,
      changed: each.changed ? 1 : 0,
      counted: each.changed && heads.get(each.key) === each && strings.length <= 20 ? 1 : 0,
      broad: strings.length > 20 ? 1 : 0,
      completed_at: new Date(session.completed_at).getTime(),
      session_walk_seq: session.walk_seq,
      tag: hashOf(session.project_id, each.path, bits) % 32,
      verification_status: status,
      confirmed: session.changed_files_confirmed,
      stored_as:
        !each.changed || JSON.stringify(namesOf(each.path)) === JSON.stringify([each.path])
          ? null
          : JSON.stringify(namesOf(each.path)),
    })),
  };
}

const compare = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
const sorted = <T extends Row>(rows: T[], ...fields: string[]): T[] =>
  rows.sort((a, b) => fields.reduce((order, field) => order || compare(String(a[field]), String(b[field])), 0));

/** The four sets as the facts give them. */
export function pathTruth(db: DatabaseSync, bits = 48) {
  const rows: Row[] = [];
  const skips: Row[] = [];
  const stats = new Map<string, Row>();
  const files = new Map<string, { names: Set<unknown>; edges: number }>();
  const sessions = all<Session>(
    db,
    `SELECT id, project_id, completed_at, walk_seq, voided_at, changed_files_confirmed, changed_files_json,
       changed_file_changes_json, verification_json FROM sessions`,
  );
  for (const session of sessions) {
    const own = sessionTruth(session, bits);
    for (const row of own.rows) rows.push(row);
    for (const reason of own.skips)
      skips.push({
        name: `session_paths${session.voided_at === null ? "" : ".rowless"}`,
        entity_id: session.id,
        reason,
        project_id: session.project_id,
      });
    // Every name a Session with rows lists, as stored.
    const names = own.rows.flatMap((row) =>
      row.changed === 0
        ? []
        : row.stored_as === null
          ? [row.path_exact]
          : (JSON.parse(String(row.stored_as)) as string[]),
    );
    if (names.length > 0) {
      const held = files.get(session.project_id) ?? { names: new Set(), edges: 0 };
      for (const name of names) held.names.add(name);
      files.set(session.project_id, { ...held, edges: held.edges + names.length });
    }
    // A Session counts for a key when it lists some spelling of it as changed and lists at most 20 names.
    const listed = own.rows.filter((row) => row.counted === 1);
    for (const key of new Set(listed.map((row) => row.path_key as string))) {
      const at = JSON.stringify([session.project_id, key]);
      const { verification_status: status, completed_at: time } = listed[0]!;
      const held = stats.get(at) ?? {
        project_id: session.project_id,
        path_key: key,
        session_count: 0,
        failed_count: 0,
        not_run_count: 0,
        last_changed_at: -Infinity,
      };
      stats.set(at, {
        ...held,
        session_count: (held.session_count as number) + 1,
        failed_count: (held.failed_count as number) + (status === "failed" ? 1 : 0),
        not_run_count: (held.not_run_count as number) + (status === "not_run" ? 1 : 0),
        last_changed_at: Math.max(held.last_changed_at as number, time as number),
      });
    }
  }
  return {
    rows: sorted(rows, "session_id", "path_exact"),
    stats: sorted([...stats.values()], "project_id", "path_key"),
    files: sorted(
      [...files].map(([project_id, { names, edges }]) => ({ project_id, files: names.size, edges })),
      "project_id",
    ),
    skips: sorted(skips, "entity_id", "reason"),
  };
}

/** The id behind a short number, and the number itself where no such row is left. */
const idOf = (table: "sessions" | "projects", number: string): string =>
  `COALESCE((SELECT id FROM ${table} WHERE walk_seq = ${number}), ${number})`;

/** The same four sets as the projection stores them, with every short number read back. */
export function pathTables(db: DatabaseSync) {
  return {
    rows: sorted(
      all(
        db,
        `SELECT ${idOf("sessions", "p.session_walk_seq")} AS session_id, ${idOf("projects", "p.project")} AS project_id,
           path_exact, path_key, key_hash, key_head, changed, counted, broad, completed_at, session_walk_seq,
           id % 32 AS tag,
           json_extract('["failed","in_progress","not_run","not_supplied","passed"]', '$[' || status || ']')
             AS verification_status, confirmed, stored_as FROM session_paths p`,
      ),
      "session_id",
      "path_exact",
    ),
    stats: sorted(
      all(
        db,
        `SELECT ${idOf("projects", "p.project")} AS project_id, path_key, session_count, failed_count, not_run_count,
           last_changed_at FROM path_stats p`,
      ),
      "project_id",
      "path_key",
    ),
    files: sorted(
      all(db, `SELECT ${idOf("projects", "p.project")} AS project_id, files, edges FROM graph_file_totals p`),
      "project_id",
    ),
    skips: sorted(
      all(db, "SELECT name, entity_id, reason, project_id FROM projection_skips WHERE name LIKE 'session_paths%'"),
      "entity_id",
      "reason",
    ),
  };
}

/** The equality the spec states between the two tables: grouped by project and key, never by a hash. */
export const groupedStats = (db: DatabaseSync) =>
  sorted(
    all(
      db,
      `SELECT ${idOf("projects", "p.project")} AS project_id, path_key, COUNT(*) AS session_count,
         SUM(status = 0) AS failed_count, SUM(status = 2) AS not_run_count,
         MAX(completed_at) AS last_changed_at
       FROM session_paths p WHERE counted = 1
       GROUP BY project, path_key`,
    ),
    "project_id",
    "path_key",
  );

/** What `session_path_sets` holds: per Session with rows, its number and the hash of them. */
export const pathSets = (db: DatabaseSync) =>
  all(db, "SELECT session_id, walk_seq, lower(hex(paths_hash)) AS hash FROM session_path_sets ORDER BY walk_seq");

/** The same from the rows now in `session_paths`: a hash that is not theirs would hide a difference for good. */
export function hashedPathSets(db: DatabaseSync) {
  const rows = db
    .prepare(
      `SELECT id, project, path_exact, folded_key, key_hash, completed_at, key_head, changed, broad, confirmed, status,
         stored_as FROM session_paths ORDER BY id`,
    )
    .all();
  const sets = new Map<number, string>();
  for (const row of rows) {
    const walkSeq = Math.floor((row.id as number) / 65_536);
    sets.set(walkSeq, (sets.get(walkSeq) ?? "") + JSON.stringify(Object.values(row)));
  }
  const idOfSession = db.prepare("SELECT id FROM sessions WHERE walk_seq = ?");
  return [...sets].map(([walk_seq, text]) => ({
    session_id: (idOfSession.get(walk_seq) as { id: string } | undefined)?.id ?? null,
    walk_seq,
    hash: createHash("sha256").update(text).digest("hex").slice(0, 16),
  }));
}
