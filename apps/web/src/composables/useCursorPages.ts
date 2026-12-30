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
  /** Resolves when the newest first page of now, or a later one, was read back or could not be. */
  settled(): Promise<void>;
}

/** What one page request came to; `error` is empty when it was cancelled. */
type PageRead<Page> = { page: Page } | { error: string };
/** The pages after a first page, and the last cursor they were asked for with. */
type PagesRead<Page> = { read: Page[]; sent: string | undefined } | { error: string };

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
 * One that arrives during that reading waits for it to end, shown or refused, and is then read back itself: changes
 * that keep coming never keep the list from being shown. A list whose cursors are bound to the data revision (the
 * waiting list, the lists of a report) is refused its later pages by every write, so while writes do not stop it keeps
 * what was shown.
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
  /** The first page being read back from, and when that ends. */
  let reading: { head: Page; ended: Promise<void> } | undefined;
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

  /** The page after `sent`. */
  async function readPage(sent: string): Promise<PageRead<Page>> {
    try {
      requested.value = sent;
      await nextTick();
      const { status, data } = await pageQuery.refetch(true);
      if (status !== "success") return { error: "" };
      return "message" in data ? { error: data.message } : { page: data };
    } catch (failure) {
      return { error: useApi().isAbortError(failure) ? "" : options.failureMessage() };
    }
  }

  /**
   * Shows `read` after `head`. The server writes a cursor only past the position it was sent; a cursor sent back
   * unchanged (`sent`) is a broken reader, and the list shows its failure message instead of offering it again.
   */
  function show(head: Page | undefined, read: Page[], sent?: string): void {
    first.value = head;
    pages.value = read;
    const next = nextCursorOf((read.at(-1) ?? head)?.completeness);
    const stuck = next !== undefined && next === sent;
    cursor.value = stuck ? undefined : next;
    if (stuck) pageError.value = options.failureMessage();
  }

  /** The pages after `head` up to `target` items. */
  async function readPagesAfter(head: Page): Promise<PagesRead<Page>> {
    const started = generation;
    const read: Page[] = [];
    let count = head.items.length;
    let next = nextCursorOf(head.completeness);
    let sent: string | undefined;
    while (next !== undefined && next !== sent && count < target) {
      sent = next;
      const answer = await readPage(sent);
      if ("error" in answer) return answer;
      if (started !== generation) return { error: "" };
      read.push(answer.page);
      count += answer.page.items.length;
      next = nextCursorOf(answer.page.completeness);
    }
    return { read, sent };
  }

  /** Shows `head` with the pages after it, all at once, then does the same for a newer first page that arrived on the way. */
  async function readBack(head: Page): Promise<void> {
    const started = generation;
    pageError.value = "";
    const answer = await readPagesAfter(head);
    if (started !== generation) return;
    reading = undefined;
    loadingMore.value &&= "error" in answer;
    if ("read" in answer) show(head, answer.read, answer.sent);
    // Whatever stopped this reading, a newer first page is another try, so nothing is said of it.
    if (newer.value && newer.value !== head) return startReading(newer.value);
    loadingMore.value = false;
    if ("error" in answer) pageError.value = answer.error;
    else newer.value = undefined;
  }

  function startReading(head: Page): void {
    reading = { head, ended: readBack(head) };
  }

  async function settled(): Promise<void> {
    const newest = newer.value;
    const current = reading;
    await current?.ended;
    // The reading that ended was of an older first page: the one after it is of the newest.
    if (current && current.head !== newest) await reading?.ended;
  }

  /** Reads the next page once, or what a newer first page still lacks. */
  async function loadMore(): Promise<void> {
    if (loadingMore.value || !hasMore.value) return;
    loadingMore.value = true;
    if (newer.value) {
      target = Math.max(target, items.value.length + 1);
      if (!reading) startReading(newer.value);
      return settled();
    }
    const started = generation;
    const sent = cursor.value!;
    pageError.value = "";
    const answer = await readPage(sent);
    // A newer first page took over; its reading answers this.
    if (started !== generation) return settled();
    if ("page" in answer) show(first.value, [...pages.value, answer.page], sent);
    else pageError.value = answer.error;
    loadingMore.value = false;
  }

  watch(
    options.firstPage,
    (head) => {
      const key = JSON.stringify(options.key());
      const keeps = key === heldKey && (pages.value.length > 0 || loadingMore.value);
      heldKey = key;
      if (keeps && head) {
        // A page asked for and not yet read is one more than is shown.
        if (!newer.value) target = items.value.length + (loadingMore.value ? 1 : 0);
        newer.value = head;
        if (reading) return;
      }
      generation += 1;
      requested.value = undefined;
      pageError.value = "";
      if (keeps && head) return startReading(head);
      reading = undefined;
      loadingMore.value = false;
      newer.value = undefined;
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
    settled,
  };
}
