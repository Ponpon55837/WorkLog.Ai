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
import type { PrepareOnce } from "../prepared-statements.js";
import { KeptCountError, signedRows } from "./row-difference.js";
import type { PathRow } from "./session-paths.js";

type NamedRow = Pick<PathRow, "path_exact" | "stored_as">;

export interface CountedFile {
  readonly project: number;
  readonly keyHash: number;
  readonly tag: number;
  readonly name: string;
}

interface CountOptions {
  /** The number of a Session whose rows are not counted. */
  readonly besides?: number;
  /** `countedAsKey` of the file, where the caller has it. */
  readonly asKey?: number | null;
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
export function isKeyName(name: string): boolean {
  const exact = pathExact(name);
  return exact === name && pathKey(exact) === exact;
}

/** Of the odd rows a count from `path_stats` has to take off, one for this many of the rows it saves. */
const ODD_SHARE = 32;

/**
 * How many counted rows spell a key as the key itself and nothing else, from what `path_stats` keeps of the key:
 *   session_count              its counted rows, one per Session
 *   − |{ r counted : r.folded_key or r.stored_as is set }|
 *                              those of another spelling, or that stand for other names: all in the index of the spellings
 * Exact, or null for a name that is no key and where the rows to take off are more than a 32nd of those a count row by row
 * would read: that count then follows, and the two together read at most that much more than it alone.
 */
export function countedAsKey(
  prepare: PrepareOnce,
  { project, keyHash, name }: CountedFile,
  enough: number,
): number | null {
  // One row is found as fast as a count is read.
  if (enough <= 1 || !isKeyName(name)) return null;
  const kept = prepare("SELECT session_count AS n FROM path_stats WHERE project = ? AND path_key = ?");
  const sessions = (kept.get(project, name) as { n: number } | undefined)?.n ?? 0;
  const most = Math.floor(Math.min(sessions, enough) / ODD_SHARE);
  // The LIMIT is on every row the range holds: one of another key with the same hash is read too.
  const odd = prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(o.held), 0) AS held FROM (
       SELECT sp.counted AND sp.project = ? AND sp.path_key = ? AS held
       FROM ${throughIndex("idx_session_paths_spelling", "sp")}
       WHERE sp.key_hash = ? AND (sp.folded_key IS NOT NULL OR sp.stored_as IS NOT NULL) LIMIT ?) AS o`,
  ).get(project, name, keyHash, most + 1) as { n: number; held: number };
  return odd.n > most ? null : sessions - odd.held;
}

/** Whether a file's key has fewer than `rows` rows that `path_stats` does not count, whatever they stand for. */
export function hasFewUncounted(prepare: PrepareOnce, { keyHash }: CountedFile, rows: number): boolean {
  const uncounted = prepare(
    `SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${throughIndex("idx_session_paths_key", "sp")}
       WHERE sp.key_hash = ? AND sp.counted = 0 LIMIT ?)`,
  );
  return (uncounted.get(keyHash, rows) as { n: number }).n < rows;
}

/**
 * How often the lists of the project's live Sessions, other than Session `besides`, name the file so: exact below
 * `enough`, where it stops. With r the file's changed rows, those of its project and spelling,
 *   entries = |{ r counted, no stored_as }|       `countedAsKey` for a name that is its key, or row by row
 *           + |{ r not counted, no stored_as }|   row by row: a broad Session's, a second spelling of its Session's
 *           + Σ over { r with stored_as } of how often it holds the name
 * The first two are the lists that hold the name as `pathExact` writes it, once. A spelling that is not its key, and
 * every `stored_as`, is one seek of `idx_session_paths_spelling`; one that is passes over the ids of the key's other
 * spellings, newest first: after a rename in case only, the Sessions of the old spelling are the older ones, and
 * `enough` is met before them.
 */
export function entriesOf(
  prepare: PrepareOnce,
  file: CountedFile,
  enough: number,
  { besides, asKey = besides === undefined ? countedAsKey(prepare, file, enough) : null }: CountOptions = {},
): number {
  const exact = pathExact(file.name)!;
  const sought = [file.keyHash, file.tag, exact, file.project, besides ?? -1] as const;
  const listing = `sp.key_hash = ? AND ${rowsOfSpelling("?", "?")} AND sp.project = ?
    AND sp.session_walk_seq <> ? AND sp.changed = 1`;
  let entries = 0;
  if (exact === file.name) {
    entries = asKey ?? 0;
    if (entries >= enough) return entries;
    // The index of the spellings holds no time, so an order there would sort every match first.
    const [index, spelling, order] = isKeyName(exact)
      ? (["idx_session_paths_key", "NULL", "ORDER BY sp.counted DESC, sp.completed_at DESC"] as const)
      : (["idx_session_paths_spelling", "NOT NULL", ""] as const);
    const plain = prepare(
      `SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${throughIndex(index, "sp")}
         WHERE ${listing} AND sp.folded_key IS ${spelling} AND sp.stored_as IS NULL
         ${asKey === null ? "" : "AND sp.counted = 0"} ${order} LIMIT ?)`,
    );
    entries += (plain.get(...sought, enough - entries) as { n: number }).n;
    if (entries >= enough) return entries;
  }
  const spelled = prepare(
    `SELECT sp.path_exact, sp.stored_as FROM ${throughIndex("idx_session_paths_spelling", "sp")}
     WHERE ${listing} AND sp.stored_as IS NOT NULL`,
  );
  for (const row of spelled.iterate(...sought) as unknown as Iterable<NamedRow>) {
    entries += listedNames(row).filter((name) => name === file.name).length;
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
