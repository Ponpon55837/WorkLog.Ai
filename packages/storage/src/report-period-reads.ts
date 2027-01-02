import type { DatabaseSync } from "node:sqlite";
import type { ClosedCalendarRange, UnreadableReportSessions } from "@work-intelligence/core";
import { reportSessionFilter } from "./report-service.js";
import { prepared } from "./prepared-statements.js";
import { SESSION_PATHS } from "./projector/session-paths.js";
import { unsettledIds } from "./projector/projector.js";
import { byIdList, idListJson, PROJECT_COLUMN_SQL } from "./query/single-candidate.js";
import type { SessionKey, SessionStep, WalkReads } from "./session-repository.js";

/** The finished Sessions of a period: what every list of a report is made of. */
export interface ReportListScope {
  readonly range: ClosedCalendarRange;
  readonly projectId?: string;
}

/** `scope`, with what the steps of one answer's walk have read of its projects. */
export interface WalkedScope extends ReportListScope {
  readonly reads: WalkReads;
}

export interface ListRead<Item> {
  page(after: SessionKey | undefined): SessionStep<Item>;
  /** How many the whole list has; `first` is its first page. */
  total(first: SessionStep<Item>): number;
  /** The Sessions of the period the list cannot place or count, as nobody can read what it asks of them. */
  unreadable?(): Required<UnreadableReportSessions>;
}

/** The Sessions one step of a walk reads. */
export const STEP = 100;
/** A page of a list made of a period's Sessions ends after the step that brings it to so many items. */
const PAGE = 50;
/** The most Sessions a page examines, however few of them have an item. */
const EXAMINE = 2_000;
export const SHORT_PAGE = 20;

/**
 * A list made of the period's Sessions: `step` reads as much of the next of them as `itemsOf` needs to make its items,
 * and `countSql` is how many that is for one `s`.
 */
export function sessionsRead<Session, Item>(
  db: DatabaseSync,
  scope: ReportListScope,
  step: (after?: SessionKey) => SessionStep<Session>,
  itemsOf: (sessions: readonly Session[]) => Item[],
  countSql: string,
): ListRead<Item> {
  return {
    page: (after) => {
      const items: Item[] = [];
      let next = after;
      for (let examined = 0; examined < EXAMINE && items.length < PAGE; examined += STEP) {
        const found = step(next);
        items.push(...itemsOf(found.items));
        next = found.next;
        if (!next) break;
      }
      return { items, next };
    },
    total: () => sumOfSessions(db, scope, countSql),
  };
}

export function periodSessions({ range, projectId }: ReportListScope, inProgress: "exclude" | "only" = "exclude") {
  return { completedIn: range, projectId, trackedOnly: true, inProgress };
}

/**
 * How many Sessions of the period hold what `sql` finds unreadable in their changed files or their verification. The
 * path index passes over each such Session, so those it passed over and those it is behind on are all that is read.
 */
export function countUnreadable(db: DatabaseSync, scope: ReportListScope, sql: string): number {
  const unsettled = unsettledIds(db, SESSION_PATHS, "session");
  if (!unsettled) return sumOfSessions(db, scope, sql);
  if (unsettled.length === 0) return 0;
  const filter = reportSessionFilter(scope.range, scope.projectId);
  const tracked = scope.projectId ? "" : `AND ${PROJECT_COLUMN_SQL("s", "status")} = 'tracked'`;
  const row = prepared(
    db,
    `SELECT COALESCE(SUM(${sql}), 0) AS total
       FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value WHERE ${filter.sql} ${tracked}`,
  ).get(idListJson(unsettled), ...filter.parameters) as { total: number };
  return row.total;
}

/** The sum of `sql` over the Sessions `s` of the period. */
export function sumOfSessions(
  db: DatabaseSync,
  { range, projectId }: ReportListScope,
  sql: string,
  state?: "in_progress",
): number {
  const filter = reportSessionFilter(range, projectId, state);
  const row = prepared(db, `SELECT COALESCE(SUM(${sql}), 0) AS total FROM ${filter.from} WHERE ${filter.sql}`).get(
    ...filter.parameters,
  ) as { total: number };
  return row.total;
}
