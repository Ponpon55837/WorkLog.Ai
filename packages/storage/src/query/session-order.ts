import type { SQLInputValue } from "node:sqlite";
import { throughIndex, type NamedReadIndex } from "../database-schema.js";
import { keyBoundsSql, type KeyRange } from "./keyset.js";
import { SESSIONS_BY_COMPLETED } from "./keyset-specs.js";
import { leadingProjects } from "./single-candidate.js";

/** What names the rows of a Sessions list by equality: the leading columns of an index, never a test on a row. */
export interface SessionKeys {
  /** One project (null names none, so the list is empty), or the tracked projects, or every project. */
  readonly projects: { readonly id: string | null } | "tracked" | "all";
  readonly voided: "exclude" | "only" | "include";
  /** The stored spellings of one Agent client. */
  readonly agentClients?: readonly string[];
}

export interface SessionOrderRequest {
  readonly direction?: "asc" | "desc";
  readonly completed?: KeyRange;
  /** The key `(completed_at, walk_seq)` the rows come after, in the read's direction. */
  readonly after?: readonly [string, number];
  /** How many keys the order hands over at most: the rows a read examines (S). */
  readonly limit?: number;
  readonly offset?: number;
}

/** Whether a Session is live, as `idx_sessions_agent_client_project` stores it: 1 or 0, an equality either way. */
export const SESSION_LIVE_KEY_SQL = "(s.voided_at IS NULL)";

interface Partition {
  readonly index: NamedReadIndex;
  /** The partitions besides the project (alias `part`), when the filter names an Agent. */
  readonly list?: string;
  /** The seek of one partition: `project` and `part` are the SQL of its values. */
  seek(project: string, agent: string, live: string): string;
}

function partitionOf(keys: SessionKeys): Partition {
  if (keys.agentClients) {
    const lives = keys.voided === "include" ? [1, 0] : [keys.voided === "exclude" ? 1 : 0];
    return {
      index: "idx_sessions_agent_client_project",
      list: JSON.stringify([...new Set(keys.agentClients)].flatMap((name) => lives.map((live) => [name, live]))),
      seek: (project, agent, live) =>
        `s.agent_client = ${agent} AND s.project_id = ${project} AND ${SESSION_LIVE_KEY_SQL} = ${live}`,
    };
  }
  switch (keys.voided) {
    case "exclude":
      return {
        index: "idx_sessions_project_voided_completed",
        seek: (project) => `s.project_id = ${project} AND s.voided_at IS NULL`,
      };
    case "only":
      return {
        index: "idx_sessions_project_voided_only",
        seek: (project) => `s.project_id = ${project} AND s.voided_at IS NOT NULL`,
      };
    case "include":
      return { index: "idx_sessions_project_completed_walk", seek: (project) => `s.project_id = ${project}` };
  }
}

/**
 * The Sessions `keys` names, in display order `(completed_at, walk_seq)`, as a FROM clause (alias `s`) that yields them
 * one at a time: a statement adds the tests its other filters need, and no ORDER BY.
 *
 * Each partition (a project, and with an Agent also a stored name and live or voided) is one range of one index, in
 * that order. One project's list without an Agent is one partition: the range itself. Otherwise the partitions are
 * merged with a priority queue (k-way merge): a recursive table whose ORDER BY makes SQLite's queue yield the smallest
 * key next, each key it yields putting back the next of its partition by one seek. For P partitions, S keys handed over
 * and an offset d: O(P + S + d) seeks, in one statement; a row of a project out of scope, a voided row, another Agent's
 * row and a row past the last one taken are never read.
 *
 * The step takes only the range's far end: the key before it is the near bound, and a second condition on that side
 * would let SQLite bound the seek by either.
 */
export function sessionsInOrder(
  keys: SessionKeys,
  request: SessionOrderRequest = {},
): { from: string; parameters: SQLInputValue[] } {
  const direction = request.direction ?? "desc";
  const [completedAt, walkSeq] = SESSIONS_BY_COMPLETED.columns;
  const columns = [
    { ...completedAt!, direction },
    { ...walkSeq!, direction },
  ] as const;
  const near = keyBoundsSql([columns[0], columns[1]], request.completed, request.after);
  const { from, before } = request.completed ?? {};
  const far = keyBoundsSql([columns[0], columns[1]], direction === "desc" ? { from } : { before }, undefined);
  const order = direction.toUpperCase();
  const cut = [request.limit ?? -1, request.offset ?? 0];
  const partition = partitionOf(keys);
  const rows = throughIndex(partition.index, "s");
  const joined = `CROSS JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = walk.walk_seq`;

  if (typeof keys.projects === "object" && partition.list === undefined) {
    return {
      from: `(SELECT s.walk_seq FROM ${rows} WHERE ${partition.seek("?", "", "")} ${near.sql}
        ORDER BY s.completed_at ${order}, s.walk_seq ${order} LIMIT ? OFFSET ?) walk ${joined}`,
      parameters: [keys.projects.id, ...near.parameters, ...cut],
    };
  }

  const next = (seek: string, bounds: string) => `(SELECT s.walk_seq FROM ${rows} WHERE ${seek} ${bounds}
    ORDER BY s.completed_at ${order}, s.walk_seq ${order} LIMIT 1)`;
  const head = throughIndex("ux_sessions_walk_seq", "head");
  const given = typeof keys.projects === "object";
  const projects = given
    ? "json_each(json_array(?)) tracked"
    : leadingProjects(keys.projects as "tracked" | "all", false);
  const later = `(s.completed_at, s.walk_seq) ${direction === "desc" ? "<" : ">"} (merged.completed_at, merged.walk_seq)`;
  const part = partition.list === undefined ? "" : "CROSS JOIN json_each(?) part";
  return {
    from: `(WITH RECURSIVE merged(project_id, agent_client, live, completed_at, walk_seq) AS (
        SELECT head.project_id, head.agent_client, head.voided_at IS NULL, head.completed_at, head.walk_seq
        FROM ${projects} ${part}
        CROSS JOIN ${head}
          ON head.walk_seq = ${next(partition.seek("tracked.value", "part.value ->> 0", "part.value ->> 1"), near.sql)}
        UNION ALL
        SELECT head.project_id, head.agent_client, head.voided_at IS NULL, head.completed_at, head.walk_seq
        FROM merged
        CROSS JOIN ${head}
          ON head.walk_seq = ${next(partition.seek("merged.project_id", "merged.agent_client", "merged.live"), `${far.sql} AND ${later}`)}
        ORDER BY 4 ${order}, 5 ${order} LIMIT ? OFFSET ?)
      SELECT walk_seq FROM merged) walk ${joined}`,
    parameters: [
      ...(given ? [(keys.projects as { id: string | null }).id] : []),
      ...(partition.list === undefined ? [] : [partition.list]),
      ...near.parameters,
      ...far.parameters,
      ...cut,
    ],
  };
}
