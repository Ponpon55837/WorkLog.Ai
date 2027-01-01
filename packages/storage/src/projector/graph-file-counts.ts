/*
 * What the graph's first page counts of a project's files. The graph calls a file a name as a Session lists it; with N(r)
 * the names a changed row r of `session_paths` stands for, `graph_file_totals` holds at rest, per project:
 *   edges = Σ |N(r)|     its changed-file edges
 *   files = |⋃ N(r)|     its file nodes
 * for the Sessions without a skip. A name joins or leaves the union only when no other Session lists it, which one seek
 * of `session_paths` tells, so the names themselves are not kept again.
 */
import { decode, pathExact, pathKey } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { ofPathRowId, rowsOfSpelling } from "../session-path-rows.js";
import { rebound, type PrepareOnce } from "../prepared-statements.js";
import { CELLS } from "../stored-cells.js";
import { KeptCountError, projectionValue, signedRows } from "./row-difference.js";
import type { PathRow } from "./session-paths.js";

type NamedRow = Pick<PathRow, "id" | "path_exact" | "stored_as">;
/** N(r), by a reader of its own kind: a slice (`listedNames`) or a read outside one (`namesRead`). */
type NamesOf = (prepare: PrepareOnce, row: NamedRow) => readonly string[];

export interface CountedFile {
  readonly project: number;
  readonly keyHash: number;
  readonly tag: number;
  readonly name: string;
}

/** Some of a file's rows that stand for its key once: whether they changed it, or are a rename's other end. */
interface PlainRows {
  readonly rows: number;
  readonly changed: number;
}

/** `stored_as` of a row: the names one list spells `exact` with, or null when that is `exact` once. */
export function storedAs(exact: string, names: readonly string[]): string | null {
  return names.length === 1 && names[0] === exact ? null : JSON.stringify(names);
}

/** N(r) of a changed row, the inverse of `storedAs`. One nobody can read ends the slice, which resets the projection. */
const listedNames: NamesOf = (_prepare, row) =>
  row.stored_as === null
    ? [row.path_exact]
    : projectionValue<readonly string[]>("session_paths.stored_as", CELLS.session_paths.stored_as, row.stored_as);

/** The same for a read, which cannot reset it: the names nobody can read are those its Session's own list spells so. */
const namesRead: NamesOf = (prepare, row) => {
  if (decode(CELLS.session_paths.stored_as, row.stored_as).kind !== "unreadable") return listedNames(prepare, row);
  const session = prepare("SELECT changed_files_json AS files FROM sessions WHERE walk_seq = ?").get(
    ofPathRowId(row.id).walkSeq,
  ) as { files: string } | undefined;
  const list = decode(CELLS.sessions.changed_files_json, session?.files);
  if (list.kind !== "value") return [];
  return list.value.filter((name): name is string => typeof name === "string" && pathExact(name) === row.path_exact);
};

function keyOf(name: string): string {
  return pathKey(pathExact(name)!);
}

/** Of the odd rows a count from `path_stats` has to take off, one for this many of the rows it saves. */
const ODD_SHARE = 32;

/** The counted rows of a file's key, whatever they spell: one seek. */
export function countedRowsOfKey(prepare: PrepareOnce, { project, name }: CountedFile): number {
  const kept = prepare("SELECT session_count AS n FROM path_stats WHERE project = ? AND path_key = ?");
  return (kept.get(project, keyOf(name)) as { n: number } | undefined)?.n ?? 0;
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
  ).get(file.project, keyOf(file.name), file.keyHash, most + 1) as { n: number; held: number };
  return odd.n > most ? null : sessions - odd.held;
}

/** The rows of a file's project and spelling but for Session `besides`, whose values follow the names of the file. */
const ROWS_OF_FILE = `sp.key_hash = ${rebound()} AND ${rowsOfSpelling(rebound(), rebound())} AND sp.project = ${rebound()} AND sp.session_walk_seq <> ?`;

