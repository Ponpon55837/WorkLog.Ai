import { computed, ref } from "vue";
import { defineStore } from "pinia";
import type { SessionDetail } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { queryKeys } from "./query-keys";

/** The Session an open item came from, for the reader beside the list. */
export const useSourceSessionStore = defineStore("source-session", () => {
  const sourceId = ref("");

  // One entry per Session: a late answer lands in its own, and each is read once until something invalidates it.
  const query = useQuery<SessionDetail>({
    key: () => [...queryKeys.sessions.detail, sourceId.value, "source"],
    enabled: computed(() => Boolean(sourceId.value)),
    staleTime: Number.POSITIVE_INFINITY,
    query: ({ signal }) => useApi().client.getSessionDetail(sourceId.value, signal),
  });

  const session = computed(() =>
    query.data.value?.session.id === sourceId.value ? query.data.value.session : undefined,
  );

  function setSource(id: string): void {
    sourceId.value = id;
  }

  return { session, setSource };
});
