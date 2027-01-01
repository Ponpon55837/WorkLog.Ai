import type { ActivityDay } from "@work-intelligence/core";

/** One number of one day. What it counts is the page's choice: a day opens either a report or the Session list. */
export interface DayCount {
  date: string;
  count: number;
}

/** Finished Sessions: work still in progress is not finished, as in the reports. */
export function finishedSessions(day: { sessions: number; inProgress?: number }): number {
  return day.sessions - (day.inProgress ?? 0);
}

/** What the day's report counts. */
export function finishedPerDay(days: readonly ActivityDay[]): DayCount[] {
  return days.map((day) => ({ date: day.date, count: finishedSessions(day) }));
}

/** What the Session list of the day holds: work in progress too. */
export function listedPerDay(days: readonly ActivityDay[]): DayCount[] {
  return days.map((day) => ({ date: day.date, count: day.sessions }));
}
