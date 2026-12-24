import type { DatabaseSync } from "node:sqlite";
import type { GraphEdge, GraphNode } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { parseChangedFiles } from "../session-record-codecs.js";

/** `[]` for legacy rows whose JSON is malformed or not an array. */
const CHANGED_FILES_ARRAY_SQL = `CASE WHEN json_valid(s.changed_files_json)
    THEN CASE WHEN json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END
    ELSE '[]' END`;
/** A project's live Sessions, newest first: `s.project_id = ? AND s.voided_at IS NULL` is the index's key. */
const LIVE_SESSIONS_OF_PROJECT = throughIndex("idx_sessions_project_voided_completed", "s");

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

/** A file node exists when a live Session of the project changed it. The caller checks the project's scope. */
export function hasLiveFile(db: DatabaseSync, projectId: string, path: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS found FROM ${LIVE_SESSIONS_OF_PROJECT}
             WHERE s.project_id = ? AND s.voided_at IS NULL
               AND EXISTS (SELECT 1 FROM json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE f.value = ?) LIMIT 1`,
    )
    .get(projectId, path);
  return row !== undefined;
}

/** The project's live Sessions that changed the file, newest first, read one row at a time. */
export function sessionsOfFile(db: DatabaseSync, projectId: string, path: string): Iterable<{ id: string }> {
  return db
    .prepare(
      `SELECT s.id FROM ${LIVE_SESSIONS_OF_PROJECT}
            WHERE s.project_id = ? AND s.voided_at IS NULL
              AND EXISTS (SELECT 1 FROM json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE f.value = ?)
            ORDER BY s.completed_at DESC, s.walk_seq DESC`,
    )
    .iterate(projectId, path) as Iterable<{ id: string }>;
}
