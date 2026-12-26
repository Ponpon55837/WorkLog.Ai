import { useQuery, useQueryCache } from "@pinia/colada";
import { computed, watch } from "vue";
import type { SessionDetail } from "@work-intelligence/core";
import { queryKeys } from "../stores/query-keys";
import { useApi } from "./useApi";

/**
 * The one Session a record came from, read when the record is shown. Changing records aborts the read of the previous
 * one, and `session` is only ever the Session asked for now.
 */
export function useSessionBrief(sessionId: () => string) {
  const queryCache = useQueryCache();
  const keyOf = (id: string) => [...queryKeys.sessions.detail, "brief", id];

  const query = useQuery<SessionDetail>({
    key: () => keyOf(sessionId()),
    enabled: () => Boolean(sessionId()),
    query: ({ signal }) => useApi().client.getSessionDetail(sessionId(), signal),
  });

  const detail = computed(() => (query.data.value?.session.id === sessionId() ? query.data.value : undefined));
  const session = computed(() => detail.value?.session);
  const failed = computed(() => !session.value && Boolean(query.error.value));

  watch(sessionId, (_, previous) => {
    if (previous) queryCache.cancelQueries({ key: keyOf(previous), exact: true });
  });

  return { detail, session, failed };
}
