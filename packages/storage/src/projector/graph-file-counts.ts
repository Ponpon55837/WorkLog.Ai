/*
 * What the graph's first page counts of a project's files. The graph calls a file a name as a Session lists it; with N(r)
 * the names a changed row r of `session_paths` stands for, `graph_file_totals` holds at rest, per project:
 *   edges = Σ |N(r)|     its changed-file edges
 *   files = |⋃ N(r)|     its file nodes
 * for the Sessions without a skip. A name joins or leaves the union only when no other Session lists it, which one seek
 * of `session_paths` tells, so the names themselves are not kept again.
 */
import { pathExact } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { PATHS_PER_SESSION } from "../session-path-rows.js";
import type { PrepareOnce } from "./projector.js";
import { signedRows } from "./row-difference.js";
import type { PathRow } from "./session-paths.js";

type NamedRow = Pick<PathRow, "path_exact" | "stored_as">;

/** `stored_as` of a row: the names one list spells `exact` with, or null when that is `exact` once. */
export function storedAs(exact: string, names: readonly string[]): string | null {
  return names.length === 1 && names[0] === exact ? null : JSON.stringify(names);
}

/** N(r) of a changed row: the inverse of `storedAs`. */
function listedNames(row: NamedRow): readonly string[] {
  return row.stored_as === null ? [row.path_exact] : (JSON.parse(row.stored_as) as string[]);
}

/**
 * Whether a Session, other than Session `besides`, lists the file by this name. It stops at the first row that does;
 * the rows passed on the way are those of the key's other spellings.
 */
export function isListed(
  prepare: PrepareOnce,
  file: { project: number; keyHash: number; name: string },
  besides = -1,
): boolean {
  const rows = prepare(
    `SELECT sp.path_exact, sp.stored_as FROM ${throughIndex("idx_session_paths_key", "sp")}
     WHERE sp.key_hash = ? AND sp.project = ? AND sp.path_exact = ? AND sp.changed = 1 AND sp.session_walk_seq <> ?`,
  ).iterate(file.keyHash, file.project, pathExact(file.name)!, besides) as unknown as Iterable<NamedRow>;
  for (const row of rows) if (listedNames(row).includes(file.name)) return true;
  return false;
}

/** What one Session's difference does to each project's totals; a project left with no edge has no row. */
export function maintainGraphFiles(prepare: PrepareOnce, removed: readonly PathRow[], added: readonly PathRow[]): void {
  const names = new Map<string, { row: PathRow; name: string; was: boolean; is: boolean }>();
  const totals = new Map<number, { files: number; edges: number }>();
  for (const [row, sign] of signedRows(removed, added)) {
    if (!row.changed) continue;
    const listed = listedNames(row);
    const edges = (totals.get(row.project)?.edges ?? 0) + sign * listed.length;
    totals.set(row.project, { files: 0, edges });
    for (const name of listed) {
      const at = `${row.project}/${name}`;
      const change = names.get(at) ?? { row, name, was: false, is: false };
      names.set(at, { ...change, [sign === 1 ? "is" : "was"]: true });
    }
  }
  for (const { row, name, was, is } of names.values()) {
    if (was === is) continue;
    const file = { project: row.project, keyHash: row.key_hash, name };
    if (!isListed(prepare, file, Math.floor(row.id / PATHS_PER_SESSION))) totals.get(row.project)!.files += is ? 1 : -1;
  }
  addToTotals(prepare, totals);
}

function addToTotals(prepare: PrepareOnce, totals: ReadonlyMap<number, { files: number; edges: number }>): void {
  const add = prepare(
    `INSERT INTO graph_file_totals (project, files, edges) VALUES (?, ?, ?)
     ON CONFLICT (project) DO UPDATE SET files = files + excluded.files, edges = edges + excluded.edges
     RETURNING files, edges`,
  );
  for (const [project, { files, edges }] of totals) {
    if (files === 0 && edges === 0) continue;
    const left = add.get(project, files, edges) as { files: number; edges: number };
    if (left.files < 0 || left.edges < left.files) {
      throw new Error("graph_file_totals does not hold what session_paths lost.");
    }
    if (left.edges === 0) prepare("DELETE FROM graph_file_totals WHERE project = ?").run(project);
  }
}
