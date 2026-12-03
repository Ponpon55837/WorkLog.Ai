import { useQuery, type EntryKey } from "@pinia/colada";
import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from "vue";
import type { Completeness } from "@work-intelligence/core";
import { useApi } from "./useApi";

export interface CursorPage<Item> {
  items: Item[];
  completeness: Completeness;
}

/** A page, or the message to show when the server refused it (for example a cursor that no longer applies). */
export type CursorPageAnswer<Item> = CursorPage<Item> | { message: string };

export interface CursorPages<Item> {
  /** Items of the pages after the first, in order. */
  more: Ref<Item[]>;
  hasMore: ComputedRef<boolean>;
  loading: ComputedRef<boolean>;
  error: ComputedRef<string>;
  loadMore(): Promise<void>;
}

export function nextCursorOf(completeness: Completeness | undefined): string | undefined {
  return completeness?.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

/**
 * "Load more" for a list whose first page comes from its own query. Later pages are read by cursor through a page
 * query that only runs on request, and appended; a new first page (a refresh or another filter) starts over.
 */
export function useCursorPages<Item>(options: {
  /** The first page's query key; the page query adds its cursor to it. */
  key: () => EntryKey;
  firstPage: () => CursorPage<Item> | undefined;
  loadPage: (cursor: string, signal: AbortSignal) => Promise<CursorPageAnswer<Item>>;
  failureMessage: () => string;
}): CursorPages<Item> {
  const more = ref<Item[]>([]) as Ref<Item[]>;
  const cursor = ref<string | undefined>();
  const requested = ref<string | undefined>();
  const loadingMore = ref(false);
  const pageError = ref("");
  let generation = 0;
  const pageQuery = useQuery<CursorPageAnswer<Item>>({
    key: () => [...options.key(), "page", requested.value ?? "none"],
    enabled: false,
    query: ({ signal }) => {
      if (!requested.value) throw new Error("A cursor is required before loading another page.");
      return options.loadPage(requested.value, signal);
    },
  });
  const hasMore = computed(() => Boolean(cursor.value));
  const loading = computed(() => loadingMore.value);
  const error = computed(() => pageError.value);

  /**
   * Reads the next page; a page that came back empty with a cursor (the server spent its work budget on rows it does
   * not list) is followed at once, so one request of the person shows rows or reaches the end. The server writes a
   * cursor only past the position it was sent; a cursor sent back unchanged is a broken reader, and the loop stops with
   * the list's failure message instead of asking again.
   */
  async function loadMore(): Promise<void> {
    if (!cursor.value || loadingMore.value) return;
    const started = generation;
    pageError.value = "";
    loadingMore.value = true;
    try {
      let listed = 0;
      while (listed === 0 && cursor.value) {
        requested.value = cursor.value;
        await nextTick();
        const response = await pageQuery.refetch(true);
        if (started !== generation || response.status !== "success") return;
        const page = response.data;
        if ("message" in page) {
          pageError.value = page.message;
          return;
        }
        more.value = [...more.value, ...page.items];
        const next = nextCursorOf(page.completeness);
        if (next !== undefined && next === requested.value) {
          cursor.value = undefined;
          pageError.value = options.failureMessage();
          return;
        }
        cursor.value = next;
        listed = page.items.length;
      }
    } catch (failure) {
      if (started === generation && !useApi().isAbortError(failure)) pageError.value = options.failureMessage();
    } finally {
      if (started === generation) loadingMore.value = false;
    }
  }

  watch(
    options.firstPage,
    (first) => {
      generation += 1;
      more.value = [];
      requested.value = undefined;
      loadingMore.value = false;
      pageError.value = "";
      cursor.value = nextCursorOf(first?.completeness);
      // A first page that lists nothing but has a cursor is followed like any other empty page.
      if (first && first.items.length === 0 && cursor.value) void loadMore();
    },
    { immediate: true },
  );

  return { more, hasMore, loading, error, loadMore };
}
