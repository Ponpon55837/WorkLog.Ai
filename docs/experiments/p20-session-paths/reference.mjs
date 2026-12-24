/*
 * Reference derivation with the interface `run.mjs --projection` expects, and the wrong versions (`fault`). It keeps
 * rows per Session and recomputes a path's statistics from its owners' rows: cost O(f) per changed Session plus
 * O(owners of the touched keys).
 */
import { Buffer } from "node:buffer";
import { parseInstant } from "../../../packages/core/dist/instant.js";
import { h48, pathExact, pathKey } from "./path-key.mjs";

const STATUS = { passed: 1, failed: 2, not_run: 3, in_progress: 4 };
const KIND = { added: 1, modified: 2, deleted: 3, renamed: 4 };

export const FAULTS = [
  "hash-group",
  "count-spellings",
  "rename-new-only",
  "stats-incremental",
  "broad-as-related",
  "bad-json-throws",
];

export function createProjection({ hash = h48, fault } = {}) {
  const rowsOf = new Map(); // session id -> rows
  const skipsOf = new Map(); // session id -> skips
  const owners = new Map(); // group -> Set of session ids
  const stats = new Map(); // group -> stats row

  const keyOf = (row) => row.path_key ?? row.path_exact;
  const groupOf = (row) =>
    fault === "hash-group" ? `${row.project_id}\0${row.key_hash}` : `${row.project_id}\0${keyOf(row)}`;
  const counts = (row) => row.voided === 0 && row.role === 0 && row.file_count <= 20;

  function derive(session, root, skips) {
    const skip = (column, reason) => skips.set(`${column}:${reason}`, { session_id: session.id, column, reason });
    const read = (column, fallback) => {
      const text = session[column];
      if (!text) return fallback;
      try {
        return JSON.parse(text);
      } catch (error) {
        if (fault === "bad-json-throws") throw error;
        skip(column, "unparseable");
        return fallback;
      }
    };
    const list = (column) => {
      const value = read(column, []);
      if (Array.isArray(value)) return value;
      skip(column, "not_array");
      return [];
    };
    const completed = parseInstant(session.completed_at);
    if (completed === undefined) {
      skip("completed_at", "unreadable");
      return [];
    }

    const paths = new Map(); // exact -> { role, kind, from, to }
    const entry = (exact) => {
      let found = paths.get(exact);
      if (!found) paths.set(exact, (found = { role: 1, kind: 0, from: null, to: null }));
      return found;
    };
    let fileCount = 0;
    for (const item of list("changed_files_json")) {
      if (typeof item !== "string") {
        skip("changed_files_json", "element_not_string");
        continue;
      }
      fileCount += 1;
      const exact = pathExact(item, root);
      if (exact) entry(exact).role = 0;
      else skip("changed_files_json", "empty_path");
    }

    const own = new Set();
    for (const item of list("changed_file_changes_json")) {
      const previousOk = item?.previousPath === undefined || typeof item.previousPath === "string";
      if (typeof item?.path !== "string" || !Object.hasOwn(KIND, item.status) || !previousOk) {
        skip("changed_file_changes_json", "bad_entry");
        continue;
      }
      const exact = pathExact(item.path, root);
      if (!exact) {
        skip("changed_file_changes_json", "empty_path");
        continue;
      }
      const previous =
        item.status === "renamed" && item.previousPath !== undefined ? pathExact(item.previousPath, root) : "";
      const target = entry(exact);
      target.kind = KIND[item.status];
      target.from = previous || null;
      own.add(exact);
      if (previous) {
        const source = entry(previous);
        source.to = exact;
        if (!own.has(previous)) source.kind = KIND.renamed;
        if (fault === "rename-new-only" && previous !== exact) paths.delete(previous);
      }
    }

    let status = 0;
    const verification = read("verification_json", null);
    if (verification !== null) {
      status = STATUS[verification.status] ?? 0;
      if (!status) skip("verification_json", "bad_status");
    }

    const rows = [...paths].map(([exact, p]) => {
      const key = pathKey(exact);
      return {
        session_id: session.id,
        project_id: session.project_id,
        path_exact: exact,
        path_key: key === exact ? null : key,
        key_hash: hash(session.project_id, key),
        exact_hash: hash(session.project_id, exact),
        key_head: 0,
        rename_from_path: p.from,
        rename_to_path: p.to,
        change_kind: p.kind,
        role: p.role,
        file_count: fault === "broad-as-related" ? Math.min(fileCount, 20) : fileCount,
        completed_at: Date.parse(completed),
        session_walk_seq: session.walk_seq,
        verification_status: status,
        voided: session.voided_at ? 1 : 0,
        in_progress: status === STATUS.in_progress ? 1 : 0,
        confirmed: session.changed_files_confirmed === 1 ? 1 : 0,
      };
    });
    const heads = new Set();
    const ordered = [...rows].sort(
      (a, b) => a.role - b.role || Buffer.compare(Buffer.from(a.path_exact), Buffer.from(b.path_exact)),
    );
    for (const row of ordered) {
      if (fault === "count-spellings" || !heads.has(keyOf(row))) row.key_head = 1;
      heads.add(keyOf(row));
    }
    return rows;
  }

  function recompute(group) {
    const rows = [...(owners.get(group) ?? [])].flatMap((id) =>
      rowsOf.get(id).filter((row) => counts(row) && groupOf(row) === group),
    );
    if (rows.length === 0) return stats.delete(group);
    const failed = (row) => row.verification_status === STATUS.failed;
    const unique = fault === "count-spellings" ? rows : [...new Map(rows.map((r) => [r.session_id, r])).values()];
    stats.set(group, {
      project_id: rows[0].project_id,
      path: keyOf(rows[0]),
      session_count: unique.length,
      failed_count: unique.filter(failed).length,
      last_completed_at: Math.max(...rows.map((row) => row.completed_at)),
    });
  }

  /** The wrong version: counts by plus and minus, the newest time only ever moves forward. */
  function adjust(rows, sign) {
    for (const row of new Map(rows.filter(counts).map((r) => [groupOf(r), r])).values()) {
      const group = groupOf(row);
      const s = stats.get(group) ?? {
        project_id: row.project_id,
        path: keyOf(row),
        session_count: 0,
        failed_count: 0,
        last_completed_at: 0,
      };
      s.session_count += sign;
      s.failed_count += row.verification_status === STATUS.failed ? sign : 0;
      if (sign > 0) s.last_completed_at = Math.max(s.last_completed_at, row.completed_at);
      if (s.session_count > 0) stats.set(group, s);
      else stats.delete(group);
    }
  }

  return {
    /** Re-derives the named Sessions from `facts`; an id that is no longer there loses its rows. All or nothing. */
    apply(facts, sessionIds) {
      const next = sessionIds.map((id) => {
        const session = facts.sessions.find((s) => s.id === id);
        const skips = new Map();
        const root = facts.projects.find((p) => p.id === session?.project_id)?.root_path;
        return { id, skips, rows: session ? derive(session, root, skips) : [] };
      });
      const touched = new Set();
      for (const { id, rows, skips } of next) {
        const old = rowsOf.get(id) ?? [];
        for (const row of old) {
          owners.get(groupOf(row))?.delete(id);
          touched.add(groupOf(row));
        }
        for (const row of rows) {
          const group = groupOf(row);
          if (!owners.has(group)) owners.set(group, new Set());
          owners.get(group).add(id);
          touched.add(group);
        }
        rowsOf.set(id, rows);
        skipsOf.set(id, [...skips.values()]);
        if (fault === "stats-incremental") {
          adjust(old, -1);
          adjust(rows, 1);
        }
      }
      if (fault !== "stats-incremental") for (const group of touched) recompute(group);
    },
    read() {
      return {
        rows: [...rowsOf.values()].flat(),
        stats: [...stats.values()],
        skips: [...skipsOf.values()].flat(),
      };
    },
  };
}
