import type { DatabaseSync } from "node:sqlite";
import { pathExact, type GraphEdge, type GraphNode } from "@work-intelligence/core";
import { byRowid, throughIndex } from "../database-schema.js";
import { graphFileKey } from "../projector/graph-file-counts.js";
import { projectionReadState } from "../projector/read-gate.js";
import { pathHash, SESSION_PATHS } from "../projector/session-paths.js";
import { parseChangedFiles, parseJson } from "../session-record-codecs.js";
import { byIdList, idListJson } from "./single-candidate.js";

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

/** From the counts the path projection keeps per name: one index range per project, a few steps per file. */
function keptFileTotals(db: DatabaseSync, projectList: string): GraphFileTotals {
  return db
    .prepare(
      `SELECT COUNT(*) AS files, COALESCE(SUM(g.entries), 0) AS edges
       FROM json_each(?) ids CROSS JOIN ${byRowid("graph_files", "g")} ON g.project_id = ids.value`,
    )
    .get(projectList) as unknown as GraphFileTotals;
}

/** A live Session with its list as text, also when the row holds a blob, and N(s), the names the kept counts have of it. */
interface CountedRow {
  project_id: string;
  files: string;
  held: number;
}

const HELD_NAMES_SQL = `(SELECT COALESCE(SUM(CASE WHEN p.stored_as IS NULL THEN 1 ELSE json_array_length(p.stored_as) END), 0)
    FROM ${throughIndex("sqlite_autoindex_session_paths_1", "p")} WHERE p.session_id = s.id AND p.role = 'changed')`;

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

/**
 * The exact totals in the caller's read transaction, whatever the projection's state. With K the live Sessions it
 * passed over, L(s) a Session's list and N(s) the names its rows stand for:
 *   edges = Σ entries + Σ over K of (|L(s)| − |N(s)|)
 *   files = |graph_files| + |{ (project, name) : name in L(s), s in K } not in graph_files|
 * While the projection is built or behind, its rows say nothing of the present lists: every live Session is counted.
 */
export function graphFileTotals(db: DatabaseSync, projectIds: readonly string[]): GraphFileTotals {
  const { completeness } = projectionReadState(db, [SESSION_PATHS], projectIds);
  const projectList = idListJson(projectIds);
  if (completeness.state === "pending" && completeness.reason !== "skipped") {
    return listedTotals(liveSessions(db, projectList), () => false);
  }
  const kept = keptFileTotals(db, projectList);
  if (completeness.state === "complete") return kept;
  const entries = fileEntriesOf(db);
  const more = listedTotals(skippedSessions(db, projectList), (projectId, name) => entries(projectId, name) > 0);
  return { files: kept.files + more.files, edges: kept.edges + more.edges };
}

/**
 * How many entries of the lists of the project's live Sessions name the file so, as far as the path projection has got;
 * 0 for a name none lists. One seek of the primary key. A name that is no path (one with U+0000) is not counted, and
 * only such a one could equal another's key.
 */
export function fileEntriesOf(db: DatabaseSync): (projectId: string, path: string) => number {
  const read = db.prepare("SELECT entries FROM graph_files WHERE project_id = ? AND path = ?");
  return (projectId, path) => {
    if (pathExact(path) === undefined) return 0;
    const row = read.get(projectId, graphFileKey(path)) as { entries: number } | undefined;
    return row?.entries ?? 0;
  };
}

/** A Session a file's index entry names: a relation only when `listed`. */
export interface FileSession {
  readonly id: string;
  /** Whether the Session is live, of the project, and lists the file by this name. */
  readonly listed: boolean;
  /** The files it lists, when it is `listed` and they are few enough to say something about co-change. */
  readonly narrowFiles: readonly string[];
}

/**
 * The project's Sessions that changed the file, newest first, read one row at a time: one seek of the spelling's index
 * range, then each Session by its key. The index narrows and the Session's own list decides, so a row that is a hash's
 * or a rename's other file, another spelling of the name, or behind the Session is returned as not `listed`. The list
 * is compared in JavaScript: SQLite text cannot tell half a surrogate pair from U+FFFD.
 */
export function* sessionsOfFile(
  db: DatabaseSync,
  projectId: string,
  path: string,
  narrowLimit: number,
): Generator<FileSession> {
  const exact = pathExact(path);
  if (exact === undefined) return;
  const rows = db
    .prepare(
      `SELECT sp.session_id AS id, sp.file_count,
              CASE WHEN sp.project_id = $project AND sp.path_exact = $exact AND s.project_id = $project
                AND s.voided_at IS NULL THEN s.changed_files_json END AS changed_files_json
         FROM ${throughIndex("idx_session_paths_exact", "sp")}
         LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = sp.session_id
        WHERE sp.exact_hash = $hash
        ORDER BY sp.completed_at DESC, sp.session_walk_seq DESC`,
    )
    .iterate({
      $project: projectId,
      $exact: exact,
      $hash: pathHash(projectId, exact),
    }) as unknown as Iterable<{ id: string; file_count: number; changed_files_json: string | null }>;
  for (const row of rows) {
    const files = parseChangedFiles(row.changed_files_json);
    const listed = files.includes(path);
    yield { id: row.id, listed, narrowFiles: listed && row.file_count <= narrowLimit ? files : [] };
  }
}

/**
 * |{ s : s is live, of the project, lists both files and at most `narrowLimit` names }|: the Sessions of the file with
 * fewer entries, each kept when the index has it under the other file too and its own row lists both. O(the fewer
 * entries) seeks, and the rows of the Sessions both share.
 */
export function sessionsOfBoth(
  db: DatabaseSync,
  projectId: string,
  paths: readonly [string, string],
  narrowLimit: number,
): number {
  const entries = fileEntriesOf(db);
  const [few, many] = [...paths]
    .sort((a, b) => entries(projectId, a) - entries(projectId, b))
    .map((path) => pathExact(path));
  if (few === undefined || many === undefined) return 0;
  const rows = db
    .prepare(
      `SELECT s.changed_files_json
         FROM ${throughIndex("idx_session_paths_exact", "sp")}
         CROSS JOIN ${throughIndex("sqlite_autoindex_session_paths_1", "other")}
           ON other.session_id = sp.session_id AND other.path_exact = $many
         CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = sp.session_id
        WHERE sp.exact_hash = $hash AND sp.path_exact = $few AND sp.file_count <= $narrow
          AND s.project_id = $project AND s.voided_at IS NULL`,
    )
    .iterate({
      $many: many,
      $few: few,
      $hash: pathHash(projectId, few),
      $narrow: narrowLimit,
      $project: projectId,
    }) as unknown as Iterable<{ changed_files_json: string }>;
  let count = 0;
  for (const row of rows) {
    const files = sessionFiles(row);
    if (paths.every((path) => files.includes(path))) count += 1;
  }
  return count;
}
