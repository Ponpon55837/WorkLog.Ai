/*
 * `graph_files` counts the lists of the Sessions in `session_paths` by the name as stored, which is what the graph calls
 * a file. With N(r) the names a `changed` row r stands for, at rest:
 *   graph_files = SELECT project_id, name, COUNT(*) FROM session_paths r, N(r) WHERE role = 'changed' GROUP BY 1, 2
 * so its rows are the graph's file nodes and their entries its changed-file edges, for Sessions without a skip.
 */
import type { PrepareOnce, ProjectionRow } from "./projector.js";
import { KeptCountError, signedRows } from "./row-difference.js";

/** `stored_as` of a row: the names one list spells `exact` with, or null when that is `exact` once. */
export function storedAs(exact: string, names: readonly string[]): string | null {
  return names.length === 1 && names[0] === exact ? null : JSON.stringify(names);
}

/** N(r): the inverse of `storedAs`; the other end of a rename is listed by no name. */
function listedNames(row: ProjectionRow): readonly string[] {
  if (row.role !== "changed") return [];
  return row.stored_as === null ? [row.path_exact as string] : (JSON.parse(row.stored_as as string) as string[]);
}

/**
 * A stored name as `graph_files` keys it. SQLite text holds no unpaired surrogate, so each is written as U+0000 and its
 * code: a name with U+0000 of its own has no row, so two names never share a key.
 */
export function graphFileKey(name: string): string {
  return name.replace(/\p{Surrogate}/gu, (half) => `\0${half.charCodeAt(0).toString(16)}`);
}

/** graph_files += Σ N(added) − Σ N(removed), per (project, name); a name left with no entry has no row. */
export function maintainGraphFiles(
  prepare: PrepareOnce,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): void {
  const changes = new Map<string, { projectId: string; path: string; entries: number }>();
  for (const [row, sign] of signedRows(removed, added)) {
    const projectId = row.project_id as string;
    for (const path of listedNames(row).map(graphFileKey)) {
      const at = JSON.stringify([projectId, path]);
      const change = changes.get(at);
      if (change) change.entries += sign;
      else changes.set(at, { projectId, path, entries: sign });
    }
  }
  const add = prepare(
    `INSERT INTO graph_files (project_id, path, entries) VALUES (?, ?, ?)
     ON CONFLICT (project_id, path) DO UPDATE SET entries = entries + excluded.entries RETURNING entries`,
  );
  const drop = prepare("DELETE FROM graph_files WHERE project_id = ? AND path = ?");
  for (const { projectId, path, entries } of changes.values()) {
    if (entries === 0) continue;
    const left = (add.get(projectId, path, entries) as { entries: number }).entries;
    if (left < 0) throw new KeptCountError("graph_files", "session_paths");
    if (left === 0) drop.run(projectId, path);
  }
}
