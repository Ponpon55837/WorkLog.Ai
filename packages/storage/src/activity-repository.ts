import type { DatabaseSync } from "node:sqlite";
import { calendarRangeDays, type ActivityDay, type ClosedCalendarRange } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { dayBucketSql, dayBucketsJson } from "./query/calendar-range.js";
import { LIVE_BY_COMPLETION } from "./query/overlap-walks.js";
import { SESSION_VERIFICATION_SQL } from "./query/validity.js";
import { toCounts } from "./timeline-repository.js";

export interface ActivityOptions {
  projectIds: readonly string[];
  /** The range in the reading zone. */
  range: ClosedCalendarRange;
}

export class ActivityRepository {
  public constructor(private readonly db: DatabaseSync) {}

  /**
   * Sessions per day of the range that has any, and how many of them are still in progress: the same numbers as the
   * days of the timeline's totals. Each day is a range read per project through the index that holds the state too, so
   * no Session row is read but one whose state only the row can tell.
   */
  public dailySessions(options: ActivityOptions): ActivityDay[] {
    const days = this.db
      .prepare(
        `SELECT date, COUNT(*) AS sessions, COUNT(*) FILTER (WHERE verification = 'in_progress') AS inProgress,
           COUNT(*) FILTER (WHERE verification = 'unreadable') AS unreadable
         FROM (SELECT day.key AS place, day.value ->> 0 AS date, ${SESSION_VERIFICATION_SQL("s")} AS verification
           FROM json_each(?) day CROSS JOIN json_each(?) scope_project
           CROSS JOIN ${throughIndex(LIVE_BY_COMPLETION, "s")}
             ON s.project_id = scope_project.value AND s.voided_at IS NULL AND ${dayBucketSql("s.completed_at", "day")}
           LIMIT -1)
         GROUP BY place ORDER BY place`,
      )
      .all(
        dayBucketsJson(calendarRangeDays(options.range)),
        JSON.stringify(options.projectIds),
      ) as unknown as ActivityDay[];
    return days.map(toCounts);
  }
}
