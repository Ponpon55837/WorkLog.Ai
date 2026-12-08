import type { DatabaseSync } from "node:sqlite";
import { calendarRangeDays, type ActivityDay, type ClosedCalendarRange } from "@work-intelligence/core";
import { dayBucketSql, dayBucketsJson } from "./query/calendar-range.js";

export interface ActivityOptions {
  projectIds: readonly string[];
  /** The range in the reading zone. */
  range: ClosedCalendarRange;
}

export class ActivityRepository {
  public constructor(private readonly db: DatabaseSync) {}

  /** Completed Sessions per day of the range, each day a range read between its start and the next day's start. */
  public dailySessions(options: ActivityOptions): ActivityDay[] {
    return this.db
      .prepare(
        `SELECT day.value ->> 0 AS date, (
           SELECT COUNT(*) FROM sessions s
           WHERE s.project_id IN (SELECT value FROM json_each(?)) AND s.voided_at IS NULL
             AND ${dayBucketSql("s.completed_at", "day")}
         ) AS sessions
         FROM json_each(?) day
         WHERE sessions > 0
         ORDER BY date`,
      )
      .all(
        JSON.stringify(options.projectIds),
        dayBucketsJson(calendarRangeDays(options.range)),
      ) as unknown as ActivityDay[];
  }
}
