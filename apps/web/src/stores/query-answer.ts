import type { EntryKey, QueryCache, UseQueryEntry, UseQueryReturn } from "@pinia/colada";

type Entry<T> = Pick<UseQueryEntry<T>, "pending" | "state">;

type Read = NonNullable<UseQueryEntry["pending"]>;

/** Resolves when `read` has ended or is cancelled, whichever is first: what replaces it may end before it does. */
function over({ abortController, refreshCall }: Read): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => resolve();
    abortController.signal.addEventListener("abort", done, { once: true });
    refreshCall.then(done, done);
  });
}

/**
 * Follows the read of `entry` on its way and every one that takes its place: true once one of them has ended without
 * being cancelled, whatever it answered; false when one was cancelled and nothing took its place. The entry is idle
 * between a cancelled read and the next, and a cancelled read may still answer, so neither says that reading is over.
 */
export async function readEnded(entry: Pick<UseQueryEntry, "pending">): Promise<boolean> {
  for (let read = entry.pending; read; read = entry.pending) {
    await over(read);
    if (!read.abortController.signal.aborted) return true;
  }
  return false;
}

/** Asks for the query's key again: the entry once a read begun after this call has ended, or nothing (`readEnded`). */
export async function readAgain<T>(
  cache: QueryCache,
  query: Pick<UseQueryReturn<T>, "refetch">,
  key: EntryKey,
): Promise<Entry<T> | undefined> {
  void query.refetch();
  const entry = cache.get<T>(key);
  return entry && (await readEnded(entry)) ? entry : undefined;
}

/** That read's answer; its failure throws, and only a cancel that nothing replaced (the app closing) is `undefined`. */
export async function queryAnswer<T>(
  cache: QueryCache,
  query: Pick<UseQueryReturn<T>, "refetch">,
  key: EntryKey,
): Promise<T | undefined> {
  const state = (await readAgain(cache, query, key))?.state.value;
  if (state?.status === "error") throw state.error;
  return state?.data;
}
