import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type {
  HotspotSession,
  HotspotSessionsQuery,
  HotspotSessionsResult,
  PendingReason,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useCursorPages } from "../composables/useCursorPages";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

/** The hotspot row the list was opened from: its file, and the dates its numbers were read for. */
export interface HotspotSessionsTarget {
  projectId: string;
  projectName: string;
  path: string;
  sessionCount: number;
  from?: string;
  to?: string;
  timeZone: string;
}

/** How long until an answer the index was not ready for is asked again, as the hotspot list asks. */
const RETRY_MS = 2_000;

export const useHotspotSessionsStore = defineStore("hotspot-sessions", () => {
  const target = ref<HotspotSessionsTarget>();
  const laterPending = ref<PendingReason>();
  let retry: ReturnType<typeof setTimeout> | undefined;

  // The same dates on every page: the server's cursor is bound to them.
  function scope(cursor?: string): HotspotSessionsQuery {
    const { projectId, path, from, to, timeZone } = target.value!;
    return { projectId, path, from, to, timeZone, cursor };
  }

  const query = useQuery<HotspotSessionsResult>({
    key: () => [...queryKeys.views.hotspotSessions, { ...target.value }],
    enabled: () => target.value !== undefined,
    query: ({ signal }) => useApi().client.getHotspotSessions(scope(), signal),
  });

  const first = computed(() => (query.data.value?.outcome === "hotspot_sessions" ? query.data.value : undefined));

  function refusalMessage(result: HotspotSessionsResult): string {
    if (result.outcome === "skipped") return result.reason ?? t("common.trackingIsNotEnabledFor");
    return result.outcome === "hotspot_sessions" ? "" : t("graph.couldNotLoadHotspotSessions");
  }

  const pages = useCursorPages<HotspotSession>({
    key: () => [...queryKeys.views.hotspotSessions, { ...target.value }],
    firstPage: () => first.value,
    loadPage: async (cursor, signal) => {
      const result = await useApi().client.getHotspotSessions(scope(cursor), signal);
      if (result.outcome !== "hotspot_sessions") return { message: refusalMessage(result) };
      const { completeness } = result;
      laterPending.value = completeness.state === "pending" ? completeness.reason : undefined;
      // An unreadable index gives the cursor back: keep it for the next try, and only say why nothing was added.
      if (completeness.state === "pending" && completeness.nextCursor === cursor) return { message: "" };
      return result;
    },
    failureMessage: () => t("graph.couldNotLoadHotspotSessions"),
  });

  const sessions = computed(() => [...(first.value?.items ?? []), ...pages.more.value]);
  const firstPending = computed(() =>
    first.value?.completeness.state === "pending" ? first.value.completeness.reason : undefined,
  );
  const pending = computed(() => firstPending.value ?? laterPending.value);
  const loading = computed(() => query.isLoading.value && query.data.value === undefined);
  const error = computed(() => {
    if (query.error.value) return errorMessage(query.error.value, t("graph.couldNotLoadHotspotSessions"));
    return query.data.value ? refusalMessage(query.data.value) : "";
  });

  function open(next: HotspotSessionsTarget): void {
    laterPending.value = undefined;
    target.value = next;
  }

  function close(): void {
    target.value = undefined;
  }

  function reload(): void {
    void query.refetch();
  }

  // Behind and rebuilding pass by themselves. A list already read further is left as it is.
  watch([target, () => query.data.value, () => query.asyncStatus.value], ([shown, , status]) => {
    clearTimeout(retry);
    const passing = firstPending.value === "behind" || firstPending.value === "rebuilding";
    if (shown && passing && status === "idle" && pages.more.value.length === 0) retry = setTimeout(reload, RETRY_MS);
  });

  return {
    target,
    sessions,
    pending,
    loading,
    error,
    hasMore: pages.hasMore,
    checkedNothing: pages.checkedNothing,
    loadingMore: pages.loading,
    pageError: pages.error,
    loadMore: pages.loadMore,
    open,
    close,
    reload,
  };
});
