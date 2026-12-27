import type { DatabaseSync } from "node:sqlite";
import { pathExact, pathKey, type GraphEdge, type GraphNode } from "@work-intelligence/core";
import { byRowid, throughIndex } from "../database-schema.js";
import { countedAsKey, entriesOf, hasFewUncounted, type CountedFile } from "../projector/graph-file-counts.js";
import { preparedOnce, type PrepareOnce } from "../prepared-statements.js";
import { projectionReadState } from "../projector/read-gate.js";
import { CHANGED_PATHS, pathHash, SESSION_PATHS } from "../projector/session-paths.js";
import { NEWEST_FIRST_SQL, pathsOfSession, rowsOfSpelling, spellingTag } from "../session-path-rows.js";
import { parseChangedFiles, parseJson } from "../session-record-codecs.js";
import { byIdList, idListJson, PROJECT_NUMBER_SQL } from "./single-candidate.js";

/** The files of a Session row the graph read, in recorded order. */
export function sessionFiles(row: { changed_files_json: string }): string[] {
  return parseChangedFiles(row.changed_files_json);
}

export function fileNodeId(projectId: string, path: string): string {
  return `file:${projectId}:${path}`;
}

export function fileNode(projectId: string, path: string): GraphNode {
  return { id: fileNodeId(projectId, path), kind: "file", label: path, projectId, metadata: { path } };
}

export function changedFileEdge(
  sessionId: string,
  projectId: string,
  path: string,
): Omit<GraphEdge, "provenance" | "reason"> {
  return {
    id: `changed-file:${sessionId}:${path}`,
    from: `session:${sessionId}`,
    to: fileNodeId(projectId, path),
    kind: "changed_file",
  };
}

export interface GraphFileTotals {
  /** File nodes: the distinct (project, name) pairs the projects' live Sessions list. */
  readonly files: number;
  /** `changed_file` edges: the entries of those lists. */
  readonly edges: number;
}

/** From the totals the path projection keeps: one row per project. */
function keptFileTotals(db: DatabaseSync, projectList: string): GraphFileTotals {
  return db
    .prepare(
      `SELECT COALESCE(SUM(g.files), 0) AS files, COALESCE(SUM(g.edges), 0) AS edges
       FROM ${byIdList("sqlite_autoindex_projects_1", "p")} ON p.id = ids.value
       CROSS JOIN ${byRowid("graph_file_totals", "g")} ON g.project = p.walk_seq`,
    )
    .get(projectList) as unknown as GraphFileTotals;
}

/** A live Session with its list as text, also when the row holds a blob, and N(s), the names the kept counts have of it. */
interface CountedRow {
  project_id: string;
  files: string;
  held: number;
}

const HELD_NAMES_SQL = `(SELECT COALESCE(SUM(CASE WHEN sp.stored_as IS NULL THEN 1 ELSE json_array_length(sp.stored_as) END), 0)
    FROM ${byRowid("session_paths", "sp")} WHERE ${pathsOfSession("s.walk_seq")} AND sp.changed = 1)`;

/** The live Sessions of the projects that the path projection passed over, whole or in part. */
function skippedSessions(db: DatabaseSync, projectList: string): Iterable<CountedRow> {
  const skipped = db
    .prepare("SELECT entity_id AS id FROM projection_skips WHERE name = ? AND entity_type = 'session'")
    .all(SESSION_PATHS.name) as Array<{ id: string }>;
  return db
    .prepare(
      `SELECT s.project_id, CAST(s.changed_files_json AS TEXT) AS files, ${HELD_NAMES_SQL} AS held
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
        WHERE s.voided_at IS NULL AND s.project_id IN (SELECT value FROM json_each(?))`,
    )
    .iterate(idListJson(skipped.map(({ id }) => id)), projectList) as unknown as Iterable<CountedRow>;
}

function liveSessions(db: DatabaseSync, projectList: string): Iterable<CountedRow> {
  return db
    .prepare(
      `SELECT s.project_id, CAST(s.changed_files_json AS TEXT) AS files, 0 AS held
         FROM ${byIdList("idx_sessions_project_voided_completed", "s")} ON s.project_id = ids.value
        WHERE s.voided_at IS NULL`,
    )
    .iterate(projectList) as unknown as Iterable<CountedRow>;
}

