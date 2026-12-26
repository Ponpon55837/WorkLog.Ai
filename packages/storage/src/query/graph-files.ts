import type { DatabaseSync } from "node:sqlite";
import { pathExact, pathKey, type GraphEdge, type GraphNode } from "@work-intelligence/core";
import { byRowid, throughIndex } from "../database-schema.js";
import { isListed } from "../projector/graph-file-counts.js";
import { projectionReadState } from "../projector/read-gate.js";
import { pathHash, SESSION_PATHS } from "../projector/session-paths.js";
import { NEWEST_FIRST_SQL } from "../session-path-rows.js";
import { parseChangedFiles } from "../session-record-codecs.js";
import { byIdList, idListJson, PROJECT_NUMBER_SQL } from "./single-candidate.js";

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

/** Whether a live Session of the project lists the file by this name, as far as the path projection has got. */
export function hasFile(db: DatabaseSync, projectId: string, path: string): boolean {
  // A name with half a surrogate pair is asked for as SQLite text holds it, so it finds no name stored with one.
  const name = path.replace(/\p{Surrogate}/gu, "\ufffd");
  const exact = pathExact(name);
  const project = exact === undefined ? undefined : db.prepare(`SELECT ${PROJECT_NUMBER_SQL} AS number`).get(projectId);
  if (exact === undefined || typeof project?.number !== "number") return false;
  const file = { project: project.number, keyHash: pathHash(projectId, pathKey(exact)), name };
  return isListed((sql) => db.prepare(sql), file);
}

/** A Session a file's index entry names: a relation only when `listed`. */
export interface FileSessionRow {
  /** Null when the Session is gone. */
  session_id: string | null;
  /** 1 when the Session is live, of the project, and lists the file by this name. */
  listed: 0 | 1;
  /** Its files when it lists few enough to say something about co-change, else null. */
  narrow_files_json: string | null;
}

/**
 * The project's Sessions that changed the file, newest first, read one row at a time: the two index ranges of the key
 * (`counted` or not) merged, then each Session by its number. The index narrows and the Session decides, so a row that
 * is a rename's other end, another spelling of the name or behind the Session is returned as not `listed`; the rows of
 * the key's other spellings are passed over. `coChange` asks for the files of the Sessions that are not broad.
 */
export function sessionsOfFile(
  db: DatabaseSync,
  projectId: string,
  path: string,
  coChange: boolean,
): Iterable<FileSessionRow> {
  const exact = pathExact(path);
  if (exact === undefined) return [];
  const rows = [1, 0].map(
    (counted) => `SELECT s.id AS session_id, sp.id AS id, sp.completed_at AS completed_at,
        COALESCE(s.project_id = $project AND s.voided_at IS NULL
          AND EXISTS (SELECT 1 FROM json_each(${CHANGED_FILES_ARRAY_SQL}) f WHERE f.value = $path), 0) AS listed,
        CASE WHEN $coChange AND NOT sp.broad THEN s.changed_files_json END AS narrow_files_json
      FROM ${throughIndex("idx_session_paths_key", "sp")}
      LEFT JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = sp.session_walk_seq
      WHERE sp.key_hash = $hash AND sp.counted = ${counted} AND sp.path_exact = $exact
        AND sp.project = (SELECT p.walk_seq FROM ${throughIndex("sqlite_autoindex_projects_1", "p")} WHERE p.id = $project)`,
  );
  return db.prepare(`${rows.join(" UNION ALL ")} ${NEWEST_FIRST_SQL}`).iterate({
    $project: projectId,
    $path: path,
    $exact: exact,
    $coChange: coChange ? 1 : 0,
    $hash: pathHash(projectId, pathKey(exact)),
  }) as unknown as Iterable<FileSessionRow>;
}
