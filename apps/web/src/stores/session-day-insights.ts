import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { TimelineResult } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { buildSessionDayInsights, type SessionDayRange } from "../utils/session-day-insights";
import { queryKeys } from "./query-keys";

export const useSessionDayInsightsStore = defineStore("session-day-insights", () => {
  const scope = ref<(SessionDayRange & { projectId: string }) | null>(null);

  const query = useQuery<TimelineResult>({
    key: () => [...queryKeys.views.sessionDays, scope.value],
    enabled: computed(() => scope.value !== null),
    query: ({ signal }) => {
      const current = scope.value;
      if (!current) throw new Error("A day range must be set before loading day insights.");
      return useApi().client.getTimeline(
        // Only the totals are read; one stream row is the smallest page.
        { projectId: current.projectId || undefined, from: current.from, to: current.to, limit: 1 },
        signal,
      );
    },
  });

  const insights = computed(() => (scope.value ? buildSessionDayInsights(query.data.value) : null));

  return { scope, insights };
});
