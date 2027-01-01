/*
 * Related work: the Sessions of one project that changed the most files in common with one Session. For its files F and
 * a Session s with n files, `shared` of them in F:
 *
 *   answer = the first 5 of { s | eligible(s), s is not linked, shared(s) > 0 }
 *            by (shared desc, n asc, completed_at desc, id asc)
 *
 * With `shared` equal, the Jaccard index shared / (|F| + n - shared) falls as n rises, so n orders by it in integers.
 *
 * Two spellings are one file when `normalizePath` says so, which `session_paths` knows nothing about. So the path tables
 * bound `shared` from above, and the facts of a Session give it, read from the highest bound down until the fifth
 * answer beats every bound left. That is filter and refine, the optimal multi-step nearest-neighbour search (Seidl and
 * Kriegel): given the bounds, it reads no Session it could have left out.
 */
import type { DatabaseSync } from "node:sqlite";
import { pathExact, pathKey, type RelatedWorkResult } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { byRowid, throughIndex } from "./database-schema.js";
import { catchUpForRead, projectionReadState } from "./projector/read-gate.js";
import { pathHash, CHANGED_PATHS } from "./projector/session-paths.js";
import { linkedSessionRows } from "./query/link-candidates.js";
import { byIdList, idListJson, PROJECT_NUMBER_SQL } from "./query/single-candidate.js";
import { pathKeys, type PathContext } from "./search-text.js";
import { compareSqlText } from "./sql-text-order.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { readChangedFiles } from "./stored-json.js";

const ITEM_LIMIT = 5;
/** A Session listing more files than this neither has related work nor is any. */
const FILE_LIMIT = 20;

interface Focus {
  readonly projectId: string;
  readonly files: ReadonlySet<string>;
  readonly context: PathContext;
  /** What the list leaves out is not known, so neither is every shared file. */
  readonly listUnreadable: boolean;
}

interface CandidateRow {
  readonly id: string;
  readonly walk_seq: number;
  readonly title: string;
  readonly completed_at: string;
  readonly changed_files_json: string;
}

interface Ranked {
  readonly row: CandidateRow;
  readonly shared: readonly string[];
  readonly fileCount: number;
}

type KeyRange = readonly [from: string, before: string];

const compareRanked = (a: Ranked, b: Ranked): number =>
  b.shared.length - a.shared.length ||
  a.fileCount - b.fileCount ||
  compareSqlText(b.row.completed_at, a.row.completed_at) ||
  compareSqlText(a.row.id, b.row.id);

/** What `normalizePath` gives for no file of the project: nothing, only dot segments, or a path outside its root. */
const NO_FILE = /^(?:\.{0,2}(?:\/\.{1,2})*$|\/|[a-z]:\/)/;

/** The files of a stored list as one project names them. */
function fileReader(context: PathContext): (listed: readonly string[]) => Set<string> {
  const nameOf = pathKeys([context]);
  return (listed) => new Set(listed.map(nameOf).filter((path) => !NO_FILE.test(path)));
}

/** Where a key that starts with one of the characters `String.prototype.trim` removes can be. */
const LEADING_SPACE: readonly KeyRange[] = [
  ["\t", "\x0e"],
  [" ", "!"],
  ["\u00a0", "\u00a1"],
  ["\u1680", "\u1681"],
  ["\u2000", "\u2060"],
  ["\u3000", "\u3001"],
  ["\ufeff", "\uff00"],
];

/** What `pathExact` drops from the end of a path, so what the cut of a line or white space can leave there. */
const DROPPED_ENDS = ["", "/", "/."];

/**
 * Ranges of `path_key` that hold every spelling `normalizePath` reads as `file`, and few others. Such a key starts with
 * white space or is S D E:
 *   S = `file` below the root, the project's name or neither
 *   D = one of `DROPPED_ENDS`, as a stored key holds no `//` and no `.` segment to make it longer
 *   E = nothing, or what starts with white space, `#` or `:`, the only characters `normalizePath` cuts from
 */
function spellingRanges(file: string, { name, rootPath }: PathContext): KeyRange[] {
  const spellings = [file, `${name}/${file}`, `${rootPath}/${file}`];
  const bases = new Set(spellings.map(pathExact).filter((exact) => exact !== undefined));
  const uncut = [...bases].map(pathKey).flatMap((base) => DROPPED_ENDS.map((end) => base + end));
  const cutAfter = (start: string): KeyRange[] => [
    [start, `${start}$`],
    [`${start}:`, `${start};`],
    [`${start}\x80`, `${start}\u{10ffff}`],
  ];
  return [...LEADING_SPACE, ...uncut.flatMap(cutAfter)];
}

