import { throughIndex } from "../database-schema.js";

/** Whose row in `open_sessions` says that its Session is live and has a next step still open. */
export const OPEN_ITEMS_KEY_SQL = (alias: string) => `${alias}.kind = 'outstanding'`;

/**
 * The Sessions with an open next step as one condition on the Session `s`, for a read their own index does not drive:
 * the list is read once for the statement, and each row looks its key up in it.
 */
export function openItemsCondition(projectId: string | undefined): { clause: string; parameters: string[] } {
  // `+` keeps the key a test: without it the planner could drive the read from this list instead.
  return {
    clause: `+s.walk_seq IN (SELECT o.walk_seq FROM ${throughIndex("idx_open_sessions_order", "o")}
      WHERE ${OPEN_ITEMS_KEY_SQL("o")}${projectId ? " AND o.project_id = ?" : ""})`,
    parameters: projectId ? [projectId] : [],
  };
}
