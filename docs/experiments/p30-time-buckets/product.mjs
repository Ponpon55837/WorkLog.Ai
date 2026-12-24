// What this experiment takes from the built product: the store, the calendar rules, the shared start rule and the
// timeline's own SQL. The SQL is recorded from a real call, so "current" is the product's text and never a copy of it.
import { fileURLToPath, URL } from "node:url";

export const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));

const storage = (path) => import(new URL(`../../../packages/storage/dist/${path}`, import.meta.url).href);
const { TimelineRepository } = await storage("timeline-repository.js");
const { keyBoundsSql } = await storage("query/keyset.js");
export const { STARTED_BEFORE_SQL } = await storage("query/validity.js");
export const { WorkIntelligenceStore } = await storage("index.js");
export const { CALENDAR_RANGE_RULES, calendarRangeDays, dayBoundaries, resolveCalendarRange } = await import(
  new URL("../../../packages/core/dist/index.js", import.meta.url).href
);

export const COMPLETION_INDEX = "idx_sessions_project_voided_completed";

/** The two statements of the timeline's totals that read Sessions: per day, and completed after the range. */
export function productSql(database) {
  const seen = [];
  const recorder = new Proxy(database, {
    get(target, key) {
      const value = target[key];
      if (key === "prepare")
        return (sql) => {
          seen.push(sql);
          return target.prepare(sql);
        };
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const range = resolveCalendarRange({ from: "2026-03-01", to: "2026-03-02" }, "UTC", CALENDAR_RANGE_RULES.timeline);
  new TimelineRepository(recorder).timeline({ projectIds: ["none"], scope: "none", range, limit: 1 });
  const daily = seen.filter((sql) => sql.includes("GROUP BY day.key"));
  const after = seen.filter((sql) => sql.includes("scope_project") && !sql.includes("GROUP BY day.key"));
  if (daily.length !== 1 || after.length !== 1) throw new Error("The timeline's totals no longer read as expected.");
  return { daily: daily[0], after: after[0] };
}

/** `[[date, start, end], ...]` of a calendar range in a zone, each end an instant. */
export function daysOf(zone, from, to) {
  const { days, end } = dayBoundaries(zone, from, to);
  return days.map((day, index) => [day.date, day.start, days[index + 1]?.start ?? end]);
}

const NEWEST_FIRST = [
  { sql: "s.completed_at", direction: "desc", kind: "timestamp" },
  { sql: "s.walk_seq", direction: "desc", kind: "integer" },
];

/** The product's keyset bounds on `(completed_at, walk_seq)`, newest first. */
export function completionBounds(range, cursor) {
  return keyBoundsSql(NEWEST_FIRST, range, cursor);
}
