import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type { HotspotGroup, HotspotQuery, HotspotResult, PendingReason } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage, localDate, toDateInputValue } from "../utils/format";
import { queryKeys } from "./query-keys";
import { useTodayStore } from "./today";
import { t } from "../i18n";

export type HotspotPeriod = "30" | "90" | "365" | "all";

/** How long until an answer the index was not ready for is asked again. */
const RETRY_MS = 2_000;
/** How long typing has to pause before the search is asked. */
const SEARCH_WAIT_MS = 300;

function periodStart(period: HotspotPeriod, today: string): string | undefined {
  if (period === "all") return undefined;
  const start = localDate(today);
  start.setDate(start.getDate() - Number(period) + 1);
  return toDateInputValue(start);
}

export const useHotspotsStore = defineStore("hotspots", () => {
  const todayStore = useTodayStore();
  const enabled = ref(false);
  const projectId = ref("");
  const groupBy = ref<HotspotGroup>("file");
  const period = ref<HotspotPeriod>("90");
  const searchText = ref("");
  const search = ref("");
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  function scope(): HotspotQuery {
    return {
      projectId: projectId.value || undefined,
      groupBy: groupBy.value,
      from: periodStart(period.value, todayStore.today),
      q: search.value || undefined,
      limit: 50,
    };
  }

  const query = useQuery<HotspotResult>({
    key: () => [...queryKeys.views.hotspots, scope()],
    enabled,
    query: ({ signal }) => useApi().client.getHotspots(scope(), signal),
  });

  const hotspots = computed(() => (query.data.value?.outcome === "hotspots" ? query.data.value.items : []));
  /** The dates and grouping the listed numbers were read for. */
  const hotspotsPeriod = computed(() => {
    const result = query.data.value;
    if (result?.outcome !== "hotspots") return undefined;
    const { from, to, timeZone, groupBy: grouping } = result;
    return { from, to, timeZone, groupBy: grouping };
  });
  const hotspotsPending = computed<PendingReason | undefined>(() => {
    const result = query.data.value;
    if (result?.outcome !== "hotspots" || result.completeness.state !== "pending") return undefined;
    return result.completeness.reason;
  });
  // A repeat of the same question is not a first load: it must not cover the notice with a skeleton.
  const hotspotsLoading = computed(() => query.isLoading.value && query.data.value === undefined);
  const hotspotsError = computed(() => {
    if (query.error.value) return errorMessage(query.error.value, t("graph.couldNotLoadHotspotFiles"));
    const result = query.data.value;
    return result?.outcome === "skipped" ? (result.reason ?? t("common.trackingIsNotEnabledFor")) : "";
  });

  function setActive(active: boolean): void {
    enabled.value = active;
  }

  /** Asked once typing pauses; emptying the box asks at once. */
  function setSearch(value: string): void {
    searchText.value = value;
    clearTimeout(searchTimer);
    if (!value.trim()) search.value = "";
    else searchTimer = setTimeout(() => (search.value = value.trim()), SEARCH_WAIT_MS);
  }

  // The search needs a start date, which all of time does not have.
  watch(period, (value) => {
    if (value === "all") setSearch("");
  });

  // Behind and rebuilding pass by themselves; a skipped record or a newer index does not.
  watch([enabled, () => query.data.value, () => query.asyncStatus.value], ([active, , status]) => {
    clearTimeout(retry);
    const passing = hotspotsPending.value === "behind" || hotspotsPending.value === "rebuilding";
    if (active && passing && status === "idle") retry = setTimeout(() => void query.refetch(), RETRY_MS);
  });

  return {
    projectId,
    groupBy,
    period,
    searchText,
    search,
    hotspots,
    hotspotsPeriod,
    hotspotsPending,
    hotspotsLoading,
    hotspotsError,
    setActive,
    setSearch,
  };
});
