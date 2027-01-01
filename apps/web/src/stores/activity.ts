import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { ActivityQuery, ActivityResult, TimelineResult } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { activityRange } from "../utils/activity-calendar";
import { finishedPerDay, listedPerDay } from "../utils/day-counts";
import { errorMessage, localDate } from "../utils/format";
import { weekRange, weekTotal } from "../utils/today";
import { queryKeys } from "./query-keys";
import { useTodayStore } from "./today";
import { t } from "../i18n";

export const useActivityStore = defineStore("activity", () => {
  const todayStore = useTodayStore();
  const enabled = ref(false);
  const weekEnabled = ref(false);
  /** The project the days are of; empty for every tracked one. */
  const projectId = ref("");

  function scope(): ActivityQuery {
    return { ...activityRange(localDate(todayStore.today)), projectId: projectId.value || undefined };
  }

  /** Yesterday's counts stay up at midnight instead of a skeleton; another project's never do. */
  function sameProjectDays(
    previous: ActivityResult | undefined,
    previousEntry: { key: readonly unknown[] } | undefined,
  ): ActivityResult | undefined {
    const asked = previousEntry?.key.at(-1) as ActivityQuery | undefined;
    return asked?.projectId === scope().projectId ? previous : undefined;
  }

  const query = useQuery<ActivityResult>({
    key: () => [...queryKeys.dashboard.activity, scope()],
    enabled,
    placeholderData: sameProjectDays,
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

  const activity = computed(() => (query.data.value?.outcome === "activity" ? query.data.value : undefined));
  /** For a page that says "finished" and opens a day's report. */
  const finishedDays = computed(() => finishedPerDay(activity.value?.days ?? []));
  /** For the page that opens a day's Session list. */
  const listedDays = computed(() => listedPerDay(activity.value?.days ?? []));
  const activityLoaded = computed(() => activity.value !== undefined);
  const activityError = computed(() =>
    query.error.value ? errorMessage(query.error.value, t("dashboard.couldNotLoadActivity")) : "",
  );

  /** Finished Sessions of this week; undefined until it is read, and when it cannot be. */
  const weekSessions = computed(() => {
    const data = weekQuery.data.value;
    return !weekQuery.error.value && data?.outcome === "timeline" ? weekTotal(data.totals.days) : undefined;
  });

  const weekAnswered = computed(() => weekQuery.data.value !== undefined || Boolean(weekQuery.error.value));

  /** The page that shows the days says whose: `project` as its own filter has it, every tracked project without one. */
  function setActive(active: boolean, project = ""): void {
    projectId.value = project;
    enabled.value = active;
  }

  /** Only the Today page shows the week's count, so only it reads it. */
  function setWeekActive(active: boolean): void {
    weekEnabled.value = active;
  }

  async function reloadActivity(): Promise<void> {
    await query.refetch();
  }

  return {
    finishedDays,
    listedDays,
    activityLoaded,
    activityError,
    weekSessions,
    weekAnswered,
    setActive,
    setWeekActive,
    reloadActivity,
  };
});
