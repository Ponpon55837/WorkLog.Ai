/**
 * The finished Sessions that touch a report's period without being counted in it, newest first. Each statement returns
 * the ids of its Sessions and binds the project's id, when there is one, before the rest.
 */
import type { ClosedCalendarRange } from "@work-intelligence/core";
import type { SQLInputValue } from "node:sqlite";
import type { NamedReadIndex } from "../database-schema.js";
import type { KeyColumnSql } from "./keyset.js";
import { overlapWalks } from "./overlap-walks.js";
import { sessionNotInProgressSql, UPDATED_LATER_SQL } from "./session-index-sql.js";
import { perTrackedProject } from "./single-candidate.js";

export interface SpanningRead {
  sql: string;
  parameters: SQLInputValue[];
}

const NEWEST_FIRST = "ORDER BY completed_at DESC, walk_seq DESC LIMIT ?";
const COMPLETED_AT: KeyColumnSql = { sql: "s.completed_at", direction: "asc", kind: "timestamp" };

const finishedOf = (index: NamedReadIndex, given: boolean, where: string) =>
  `SELECT s.id AS id, s.completed_at AS completed_at, s.walk_seq AS walk_seq
     FROM ${perTrackedProject(index, "s", given)}
     WHERE ${where} AND ${sessionNotInProgressSql("s.")}`;

/**
 * Started in the period and finished after it: the overlap of its end (`overlapWalks`), which reads the Sessions of the
 * day after the period and the long ones, not everything finished since.
 */
export function continuedLaterSql({ start, end }: ClosedCalendarRange, projectId?: string): SpanningRead {
  const given = projectId === undefined ? [] : [projectId];
  const walks = overlapWalks([COMPLETED_AT], { start: end, end }, undefined);
  const selects = walks.map((walk) =>
    finishedOf(
      walk.index,
      projectId !== undefined,
      `${walk.where} AND s.started_at >= ? AND s.started_at < ? ${walk.bounds.sql}`,
    ),
  );
  return {
    sql: `${selects.join(" UNION ALL ")} ${NEWEST_FIRST}`,
    parameters: walks.flatMap((walk) => [...given, start, end, ...walk.bounds.parameters]),
  };
}

/**
 * Finished before the period and changed in it: such a change is later than the completion, so the partial index of
 * those holds them all. It reads the late changes of the period, and leaves out those of a Session finished in it.
 */
export function updatedInPeriodSql({ start, end }: ClosedCalendarRange, projectId?: string): SpanningRead {
  return {
    sql: `${finishedOf(
      "idx_sessions_updated_later",
      projectId !== undefined,
      `${UPDATED_LATER_SQL("s.")} AND s.updated_at >= ? AND s.updated_at < ? AND s.completed_at < ?`,
    )} ${NEWEST_FIRST}`,
    parameters: [...(projectId === undefined ? [] : [projectId]), start, end, start],
  };
}
