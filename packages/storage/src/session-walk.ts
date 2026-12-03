import type { DatabaseSync } from "node:sqlite";
import type { Completeness } from "@work-intelligence/core";
import { runKeyset } from "./query/keyset.js";
import { SESSIONS_BY_WALK, type WalkKeyRow } from "./query/keyset-specs.js";
import { sessionListFilter, type SessionListOptions } from "./session-repository.js";

/** The filters a Session walk accepts: what narrows the set, never how it is paged or searched. */
export type SessionWalkOptions = Omit<SessionListOptions, "query" | "limit" | "page" | "pageSize">;

export type SessionWalkPage =
  | { outcome: "session_ids"; sessionIds: string[]; completeness: Completeness }
  | { outcome: "invalid_cursor"; reason: string };

/**
 * Session IDs in walk order (newest arrival first) for a walk that must reach every row. `walk_seq` never changes, so a
 * Session whose `completed_at` or `created_at` is rewritten between two pages (an edit, an import) cannot move across the cursor.
 */
export function walkSessionIds(
  db: DatabaseSync,
  filter: { clauses: readonly string[]; parameters: ReadonlyArray<string | number | null> },
  options: SessionWalkOptions,
  request: { cursor?: string; limit?: number },
): SessionWalkPage {
  const where = filter.clauses.length > 0 ? filter.clauses.join(" AND ") : "1 = 1";
  const page = runKeyset<WalkKeyRow & { id: string }>(
    db,
    SESSIONS_BY_WALK,
    { ...request, filter: sessionListFilter(options) },
    (plan) => ({
      sql: `SELECT s.id, s.walk_seq
          FROM sessions s CROSS JOIN projects p ON p.id = s.project_id
          WHERE ${where} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [...filter.parameters, ...plan.whereParameters],
    }),
  );
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return { outcome: "session_ids", sessionIds: page.items.map((row) => row.id), completeness: page.completeness };
}
