import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { TimelineQuery, TimelineResult } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useCursorPages } from "../composables/useCursorPages";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage, localDate, toDateInputValue } from "../utils/format";
import { queryKeys } from "./query-keys";
import { useTodayStore } from "./today";
import { t } from "../i18n";

export type TimelineRange = "7" | "30" | "90" | "365";
type TimelinePage = Extract<TimelineResult, { outcome: "timeline" }>;
/** A row of the stream: a page lists Sessions, Knowledge events and link rows, and each one is progress. */
type TimelineRow =
  | { kind: "session"; row: TimelinePage["sessions"][number] }
  | { kind: "knowledgeEvent"; row: TimelinePage["knowledgeEvents"][number] }
  | { kind: "link"; row: TimelinePage["links"][number] };

/** The API's default page; the counts come from the first page's totals, so the drawing needs no more rows than this. */
const TIMELINE_PAGE = 500;

function rowsOf(page: TimelinePage): { items: TimelineRow[]; completeness: TimelinePage["completeness"] } {
  return {
    items: [
      ...page.sessions.map((row) => ({ kind: "session" as const, row })),
      ...page.knowledgeEvents.map((row) => ({ kind: "knowledgeEvent" as const, row })),
      ...page.links.map((row) => ({ kind: "link" as const, row })),
    ],
    completeness: page.completeness,
  };
}

function rangeStart(days: TimelineRange, today: string): string {
  const start = localDate(today);
  start.setDate(start.getDate() - Number(days) + 1);
  return toDateInputValue(start);
}

export const useTimelineStore = defineStore("timeline", () => {
  const todayStore = useTodayStore();
  const enabled = ref(false);
  const projectId = ref("");
  const range = ref<TimelineRange>("30");

  function scope(): TimelineQuery {
    return {
      projectId: projectId.value || undefined,
      from: rangeStart(range.value, todayStore.today),
      to: todayStore.today,
    };
  }

  const query = useQuery<TimelineResult>({
    key: () => [...queryKeys.views.timeline, scope()],
    enabled,
    query: ({ signal }) => useApi().client.getTimeline({ ...scope(), limit: TIMELINE_PAGE }, signal),
  });
  const firstPage = computed(() => (query.data.value?.outcome === "timeline" ? query.data.value : null));
  // The server's change event invalidates the first page; the later pages are read again after it (the live contract).
  const laterPages = useCursorPages<TimelineRow>({
    key: () => [...queryKeys.views.timeline, scope()],
    firstPage: () => (firstPage.value ? rowsOf(firstPage.value) : undefined),
    loadPage: async (cursor, signal) => {
      // A later page continues the range the first page resolved, not today's: past midnight scope() moves.
      const first = firstPage.value!;
      const page = await useApi().client.getTimeline(
        { projectId: projectId.value || undefined, from: first.from, to: first.to, limit: TIMELINE_PAGE, cursor },
        signal,
      );
      if (page.outcome === "timeline") return rowsOf(page);
      return {
        message: page.outcome === "invalid_cursor" ? t("graph.timelineChangedReload") : (page.reason ?? ""),
      };
    },
    failureMessage: () => t("graph.couldNotLoadTheTimeline"),
  });

  /** The pages read so far as one timeline; each link arrives once, on the page of its older end. */
  const timeline = computed<TimelinePage | null>(() => {
    const first = firstPage.value;
    if (!first) return null;
    const more = laterPages.more.value;
    return {
      ...first,
      sessions: [...first.sessions, ...more.flatMap((item) => (item.kind === "session" ? [item.row] : []))],
      knowledgeEvents: [
        ...first.knowledgeEvents,
        ...more.flatMap((item) => (item.kind === "knowledgeEvent" ? [item.row] : [])),
      ],
      links: [...first.links, ...more.flatMap((item) => (item.kind === "link" ? [item.row] : []))],
    };
  });
  /** Every live Session of the range, also those on pages not read yet. */
  const timelineSessionTotal = computed(() => {
    const totals = firstPage.value?.totals;
    if (!totals) return 0;
    return totals.days.reduce((sum, day) => sum + day.sessions, totals.completedAfterRange.sessions);
  });
  const timelineHasMore = computed(() => laterPages.hasMore.value);
  const timelineCheckedNothing = computed(() => laterPages.checkedNothing.value);
  const timelineLoadingMore = computed(() => laterPages.loading.value);
  const timelineMoreError = computed(() => laterPages.error.value);
  const timelineLoading = computed(() => query.isLoading.value);
  const timelineError = computed(() => {
    if (query.error.value) return errorMessage(query.error.value, t("graph.couldNotLoadTheTimeline"));
    const result = query.data.value;
    return result?.outcome === "skipped" ? (result.reason ?? t("common.trackingIsNotEnabledFor")) : "";
  });

  function setActive(active: boolean): void {
    enabled.value = active;
  }

  return {
    projectId,
    range,
    timeline,
    timelineSessionTotal,
    timelineHasMore,
    timelineCheckedNothing,
    timelineLoadingMore,
    timelineMoreError,
    loadMoreTimeline: laterPages.loadMore,
    timelineLoading,
    timelineError,
    setActive,
  };
});
