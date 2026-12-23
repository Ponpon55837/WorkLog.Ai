import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { ActivityDay, ActivityQuery, ActivityResult } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { activityRange } from "../utils/activity-calendar";
import { errorMessage } from "../utils/format";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export const useActivityStore = defineStore("activity", () => {
  const enabled = ref(false);

  function scope(): ActivityQuery {
    return activityRange(new Date());
  }

  const query = useQuery<ActivityResult>({
    key: () => [...queryKeys.dashboard.activity, scope()],
    enabled,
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
