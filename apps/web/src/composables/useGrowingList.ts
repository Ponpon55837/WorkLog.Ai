import type { EntryKey } from "@pinia/colada";
import { computed, nextTick, ref, watch } from "vue";
import type { Completeness, PageInfo } from "@work-intelligence/core";
import { nextCursorOf } from "./useCursorPages";
import type { QueryCodec } from "./useRouteQuery";
import { useQuery } from "./useStoreQuery";

/** How many rows a list starts with, and how many more each "load more" asks for. */
export const LIST_BATCH = 50;
/** The most rows a list grows to; past it the filters are the way on. */
export const LIST_LIMIT = 500;
/** The most rows every list route answers with in one page. */
const LARGEST_PAGE = 100;
/** The most rows a list read by its cursor answers with. */
const LARGEST_CURSOR_PAGE = 200;

type Paged = { items: { id: string }[]; pageInfo: Pick<PageInfo, "total" | "totalPages"> };

/** What the foot of such a list shows. */
export interface ListFoot {
  shown: number;
  /** Unset while it is still being counted. */
  total?: number;
  hasMore: boolean;
  /** The list is as long as it gets, and there is more. */
  capped: boolean;
  loading: boolean;
  /** The next rows could not be read; the ones before stay. */
  failed: boolean;
}

function isPaged(answer: unknown): answer is Paged {
  return typeof answer === "object" && answer !== null && "items" in answer && "pageInfo" in answer;
}

/**
 * The first so many rows of a list the server cuts into numbered pages, as one answer. A record that moves to the next
 * page while the pages are read is kept once; the change that moved it brings another read. An answer that is no list
 * (an untracked project) is handed on as it is. `join` merges what else the pages carry.
 * @internal test-only
 */
export async function readFirstRows<Result>(
  rows: number,
  readPage: (page: number, pageSize: number) => Promise<Result>,
  join?: (pages: Result[]) => Partial<Result>,
): Promise<Result> {
  const pageSize = Math.min(rows, LARGEST_PAGE);
  const first = await readPage(1, pageSize);
  if (!isPaged(first)) return first;
  // Past its last page the server answers with the last one again.
  const last = Math.min(Math.ceil(rows / pageSize), first.pageInfo.totalPages ?? 1);
  const later = await Promise.all(Array.from({ length: Math.max(0, last - 1) }, (_, at) => readPage(at + 2, pageSize)));
  const pages = [first, ...later];
  const unlisted = pages.find((page) => !isPaged(page));
  if (unlisted) return unlisted;
  const byId = new Map(pages.flatMap((page) => (isPaged(page) ? page.items : [])).map((item) => [item.id, item]));
  return { ...first, ...join?.(pages), items: [...byId.values()].slice(0, rows) };
}

/**
 * `readFirstRows` for a list the server continues from a cursor: each page starts after the last row of the one before.
 * The total and what else frames the list come with its first page.
 */
export async function readFirstRowsByCursor<Page extends { items: { id: string }[]; completeness: Completeness }>(
  rows: number,
  readPage: (cursor: string | undefined, limit: number) => Promise<Page>,
): Promise<Page> {
  const first = await readPage(undefined, Math.min(rows, LARGEST_CURSOR_PAGE));
  const byId = new Map(first.items.map((item) => [item.id, item]));
  let cursor = nextCursorOf(first.completeness);
  while (cursor && byId.size < rows) {
    const page = await readPage(cursor, Math.min(rows - byId.size, LARGEST_CURSOR_PAGE));
    for (const item of page.items) byId.set(item.id, item);
    const next = nextCursorOf(page.completeness);
    cursor = next === cursor ? undefined : next;
  }
  return { ...first, items: [...byId.values()] };
}

/** How long a list is, for the address: a reload or a shared link shows as much of it. */
export function rowsQuery(): QueryCodec<number> {
  return {
    defaultValue: LIST_BATCH,
    parse: (raw) => {
      const rows = /^\d+$/.test(raw) ? Number(raw) : 0;
      return rows > 0 && rows <= LIST_LIMIT && rows % LIST_BATCH === 0 ? rows : undefined;
    },
    serialize: String,
  };
}

type ListRead<Result> =
  | {
      read: (page: number, pageSize: number, signal: AbortSignal) => Promise<Result>;
      join?: (pages: Result[]) => Partial<Result>;
    }
  /** Reads the first so many rows by itself, for a list without numbered pages. */
  | { readRows: (rows: number, signal: AbortSignal) => Promise<Result> };

/**
 * A list that grows by "load more". It is always read as its first so many rows, so what is on screen is one state of
 * it: a change anywhere reads that length again. Another key (a filter) is another list and starts at its first batch;
 * the rows of the one before stay until it answers. Call it in a store setup.
 */
export function useGrowingList<Result>(
  options: {
    /** Names the list and everything it is narrowed to. */
    key: () => EntryKey;
    enabled: () => boolean;
  } & ListRead<Result>,
) {
  const rows = ref(LIST_BATCH);
  /** The same for any length, so that more rows are not another list. */
  const listId = computed(() => JSON.stringify(options.key()));
  const query = useQuery<Result>({
    key: () => [...options.key(), { rows: rows.value }],
    enabled: options.enabled,
    query: ({ signal }) =>
      "readRows" in options
        ? options.readRows(rows.value, signal)
        : readFirstRows(rows.value, (page, pageSize) => options.read(page, pageSize, signal), options.join),
  });
  /** The last answer, and what it was asked for. */
  const held = computed<{ listId: string; rows: number; data: Result } | undefined>((previous) =>
    query.data.value === undefined
      ? previous
      : { listId: listId.value, rows: rows.value, data: query.data.value as Result },
  );
  const data = computed(() => held.value?.data);
  /** What is on screen answers what is asked for now, though maybe not its full length yet. */
  const settled = computed(() => held.value !== undefined && held.value.listId === listId.value);
  const growing = computed(() => settled.value && rows.value > (held.value?.rows ?? 0));
  const error = computed(() => (growing.value ? null : query.error.value));
  const loading = computed(() => query.isLoading.value);
  const foot = computed<ListFoot>(() => {
    const answer = isPaged(data.value) ? data.value : undefined;
    const shown = answer?.items.length ?? 0;
    const total = answer?.pageInfo.total;
    const read = held.value?.rows ?? 0;
    const beyond = total === undefined ? read > 0 && shown >= read : shown < total;
    return {
      shown,
      total,
      hasMore: beyond && read < LIST_LIMIT,
      capped: beyond && read >= LIST_LIMIT,
      loading: growing.value && !query.error.value,
      failed: growing.value && Boolean(query.error.value),
    };
  });

  // In the same tick, so the new list is never asked for at the old length. A list not shown yet takes its filters and
  // its length from the address together.
  watch(
    listId,
    () => {
      if (options.enabled()) rows.value = LIST_BATCH;
    },
    { flush: "sync" },
  );

  /** Reads the list again: also the way to retry it. The query keeps a failure for the view. */
  async function reload(): Promise<void> {
    await query.refetch().catch(() => undefined);
  }

  /** Asks for one batch more, or again for the rows that could not be read. */
  async function loadMore(): Promise<void> {
    if (foot.value.failed) return reload();
    if (foot.value.loading || !foot.value.hasMore) return;
    rows.value = Math.min(rows.value + LIST_BATCH, LIST_LIMIT);
    await nextTick();
    await query.refresh().catch(() => undefined);
  }

  return { rows, listId, data, settled, loading, error, foot, reload, loadMore };
}
