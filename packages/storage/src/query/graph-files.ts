import type { DatabaseSync } from "node:sqlite";
import { decode, pathExact, pathKey, type GraphEdge, type GraphNode } from "@work-intelligence/core";
import { byRowid, throughIndex } from "../database-schema.js";
import {
  countedRowsOfKey,
  entriesOf,
  namingRows,
  otherRows,
  type CountedFile,
  type FileRows,
} from "../projector/graph-file-counts.js";
import { preparedOnce, type PrepareOnce } from "../prepared-statements.js";
import { projectionReadState } from "../projector/read-gate.js";
import { CHANGED_PATHS, pathHash, SESSION_PATHS } from "../projector/session-paths.js";
import { shownState, type StoredVerificationState } from "../session-verification.js";
import { NEWEST_FIRST_SQL, pathsOfSession, rowsOfSpelling, spellingTag } from "../session-path-rows.js";
import { storedCaseSql } from "../stored-cell-sql.js";
import { CELLS } from "../stored-cells.js";
import { joinMarks, readFields } from "../stored-fields.js";
import { readChangedFiles, withoutWord } from "../stored-json.js";
import { byIdList, idListJson, PROJECT_NUMBER_SQL } from "./single-candidate.js";

export function fileNodeId(projectId: string, path: string): string {
  return `file:${projectId}:${path}`;
}

export function fileNode(projectId: string, path: string): GraphNode {
  return { id: fileNodeId(projectId, path), kind: "file", label: path, projectId, metadata: { path } };
}

/** A Session as the graph read its row. */
export interface SessionNodeFacts {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly completedAt: string;
  readonly changed: ReturnType<typeof readChangedFiles>;
  readonly verification: StoredVerificationState;
}

export function sessionNode({ id, projectId, title, completedAt, changed, verification }: SessionNodeFacts): GraphNode {
  const shown = shownState(verification);
  const marks = joinMarks<"verification" | "changedFiles">(
    shown.marks,
    changed.unreadable ? { unreadable: ["changedFiles"] } : {},
  );
  return {
    id: `session:${id}`,
    kind: "session",
    label: title,
    projectId,
    sessionId: id,
    metadata: { completedAt, changedFilesCount: changed.files.length, verification: shown.verification },
    ...marks,
  };
}

/** How many tags a Knowledge node stands for; named where nobody can read them. */
export function tagsCountOf(tags: string | null): GraphNode["metadata"] {
  const { values, marks } = readFields("knowledge", { tags_json: tags }, ["tags"]);
  return marks.unreadable ? { unreadable: "tags" } : { tagsCount: values.tags?.length ?? 0 };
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
  /** Sessions whose list nobody can read, so that what it names is in neither. */
  readonly unreadable: number;
}

/** From the totals the path projection keeps: one row per project. */
function keptFileTotals(db: DatabaseSync, projectList: string): Omit<GraphFileTotals, "unreadable"> {
  return db
    .prepare(
      `SELECT COALESCE(SUM(g.files), 0) AS files, COALESCE(SUM(g.edges), 0) AS edges
       FROM ${byIdList("sqlite_autoindex_projects_1", "p")} ON p.id = ids.value
       CROSS JOIN ${byRowid("graph_file_totals", "g")} ON g.project = p.walk_seq`,
    )
    .get(projectList) as { files: number; edges: number };
}

/** A live Session with its list as text, also when the row holds a blob, and N(s), the names the kept counts have of it. */
interface CountedRow {
  project_id: string;
  files: string;
  held: number;
  /** The paths, as a JSON list, whose names nobody can read: those of its list that spell them are held too. */
  unread: string;
}

