import type { DatabaseSync } from "node:sqlite";
import type { Completeness } from "@work-intelligence/core";
import type { CursorFilterValue } from "./query/cursor-codec.js";
import { runKeyset } from "./query/keyset.js";
import { SESSIONS_BY_CREATED } from "./query/keyset-specs.js";
import type { SessionListOptions } from "./session-repository.js";

/** The filters a Session walk accepts: what narrows the set, never how it is paged or searched. */
export type SessionWalkOptions = Omit<SessionListOptions, "query" | "limit" | "page" | "pageSize">;

export type SessionWalkPage =
  | { outcome: "session_ids"; sessionIds: string[]; completeness: Completeness }
  | { outcome: "invalid_cursor"; reason: string };

/** Defined option values only, so the same filter hashes the same however the caller spelled the absent ones. */
function walkFilterOf(options: SessionWalkOptions): Record<string, CursorFilterValue> {
  const filter: Record<string, CursorFilterValue> = {};
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined) filter[key] = value as CursorFilterValue;
  }
  return filter;
}

/**
 * Session IDs in creation order (newest first) for a walk that must reach every row. `created_at` and `id` never change, so a
 * Session whose `completed_at` or `updated_at` is rewritten between two pages cannot move across the cursor.
 */
export function walkSessionIds(
  db: DatabaseSync,
  filter: { clauses: readonly string[]; parameters: ReadonlyArray<string | number | null> },
  options: SessionWalkOptions,
  request: { cursor?: string; limit?: number },
): SessionWalkPage {
  const where = filter.clauses.length > 0 ? filter.clauses.join(" AND ") : "1 = 1";
  const page = runKeyset(db, SESSIONS_BY_CREATED, { ...request, filter: walkFilterOf(options) }, (plan) => ({
    sql: `SELECT s.id, s.created_at, s.completed_at
          FROM sessions s CROSS JOIN projects p ON p.id = s.project_id
          WHERE ${where} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
    parameters: [...filter.parameters, ...plan.whereParameters],
  }));
  if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
  return { outcome: "session_ids", sessionIds: page.items.map((row) => row.id), completeness: page.completeness };
}
