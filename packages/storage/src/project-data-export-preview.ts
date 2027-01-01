import type { DatabaseSync } from "node:sqlite";
import {
  PROJECT_DATA_CARRIED_TABLES,
  type ProjectDataContentCounts,
  type ProjectDataExportPreview,
  type ProjectDataExportScope,
  type ProjectDataLeftOutLinks,
  type ProjectDataProjectCounts,
  type ProjectDataRow,
} from "@work-intelligence/core";
import { throughIndex, type NamedReadIndex } from "./database-schema.js";
import { exportedProjects } from "./project-data-export.js";
import { countRows, JSON_IDS, rowsOfProjects, withExportSessions } from "./project-data-export-rows.js";
import { jsonColumnNames, unreadableColumns } from "./project-data-json-shapes.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { CELLS } from "./stored-cells.js";
import { holdsOverridesSql } from "./report-manual-text.js";
import { storedEntriesSql } from "./stored-cell-sql.js";

function contentCounts(db: DatabaseSync, projectIds: readonly string[]): ProjectDataContentCounts {
  return {
    sessions: countRows(db, rowsOfProjects("sessions", projectIds)),
    knowledge: countRows(db, rowsOfProjects("knowledge", projectIds)),
    knowledgePages: countRows(db, rowsOfProjects("knowledge_pages", projectIds)),
  };
}

/** The links in use with one Session of the projects and one of another: neither project's file would hold them. */
function linksLeftOut(db: DatabaseSync, projectIds: readonly string[]): ProjectDataLeftOutLinks[] {
  const ids = JSON.stringify(projectIds);
  const from = (own: string, other: string, index: NamedReadIndex) =>
    `SELECT there.project_id
     FROM sessions here
     CROSS JOIN ${throughIndex(index, "link")} ON link.${own} = here.id AND link.removed_at IS NULL
     CROSS JOIN ${throughIndex("idx_sessions_id_project", "there")} ON there.id = link.${other}
     WHERE here.project_id IN ${JSON_IDS} AND there.project_id NOT IN ${JSON_IDS}`;
  return db
    .prepare(
      `SELECT project_id AS projectId, COUNT(*) AS links
       FROM (${from("session_id", "related_session_id", "idx_session_links_from_walk")}
             UNION ALL ${from("related_session_id", "session_id", "idx_session_links_to_walk")})
       GROUP BY project_id ORDER BY project_id`,
    )
    .all(ids, ids, ids, ids) as unknown as ProjectDataLeftOutLinks[];
}

/**
 * Reports a person has rewritten a part of: their own words, which writing the report anew does not bring back.
 *
 *   { r : the newest layout of r has an override, and (project(r) in S, or r is of all projects and cites a Session of S) }
 */
function editedReports(db: DatabaseSync, projectIds: readonly string[]): number {
  const ids = JSON.stringify(projectIds);
  const { count } = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM report_presentations layout
       CROSS JOIN ${throughIndex("sqlite_autoindex_report_summaries_1", "report")} ON report.id = layout.summary_id
       WHERE layout.revision = (SELECT MAX(revision) FROM report_presentations WHERE summary_id = layout.summary_id)
         AND ${holdsOverridesSql("layout.state_json")}
         AND (report.project_id IN ${JSON_IDS}
           OR (report.project_id IS NULL AND EXISTS (
             SELECT 1
             FROM json_each(${storedEntriesSql("report.source_session_ids_json", CELLS.report_summaries.source_session_ids_json)}) cited
             CROSS JOIN ${throughIndex("idx_sessions_id_project", "source")} ON source.id = cited.value
             WHERE source.project_id IN ${JSON_IDS})))`,
    )
    .get(ids, ids) as { count: number };
  return count;
}

/** The cells of the projects nobody can read, which a file carries as they are; a computed one it leaves out. It runs inside `withExportSessions`. */
function unreadableCells(db: DatabaseSync, projectIds: readonly string[]): number {
  let count = 0;
  for (const table of PROJECT_DATA_CARRIED_TABLES) {
    const columns = jsonColumnNames(table);
    if (columns.length === 0) continue;
    const { where, values } = rowsOfProjects(table, projectIds);
    const rows = db.prepare(`SELECT ${columns.join(", ")} FROM ${table} WHERE ${where}`).iterate(...values);
    for (const row of rows as IterableIterator<ProjectDataRow>)
      count += unreadableColumns(table, row).filter(({ derived }) => !derived).length;
  }
  return count;
}

/** How much each project has to export, in one statement. */
export function projectDataProjectCounts(db: DatabaseSync): ProjectDataProjectCounts[] {
  return db
    .prepare(
      `SELECT id AS projectId,
         (SELECT COUNT(*) FROM sessions WHERE project_id = projects.id) AS sessions,
         (SELECT COUNT(*) FROM knowledge WHERE project_id = projects.id) AS knowledge,
         (SELECT COUNT(*) FROM knowledge_pages WHERE project_id = projects.id) AS knowledgePages
       FROM projects ORDER BY id`,
    )
    .all() as unknown as ProjectDataProjectCounts[];
}

/**
 * What an export of the projects would hold and leave out, by the conditions the export reads by. Whether every row
 * agrees with its parent is asked only by the export itself, which reads those rows anyway.
 */
export function previewProjectDataExport(db: DatabaseSync, asked: ProjectDataExportScope): ProjectDataExportPreview {
  return runReadTransaction(db, () => {
    const projectIds = exportedProjects(db, asked);
    return {
      projectIds,
      counts: contentCounts(db, projectIds),
      linksLeftOut: linksLeftOut(db, projectIds),
      editedReports: editedReports(db, projectIds),
      unreadableCells: withExportSessions(db, projectIds, () => unreadableCells(db, projectIds)),
    };
  });
}
