/**
 * The finished Sessions that reach past a report's period, or changed in it later. Each statement returns the ids and
 * keys of its Sessions, those after the key `after` when there is one, and binds the project's id, when there is one,
 * before the rest; `newestFirst` orders them.
 */
import type { ClosedCalendarRange } from "@work-intelligence/core";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { NamedReadIndex } from "../database-schema.js";
import { keyBoundsSql } from "./keyset.js";
import { overlapWalks } from "./overlap-walks.js";
import { sessionNotInProgressSql, UPDATED_LATER_SQL } from "./session-index-sql.js";
import { SESSIONS_BY_COMPLETED } from "./keyset-specs.js";
import { perTrackedProject } from "./single-candidate.js";

type SpanningKey = readonly [string, number];

export interface SpanningRead {
  sql: string;
  parameters: SQLInputValue[];
}

const { columns: KEY } = SESSIONS_BY_COMPLETED;

const finishedOf = (index: NamedReadIndex, given: boolean, where: string) =>
  `SELECT s.id AS id, s.completed_at AS completed_at, s.walk_seq AS walk_seq
     FROM ${perTrackedProject(index, "s", given)}
     WHERE ${where} AND ${sessionNotInProgressSql("s.")}`;

/**
 * The finished Sessions under way at the instant `at` that `also` takes: the overlap of that instant (`overlapWalks`),
 * which reads the Sessions of the day after it and the long ones, not everything finished since.
 */
function underWayAt(
  at: string,
  also: { sql: string; parameter: string },
  projectId: string | undefined,
  after: SpanningKey | undefined,
): SpanningRead {
  const given = projectId === undefined ? [] : [projectId];
  const walks = overlapWalks(KEY, { start: at, end: at }, after);
  const selects = walks.map((walk) =>
    finishedOf(
      walk.index,
      projectId !== undefined,
      `${walk.where} AND ${also.sql} AND s.started_at < ? ${walk.bounds.sql}`,
    ),
  );
  return {
    sql: selects.join(" UNION ALL "),
    parameters: walks.flatMap((walk) => [...given, also.parameter, at, ...walk.bounds.parameters]),
  };
}

/** Started before the period and finished in it. */
export function startedEarlierSql(
  { start, end }: ClosedCalendarRange,
  projectId?: string,
  after?: SpanningKey,
): SpanningRead {
  // `+`: tested on the rows of a walk, whose own end is the nearer one; as a bound of the index it took that one's place.
  return underWayAt(start, { sql: "+s.completed_at < ?", parameter: end }, projectId, after);
}

/** Started in the period and finished after it. */
export function continuedLaterSql(
  { start, end }: ClosedCalendarRange,
  projectId?: string,
  after?: SpanningKey,
): SpanningRead {
  return underWayAt(end, { sql: "s.started_at >= ?", parameter: start }, projectId, after);
}

/**
 * Finished before the period and changed in it: such a change is later than the completion, so the partial index of
 * those holds them all. It reads the late changes of the period, and leaves out those of a Session finished in it.
 */
export function updatedInPeriodSql(
  { start, end }: ClosedCalendarRange,
  projectId?: string,
  after?: SpanningKey,
): SpanningRead {
  const bounds = keyBoundsSql(KEY, undefined, after);
  return {
    sql: finishedOf(
      "idx_sessions_updated_later",
      projectId !== undefined,
      `${UPDATED_LATER_SQL("s.")} AND s.updated_at >= ? AND s.updated_at < ? AND s.completed_at < ? ${bounds.sql}`,
    ),
    parameters: [...(projectId === undefined ? [] : [projectId]), start, end, start, ...bounds.parameters],
  };
}

/** The Sessions of `read` in the order of a list; the statement binds its limit last. */
export function newestFirst({ sql, parameters }: SpanningRead): SpanningRead {
  return { sql: `${sql} ORDER BY completed_at DESC, walk_seq DESC LIMIT ?`, parameters };
}

/** How many Sessions `read` has. */
export function countSpanning(db: DatabaseSync, { sql, parameters }: SpanningRead): number {
  const row = db.prepare(`SELECT COUNT(*) AS total FROM (${sql})`).get(...parameters) as { total: number };
  return row.total;
}