const STORED_AS = CELLS.session_paths.stored_as;
/** The names a path holds: its own alone, those of its list, or nobody can say. */
const NAMES_SQL = storedCaseSql("sp.stored_as", STORED_AS, {
  value: "json_array_length(sp.stored_as)",
  absent: "1",
  unreadable: "NULL",
});
const NAMES_UNREADABLE_SQL = storedCaseSql("sp.stored_as", STORED_AS, { value: "0", absent: "0", unreadable: "1" });
const ofChangedPathsSql = (value: string) =>
  `(SELECT ${value} FROM ${byRowid("session_paths", "sp")} WHERE ${pathsOfSession("s.walk_seq")} AND sp.changed = 1)`;
const HELD_NAMES_SQL = ofChangedPathsSql(`COALESCE(SUM(${NAMES_SQL}), 0)`);
const UNREAD_PATHS_SQL = ofChangedPathsSql(`json_group_array(sp.path_exact) FILTER (WHERE ${NAMES_UNREADABLE_SQL})`);

/** The live Sessions of the projects that the path projection passed over, whole or in part. */
function skippedSessions(db: DatabaseSync, projectList: string): Iterable<CountedRow> {
  const skipped = db
    .prepare("SELECT entity_id AS id FROM projection_skips WHERE name = ? AND entity_type = 'session'")
    .all(SESSION_PATHS.name) as Array<{ id: string }>;
  return db
    .prepare(
      `SELECT s.project_id, CAST(s.changed_files_json AS TEXT) AS files, ${HELD_NAMES_SQL} AS held,
              ${UNREAD_PATHS_SQL} AS unread
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
        WHERE s.voided_at IS NULL AND s.project_id IN (SELECT value FROM json_each(?))`,
    )
    .iterate(idListJson(skipped.map(({ id }) => id)), projectList) as unknown as Iterable<CountedRow>;
}

