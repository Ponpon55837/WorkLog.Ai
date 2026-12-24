import type { EntryKey, useQueryCache } from "@pinia/colada";

/** What a save is checked against. It only counts up; a Session's names the database that counts it ("<database>.<count>"). */
type Version = number | string | undefined;

function isOlder(version: Version, than: Version): boolean {
  const [count, database] = String(version).split(".").reverse();
  const [otherCount, otherDatabase] = String(than).split(".").reverse();
  return database === otherDatabase && Number(count) < Number(otherCount);
}

/**
 * The one rule for putting a record in the cache by hand: a reading or a save's answer never replaces a newer one. The
 * versions of two databases (one was restored in between) do not compare, and the incoming record is taken.
 */
export function newest<T>(cached: T | undefined, incoming: T, versionOf: (record: T) => Version): T {
  return cached !== undefined && isOlder(versionOf(incoming), versionOf(cached)) ? cached : incoming;
}

/**
 * Lays a save's answer over what the cached readings show, before they are invalidated. Their re-read can be late or
 * replaced, and the next save must be made against the version this one gave.
 */
export function placeAnswer<T>(
  cache: ReturnType<typeof useQueryCache>,
  filters: { key: EntryKey; exact?: boolean },
  place: (shown: T) => T,
): void {
  cache.setQueriesData<T>({ ...filters, predicate: ({ state }) => state.value.data !== undefined }, (shown) =>
    place(shown as T),
  );
}
