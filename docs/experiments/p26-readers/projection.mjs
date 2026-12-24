/*
 * Prototype of the first product projection (#659 P2-4), written from the spec on the real framework and the real
 * schema. Not product code. Copied from claude/p24-session-paths 6208fba3 with M2: `idx_session_paths_key` carries no
 * `key_head` condition, and `rename_from_path` is gone; K = 2,000. A "GUESS n" is one of that branch's README.
 * `fault` turns on one wrong version (`run-mutants.mjs`).
 */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { parseInstant } from "../../../packages/core/dist/instant.js";

export const FILE_LIMIT = 20;
export const DEFAULT_K = 2_000;

export const TABLES_SQL = `
CREATE TABLE session_paths (
  session_id TEXT NOT NULL, project_id TEXT NOT NULL, path_exact TEXT NOT NULL, path_key TEXT NOT NULL,
  key_hash INTEGER NOT NULL, exact_hash INTEGER NOT NULL, key_head INTEGER NOT NULL CHECK (key_head IN (0, 1)),
  role TEXT NOT NULL CHECK (role IN ('changed', 'rename')), file_count INTEGER NOT NULL,
  completed_at INTEGER NOT NULL, session_walk_seq INTEGER NOT NULL, verification_status TEXT NOT NULL,
  confirmed INTEGER NOT NULL CHECK (confirmed IN (0, 1)), PRIMARY KEY (session_id, path_exact));
CREATE INDEX idx_session_paths_key ON session_paths(key_hash, completed_at DESC, session_walk_seq DESC);
CREATE INDEX idx_session_paths_exact ON session_paths(exact_hash, completed_at DESC, session_walk_seq DESC);
CREATE INDEX idx_session_paths_narrow ON session_paths(key_hash, completed_at DESC, session_walk_seq DESC)
  WHERE key_head = 1 AND role = 'changed' AND file_count <= 20;
CREATE TABLE path_stats (
  project_id TEXT NOT NULL, path_key TEXT NOT NULL, session_count INTEGER NOT NULL, failed_count INTEGER NOT NULL,
  not_run_count INTEGER NOT NULL, last_changed_at INTEGER NOT NULL, PRIMARY KEY (project_id, path_key)) WITHOUT ROWID;`;

/** The equality check of the spec. */
export const STATS_SQL = `SELECT project_id, path_key, COUNT(*) AS session_count,
  SUM(verification_status = 'failed') AS failed_count, SUM(verification_status = 'not_run') AS not_run_count,
  MAX(completed_at) AS last_changed_at FROM session_paths
  WHERE key_head = 1 AND role = 'changed' AND file_count <= 20 GROUP BY project_id, path_key`;

/** The spelling as a path, or undefined for what is none. */
export function pathExact(raw) {
  let value = raw.toWellFormed().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  let start = 0;
  while (value.startsWith("./", start)) start += 2;
  value = value.slice(start);
  if (value.endsWith("/")) value = value.slice(0, -1);
  return value === "" || value.includes("\0") ? undefined : value;
}

export const pathKey = (exact, fault) => {
  const lower = exact.normalize("NFC").toLowerCase();
  return fault === "key-one-nfc" ? lower : lower.normalize("NFC");
};

export const h48 = (projectId, text) =>
  createHash("sha256").update(`${projectId}\0${text}`, "utf8").digest().readUIntBE(0, 6);
export const h3 = (projectId, text) => h48(projectId, text) % 8;

const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

function readList(text, skips) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    skips.add("invalid_json");
    return [];
  }
  if (value === null) {
    skips.add("json_null");
    return [];
  }
  if (!Array.isArray(value)) {
    skips.add("invalid_json");
    return [];
  }
  return value;
}

/** The change list as path pairs: the one parser of `derive` and of the reader's rename hint (#572). */
export function parseChanges(text, skips = new Set()) {
  const accepted = (raw) => {
    const exact = pathExact(raw);
    if (exact === undefined) skips.add("invalid_path");
    return exact;
  };
  const pairs = [];
  for (const item of readList(text, skips)) {
    // GUESS 3: an element is right when `path` is text and `previousPath` is text or absent; `status` is not checked.
    const previous = item?.previousPath;
    if (typeof item?.path !== "string" || (previous !== undefined && typeof previous !== "string")) {
      skips.add("invalid_path");
      continue;
    }
    // GUESS 4: one bad end drops the whole element, both paths.
    const to = accepted(item.path);
    const from = previous === undefined ? undefined : accepted(previous);
    if (to === undefined || (previous !== undefined && from === undefined)) continue;
    // GUESS 5: only `renamed` items are renames, and a rename to the same exact path is none.
    pairs.push({ to, from, renamed: item.status === "renamed" && from !== undefined && from !== to });
  }
  return pairs;
}

