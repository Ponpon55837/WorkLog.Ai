/*
 * Shorthand for facts and for hand-written expectations. A case is `{ name, steps }`; each step upserts or removes
 * Sessions and states the whole expected answer after it. An expected row is
 * `[session, path_exact, path_key, key_head, rename_from, rename_to, change_kind, role, file_count]`,
 * a Session's columns are `of[session] = [completed_at_ms, walk_seq, verification_status, voided, in_progress, confirmed]`,
 * statistics are `[path_key, sessions, failed, last_completed_at_ms]`, skips are `[session, column, reason]`.
 */
export const PROJECT = { id: "p1", name: "proj", root_path: "/work/proj" };
export const T1 = "2026-03-01T00:00:00.000Z";
export const T2 = "2026-03-02T00:00:00.000Z";
export const T3 = "2026-03-03T00:00:00.000Z";
export const M1 = 1772323200000;
export const M2 = 1772409600000;
export const M3 = 1772496000000;

const text = (value) => (typeof value === "string" ? value : JSON.stringify(value));

export function session(id, walk, completedAt, files, { changes = [], status, voided, confirmed = 1, raw } = {}) {
  return {
    id,
    project_id: PROJECT.id,
    walk_seq: walk,
    completed_at: completedAt,
    changed_files_json: text(files),
    changed_file_changes_json: text(changes),
    changed_files_confirmed: confirmed,
    verification_json: status ? JSON.stringify({ status }) : null,
    voided_at: voided ? T3 : null,
    ...raw,
  };
}

export const renamed = (previousPath, path) => ({ path, status: "renamed", previousPath });
