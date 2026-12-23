import { defineQuery, useQuery as useColadaQuery } from "@pinia/colada";

/**
 * `useQuery` for a query held by a store. Colada registers the component that happens to create the store as the only
 * observer, so once that component is unmounted an invalidation aborts the query without asking again. `defineQuery`
 * registers the store's own scope instead: the query is observed as long as the store lives, and only `enabled` decides
 * whether it is read. Call it in a store setup, never in a component, where every mount would add a scope for good.
 */
export const useQuery = ((options: Parameters<typeof useColadaQuery>[0]) =>
  defineQuery(() => useColadaQuery(options))()) as typeof useColadaQuery;
