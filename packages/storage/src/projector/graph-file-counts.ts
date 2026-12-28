/*
 * What the graph's first page counts of a project's files. The graph calls a file a name as a Session lists it; with N(r)
 * the names a changed row r of `session_paths` stands for, `graph_file_totals` holds at rest, per project:
 *   edges = Σ |N(r)|     its changed-file edges
 *   files = |⋃ N(r)|     its file nodes
 * for the Sessions without a skip. A name joins or leaves the union only when no other Session lists it, which one seek
 * of `session_paths` tells, so the names themselves are not kept again.
 */
import { pathExact, pathKey } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { ofPathRowId, rowsOfSpelling } from "../session-path-rows.js";
import type { PrepareOnce } from "./projector.js";
import { KeptCountError, signedRows } from "./row-difference.js";
import type { PathRow } from "./session-paths.js";

type NamedRow = Pick<PathRow, "path_exact" | "stored_as">;

export interface CountedFile {
  readonly project: number;
  readonly keyHash: number;
  readonly tag: number;
  readonly name: string;
}

/** A part of a count: entries of lists, and the index rows that hold them, which reading the file's Sessions reads too. */
export interface EntryPart {
  readonly entries: number;
  readonly rows: number;
}

/** `stored_as` of a row: the names one list spells `exact` with, or null when that is `exact` once. */
export function storedAs(exact: string, names: readonly string[]): string | null {
  return names.length === 1 && names[0] === exact ? null : JSON.stringify(names);
}

/** N(r) of a changed row: the inverse of `storedAs`. */
function listedNames(row: NamedRow): readonly string[] {
  return row.stored_as === null ? [row.path_exact] : (JSON.parse(row.stored_as) as string[]);
}

/** Whether a name is its key as `pathExact` writes it: `path_stats` keeps counts of keys. */
function isKeyName(name: string): boolean {
  const exact = pathExact(name);
  return exact === name && pathKey(exact) === exact;
}

/** Of the odd rows a count from `path_stats` has to take off, one for this many of the rows it saves. */
const ODD_SHARE = 32;

/** The counted rows of a file's key, whatever they spell: one seek. */
export function countedRowsOfKey(prepare: PrepareOnce, { project, name }: CountedFile): number {
  const kept = prepare("SELECT session_count AS n FROM path_stats WHERE project = ? AND path_key = ?");
  return (kept.get(project, pathKey(pathExact(name)!)) as { n: number } | undefined)?.n ?? 0;
}

/**
 * How many counted rows spell a key as the key itself and nothing else:
 *   `countedRowsOfKey` − |{ r counted : r.folded_key or r.stored_as is set }|, all in the index of the spellings
 * Exact, or null where the rows to take off are more than a 32nd of those a count row by row would read: that count then
 * follows, and the two together read at most that much more than it alone.
 */
function countedAsKey(prepare: PrepareOnce, file: CountedFile, enough: number): number | null {
  // One row is found as fast as a count is read.
  if (enough <= 1) return null;
  const sessions = countedRowsOfKey(prepare, file);
  const most = Math.floor(Math.min(sessions, enough) / ODD_SHARE);
  // The LIMIT is on every row the range holds: one of another key with the same hash is read too.
  const odd = prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(o.held), 0) AS held FROM (
       SELECT sp.counted AND sp.project = ? AND sp.path_key = ? AS held
       FROM ${throughIndex("idx_session_paths_spelling", "sp")}
       WHERE sp.key_hash = ? AND (sp.folded_key IS NOT NULL OR sp.stored_as IS NOT NULL) LIMIT ?) AS o`,
  ).get(file.project, file.name, file.keyHash, most + 1) as { n: number; held: number };
  return odd.n > most ? null : sessions - odd.held;
}

/**
 * The entries that name the file so in the lists of the project's live Sessions, other than Session `besides`, in parts
 * whose sum is the count; a reader that needs `enough` stops there. With r the rows of the file's project and spelling,
 *   entries = |{ r counted, plain }|       one part, `countedAsKey`, for a name that is its key; or row by row
 *           + |{ r not counted, plain }|   row by row: a broad Session's, a second spelling of its Session's
 *           + Σ over the other r of how often its list holds the name
 * A plain row stands for its key, once; every other is one seek of `idx_session_paths_spelling`. A row that changed
 * nothing, a rename's other end, is a part with no entry. The plain rows come newest first: after a rename in case only,
 * the Sessions of the old spelling are the older ones, and `enough` is met before them.
 */
export function* entryParts(
  prepare: PrepareOnce,
  file: CountedFile,
  enough: number,
  besides?: number,
): Generator<EntryPart> {
  const exact = pathExact(file.name)!;
  const sought = [file.keyHash, file.tag, exact, file.project, besides ?? -1] as const;
  const ofFile = `sp.key_hash = ? AND ${rowsOfSpelling("?", "?")} AND sp.project = ? AND sp.session_walk_seq <> ?`;
  if (isKeyName(file.name)) {
    const asKey = besides === undefined ? countedAsKey(prepare, file, enough) : null;
    if (asKey !== null) yield { entries: asKey, rows: asKey };
    const plain = prepare(
      `SELECT sp.changed FROM ${throughIndex("idx_session_paths_key", "sp")}
       WHERE ${ofFile} AND sp.folded_key IS NULL AND sp.stored_as IS NULL ${asKey === null ? "" : "AND sp.counted = 0"}
       ORDER BY sp.counted DESC, sp.completed_at DESC`,
    );
    for (const { changed } of plain.iterate(...sought) as unknown as Iterable<{ changed: number }>)
      yield { entries: changed, rows: 1 };
  }
  const others = prepare(
    `SELECT sp.changed, sp.path_exact, sp.stored_as FROM ${throughIndex("idx_session_paths_spelling", "sp")}
     WHERE ${ofFile} AND (sp.folded_key IS NOT NULL OR sp.stored_as IS NOT NULL)`,
  );
  for (const row of others.iterate(...sought) as unknown as Iterable<NamedRow & { changed: number }>)
    yield { entries: row.changed ? listedNames(row).filter((name) => name === file.name).length : 0, rows: 1 };
}

/** The sum of `entryParts`: exact below `enough`, where it stops. */
export function entriesOf(
  prepare: PrepareOnce,
  file: CountedFile,
  enough: number,
  { besides }: { readonly besides?: number } = {},
): number {
  let entries = 0;
  for (const part of entryParts(prepare, file, enough, besides)) {
    entries += part.entries;
    if (entries >= enough) break;
  }
  return entries;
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
    const { walkSeq, tag } = ofPathRowId(row.id);
    const others = entriesOf(prepare, { project: row.project, keyHash: row.key_hash, tag, name }, 1, {
      besides: walkSeq,
    });
    if (others === 0) totals.get(row.project)!.files += is ? 1 : -1;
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
    if (left.files < 0 || left.edges < left.files) throw new KeptCountError("graph_file_totals", "session_paths");
    if (left.edges === 0) prepare("DELETE FROM graph_file_totals WHERE project = ?").run(project);
  }
}