/** GUESS 2: `verification_json` that is not readable, or whose status is no string, counts as not supplied. */
function statusOf(text, skips) {
  if (text === null) return "not_supplied";
  try {
    const status = JSON.parse(text)?.status;
    if (status === undefined || status === null) return "not_supplied";
    if (typeof status === "string") return status;
  } catch {
    // Falls through: unreadable.
  }
  skips.add("invalid_json");
  return "not_supplied";
}

export function createSessionPaths({ K = DEFAULT_K, hash = h48, fault, version = 1, onStatement } = {}) {
  const bound = K * 6_003 + 2;
  const qualifies = (row) =>
    (row.key_head === 1 || fault === "same-key-twice") &&
    (row.role === "changed" || fault === "stats-count-renames") &&
    (row.file_count <= FILE_LIMIT || fault === "stats-count-broad");

  function derive(db, { id }) {
    const none = (reason, projectId) => ({
      rows: { session_paths: [] },
      skips: reason ? [{ reason, projectId }] : [],
    });
    const status =
      fault === "status-in-sql" ? "COALESCE(json_extract(verification_json, '$.status'), 'not_supplied')" : "NULL";
    const row = db
      .prepare(
        `SELECT project_id, completed_at, walk_seq, voided_at, changed_files_confirmed, verification_json,
           MAX(octet_length(changed_files_json), octet_length(changed_file_changes_json)) > $bound AS oversized,
           CASE WHEN octet_length(changed_files_json) <= $bound THEN changed_files_json END AS files,
           CASE WHEN octet_length(changed_file_changes_json) <= $bound THEN changed_file_changes_json END AS changes,
           ${status} AS status
         FROM sessions WHERE id = $id`,
      )
      .get({ $id: id, $bound: bound });
    if (!row || (row.voided_at !== null && fault !== "keep-voided")) return none();
    const project = row.project_id;
    if (parseInstant(String(row.completed_at)) !== row.completed_at) return none("invalid_instant", project);
    if (row.oversized) return none("oversized", project);

    const skips = new Set();
    const accepted = (raw) => {
      const exact = pathExact(raw);
      if (exact === undefined) skips.add("invalid_path");
      return exact;
    };
    const changed = new Set();
    let fileCount = 0;
    for (const item of readList(row.files, skips)) {
      if (typeof item !== "string") {
        skips.add("invalid_path");
        continue;
      }
      fileCount += 1;
      const exact = accepted(item);
      if (exact !== undefined) changed.add(exact);
    }
    if (fault === "count-distinct") fileCount = changed.size;
    const paths = new Set(changed);
    const oldEnds = new Set();
    for (const { to, from, renamed } of parseChanges(row.changes, skips)) {
      paths.add(to);
      if (from === undefined) continue;
      if (fault !== "rename-new-name-only") paths.add(from);
      if (renamed) oldEnds.add(from);
    }
    if ((fault === "k-changed-only" ? changed.size : paths.size) > K && fault !== "truncate-at-k") {
      return none("oversized", project);
    }

    const verification = fault === "status-in-sql" ? row.status : statusOf(row.verification_json, skips);
    const listed = [...paths].slice(0, fault === "truncate-at-k" ? K : undefined);
    const rows = listed.map((exact) => {
      const key = pathKey(exact, fault);
      return {
        session_id: id,
        project_id: project,
        path_exact: exact,
        path_key: key,
        key_hash: hash(project, key),
        exact_hash: hash(project, exact),
        key_head: 0,
        role: changed.has(exact) ? "changed" : "rename",
        file_count: fileCount,
        completed_at: Date.parse(row.completed_at),
        session_walk_seq: row.walk_seq,
        verification_status: verification,
        confirmed: fault === "confirmed-as-text" ? String(row.changed_files_confirmed) : row.changed_files_confirmed,
      };
    });
    const heads = new Map();
    const before = (a, b) =>
      Number(a.role !== "changed") - Number(b.role !== "changed") ||
      Number(oldEnds.has(a.path_exact)) - Number(oldEnds.has(b.path_exact)) ||
      (fault === "head-utf16" ? (a.path_exact < b.path_exact ? -1 : 1) : byteOrder(a.path_exact, b.path_exact));
    for (const each of rows) {
      const head = heads.get(each.path_key);
      if (!head || before(each, head) < 0) heads.set(each.path_key, each);
    }
    for (const head of heads.values()) head.key_head = 1;
    return { rows: { session_paths: rows }, skips: [...skips].map((reason) => ({ reason, projectId: project })) };
  }

  function onDifference(db, _table, removed, added) {
    const run = (sql, ...values) => {
      const statement = db.prepare(sql);
      const { changes } = statement.run(...values);
      onStatement?.(sql, statement, changes);
      return changes;
    };
    const flags = (row) => [
      Number(row.verification_status === "failed"),
      Number(row.verification_status === "not_run"),
    ];
    const text = fault === "ignore-text" ? "" : "AND project_id = ? AND path_key = ?";
    const remove = (row) => {
      if (!qualifies(row)) return;
      const key = [row.project_id, row.path_key];
      const at = "WHERE project_id = ? AND path_key = ?";
      const left = db
        .prepare(`SELECT session_count - 1 AS n, last_changed_at AS last FROM path_stats ${at}`)
        .get(...key);
      // GUESS 6: a missing or exhausted count is a broken invariant and fails the slice.
      if (!left || left.n < 0) throw new Error("path_stats lost a row it should hold.");
      if (left.n === 0) {
        run(`DELETE FROM path_stats ${at}`, ...key);
        return;
      }
      const latest =
        left.last === row.completed_at && fault !== "no-requery"
          ? db
              .prepare(
                `SELECT completed_at AS t FROM session_paths INDEXED BY idx_session_paths_narrow
                 WHERE key_hash = ? AND key_head = 1 AND role = 'changed' AND file_count <= 20 ${text}
                 ORDER BY completed_at DESC, session_walk_seq DESC LIMIT 1`,
              )
              .get(hash(...key), ...(text ? key : [])).t
          : left.last;
      run(
        `UPDATE path_stats SET session_count = session_count - 1, failed_count = failed_count - ?,
           not_run_count = not_run_count - ?, last_changed_at = ? ${at}`,
        ...flags(row),
        latest,
        ...key,
      );
    };
    const add = (row) => {
      if (!qualifies(row)) return;
      run(
        `INSERT INTO path_stats VALUES (?, ?, 1, ?, ?, ?) ON CONFLICT (project_id, path_key) DO UPDATE SET
           session_count = session_count + 1, failed_count = failed_count + excluded.failed_count,
           not_run_count = not_run_count + excluded.not_run_count,
           last_changed_at = MAX(last_changed_at, excluded.last_changed_at)`,
        row.project_id,
        row.path_key,
        ...flags(row),
        row.completed_at,
      );
    };
    if (fault === "netted") {
      // Not a fault: the proposed fix. A row that leaves and arrives with the same contribution is no change.
      const part = (row) =>
        JSON.stringify([row.project_id, row.path_key, row.completed_at, ...flags(row), qualifies(row)]);
      const arriving = new Map(added.map((row) => [part(row), row]));
      const leaving = new Set(removed.map(part));
      removed.filter((row) => !arriving.has(part(row))).forEach(remove);
      added.filter((row) => !leaving.has(part(row))).forEach(add);
      return;
    }
    if (fault !== "add-only" && fault !== "added-first") removed.forEach(remove);
    added.forEach(add);
    if (fault === "added-first") removed.forEach(remove);
  }

  return {
    name: "session_paths",
    version,
    entityTypes: ["session"],
    tables: ["session_paths"],
    aggregates: ["path_stats"],
    sourceKeys: { session: ["session_id"] },
    derive,
    enumerate(db, after, limit) {
      const ids = db.prepare("SELECT id FROM sessions WHERE id > ? ORDER BY id LIMIT ?").all(after ?? "", limit);
      return {
        owners: ids.map(({ id }) => ({ type: "session", id })),
        next: ids.length === limit ? ids.at(-1).id : null,
      };
    },
    onDifference,
  };
}

/**
 * GUESS 7: "the single rule with D = ∅ in the transaction of a permanent delete". The framework exports no way to run
 * the rule for one owner in the caller's transaction, so this repeats what it would do.
 */
export function purgeSession(db, projection, id) {
  const stored = db.prepare("SELECT version FROM projection_state WHERE name = ?").get(projection.name);
  if (stored && stored.version > projection.version) throw new Error("A newer version holds this projection.");
  const rows = db.prepare("SELECT * FROM session_paths WHERE session_id = ? ORDER BY path_exact").all(id);
  db.prepare("DELETE FROM session_paths WHERE session_id = ?").run(id);
  db.prepare("DELETE FROM projection_skips WHERE name = ? AND entity_type = 'session' AND entity_id = ?").run(
    projection.name,
    id,
  );
  if (rows.length > 0) projection.onDifference(db, "session_paths", rows, []);
}
