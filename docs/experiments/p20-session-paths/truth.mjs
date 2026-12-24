/*
 * The answer, computed from `sessions` facts alone with plain loops (O(n²) on purpose). It reads no projection and no
 * search table, and shares only the key functions (checked by hand-written vectors) with the reference derivation.
 */
import { Buffer } from "node:buffer";
import { parseInstant } from "../../../packages/core/dist/instant.js";
import { h48, pathExact, pathKey } from "./path-key.mjs";

export const VERIFICATION = [undefined, "passed", "failed", "not_run", "in_progress"];
export const CHANGE_KINDS = [undefined, "added", "modified", "deleted", "renamed"];

function readJson(text) {
  if (text === null || text === undefined || text === "") return { value: undefined };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { broken: true };
  }
}

function readSession(session, root, skip) {
  const files = [];
  let fileCount = 0;
  const list = readJson(session.changed_files_json);
  if (list.broken) skip("changed_files_json", "unparseable");
  else if (list.value !== undefined && !Array.isArray(list.value)) skip("changed_files_json", "not_array");
  else
    for (const item of list.value ?? []) {
      if (typeof item !== "string") {
        skip("changed_files_json", "element_not_string");
        continue;
      }
      fileCount += 1;
      const exact = pathExact(item, root);
      if (exact === "") skip("changed_files_json", "empty_path");
      else files.push(exact);
    }

  const changes = [];
  const stored = readJson(session.changed_file_changes_json);
  if (stored.broken) skip("changed_file_changes_json", "unparseable");
  else if (stored.value !== undefined && !Array.isArray(stored.value)) skip("changed_file_changes_json", "not_array");
  else
    for (const item of stored.value ?? []) {
      const kind = CHANGE_KINDS.indexOf(item?.status);
      const bad =
        typeof item?.path !== "string" ||
        kind < 1 ||
        (item.previousPath !== undefined && typeof item.previousPath !== "string");
      if (bad) {
        skip("changed_file_changes_json", "bad_entry");
        continue;
      }
      const path = pathExact(item.path, root);
      const previous = kind === 4 && item.previousPath !== undefined ? pathExact(item.previousPath, root) : "";
      if (path === "") skip("changed_file_changes_json", "empty_path");
      else changes.push({ path, kind, previous });
    }

  let status = 0;
  const verification = readJson(session.verification_json);
  if (verification.broken) skip("verification_json", "unparseable");
  else if (verification.value !== undefined && verification.value !== null) {
    status = VERIFICATION.indexOf(verification.value.status);
    if (status < 1) {
      skip("verification_json", "bad_status");
      status = 0;
    }
  }
  return { files, fileCount, changes, status };
}

/** `head` order among the spellings of one key: listed before change-only, then UTF-8 byte order. */
function before(a, b) {
  return a.role !== b.role ? a.role < b.role : Buffer.compare(Buffer.from(a.path_exact), Buffer.from(b.path_exact)) < 0;
}

export function truth(facts, { hash = h48 } = {}) {
  const rows = [];
  const skips = [];
  for (const session of facts.sessions) {
    const root = facts.projects.find((project) => project.id === session.project_id)?.root_path;
    const skip = (column, reason) => {
      if (!skips.some((s) => s.session_id === session.id && s.column === column && s.reason === reason))
        skips.push({ session_id: session.id, column, reason });
    };
    const instant = parseInstant(session.completed_at);
    if (instant === undefined) {
      skip("completed_at", "unreadable");
      continue;
    }
    const { files, fileCount, changes, status } = readSession(session, root, skip);
    const paths = [];
    for (const path of [...files, ...changes.flatMap((c) => [c.path, c.previous])])
      if (path !== "" && !paths.includes(path)) paths.push(path);

    const own = paths.map((path) => {
      const last = changes.filter((c) => c.path === path).at(-1);
      const movedTo = changes.filter((c) => c.previous === path).at(-1);
      const key = pathKey(path);
      return {
        session_id: session.id,
        project_id: session.project_id,
        path_exact: path,
        path_key: key === path ? null : key,
        key_hash: hash(session.project_id, key),
        exact_hash: hash(session.project_id, path),
        rename_from_path: (last?.kind === 4 && last.previous) || null,
        rename_to_path: movedTo?.path ?? null,
        change_kind: last?.kind ?? (movedTo ? 4 : 0),
        role: files.includes(path) ? 0 : 1,
        file_count: fileCount,
        completed_at: Date.parse(instant),
        session_walk_seq: session.walk_seq,
        verification_status: status,
        voided: session.voided_at ? 1 : 0,
        in_progress: status === 4 ? 1 : 0,
        confirmed: session.changed_files_confirmed === 1 ? 1 : 0,
      };
    });
    for (const row of own) {
      const key = row.path_key ?? row.path_exact;
      const beaten = own.some((other) => (other.path_key ?? other.path_exact) === key && before(other, row));
      rows.push({ ...row, key_head: beaten ? 0 : 1 });
    }
  }

  const counted = rows.filter((row) => row.voided === 0 && row.role === 0 && row.file_count <= 20);
  const stats = [];
  for (const row of counted) {
    const key = row.path_key ?? row.path_exact;
    if (stats.some((s) => s.project_id === row.project_id && s.path === key)) continue;
    const same = counted.filter((r) => r.project_id === row.project_id && (r.path_key ?? r.path_exact) === key);
    const sessions = same.filter((r, i) => same.findIndex((o) => o.session_id === r.session_id) === i);
    stats.push({
      project_id: row.project_id,
      path: key,
      session_count: sessions.length,
      failed_count: sessions.filter((r) => r.verification_status === 2).length,
      last_completed_at: Math.max(...sessions.map((r) => r.completed_at)),
    });
  }
  return canonical({ rows, stats, skips });
}

/** Sorted by content, so two answers compare with deepStrictEqual. */
export function canonical({ rows, stats, skips }) {
  const by = (fields) => (a, b) => {
    for (const field of fields) if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
    return 0;
  };
  return {
    rows: [...rows].sort(by(["session_id", "path_exact"])),
    stats: [...stats].sort(by(["project_id", "path"])),
    skips: [...skips].sort(by(["session_id", "column", "reason"])),
  };
}
