import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { ActivityDay, ActivityQuery, ActivityResult } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { activityRange } from "../utils/activity-calendar";
import { errorMessage, localDate } from "../utils/format";
import { queryKeys } from "./query-keys";
import { useTodayStore } from "./today";
import { t } from "../i18n";

export const useActivityStore = defineStore("activity", () => {
  const todayStore = useTodayStore();
  const enabled = ref(false);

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

  const days = computed<ActivityDay[]>(() => (query.data.value?.outcome === "activity" ? query.data.value.days : []));
  const activityLoaded = computed(() => query.data.value !== undefined);
  const activityError = computed(() =>
    query.error.value ? errorMessage(query.error.value, t("dashboard.couldNotLoadActivity")) : "",
  );

  function setActive(active: boolean): void {
    enabled.value = active;
  }

  async function reloadActivity(): Promise<void> {
    await query.refetch();
  }

  return { days, activityLoaded, activityError, setActive, reloadActivity };
});
