import type { DataState, UseQueryReturn } from "@pinia/colada";
import { useApi } from "../composables/useApi";

function answerOf<T>(state: DataState<T, unknown>): T {
  if (state.status === "success") return state.data;
  throw state.error ?? new Error("The query settled without an answer.");
}

/**
 * Fetches the query's current key and returns that answer. An invalidation (any write event) refetches the entry and
 * aborts the request in flight; that abort is not an answer, so this returns the answer of the request that replaced
 * it, waiting for it while it runs. Only a cancel that nothing replaced (the app closing) resolves to `undefined`;
 * every other failure throws.
 */
export async function queryAnswer<T>(
  query: Pick<UseQueryReturn<T>, "refetch" | "refresh" | "state" | "isLoading">,
): Promise<T | undefined> {
  let read = () => query.refetch(true);
  for (;;) {
    const before = query.state.value;
    try {
      return answerOf(await read());
    } catch (error) {
      if (!useApi().isAbortError(error)) throw error;
      if (query.state.value !== before) return answerOf(query.state.value);
      if (!query.isLoading.value) return undefined;
      read = () => query.refresh(true);
    }
  }
}