/** What the Sessions' own lists add to the names and entries that `isKept` and `held` say are counted already. */
function listedTotals(
  sessions: Iterable<CountedRow>,
  isKept: (projectId: string, name: string) => boolean,
): GraphFileTotals {
  const names = new Set<string>();
  let files = 0;
  let edges = 0;
  for (const { project_id: projectId, files: json, held } of sessions) {
    const parsed = parseJson<unknown>(json, []);
    // Whatever the list holds is counted, a name or not.
    const list: unknown[] = Array.isArray(parsed) ? parsed : [];
    edges += list.length - held;
    for (const item of list) {
      const name = JSON.stringify([projectId, item]);
      if (names.has(name)) continue;
      names.add(name);
      if (typeof item !== "string" || !isKept(projectId, item)) files += 1;
    }
  }
  return { files, edges };
}

/** A file with its count from `path_stats`, as far as it was asked for. */
interface KnownFile extends CountedFile {
  asKey: { readonly count: number | null; readonly enough: number };
}

/**
 * How many entries of the lists of the project's live Sessions name a file so, as far as the path projection has got; 0
 * for a name none lists or that is no path (one with U+0000). For the reads of one snapshot: what is kept of a file is
 * read once.
 */
export class FileEntries {
  private readonly prepare: PrepareOnce;
  private readonly files = new Map<string, KnownFile | null>();

  public constructor(db: DatabaseSync) {
    this.prepare = preparedOnce(db);
  }

  /** Counted no further than `enough`. */
  public count(projectId: string, path: string, enough: number): number {
    const file = this.file(projectId, path);
    return file ? entriesOf(this.prepare, file, enough, { asKey: this.asKey(file, enough) }) : 0;
  }

  /** The exact count when what is kept leaves fewer than `rows` rows to read for it, as far as `enough` weighs them. */
  public kept(projectId: string, path: string, rows: number, enough: number): number | undefined {
    const file = this.file(projectId, path);
    if (!file) return 0;
    const asKey = this.asKey(file, enough);
    if (asKey === null) return undefined;
    if (!hasFewUncounted(this.prepare, file, rows)) return undefined;
    return entriesOf(this.prepare, file, Number.MAX_SAFE_INTEGER, { asKey });
  }

  private file(projectId: string, path: string): KnownFile | null {
    const id = `${projectId}:${path}`;
    let file = this.files.get(id);
    if (file === undefined) {
      file = this.readFile(projectId, path);
      this.files.set(id, file);
    }
    return file;
  }

  private readFile(projectId: string, path: string): KnownFile | null {
    const exact = pathExact(path);
    const { project } = this.prepare(`SELECT ${PROJECT_NUMBER_SQL} AS project`).get(projectId) as {
      project: number | null;
    };
    if (exact === undefined || project === null) return null;
    const keyHash = pathHash(projectId, pathKey(exact));
    const tag = spellingTag(pathHash, projectId, exact);
    return { project, keyHash, tag, name: path, asKey: { count: null, enough: 0 } };
  }

  /** `countedAsKey`: a count is exact for any `enough`, and one refused is refused for any smaller. */
  private asKey(file: KnownFile, enough: number): number | null {
    if (file.asKey.count === null && enough > file.asKey.enough)
      file.asKey = { count: countedAsKey(this.prepare, file, enough), enough };
    return file.asKey.count;
  }
}

/**
 * The exact totals in the caller's read transaction, whatever the projection's state. With K the live Sessions it
 * passed over, L(s) a Session's list and N(s) the names its rows stand for:
 *   edges = Σ entries + Σ over K of (|L(s)| − |N(s)|)
 *   files = Σ files + |{ (project, name) : name in L(s), s in K } that no Session with rows lists|
 * While the projection is built or behind, its rows say nothing of the present lists: every live Session is counted.
 */
export function graphFileTotals(db: DatabaseSync, projectIds: readonly string[]): GraphFileTotals {
  const { completeness } = projectionReadState(db, [CHANGED_PATHS], projectIds);
  const projectList = idListJson(projectIds);
  if (completeness.state === "pending" && completeness.reason !== "skipped") {
    return listedTotals(liveSessions(db, projectList), () => false);
  }
  const kept = keptFileTotals(db, projectList);
  if (completeness.state === "complete") return kept;
  const entries = new FileEntries(db);
  const more = listedTotals(
    skippedSessions(db, projectList),
    (projectId, name) => entries.count(projectId, name, 1) > 0,
  );
  return { files: kept.files + more.files, edges: kept.edges + more.edges };
}

