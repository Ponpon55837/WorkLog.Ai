import type { DatabaseSync } from "node:sqlite";
import { pathExact, type GraphEdge, type GraphNode } from "@work-intelligence/core";
import { byRowid, throughIndex } from "../database-schema.js";
import { graphFileKey } from "../projector/graph-file-counts.js";
import { projectionReadState } from "../projector/read-gate.js";
import { pathHash, SESSION_PATHS } from "../projector/session-paths.js";
import { parseChangedFiles } from "../session-record-codecs.js";
import { byIdList, idListJson } from "./single-candidate.js";

/** `[]` for legacy rows whose JSON is malformed or not an array. */
const CHANGED_FILES_ARRAY_SQL = `CASE WHEN json_valid(s.changed_files_json)
    THEN CASE WHEN json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END
    ELSE '[]' END`;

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

/** From the Sessions' own lists, every one of them expanded. */
function countedFileTotals(db: DatabaseSync, projectList: string): GraphFileTotals {
  const live = `${byIdList("idx_sessions_project_voided_completed", "s")} ON s.project_id = ids.value`;
  const count = (sql: string) => (db.prepare(sql).get(projectList) as { count: number }).count;
  return {
    files: count(`SELECT COUNT(*) AS count FROM (
        SELECT DISTINCT s.project_id, f.value FROM ${live}, json_each(${CHANGED_FILES_ARRAY_SQL}) f
        WHERE s.voided_at IS NULL)`),
    edges: count(`SELECT COALESCE(SUM(json_array_length(${CHANGED_FILES_ARRAY_SQL})), 0) AS count
        FROM ${live} WHERE s.voided_at IS NULL`),
  };
}

/**
 * The exact totals either way, in the caller's read transaction: the kept counts equal the lists' only while the
 * projection is complete for the projects, not while it is built, behind, or has passed over one of their Sessions.
 */
export function graphFileTotals(db: DatabaseSync, projectIds: readonly string[]): GraphFileTotals {
  const { completeness } = projectionReadState(db, [SESSION_PATHS], projectIds);
  const totals = completeness.state === "complete" ? keptFileTotals : countedFileTotals;
  return totals(db, idListJson(projectIds));
}

/**
 * How many entries of the lists of the project's live Sessions name the file so, as far as the path projection has got;
 * 0 for a name none lists. One seek of the primary key. A name that is no path (one with U+0000) is not counted, and
 * only such a one could equal another's key.
 */
export function fileEntries(db: DatabaseSync, projectId: string, path: string): number {
  if (pathExact(path) === undefined) return 0;
  const row = db
    .prepare("SELECT entries FROM graph_files WHERE project_id = ? AND path = ?")
    .get(projectId, graphFileKey(path)) as { entries: number } | undefined;
  return row?.entries ?? 0;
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
  const [few, many] = [...paths]
    .sort((a, b) => fileEntries(db, projectId, a) - fileEntries(db, projectId, b))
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
