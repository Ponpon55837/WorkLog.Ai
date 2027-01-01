import type { AttentionItem, WorkSessionRecord } from "@work-intelligence/core";
import { PhArticle, PhChartBar, PhDatabase, PhSealQuestion, PhSquare, PhTag, PhWarning } from "@phosphor-icons/vue";
import type { IconComponent } from "../components/ui/types";
import { finishedSessions } from "./day-counts";
import { mondayOf, toDateInputValue } from "./format";
import { localDayOf } from "./session-day-insights";

export const attentionKindIcons: Record<AttentionItem["kind"], IconComponent> = {
  synthesis: PhChartBar,
  backfill: PhDatabase,
  decision: PhSealQuestion,
  knowledge: PhWarning,
  knowledge_page: PhArticle,
  outstanding: PhSquare,
  metadata: PhTag,
};

/** The Monday-to-Sunday days of the week `shift` weeks before the week of `today`. */
export function weekDates(today: Date, shift = 0): Date[] {
  const monday = mondayOf(today);
  return Array.from(
    { length: 7 },
    (_, index) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index - shift * 7),
  );
}

/** The first and last day of the week of `today`, as the timeline read takes them. */
export function weekRange(today: Date): { from: string; to: string } {
  const dates = weekDates(today);
  return { from: toDateInputValue(dates[0]!), to: toDateInputValue(dates[6]!) };
}

/** Finished Sessions of the timeline's days, as in the weekly report. */
export function weekTotal(days: readonly { sessions: number; inProgress?: number }[]): number {
  return days.reduce((sum, day) => sum + finishedSessions(day), 0);
}

/**
 * Today's finished Sessions among the newest ones the overview read returns. That read holds `limit` records, newest first, so
 * the list may miss some of today's only when it is full and its oldest record is from today or later: a record dated
 * after today also takes a place, and so does one still in progress.
 */
export function completedToday(
  recent: readonly WorkSessionRecord[],
  today: string,
  projectId: string,
  limit: number,
): { sessions: WorkSessionRecord[]; truncated: boolean } {
  const oldest = recent.at(-1);
  return {
    sessions: recent.filter(
      (session) =>
        localDayOf(session.completedAt) === today &&
        session.verification?.status !== "in_progress" &&
        (!projectId || session.projectId === projectId),
    ),
    truncated: recent.length >= limit && oldest !== undefined && localDayOf(oldest.completedAt) >= today,
  };
}
