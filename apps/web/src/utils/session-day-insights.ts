import type { TimelineResult } from "@work-intelligence/core";
import { t } from "../i18n";
import { toDateInputValue } from "./format";

/** The timeline API caps a range at 366 days; a page that spans more shows no day summaries. */
const MAX_RANGE_DAYS = 366;
const DAY_MS = 86_400_000;

type SessionDaySummary = { total: number; passed: number; failed: number; partial: number };
export type SessionDayInsights = {
  days: ReadonlyMap<string, SessionDaySummary>;
};

export type SessionDayRange = { from: string; to: string };

export function localDayOf(value: string): string {
  return toDateInputValue(new Date(value));
}

/** The days the page's Sessions completed on, oldest to newest. */
export function sessionDayRange(completedAts: readonly string[]): SessionDayRange | null {
  if (completedAts.length === 0) return null;
  const days = completedAts.map(localDayOf).sort();
  const from = days[0]!;
  const to = days[days.length - 1]!;
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
  return span <= MAX_RANGE_DAYS ? { from, to } : null;
}

/**
 * Sessions per day, from the timeline's totals: the server counts the whole range
 * in SQL, so the numbers do not depend on how many rows a page holds. The days are the server's calendar days, which
 * are the browser's when both run on one computer.
 */
export function buildSessionDayInsights(result: TimelineResult | undefined): SessionDayInsights | null {
  if (!result || result.outcome !== "timeline") return null;
  const days = new Map<string, SessionDaySummary>(
    result.totals.days.map((day) => [
      day.date,
      { total: day.sessions, passed: day.passed, failed: day.failed, partial: day.partial },
    ]),
  );
  return { days };
}

export function daySummaryText({ total, passed, failed, partial }: SessionDaySummary): string {
  const fullyPassed = passed - partial;
  const other = total - fullyPassed - failed;
  if (other === 0 && failed === 0) return t("sessions.daySummaryAllPassed", { total });
  if (other === total) return t("sessions.daySummaryTotal", { total });
  const summary =
    failed > 0
      ? t("sessions.daySummaryFailed", { total, passed: fullyPassed, failed })
      : t("sessions.daySummaryPassed", { total, passed: fullyPassed });
  return other > 0 ? t("sessions.daySummaryOther", { summary, other }) : summary;
}