/** A Session a file's index entry names: a relation only when it is live, of the project and lists the file so. */
export type FileSession =
  | { readonly listed: false }
  | {
      readonly listed: true;
      readonly id: string;
      /** The files it lists, when they are asked for and few enough to say something about co-change. */
      readonly narrowFiles: readonly string[];
    };

/**
 * The project's Sessions that changed the file, newest first, read one row at a time: the two index ranges of the key
 * (`counted` or not) merged, then each Session by its number. The index narrows and the Session's own list decides, so
 * a row that is a rename's other end, another spelling of the name or behind the Session is returned as not `listed`;
 * the rows of the key's other spellings are passed over. The list is compared in JavaScript: SQLite text cannot tell
 * half a surrogate pair from U+FFFD. `coChange` asks for the files of the Sessions that are not broad.
 */
export function* sessionsOfFile(
  db: DatabaseSync,
  projectId: string,
  path: string,
  coChange: boolean,
): Generator<FileSession> {
  const exact = pathExact(path);
  if (exact === undefined) return;
  const ranges = [1, 0].map(
    (counted) => `SELECT s.id AS session_id, sp.id AS id, sp.completed_at AS completed_at, sp.broad AS broad,
        CASE WHEN s.project_id = $project AND s.voided_at IS NULL THEN s.changed_files_json END AS changed_files_json
      FROM ${throughIndex("idx_session_paths_key", "sp")}
      LEFT JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = sp.session_walk_seq
      WHERE sp.key_hash = $hash AND sp.counted = ${counted} AND ${rowsOfSpelling("$tag", "$exact")}
        AND sp.project = (SELECT p.walk_seq FROM ${throughIndex("sqlite_autoindex_projects_1", "p")} WHERE p.id = $project)`,
  );
  const rows = db.prepare(`${ranges.join(" UNION ALL ")} ${NEWEST_FIRST_SQL}`).iterate({
    $project: projectId,
    $exact: exact,
    $hash: pathHash(projectId, pathKey(exact)),
    $tag: spellingTag(pathHash, projectId, exact),
  }) as unknown as Iterable<{ session_id: string | null; broad: number; changed_files_json: string | null }>;
  for (const row of rows) {
    const files = parseChangedFiles(row.changed_files_json);
    if (row.session_id === null || !files.includes(path)) yield { listed: false };
    else yield { listed: true, id: row.session_id, narrowFiles: coChange && !row.broad ? files : [] };
  }
}

/**
 * |{ s : s is live, of the project, not broad and lists both files }|: the Sessions of the first file, each kept when
 * the index has it under the other file too and its own row lists both. O(the entries of the first file, and those of
 * its key's other spellings) seeks, and the rows of the Sessions both share: the caller names the smaller file first.
 */
export function sessionsOfBoth(db: DatabaseSync, projectId: string, paths: readonly [string, string]): number {
  const [few, many] = paths.map(pathExact);
  if (few === undefined || many === undefined) return 0;
  const rows = db
    .prepare(
      `SELECT s.changed_files_json
         FROM ${throughIndex("idx_session_paths_key", "sp")}
         CROSS JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = sp.session_walk_seq
        WHERE sp.key_hash = $hash AND sp.counted IN (0, 1) AND ${rowsOfSpelling("$tag", "$few")} AND NOT sp.broad
          AND EXISTS (SELECT 1 FROM ${byRowid("session_paths", "sp")}
                      WHERE ${pathsOfSession("s.walk_seq")} AND sp.path_exact = $many)
          AND s.project_id = $project AND s.voided_at IS NULL`,
    )
    .iterate({
      $many: many,
      $few: few,
      $hash: pathHash(projectId, pathKey(few)),
      $tag: spellingTag(pathHash, projectId, few),
      $project: projectId,
    }) as unknown as Iterable<{ changed_files_json: string }>;
  let count = 0;
  for (const row of rows) {
    const files = sessionFiles(row);
    if (paths.every((path) => files.includes(path))) count += 1;
  }
  return count;
}