export class RelatedWorkService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly options: { readonly readOnly: boolean },
  ) {}

  public get(sessionId: string): RelatedWorkResult {
    catchUpForRead(this.db, [CHANGED_PATHS], this.options);
    return runReadTransaction(this.db, () => this.read(sessionId));
  }

  private read(sessionId: string): RelatedWorkResult {
    const focus = this.focus(sessionId);
    const answer = { outcome: "related_work", sessionId } as const;
    if (typeof focus === "string") {
      return { ...answer, state: "unavailable", reason: focus, coverage: { partial: false, examined: 0 }, items: [] };
    }
    const { readable, completeness } = projectionReadState(this.db, [CHANGED_PATHS], [focus.projectId]);
    const bounds = readable ? this.sharedBounds(sessionId, focus) : new Map<number, number>();
    return {
      ...answer,
      state: "ready",
      ...(focus.listUnreadable ? { unreadable: ["changedFiles"] } : {}),
      coverage: { partial: completeness.state !== "complete", examined: bounds.size },
      items: this.nearest(focus, bounds).map(({ row, shared }) => ({
        id: row.id,
        title: truncateText(row.title, 160),
        completedAt: row.completed_at,
        sharedCount: shared.length,
        sharedPaths: shared.slice(0, 3).map((path) => truncateText(path, 240)),
        pathsOmitted: Math.max(shared.length - 3, 0),
      })),
    };
  }

  /** What the Session is compared by, or why it cannot be. */
  private focus(sessionId: string): Focus | NonNullable<RelatedWorkResult["reason"]> {
    // The Session and its project are each read by their own key in a statement of their own: joined, the planner
    // statistics chose between the two unique indexes on the Session id and between a seek and a scan of `projects`.
    const session = this.db
      .prepare(
        "SELECT project_id, changed_files_json, changed_files_confirmed FROM sessions WHERE id = ? AND voided_at IS NULL",
      )
      .get(sessionId) as
      { project_id: string; changed_files_json: string; changed_files_confirmed: number } | undefined;
    const project =
      session &&
      (this.db
        .prepare("SELECT name, root_path FROM projects WHERE id = ? AND status = 'tracked'")
        .get(session.project_id) as { name: string; root_path: string } | undefined);
    if (!project) return "source_unavailable";
    if (!session.changed_files_confirmed) return "files_unconfirmed";
    const { files: listed, unreadable } = readChangedFiles(session.changed_files_json);
    if (listed.length > FILE_LIMIT) return "too_many_files";
    const context = { name: project.name, rootPath: project.root_path };
    const files = fileReader(context)(listed);
    if (files.size === 0) return unreadable ? "files_unreadable" : "no_files";
    return { projectId: session.project_id, files, context, listUnreadable: unreadable };
  }

  /** The `walk_seq` of each Session that may share a file, and the most it can share, highest first. O(files + rows). */
  private sharedBounds(sessionId: string, { projectId, files, context }: Focus): Map<number, number> {
    const ranges = [...files].flatMap((file, at) => spellingRanges(file, context).map((range) => [at, ...range]));
    const keys = this.db
      .prepare(
        `SELECT DISTINCT json_extract(r.value, '$[0]') AS file, p.path_key AS key
         FROM json_each(?) r CROSS JOIN ${byRowid("path_stats", "p")}
         WHERE p.project = ${PROJECT_NUMBER_SQL} AND p.path_key >= json_extract(r.value, '$[1]')
           AND p.path_key < json_extract(r.value, '$[2]')`,
      )
      .all(JSON.stringify(ranges), projectId) as Array<{ file: number; key: string }>;
    const linked = linkedSessionRows(this.db, idListJson([sessionId])).map((row) => row.other_id);
    const rows = this.db
      .prepare(
        `SELECT sp.session_walk_seq AS session, COUNT(*) AS bound
         FROM json_each(?) k CROSS JOIN ${throughIndex("idx_session_paths_key", "sp")}
           ON sp.key_hash = json_extract(k.value, '$[0]')
         WHERE sp.counted = 1 AND sp.project = ${PROJECT_NUMBER_SQL} AND sp.path_key = json_extract(k.value, '$[1]')
           AND sp.confirmed = 1 AND sp.session_walk_seq NOT IN (
             SELECT s.walk_seq FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value)
         GROUP BY sp.session_walk_seq ORDER BY bound DESC`,
      )
      .all(
        JSON.stringify(keys.map(({ key }) => [pathHash(projectId, key), key])),
        projectId,
        idListJson([sessionId, ...linked]),
      ) as Array<{ session: number; bound: number }>;
    return new Map(rows.map(({ session, bound }) => [session, bound]));
  }

  /** The first `ITEM_LIMIT` in the answer's order, from the facts of the Sessions in `bounds` (highest first). */
  private nearest({ projectId, files, context }: Focus, bounds: ReadonlyMap<number, number>): Ranked[] {
    const best: Ranked[] = [];
    if (bounds.size === 0) return best;
    const filesOf = fileReader(context);
    // No ORDER BY: the loop runs over `json_each` first, which yields the list in order; a sort would read every Session.
    const rows = this.db
      .prepare(
        `SELECT s.id, s.walk_seq, s.title, s.completed_at, s.changed_files_json
         FROM ${byIdList("ux_sessions_walk_seq", "s")} ON s.walk_seq = ids.value AND s.project_id = ?
         WHERE s.voided_at IS NULL AND s.changed_files_confirmed = 1`,
      )
      .iterate(idListJson(bounds.keys()), projectId) as Iterable<CandidateRow>;
    for (const row of rows) {
      const last = best[ITEM_LIMIT - 1];
      if (last && last.shared.length > bounds.get(row.walk_seq)!) break;
      const listed = readChangedFiles(row.changed_files_json).files;
      const candidate = filesOf(listed);
      const shared = [...files].filter((file) => candidate.has(file)).sort();
      if (shared.length === 0 || listed.length > FILE_LIMIT) continue;
      best.push({ row, shared, fileCount: candidate.size });
      best.sort(compareRanked).splice(ITEM_LIMIT);
    }
    return best;
  }
}
