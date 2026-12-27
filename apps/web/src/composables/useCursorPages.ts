import type { EntryKey } from "@pinia/colada";
import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from "vue";
import type { Completeness } from "@work-intelligence/core";
import { useApi } from "./useApi";
import { useQuery } from "./useStoreQuery";

export interface CursorPage<Item> {
  items: Item[];
  completeness: Completeness;
}

export interface CursorPages<Item, Page extends CursorPage<Item> = CursorPage<Item>> {
  /** The pages after the first, in order. */
  pages: Ref<Page[]>;
  /** Their items. */
  more: ComputedRef<Item[]>;
  hasMore: ComputedRef<boolean>;
  /** The last page read (the first page, before any "load more") listed no rows and has a cursor: the rows the server checked held nothing to list, and the same "load more" continues. */
  checkedNothing: ComputedRef<boolean>;
  loading: ComputedRef<boolean>;
  error: ComputedRef<string>;
  loadMore(): Promise<void>;
}

export function nextCursorOf(completeness: Completeness | undefined): string | undefined {
  return completeness && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

/**
 * "Load more" for a list whose first page comes from its own query. Later pages are read by cursor through a page
 * query that only runs on request, and appended; a new first page (a refresh, another filter or the server's change
 * event) starts over. One action of the person is one request: the server bounds the work of a request (rows listed and
 * candidates examined), so a page may list nothing and still carry a cursor; the list then says so and the next action
 * continues from there. The cursor moves only when a response arrives, so a request aborted in flight leaves it where
 * it was and the next action sends it again.
 */
export function useCursorPages<Item, Page extends CursorPage<Item> = CursorPage<Item>>(options: {
  /** The first page's query key; the page query adds its cursor to it. */
  key: () => EntryKey;
  firstPage: () => Page | undefined;
  loadPage: (cursor: string, signal: AbortSignal) => Promise<Page | { message: string }>;
  failureMessage: () => string;
}): CursorPages<Item, Page> {
  const pages = ref<Page[]>([]) as Ref<Page[]>;
  const cursor = ref<string | undefined>();
  const requested = ref<string | undefined>();
  const lastListed = ref(0);
  const loadingMore = ref(false);
  const pageError = ref("");
  let generation = 0;
  const pageQuery = useQuery<Page | { message: string }>({
    key: () => [...options.key(), "page", requested.value ?? "none"],
    enabled: false,
    query: ({ signal }) => {
      if (!requested.value) throw new Error("A cursor is required before loading another page.");
      return options.loadPage(requested.value, signal);
    },
  });
  const more = computed(() => pages.value.flatMap(({ items }) => items));
  const hasMore = computed(() => Boolean(cursor.value));
  const checkedNothing = computed(() => hasMore.value && lastListed.value === 0);
  const loading = computed(() => loadingMore.value);
  const error = computed(() => pageError.value);

  /**
   * Reads the next page once. The server writes a cursor only past the position it was sent; a cursor sent back
   * unchanged is a broken reader, and the list shows its failure message instead of offering it again.
   */
  async function loadMore(): Promise<void> {
    if (!cursor.value || loadingMore.value) return;
    const started = generation;
    pageError.value = "";
    loadingMore.value = true;
    try {
      requested.value = cursor.value;
      await nextTick();
      const response = await pageQuery.refetch(true);
      if (started !== generation || response.status !== "success") return;
      const page = response.data;
      if ("message" in page) {
        pageError.value = page.message;
        return;
      }
      pages.value = [...pages.value, page];
      lastListed.value = page.items.length;
      const next = nextCursorOf(page.completeness);
      if (next !== undefined && next === requested.value) {
        cursor.value = undefined;
        pageError.value = options.failureMessage();
        return;
      }
      cursor.value = next;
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
      pages.value = [];
      requested.value = undefined;
      loadingMore.value = false;
      pageError.value = "";
      lastListed.value = first?.items.length ?? 0;
      cursor.value = nextCursorOf(first?.completeness);
    },
    { immediate: true },
  );

  return { pages, more, hasMore, checkedNothing, loading, error, loadMore };
}
