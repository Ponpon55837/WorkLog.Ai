import type { EntryKey } from "@pinia/colada";
import { computed, nextTick, ref, shallowRef, watch, type ComputedRef, type Ref } from "vue";
import type { Completeness } from "@work-intelligence/core";
import { useApi } from "./useApi";
import { useQuery } from "./useStoreQuery";

export interface CursorPage<Item> {
  items: Item[];
  completeness: Completeness;
}

export interface CursorPages<Item, Page extends CursorPage<Item> = CursorPage<Item>> {
  /** The first page the later ones follow: `firstPage`, except while a newer one of the same key is being read back. */
  first: Ref<Page | undefined>;
  /** The pages after the first, in order. */
  pages: Ref<Page[]>;
  /** The last page read: a total it carries is the newest count of the list on show. */
  latest: ComputedRef<Page | undefined>;
  /** The items of `first` and `pages`: what the list shows. A newer first page joins them with the pages read after it. */
  items: ComputedRef<Item[]>;
  hasMore: ComputedRef<boolean>;
  /** The last page read (the first page, before any "load more") listed no rows and has a cursor: the rows the server checked held nothing to list, and the same "load more" continues. */
  checkedNothing: ComputedRef<boolean>;
  loading: ComputedRef<boolean>;
  error: ComputedRef<string>;
  loadMore(): Promise<void>;
  /** Resolves when no newer first page is being read back. */
  settled(): Promise<void>;
}

export function nextCursorOf(completeness: Completeness | undefined): string | undefined {
  return completeness && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

/**
 * "Load more" for a list whose first page comes from its own query. Later pages are read by cursor through a page
 * query that only runs on request, and appended; a first page under another key (another filter or record) starts over.
 * One action of the person is one request: the server bounds the work of a request (rows listed and candidates
 * examined), so a page may list nothing and still carry a cursor; the list then says so and the next action continues
 * from there. The cursor moves only when a response arrives, so a request aborted in flight leaves it where it was and
 * the next action sends it again.
 *
 * A new first page of the same key (a refresh or the server's change event) keeps the place: the pages after it are
 * read again from it, one request each (a page holds at most the server's limit), until as many items are read as were
 * shown, and what was shown stays until all of them arrived. A "load more" meanwhile asks for one item more than that.
 */
export function useCursorPages<Item, Page extends CursorPage<Item> = CursorPage<Item>>(options: {
  /** The first page's query key; the page query adds its cursor to it. */
  key: () => EntryKey;
  firstPage: () => Page | undefined;
  loadPage: (cursor: string, signal: AbortSignal) => Promise<Page | { message: string }>;
  failureMessage: () => string;
}): CursorPages<Item, Page> {
  const first = shallowRef<Page | undefined>();
  const pages = ref<Page[]>([]) as Ref<Page[]>;
  const cursor = ref<string | undefined>();
  const requested = ref<string | undefined>();
  /** A newer first page of the same key, until the pages after it are read. */
  const newer = shallowRef<Page | undefined>();
  const loadingMore = ref(false);
  const pageError = ref("");
  let generation = 0;
  let heldKey = "";
  /** How many items reading back reads up to, the first page's among them. */
  let target = 0;
  let reading: Promise<void> | undefined;
  const pageQuery = useQuery<Page | { message: string }>({
    key: () => [...options.key(), "page", requested.value ?? "none"],
    enabled: false,
    query: ({ signal }) => {
      if (!requested.value) throw new Error("A cursor is required before loading another page.");
      return options.loadPage(requested.value, signal);
    },
  });
  const items = computed(() => [...(first.value?.items ?? []), ...pages.value.flatMap((page) => page.items)]);
  const latest = computed(() => pages.value.at(-1) ?? first.value);
  const hasMore = computed(() => Boolean(cursor.value) || (newer.value !== undefined && pageError.value !== ""));
  const checkedNothing = computed(() => Boolean(cursor.value) && !newer.value && latest.value?.items.length === 0);
  const loading = computed(() => loadingMore.value);
  const error = computed(() => pageError.value);

  /** The page after `sent`, or nothing when it failed or what asked for it is gone; the failure is the list's error. */
  async function readPage(sent: string, started: number): Promise<Page | undefined> {
    pageError.value = "";
    try {
      requested.value = sent;
      await nextTick();
      const response = await pageQuery.refetch(true);
      if (started !== generation || response.status !== "success") return undefined;
      if (!("message" in response.data)) return response.data;
      pageError.value = response.data.message;
    } catch (failure) {
      if (started === generation && !useApi().isAbortError(failure)) pageError.value = options.failureMessage();
    }
    return undefined;
  }

  /**
   * Shows `read` after `head`. The server writes a cursor only past the position it was sent; a cursor sent back
   * unchanged (`sent`) is a broken reader, and the list shows its failure message instead of offering it again.
   */
  function show(head: Page | undefined, read: Page[], sent?: string): void {
    first.value = head;
    pages.value = read;
    newer.value = undefined;
    const next = nextCursorOf((read.at(-1) ?? head)?.completeness);
    const stuck = next !== undefined && next === sent;
    cursor.value = stuck ? undefined : next;
    if (stuck) pageError.value = options.failureMessage();
  }

  /** Reads the pages after `head` up to `target` items and shows them all at once. */
  async function readBack(head: Page, started: number): Promise<void> {
    const read: Page[] = [];
    let count = head.items.length;
    let next = nextCursorOf(head.completeness);
    let sent: string | undefined;
    while (next !== undefined && next !== sent && count < target) {
      sent = next;
      const page = await readPage(sent, started);
      if (!page) return;
      read.push(page);
      count += page.items.length;
      next = nextCursorOf(page.completeness);
    }
    show(head, read, sent);
  }

  function startReading(head: Page): Promise<void> {
    const started = generation;
    reading = readBack(head, started).finally(() => {
      if (started !== generation) return reading;
      loadingMore.value = false;
      reading = undefined;
    });
    return reading;
  }

  /** Reads the next page once, or what a newer first page still lacks. */
  async function loadMore(): Promise<void> {
    if (loadingMore.value || !hasMore.value) return;
    loadingMore.value = true;
    if (newer.value) {
      target = Math.max(target, items.value.length + 1);
      return reading ?? startReading(newer.value);
    }
    const started = generation;
    const sent = cursor.value!;
    const page = await readPage(sent, started);
    // A newer first page took over; its reading answers this.
    if (started !== generation) return reading;
    if (page) show(first.value, [...pages.value, page], sent);
    loadingMore.value = false;
  }

  watch(
    options.firstPage,
    (head) => {
      const key = JSON.stringify(options.key());
      const keeps = key === heldKey && (pages.value.length > 0 || loadingMore.value);
      heldKey = key;
      generation += 1;
      requested.value = undefined;
      pageError.value = "";
      if (keeps && head) {
        // A page asked for and not yet read is one more than is shown.
        if (!newer.value) target = items.value.length + (loadingMore.value ? 1 : 0);
        newer.value = head;
        void startReading(head);
        return;
      }
      reading = undefined;
      loadingMore.value = false;
      show(head, []);
    },
    // A later flush would leave the rows of the filter before for whoever sets one and reads the list in the same tick.
    { immediate: true, flush: "sync" },
  );

  return {
    first,
    pages,
    latest,
    items,
    hasMore,
    checkedNothing,
    loading,
    error,
    loadMore,
    settled: async () => reading,
  };
}