function rowsSought(file: CountedFile, besides: number) {
  return [file.keyHash, file.tag, pathExact(file.name)!, file.project, besides] as const;
}

/**
 * The rows of a file that spell its key as the key itself and nothing else: the counted ones at once by `countedAsKey`,
 * or row by row, newest first. After a rename in case only, the Sessions of the old spelling are the older ones, and a
 * reader that needs `enough` stops before them.
 */
function* plainRows(prepare: PrepareOnce, file: CountedFile, enough: number, besides = -1): Generator<PlainRows> {
  if (pathExact(file.name) !== keyOf(file.name)) return;
  const asKey = besides < 0 ? countedAsKey(prepare, file, enough) : null;
  if (asKey !== null) yield { rows: asKey, changed: 1 };
  const byRow = prepare(
    `SELECT 1 AS rows, sp.changed FROM ${throughIndex("idx_session_paths_key", "sp")}
     WHERE ${ROWS_OF_FILE} AND sp.folded_key IS NULL AND sp.stored_as IS NULL ${asKey === null ? "" : "AND sp.counted = 0"}
     ORDER BY sp.counted DESC, sp.completed_at DESC`,
  );
  yield* byRow.iterate(...rowsSought(file, besides)) as unknown as Iterable<PlainRows>;
}

/** The other rows of a file, each one seek of the index of the spellings, in its order, the last written first. */
function spelledRows(prepare: PrepareOnce, file: CountedFile, besides = -1): Iterable<NamedRow & { changed: number }> {
  const spelled = prepare(
    `SELECT sp.changed, sp.id, sp.path_exact, sp.stored_as FROM ${throughIndex("idx_session_paths_spelling", "sp")}
     WHERE ${ROWS_OF_FILE} AND (sp.folded_key IS NOT NULL OR sp.stored_as IS NOT NULL)
     ORDER BY sp.id DESC`,
  );
  return spelled.iterate(...rowsSought(file, besides)) as unknown as Iterable<NamedRow & { changed: number }>;
}

/** Some of a file's rows, and how often the lists they are of name the file so. */
export interface FileRows {
  readonly rows: number;
  /** Not told until asked: a row with more spellings than one keeps them as JSON. */
  readonly entries: () => number;
}

/** The rows of a file that can name it so: the plain ones only when `pathExact` writes the name as it is. */
export function* namingRows(
  prepare: PrepareOnce,
  file: CountedFile,
  enough: number,
  { besides = -1, namesOf = namesRead }: { readonly besides?: number; readonly namesOf?: NamesOf } = {},
): Generator<FileRows> {
  if (pathExact(file.name) === file.name) {
    for (const { rows, changed } of plainRows(prepare, file, enough, besides))
      yield { rows, entries: () => rows * changed };
  }
  for (const row of spelledRows(prepare, file, besides)) {
    const entries = () => (row.changed ? namesOf(prepare, row).filter((name) => name === file.name).length : 0);
    yield { rows: 1, entries };
  }
}

/** The rows of a file `namingRows` leaves out. With them, `sessionsOfFile` returns one Session for each, listed or not. */
export function* otherRows(prepare: PrepareOnce, file: CountedFile, enough: number): Generator<number> {
  if (pathExact(file.name) === file.name) return;
  for (const { rows } of plainRows(prepare, file, enough)) yield rows;
}

/**
 * How often the lists of the project's live Sessions, other than Session `besides`, name the file so: exact below
 * `enough`, where it stops. With r the file's changed rows,
 *   entries = |{ r plain }| for a name `pathExact` writes so + Σ over the other r of how often it holds the name
 */
export function entriesOf(
  prepare: PrepareOnce,
  file: CountedFile,
  enough: number,
  options: { readonly besides?: number; readonly namesOf?: NamesOf } = {},
): number {
  let entries = 0;
  for (const part of namingRows(prepare, file, enough, options)) {
    entries += part.entries();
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
    const listed = listedNames(prepare, row);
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
      namesOf: listedNames,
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
