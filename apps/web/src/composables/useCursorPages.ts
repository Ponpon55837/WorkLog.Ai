import type { EntryKey } from "@pinia/colada";
import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from "vue";
import type { Completeness } from "@work-intelligence/core";
import { useApi } from "./useApi";
import { useQuery } from "./useStoreQuery";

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
 * query that only runs on request, and appended. A first page under another key (another filter or record) starts over;
 * a new first page under the same key (a refresh or the server's change event) reads as many later pages again as were
 * loaded, and swaps them in together, so the list keeps its length. One action of the person is otherwise one request:
 * the server bounds the work of a request (rows listed and candidates examined), so a page may list nothing and still
 * carry a cursor; the list then says so and the next action continues from there. The cursor moves only when a response
 * arrives, so a request aborted in flight leaves it where it was and the next action sends it again.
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
  const lastListed = ref(0);
  const loadingMore = ref(false);
  const pageError = ref("");
  let generation = 0;
  let pagesRead = 0;
  let listKey = "";
  const pageQuery = useQuery<CursorPageAnswer<Item>>({
    key: () => [...options.key(), "page", requested.value ?? "none"],
    enabled: false,
    query: ({ signal }) => {
      if (!requested.value) throw new Error("A cursor is required before loading another page.");
      return options.loadPage(requested.value, signal);
    },
  });
  const hasMore = computed(() => Boolean(cursor.value));
  const checkedNothing = computed(() => hasMore.value && lastListed.value === 0);
  const loading = computed(() => loadingMore.value);
  const error = computed(() => pageError.value);

  /** The page at `from`, or the message to show instead of it; undefined when a newer first page replaced the list. */
  async function read(from: string, started: number): Promise<CursorPageAnswer<Item> | undefined> {
    const failed = () => ({ message: options.failureMessage() });
    try {
      requested.value = from;
      await nextTick();
      const response = await pageQuery.refetch(true);
      if (started !== generation || response.status !== "success") return;
      return response.data;
    } catch (failure) {
      return started === generation && !useApi().isAbortError(failure) ? failed() : undefined;
    }
  }

  /**
   * Reads up to `count` pages from the cursor held and adds them at once to `onto`, which holds `before` pages. The
   * server writes a cursor only past the position it was sent; a cursor sent back unchanged is a broken reader, and the
   * list shows its failure message instead of offering it again.
   */
  async function readPages(count: number, onto: Item[], before: number): Promise<void> {
    const started = generation;
    let items = onto;
    let next = cursor.value;
    let answered = 0;
    pageError.value = "";
    loadingMore.value = true;
    while (next !== undefined && answered < count) {
      const page = await read(next, started);
      if (started !== generation) return;
      if (!page) break;
      if ("message" in page) {
        pageError.value = page.message;
        break;
      }
      items = [...items, ...page.items];
      lastListed.value = page.items.length;
      answered += 1;
      const after = nextCursorOf(page.completeness);
      if (after !== undefined && after === next) {
        next = undefined;
        pageError.value = options.failureMessage();
      } else {
        next = after;
      }
    }
    more.value = items;
    cursor.value = next;
    pagesRead = before + answered;
    loadingMore.value = false;
  }

  async function loadMore(): Promise<void> {
    if (!cursor.value || loadingMore.value) return;
    await readPages(1, more.value, pagesRead);
  }

  watch(
    options.firstPage,
    (first) => {
      generation += 1;
      const key = JSON.stringify(options.key());
      const again = first !== undefined && key === listKey ? pagesRead : 0;
      listKey = key;
      requested.value = undefined;
      loadingMore.value = false;
      pageError.value = "";
      lastListed.value = first?.items.length ?? 0;
      cursor.value = nextCursorOf(first?.completeness);
      if (again > 0 && cursor.value !== undefined) {
        void readPages(again, [], 0);
      } else {
        more.value = [];
        pagesRead = 0;
      }
    },
    { immediate: true },
  );

  return { more, hasMore, checkedNothing, loading, error, loadMore };
}
