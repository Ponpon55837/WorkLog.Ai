import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { ActivityDay, ActivityQuery, ActivityResult, TimelineResult } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { activityRange } from "../utils/activity-calendar";
import { errorMessage, localDate } from "../utils/format";
import { weekRange, weekTotal } from "../utils/today";
import { queryKeys } from "./query-keys";
import { useTodayStore } from "./today";
import { t } from "../i18n";

export const useActivityStore = defineStore("activity", () => {
  const todayStore = useTodayStore();
  const enabled = ref(false);
  const weekEnabled = ref(false);

  function scope(): ActivityQuery {
    return activityRange(localDate(todayStore.today));
  }

  const query = useQuery<ActivityResult>({
    key: () => [...queryKeys.dashboard.activity, scope()],
    enabled,
    // Only the day changes this key: yesterday's counts stay up at midnight instead of a skeleton.
    placeholderData: (previous: ActivityResult | undefined) => previous,
    query: ({ signal }) => useApi().client.getActivity(scope(), signal),
  });

  // Under the activity prefix, so every write that refreshes the heatmap refreshes this count too.
  const weekQuery = useQuery<TimelineResult>({
    key: () => [...queryKeys.dashboard.activity, "week", weekRange(localDate(todayStore.today))],
    enabled: weekEnabled,
    placeholderData: (previous: TimelineResult | undefined) => previous,
    // Only the totals are read; one stream row is the smallest page.
    query: ({ signal }) => useApi().client.getTimeline({ ...weekRange(localDate(todayStore.today)), limit: 1 }, signal),
  });

  const days = computed<ActivityDay[]>(() => (query.data.value?.outcome === "activity" ? query.data.value.days : []));
  const activityLoaded = computed(() => query.data.value !== undefined);
  const activityError = computed(() =>
    query.error.value ? errorMessage(query.error.value, t("dashboard.couldNotLoadActivity")) : "",
  );

  /** Finished Sessions of this week; undefined until it is read, and when it cannot be. */
  const weekSessions = computed(() => {
    const data = weekQuery.data.value;
    return !weekQuery.error.value && data?.outcome === "timeline" ? weekTotal(data.totals.days) : undefined;
  });

  const weekAnswered = computed(() => weekQuery.data.value !== undefined || Boolean(weekQuery.error.value));

  function setActive(active: boolean): void {
    enabled.value = active;
  }

  /** Only the Today page shows the week's count, so only it reads it. */
  function setWeekActive(active: boolean): void {
    weekEnabled.value = active;
  }

  async function reloadActivity(): Promise<void> {
    await query.refetch();
  }

  return { days, activityLoaded, activityError, weekSessions, weekAnswered, setActive, setWeekActive, reloadActivity };
});
