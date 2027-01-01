import { useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { ApiHealth } from "../api/client";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { queryAnswer } from "./query-answer";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export const useAppStore = defineStore("app", () => {
  const queryCache = useQueryCache();
  const healthEnabled = ref(false);
  const healthQuery = useQuery({
    key: queryKeys.app.health,
    enabled: healthEnabled,
    query: ({ signal }) => useApi().client.getHealth(signal),
  });

  const appHealth = computed<ApiHealth | null>(() => healthQuery.data.value ?? null);
  const appHealthError = computed(() =>
    healthQuery.error.value ? errorMessage(healthQuery.error.value, t("common.couldNotLoadWorkIntelligence")) : null,
  );

  async function loadHealth(): Promise<void> {
    try {
      await queryAnswer(queryCache, healthQuery, queryKeys.app.health);
    } finally {
      healthEnabled.value = true;
    }
  }

  function abortPendingRequests(): void {
    queryCache.cancelQueries();
  }

  return { appHealth, appHealthError, loadHealth, abortPendingRequests };
});
