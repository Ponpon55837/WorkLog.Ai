import type { DatabaseSync } from "node:sqlite";
import type { Page, SessionLinkRecord, SessionLinkRelation } from "@work-intelligence/core";
import { runKeysetMerged, type KeysetRefusal } from "./query/keyset.js";
import { SESSION_LINKS_BY_CREATED } from "./query/keyset-specs.js";
import { LIVE_LINK_SQL } from "./query/validity.js";

interface LinkRow {
  id: string;
  created_at: string;
  relation: SessionLinkRelation;
  other_id: string;
  title: string;
  completed_at: string;
  voided_at: string | null;
  project_name: string | null;
}

/**
 * The two directions of a Session's links, each read through its own partial index on (side, created_at, id) of the
 * live links: links this Session made (it is `session_id`) and links made to it (it is `related_session_id`).
 */
const DIRECTIONS = [
  { side: "session_id", other: "related_session_id", direction: (relation: SessionLinkRelation) => relation },
  {
    side: "related_session_id",
    other: "session_id",
    direction: (relation: SessionLinkRelation) => (relation === "related" ? "related" : "continued_by"),
  },
] as const;

/**
 * One page of a Session's live links to Sessions of tracked projects, in the order they were made. Each direction is an
 * index-ordered stream and the two are merged lazily (`runKeysetMerged`), so a page reads O(page + 2) links however many
 * Sessions link to this one; the other Session and its project are primary-key seeks per link read.
 */
export function readSessionLinks(
  db: DatabaseSync,
  sessionId: string,
  request: { cursor?: string; limit?: number } = {},
): Page<SessionLinkRecord> | KeysetRefusal {
  const page = runKeysetMerged(
    db,
    SESSION_LINKS_BY_CREATED,
    { ...request, filter: { sessionId } },
    DIRECTIONS.map((direction, index) => ({ ...direction, index })),
    (plan, { side, other, index }) => ({
      sql: `SELECT l.id, l.created_at, l.relation, ${index} AS direction, s.id AS other_id, s.title, s.completed_at,
                   s.voided_at, p.name AS project_name
            FROM session_links l
            JOIN sessions s ON s.id = l.${other}
            JOIN projects p ON p.id = s.project_id
            WHERE l.${side} = ? AND ${LIVE_LINK_SQL("l")} AND p.status = 'tracked' ${plan.whereSql}
            ${plan.orderBySql} LIMIT ?`,
      parameters: [sessionId, ...plan.whereParameters],
    }),
  );
  if ("outcome" in page) return page;
  return {
    items: (page.items as Array<LinkRow & { direction: 0 | 1 }>).map((row) => ({
      sessionId: row.other_id,
      title: row.title,
      ...(row.project_name ? { projectName: row.project_name } : {}),
      completedAt: row.completed_at,
      relation: DIRECTIONS[row.direction].direction(row.relation),
      ...(row.voided_at ? { voided: true } : {}),
    })),
    completeness: page.completeness,
  };
}
