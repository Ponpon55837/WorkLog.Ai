import type {
  ReportVerificationStatus,
  TimelineKnowledgeEventKind,
  TimelineResult,
  TimelineSession,
} from "@work-intelligence/core";
import { localDate, toDateInputValue } from "./format";

/** One calendar day of the period as the chart stacks it. */
export interface TimelineDayStack {
  date: string;
  total: number;
  passed: number;
  partial: number;
  failed: number;
  /** Still in progress: it has no result yet, so it is not counted as unverified. */
  inProgress: number;
  /** Not run and not supplied: finished with nothing verified. */
  unverified: number;
  /** The part of `unverified` whose verification nobody can read. */
  unreadable: number;
  /** The actual status of the other unverified Sessions read so far. */
  unverifiedStatuses: { status: ReportVerificationStatus; count: number }[];
  /** Unverified Sessions that are on pages not read yet, so their status is not known here. */
  unverifiedUnread: number;
  eventKinds: TimelineKnowledgeEventKind[];
}

const unverifiedOrder: ReportVerificationStatus[] = ["not_run", "not_supplied"];

/** The local day of a record. */
export function timelineDate(at: string): string {
  return toDateInputValue(new Date(at));
}

function byDate<T>(rows: readonly T[], at: (row: T) => string): Map<string, T[]> {
  const days = new Map<string, T[]>();
  for (const row of rows) {
    const date = timelineDate(at(row));
    const day = days.get(date);
    if (day) day.push(row);
    else days.set(date, [row]);
  }
  return days;
}

/**
 * Every day of the period, oldest first. The counts come from the totals of the whole range, so a day is complete
 * even when its Sessions are on a page not read yet; the loaded rows only name what "unverified" was.
 */
export function timelineDayStacks(
  timeline: Extract<TimelineResult, { outcome: "timeline" }> | null,
): TimelineDayStack[] {
  if (!timeline) return [];
  const totals = new Map(timeline.totals.days.map((day) => [day.date, day]));
  const sessions = byDate<TimelineSession>(timeline.sessions, (session) => session.completedAt);
  const events = byDate(timeline.knowledgeEvents, (event) => event.at);
  const days: TimelineDayStack[] = [];
  // Compared as days: where a clock change skips midnight, the cursor stands at 01:00 from there on.
  const cursor = localDate(timeline.from);
  for (let date = timeline.from; date <= timeline.to; date = toDateInputValue(cursor)) {
    cursor.setDate(cursor.getDate() + 1);
    const counts = totals.get(date);
    const total = counts?.sessions ?? 0;
    const inProgress = counts?.inProgress ?? 0;
    const unverified = total - (counts?.passed ?? 0) - (counts?.failed ?? 0) - inProgress;
    const unreadable = counts?.unreadable ?? 0;
    const loaded = sessions.get(date) ?? [];
    const unverifiedStatuses = unverifiedOrder.flatMap((status) => {
      const count = loaded.filter(
        (session) => session.verificationStatus === status && !session.unreadable?.includes("verification"),
      ).length;
      return count > 0 ? [{ status, count }] : [];
    });
    days.push({
      date,
      total,
      passed: (counts?.passed ?? 0) - (counts?.partial ?? 0),
      partial: counts?.partial ?? 0,
      failed: counts?.failed ?? 0,
      inProgress,
      unverified,
      unreadable,
      unverifiedStatuses,
      unverifiedUnread: Math.max(
        0,
        unverified - unreadable - unverifiedStatuses.reduce((sum, entry) => sum + entry.count, 0),
      ),
      eventKinds: [...new Set((events.get(date) ?? []).map((event) => event.kind))],
    });
  }
  return days;
}
