import type { DatabaseSync } from "node:sqlite";
import { pathExact, type GraphEdge, type GraphNode } from "@work-intelligence/core";
import { byRowid, throughIndex } from "../database-schema.js";
import { pathHash } from "../projector/session-paths.js";
import { parseChangedFiles } from "../session-record-codecs.js";

/** `[]` for legacy rows whose JSON is malformed or not an array. */
const CHANGED_FILES_ARRAY_SQL = `CASE WHEN json_valid(s.changed_files_json)
    THEN CASE WHEN json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END
    ELSE '[]' END`;

/**
 * The file nodes and changed-file edges of the bound project list, from the counts the path projection keeps per stored
 * name: one index range per project, a few steps per file. Exact only while the projection is complete for the
 * projects; otherwise the two counts below, over the Sessions themselves, are.
 */
export const GRAPH_FILE_TOTALS_SQL = `SELECT COUNT(*) AS files, COALESCE(SUM(g.entries), 0) AS edges
  FROM json_each(?) ids CROSS JOIN ${byRowid("graph_files", "g")} ON g.project_id = ids.value`;

/** The aggregate, over the Sessions `s` of a count, of the files they list: one per `changed_file` edge. */
export const CHANGED_FILE_EDGE_COUNT_SQL = `COALESCE(SUM(json_array_length(${CHANGED_FILES_ARRAY_SQL})), 0)`;

/** The count of file nodes: the distinct (project, path) pairs of the Sessions `sessions` and `where` select. */
export function fileNodeCountSql(sessions: string, where: string): string {
  return `SELECT COUNT(*) AS count FROM (
        SELECT DISTINCT s.project_id, f.value FROM ${sessions}, json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE ${where}
      )`;
}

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

/** Whether a live Session of the project lists the file by this name, as far as the path projection has got. */
export function hasFile(db: DatabaseSync, projectId: string, path: string): boolean {
  return db.prepare("SELECT 1 FROM graph_files WHERE project_id = ? AND path = ?").get(projectId, path) !== undefined;
}

/** A Session a file's index entry names: a relation only when `listed`. */
export interface FileSessionRow {
  id: string;
  /** 1 when the Session is live, of the project, and lists the file by this name. */
  listed: 0 | 1;
  /** Its files when it lists few enough to say something about co-change, else null. */
  narrow_files_json: string | null;
}

/**
 * The project's Sessions that changed the file, newest first, read one row at a time: one seek of the spelling's index
 * range, then each Session by its key. The index narrows and the Session decides, so a row that is a hash's or a
 * rename's other file, another spelling of the name, or behind the Session is returned as not `listed`.
 */
export function sessionsOfFile(
  db: DatabaseSync,
  projectId: string,
  path: string,
  narrowLimit: number,
): Iterable<FileSessionRow> {
  const exact = pathExact(path);
  if (exact === undefined) return [];
  return db
    .prepare(
      `SELECT sp.session_id AS id,
              COALESCE(sp.project_id = $project AND s.project_id = $project AND s.voided_at IS NULL
                AND EXISTS (SELECT 1 FROM json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE f.value = $path), 0) AS listed,
              CASE WHEN sp.file_count <= $narrow THEN s.changed_files_json END AS narrow_files_json
         FROM ${throughIndex("idx_session_paths_exact", "sp")}
         LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = sp.session_id
        WHERE sp.exact_hash = $hash
        ORDER BY sp.completed_at DESC, sp.session_walk_seq DESC`,
    )
    .iterate({
      $project: projectId,
      $path: path,
      $narrow: narrowLimit,
      $hash: pathHash(projectId, exact),
    }) as unknown as Iterable<FileSessionRow>;
}
