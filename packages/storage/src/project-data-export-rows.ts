import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataTable, ProjectDataValue } from "@work-intelligence/core";

interface SqlCondition {
  where: string;
  values: ProjectDataValue[];
}

/** Some rows of one table: a condition on its bare column names, and the values bound to it. */
export interface ExportRowSource extends SqlCondition {
  table: ProjectDataTable;
}

/** The ids of a bound JSON list. */
export const JSON_IDS = "(SELECT value FROM json_each(?))";
const EXPORT_SESSIONS = "temp.export_sessions";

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

/**
 * Runs `read` with the ids of the projects' Sessions listed once, in a table of this connection. Every table of a
 * Session, and every check of one, asks for them: S Sessions are looked up S times for one export, not S times for each
 * statement. It must run inside a transaction: the list is of the snapshot the rows are read from, and a read that throws
 * leaves it to the rollback.
 */
export function withExportSessions<T>(db: DatabaseSync, projectIds: readonly string[], read: () => T): T {
  if (!db.isTransaction) throw new Error("The Sessions of an export are listed and read inside one transaction.");
  db.prepare(`CREATE TEMP TABLE export_sessions AS SELECT id FROM sessions WHERE project_id IN ${JSON_IDS}`).run(
    JSON.stringify(projectIds),
  );
  db.prepare("CREATE UNIQUE INDEX temp.export_sessions_id ON export_sessions (id)").run();
  const answer = read();
  db.prepare(`DROP TABLE ${EXPORT_SESSIONS}`).run();
  return answer;
}

/** The ids of the table's rows that belong to the projects, as an SQL list. The Sessions' is `withExportSessions`'s. */
export function idsOfProjects(table: ProjectDataTable, projectIds: readonly string[]): SqlCondition {
  if (table === "sessions") return { where: `(SELECT id FROM ${EXPORT_SESSIONS})`, values: [] };
  const { where, values } = rowsOfProjects(table, projectIds);
  return { where: `(SELECT id FROM ${table} WHERE ${where})`, values };
}

/** The rows of `table` that belong to the projects: the one condition an export and its preview both read by. */
export function rowsOfProjects(table: ProjectDataTable, projectIds: readonly string[]): ExportRowSource {
  const by = OF_SESSION.has(table) ? { column: "session_id", parent: "sessions" as const } : FOUND_BY[table];
  if (!by) {
    const column = table === "projects" ? "id" : "project_id";
    return { table, where: `${column} IN ${JSON_IDS}`, values: [JSON.stringify(projectIds)] };
  }
  const parents = idsOfProjects(by.parent, projectIds);
  // `+` leaves one index lookup for each Session and none for each pair of them.
  const both = table === "session_links" ? ` AND +related_session_id IN ${parents.where}` : "";
  return { table, where: `${by.column} IN ${parents.where}${both}`, values: parents.values };
}

export function countRows(db: DatabaseSync, { table, where, values }: ExportRowSource): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`).get(...values) as { count: number };
  return row.count;
}