function liveSessions(db: DatabaseSync, projectList: string): Iterable<CountedRow> {
  return db
    .prepare(
      `SELECT s.project_id, CAST(s.changed_files_json AS TEXT) AS files, 0 AS held, '[]' AS unread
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
  let unreadable = 0;
  for (const { project_id: projectId, files: json, held, unread } of sessions) {
    // Whatever the list holds is counted, a name or not.
    const list = withoutWord(decode(CELLS.sessions.changed_files_json, json), "beside") ?? [];
    if (readChangedFiles(json).unreadable) unreadable += 1;
    const unreadPaths = new Set(JSON.parse(unread) as string[]);
    const heldUnread = list.filter((item) => typeof item === "string" && unreadPaths.has(pathExact(item) ?? ""));
    edges += list.length - held - heldUnread.length;
    for (const item of list) {
      const name = JSON.stringify([projectId, item]);
      if (names.has(name)) continue;
      names.add(name);
      if (typeof item !== "string" || !isKept(projectId, item)) files += 1;
    }
  }
  return { files, edges, unreadable };
}

/** A file of a project by the numbers its index rows hold. */
export interface ProjectFile extends CountedFile {
  readonly projectId: string;
}

/**
 * The rows `sessionsOfFile` reads of a file, counted in parts and read once, though two questions are asked of them:
 * whether any names the file so, and how many there are. A statement stays open between two parts, so `prepare` is the
 * reader's own.
 */
export class RowsOfFile {
  /** What `isNamed` read, which `parts` starts with. */
  private readonly read: number[] = [];
  private readonly naming: Generator<FileRows>;

  public constructor(
    private readonly prepare: PrepareOnce,
    private readonly asked: ProjectFile,
    private readonly enough: number,
  ) {
    this.naming = namingRows(prepare, asked, enough);
  }

  /** Asked before `parts`; reads no further than the first row that names it. */
  public isNamed(): boolean {
    for (let part = this.naming.next(); !part.done; part = this.naming.next()) {
      this.read.push(part.value.rows);
      if (part.value.entries() > 0) return true;
    }
    return false;
  }

  public *parts(): Generator<number> {
    try {
      yield* this.read;
      for (const { rows } of this.naming) yield rows;
      yield* otherRows(this.prepare, this.asked, this.enough);
    } finally {
      this.close();
    }
  }

  public close(): void {
    this.naming.return(undefined);
  }
}

/**
 * How many entries of the lists of the project's live Sessions name a file so, as far as the path projection has got; 0
 * for a name none lists or that is no path (one with U+0000). For the reads of one snapshot: a project's number is read
 * once.
 */
export class FileEntries {
  private readonly prepare: PrepareOnce;
  private readonly projects = new Map<string, number | null>();

  public constructor(db: DatabaseSync) {
    this.prepare = preparedOnce(db);
  }

  /** Counted no further than `enough`. */
  public count(projectId: string, path: string, enough: number): number {
    const file = this.file(projectId, path);
    return file ? entriesOf(this.prepare, file, enough) : 0;
  }

  public rows(prepare: PrepareOnce, projectId: string, path: string, enough: number): RowsOfFile | undefined {
    const file = this.file(projectId, path);
    return file ? new RowsOfFile(prepare, file, enough) : undefined;
  }

  /**
   * About as many rows as the file has, by one seek: the Sessions `path_stats` counts for its key. The rows of the key's
   * other spellings are too many in it; those of broad Sessions, of renames away and of a Session's second spelling lack.
   */
  public kept(projectId: string, path: string): number {
    const file = this.file(projectId, path);
    return file ? countedRowsOfKey(this.prepare, file) : 0;
  }

  public file(projectId: string, path: string): ProjectFile | null {
    const exact = pathExact(path);
    const project = this.projectNumber(projectId);
    if (exact === undefined || project === null) return null;
    const keyHash = pathHash(projectId, pathKey(exact));
    return { projectId, project, keyHash, tag: spellingTag(pathHash, projectId, exact), name: path };
  }

  private projectNumber(projectId: string): number | null {
    let project = this.projects.get(projectId);
    if (project === undefined) {
      ({ project } = this.prepare(`SELECT ${PROJECT_NUMBER_SQL} AS project`).get(projectId) as {
        project: number | null;
      });
      this.projects.set(projectId, project);
    }
    return project;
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
  if (completeness.state === "complete") return { ...kept, unreadable: 0 };
  const entries = new FileEntries(db);
  const more = listedTotals(
    skippedSessions(db, projectList),
    (projectId, name) => entries.count(projectId, name, 1) > 0,
  );
  return { files: kept.files + more.files, edges: kept.edges + more.edges, unreadable: more.unreadable };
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
export function* sessionsOfFile(db: DatabaseSync, file: ProjectFile, coChange: boolean): Generator<FileSession> {
  const ranges = [1, 0].map(
    (counted) => `SELECT s.id AS session_id, sp.id AS id, sp.completed_at AS completed_at, sp.broad AS broad,
        CASE WHEN s.project_id = $project AND s.voided_at IS NULL THEN s.changed_files_json END AS changed_files_json
      FROM ${throughIndex("idx_session_paths_key", "sp")}
      LEFT JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = sp.session_walk_seq
      WHERE sp.key_hash = $hash AND sp.counted = ${counted} AND ${rowsOfSpelling("$tag", "$exact")}
        AND sp.project = $number`,
  );
  const rows = db.prepare(`${ranges.join(" UNION ALL ")} ${NEWEST_FIRST_SQL}`).iterate({
    $project: file.projectId,
    $number: file.project,
    $exact: pathExact(file.name)!,
    $hash: file.keyHash,
    $tag: file.tag,
  }) as unknown as Iterable<{ session_id: string | null; broad: number; changed_files_json: string | null }>;
  for (const row of rows) {
    const { files } = readChangedFiles(row.changed_files_json);
    if (row.session_id === null || !files.includes(file.name)) yield { listed: false };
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
    const { files } = readChangedFiles(row.changed_files_json);
    if (paths.every((path) => files.includes(path))) count += 1;
  }
  return count;
}
