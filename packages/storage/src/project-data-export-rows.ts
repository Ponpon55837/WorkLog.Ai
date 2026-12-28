import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataTable, ProjectDataValue } from "@work-intelligence/core";

/** Some rows of one table: a condition on its bare column names, and the values bound to it. */
export interface ExportRowSource {
  table: ProjectDataTable;
  where: string;
  values: ProjectDataValue[];
}

/** The ids of a bound JSON list. */
export const JSON_IDS = "(SELECT value FROM json_each(?))";
const SESSIONS_OF_PROJECTS = `(SELECT id FROM sessions WHERE project_id IN ${JSON_IDS})`;

/** The tables whose rows have no project of their own: each is its Session's, and a link is of both its Sessions. */
const OF_SESSION: ReadonlySet<ProjectDataTable> = new Set([
  "work_events",
  "session_verification_updates",
  "session_links",
  "session_summary_updates",
  "session_work_summary_updates",
]);

/**
 * Tables that say their project without an index on it. Their rows are found through the parent each must have, so
 * other projects' rows are not read; `project-data-completeness.ts` proves that such a row and its parent agree.
 */
const FOUND_BY: Partial<Record<ProjectDataTable, { column: string; parent: ProjectDataTable }>> = {
  evidence: { column: "session_id", parent: "sessions" },
  void_audit: { column: "session_id", parent: "sessions" },
  session_decisions: { column: "session_id", parent: "sessions" },
  knowledge_audit: { column: "knowledge_id", parent: "knowledge" },
  outstanding_cleanup_submissions: { column: "request_id", parent: "outstanding_cleanup_requests" },
  outstanding_cleanup_request_items: { column: "request_id", parent: "outstanding_cleanup_requests" },
  outstanding_cleanup_proposals: { column: "request_id", parent: "outstanding_cleanup_requests" },
  outstanding_cleanup_proposal_evidence: { column: "session_id", parent: "sessions" },
  agent_review_submissions: { column: "request_id", parent: "agent_review_requests" },
};

/** Whether a row of the table says itself which project it is of. */
export function namesItsProject(table: ProjectDataTable): boolean {
  return table !== "projects" && !OF_SESSION.has(table);
}

/** Whether the table's rows are found through this column. */
export function isFoundBy(table: ProjectDataTable, column: string): boolean {
  return FOUND_BY[table]?.column === column;
}

function conditionOf(table: ProjectDataTable): string {
  if (table === "projects") return `id IN ${JSON_IDS}`;
  // `+` leaves one index lookup for each Session and none for each pair of them.
  if (table === "session_links")
    return `session_id IN ${SESSIONS_OF_PROJECTS} AND +related_session_id IN ${SESSIONS_OF_PROJECTS}`;
  if (OF_SESSION.has(table)) return `session_id IN ${SESSIONS_OF_PROJECTS}`;
  const by = FOUND_BY[table];
  return by
    ? `${by.column} IN (SELECT id FROM ${by.parent} WHERE project_id IN ${JSON_IDS})`
    : `project_id IN ${JSON_IDS}`;
}

/** The rows of `table` that belong to the projects: the one condition an export and its preview both read by. */
export function rowsOfProjects(table: ProjectDataTable, projectIds: readonly string[]): ExportRowSource {
  const ids = JSON.stringify(projectIds);
  return {
    table,
    where: conditionOf(table),
    values: table === "session_links" ? [ids, ids] : [ids],
  };
}

export function countRows(db: DatabaseSync, { table, where, values }: ExportRowSource): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`).get(...values) as { count: number };
  return row.count;
}
