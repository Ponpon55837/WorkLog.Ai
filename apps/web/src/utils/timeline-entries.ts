import { PhCheck, PhLightbulb, PhWarning, PhX } from "@phosphor-icons/vue";
import type {
  TimelineKnowledgeEvent,
  TimelineKnowledgeEventKind,
  TimelineResult,
  TimelineSession,
  TimelineTotals,
} from "@work-intelligence/core";
import { formatShortDay } from "./format";
import { timelineDate } from "./timeline-days";
import { translatedRecord } from "../i18n";

export type TimelineView = "chart" | "list";
/** One Session or one Knowledge event of the period. */
export interface TimelineEntry {
  key: string;
  at: string;
  projectName: string;
  session?: TimelineSession;
  event?: TimelineKnowledgeEvent;
}
export interface TimelineDayGroup {
  date: string;
  day: string;
  entries: TimelineEntry[];
}

export const knowledgeEventLabels: Record<TimelineKnowledgeEventKind, string> = translatedRecord({
  created: "graph.knowledgeCreated",
  confirmed: "graph.knowledgeConfirmed",
  contradicted: "graph.knowledgeContradicted",
  superseded: "graph.knowledgeSuperseded",
});

/** One icon a kind, the same in the list, the day, the chart and its legend. */
export const knowledgeEventIcons: Record<TimelineKnowledgeEventKind, typeof PhCheck> = {
  created: PhLightbulb,
  confirmed: PhCheck,
  superseded: PhWarning,
  contradicted: PhX,
};

/** Every record of the period, on the pages not read yet too: the entries `timelineDayGroups` makes of all of them. */
export function timelineEntryTotal({ days, completedAfterRange, knowledgeEvents }: TimelineTotals): number {
  const sessions = days.reduce((sum, day) => sum + day.sessions, completedAfterRange.sessions);
  return Object.values(knowledgeEvents).reduce((sum, count) => sum + count, sessions);
}

/** The period's records, newest first, under the day each happened. */
export function timelineDayGroups(
  timeline: Extract<TimelineResult, { outcome: "timeline" }> | null,
  today: Date,
): TimelineDayGroup[] {
  if (!timeline) return [];
  const names = new Map(timeline.projects.map((project) => [project.id, project.name]));
  const entries: TimelineEntry[] = [
    ...timeline.sessions.map((session) => ({
      key: `session-${session.id}`,
      at: session.completedAt,
      projectName: names.get(session.projectId) ?? "",
      session,
    })),
    ...timeline.knowledgeEvents.map((event) => ({
      key: `event-${event.knowledgeId}-${event.kind}-${event.at}`,
      at: event.at,
      projectName: names.get(event.projectId) ?? "",
      event,
    })),
  ].sort((left, right) => right.at.localeCompare(left.at));
  const groups: TimelineDayGroup[] = [];
  for (const entry of entries) {
    const day = formatShortDay(entry.at, today);
    const date = timelineDate(entry.at);
    if (groups.at(-1)?.date !== date) groups.push({ date, day, entries: [] });
    groups.at(-1)!.entries.push(entry);
  }
  return groups;
}
