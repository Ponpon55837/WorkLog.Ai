import type { DatabaseSync } from "node:sqlite";
import type { GraphEdge, GraphNode } from "@work-intelligence/core";
import { byRowid, throughIndex } from "../database-schema.js";
import { projectionReadState } from "../projector/read-gate.js";
import { SESSION_PATHS } from "../projector/session-paths.js";
import { parseChangedFiles } from "../session-record-codecs.js";
import { byIdList, idListJson } from "./single-candidate.js";

/** `[]` for legacy rows whose JSON is malformed or not an array. */
const CHANGED_FILES_ARRAY_SQL = `CASE WHEN json_valid(s.changed_files_json)
    THEN CASE WHEN json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END
    ELSE '[]' END`;
/** A project's live Sessions, newest first: `s.project_id = ? AND s.voided_at IS NULL` is the index's key. */
const LIVE_SESSIONS_OF_PROJECT = throughIndex("idx_sessions_project_voided_completed", "s");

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
