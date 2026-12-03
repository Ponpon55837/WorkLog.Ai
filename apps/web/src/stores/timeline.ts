import { useQuery } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { TimelineQuery, TimelineResult } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useCursorPages } from "../composables/useCursorPages";
import { errorMessage, toDateInputValue } from "../utils/format";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export type TimelineRange = "7" | "30" | "90" | "365";
type TimelinePage = Extract<TimelineResult, { outcome: "timeline" }>;

/** The API's default page; the counts come from the first page's totals, so the drawing needs no more rows than this. */
const TIMELINE_PAGE = 500;

function rangeStart(days: TimelineRange, today = new Date()): string {
  const start = new Date(today);
  start.setDate(start.getDate() - Number(days) + 1);
  return toDateInputValue(start);
}

export const useTimelineStore = defineStore("timeline", () => {
  const enabled = ref(false);
  const projectId = ref("");
  const range = ref<TimelineRange>("30");

  function scope(): TimelineQuery {
    return {
      projectId: projectId.value || undefined,
      from: rangeStart(range.value),
      to: toDateInputValue(new Date()),
    };
  }

  const query = useQuery<TimelineResult>({
    key: () => [...queryKeys.views.timeline, scope()],
    enabled,
    query: ({ signal }) => useApi().client.getTimeline({ ...scope(), limit: TIMELINE_PAGE }, signal),
  });
  const firstPage = computed(() => (query.data.value?.outcome === "timeline" ? query.data.value : null));
  // Each later page is one item: it holds Sessions, Knowledge events and links of its slice of the stream.
  const laterPages = useCursorPages<TimelinePage>({
    key: () => [...queryKeys.views.timeline, scope()],
    firstPage: () =>
      firstPage.value ? { items: [firstPage.value], completeness: firstPage.value.completeness } : undefined,
    loadPage: async (cursor, signal) => {
      // A later page continues the range the first page resolved, not today's: past midnight scope() moves.
      const first = firstPage.value!;
      const page = await useApi().client.getTimeline(
        { projectId: projectId.value || undefined, from: first.from, to: first.to, limit: TIMELINE_PAGE, cursor },
        signal,
      );
      if (page.outcome === "timeline") return { items: [page], completeness: page.completeness };
      return {
        message: page.outcome === "invalid_cursor" ? t("graph.timelineChangedReload") : (page.reason ?? ""),
      };
    },
    failureMessage: () => t("graph.couldNotLoadTheTimeline"),
  });

  /** The pages read so far as one timeline; links are kept once. */
  const timeline = computed<TimelinePage | null>(() => {
    const first = firstPage.value;
    if (!first) return null;
    const pages = [first, ...laterPages.more.value];
    const links = new Map(
      pages.flatMap((page) => page.links).map((link) => [`${link.sessionId}|${link.relatedSessionId}`, link]),
    );
    return {
      ...first,
      sessions: pages.flatMap((page) => page.sessions),
      knowledgeEvents: pages.flatMap((page) => page.knowledgeEvents),
      links: [...links.values()],
    };
  });
  /** Every live Session of the range, also those on pages not read yet. */
  const timelineSessionTotal = computed(
    () => firstPage.value?.totals?.days.reduce((sum, day) => sum + day.sessions, 0) ?? 0,
  );
  const timelineHasMore = computed(() => laterPages.hasMore.value);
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
    timelineLoadingMore,
    timelineMoreError,
    loadMoreTimeline: laterPages.loadMore,
    timelineLoading,
    timelineError,
    setActive,
  };
});
