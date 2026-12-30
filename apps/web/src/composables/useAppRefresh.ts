import { useQueryCache, type QueryCache, type UseQueryEntry, type UseQueryEntryFilter } from "@pinia/colada";
import { getActivePinia } from "pinia";
import { watch } from "vue";
import { changedSince, EVENT_STREAM_RETRY_SECONDS, type ChangePosition } from "@work-intelligence/core";
import { queryKeys } from "../stores/query-keys";
import { useApi } from "./useApi";
import { listenForPositions, updateApiConnection, useApiConnection } from "./useApiConnection";

type Read = NonNullable<UseQueryEntry["pending"]>;

const RECONNECT_MS = EVENT_STREAM_RETRY_SECONDS * 1_000;
/**
 * A read older than this is taken for lost, as after the computer slept: the API client has no timeout of its own.
 * Sixty times the slowest read measured, 1.9 s with 100,000 Sessions while something was written every 300 ms.
 */
const LOST_READ_MS = 120_000;

/** Reads in flight that something changed under, each with the read owed after it. */
const owed = new WeakMap<Read, Promise<void>>();

async function settled(read: Read): Promise<void> {
  await read.refreshCall.catch(() => undefined);
}

/** Resolves when `read` has answered, or whatever took its place; an entry left without an answer stays stale. */
async function answered(cache: QueryCache, entry: UseQueryEntry, read: Read): Promise<void> {
  await settled(read);
  if (!read.abortController.signal.aborted) return;
  if (entry.pending) return answered(cache, entry, entry.pending);
  cache.invalidate(entry);
}

async function readNow(cache: QueryCache, entry: UseQueryEntry): Promise<void> {
  cache.invalidate(entry);
  if (!entry.active) return;
  void cache.fetch(entry).catch(() => undefined);
  if (entry.pending) await answered(cache, entry, entry.pending);
}

/** Lets `read` finish, then reads once more, unless a later read took its place or whoever cancelled it wants none. */
async function readAfter(cache: QueryCache, entry: UseQueryEntry, read: Read): Promise<void> {
  await settled(read);
  if (entry.pending) return answered(cache, entry, entry.pending);
  if (read.abortController.signal.aborted) cache.invalidate(entry);
  else await readNow(cache, entry);
}

function refreshEntry(cache: QueryCache, entry: UseQueryEntry): Promise<void> {
  const read = entry.pending;
  if (!read || Date.now() - read.when > LOST_READ_MS) return readNow(cache, entry);
  const again = owed.get(read) ?? readAfter(cache, entry, read);
  owed.set(read, again);
  return again;
}

/**
 * Something changed on the server: every matching query in use is read again, and the promise resolves when reads that
 * started after this call have answered. A read in flight is left to finish and is followed by one more, however often
 * this is called meanwhile; cancelling it would leave nothing on screen while changes come faster than an answer.
 * Failures stay on the entries. After a write of one's own use `invalidateQueries`, which does cancel.
 */
export async function refresh(filters: UseQueryEntryFilter = {}): Promise<void> {
  const pinia = getActivePinia();
  if (!pinia) return;
  const cache = useQueryCache(pinia);
  const reads = cache.getEntries(filters).map((entry) => {
    const read = refreshEntry(cache, entry);
    // One not in use is only marked stale, when a read of it on its way has ended; nobody waits for that.
    return entry.active ? read : undefined;
  });
  await Promise.all(reads);
}

/**
 * The refresh button: cancels and invalidates every query, asks the enabled and observed ones again, and rejects when
 * one of those reads fails.
 */
export async function invalidateActiveQueries(): Promise<void> {
  const pinia = getActivePinia();
  if (!pinia) return;
  const cache = useQueryCache(pinia);
  await cache.invalidateQueries();
  // Pinia Colada resolves even when a reload fails; the failure stays on the entry.
  const [failed] = cache.getEntries({ active: true, status: "error" });
  if (failed) throw failed.state.value.error;
}

/** Asks again the queries that failed; one already being asked again is waited for, and is over when that answers. */
async function retryFailedQueries(): Promise<void> {
  const pinia = getActivePinia();
  if (!pinia) return;
  const cache = useQueryCache(pinia);
  const retry = async (entry: UseQueryEntry): Promise<void> => {
    if (entry.pending) await settled(entry.pending);
    if (entry.state.value.status === "error" && !entry.pending) await readNow(cache, entry);
  };
  await Promise.all(cache.getEntries({ status: "error" }).map(retry));
}

/** The change stream in use; there is one, opened for the whole App. */
let source: EventSource | undefined;
/** Writes waiting for the server to announce them, each handed the read the announcement started. */
const awaitingChange = new Set<(read: Promise<void>) => void>();
/** Longer than the server's own poll for changes, so a write it announces only by that poll is still waited for. */
const ANNOUNCEMENT_TIMEOUT_MS = 3_000;

/**
 * Call before a write, and the returned function after it: the server announces the write and everything is read
 * again for that, so reading for the write as well would read twice. Answers false when no stream is open or
 * nothing was announced in time, and the caller then reads for itself.
 */
export function expectAnnouncedChange(): () => Promise<boolean> {
  if (!source || source.readyState !== EventSource.OPEN) return async () => false;
  let announced: (read: Promise<void>) => void = () => undefined;
  const read = new Promise<void>((resolve) => (announced = resolve));
  awaitingChange.add(announced);
  return async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, ANNOUNCEMENT_TIMEOUT_MS, false)));
    const inTime = await Promise.race([read.then(() => true), late]);
    clearTimeout(timer);
    awaitingChange.delete(announced);
    return inTime;
  };
}

export function startAppRefreshEvents(): () => void {
  let stopped = false;
  /** The stream has failed since it was last open: events may have been missed, and the failure was already told. */
  let interrupted = false;
  /** Of an interruption: nothing was asked again for it yet. */
  let missed = false;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  /**
   * From connecting until everything was read again: the positions of the answers not compared yet, and the one the
   * stream opened at. What changed between an answer and the opening was announced to nobody here.
   */
  let gap: { answers: ChangePosition[]; opened?: ChangePosition } | undefined;
  const { client } = useApi();
  const { isApiOffline } = useApiConnection();

  const stopWatchingConnection = watch(isApiOffline, (isOffline, wasOffline) => {
    if (!wasOffline || isOffline || document.visibilityState !== "visible") return;
    // One read that never reaches the API turns this on and off by itself. Asking everything again each time would
    // start the next turn, so past the one catch-up of an interruption only the reads that failed are asked.
    void (missed ? refresh() : retryFailedQueries());
    missed = false;
  });

  function closeGap(): void {
    if (!gap?.opened) return;
    const { answers, opened } = gap;
    const missedChange = answers.some((answer) => changedSince(answer, opened));
    gap = missedChange ? undefined : { answers: [], opened };
    if (missedChange) void refresh();
  }

  listenForPositions((position) => {
    gap?.answers.push(position);
    closeGap();
  });

  function onOpen(): void {
    // After an interruption everything is asked again in any case.
    if (interrupted) gap = undefined;
    // Coming back from offline already asks everything again, through the watcher above.
    const asksAgain = isApiOffline.value;
    missed = interrupted && asksAgain;
    updateApiConnection(true);
    if (interrupted && !asksAgain) void refresh();
    interrupted = false;
  }

  function onError(): void {
    if (!interrupted) {
      updateApiConnection(false);
      missed = true;
    }
    interrupted = true;
    // The browser reconnects a dropped stream by itself, but never one that was answered with an error.
    if (source?.readyState !== EventSource.CLOSED) return;
    source = undefined;
    clearTimeout(reconnect);
    reconnect = setTimeout(connect, RECONNECT_MS);
  }

  function connect(): void {
    if (stopped || source || document.visibilityState !== "visible") {
      return;
    }
    gap = { answers: [] };
    source = client.openChangeStream(
      () => {
        if (document.visibilityState === "visible") {
          const read = refresh();
          for (const announced of awaitingChange) announced(read);
          awaitingChange.clear();
        }
      },
      onOpen,
      () => document.visibilityState === "visible" && void refresh({ key: queryKeys.agentReads.all }),
      (position) => {
        if (gap) gap.opened = position;
        closeGap();
      },
    );
    source.addEventListener("error", onError);
  }

  function disconnect(): void {
    clearTimeout(reconnect);
    source?.close();
    source = undefined;
    gap = undefined;
    interrupted = false;
    missed = false;
  }

  function onVisibilityChange(): void {
    if (document.visibilityState === "visible") {
      connect();
      // The stream is closed while hidden, so catch up immediately when the tab returns.
      void refresh();
      return;
    }
    disconnect();
  }

  document.addEventListener("visibilitychange", onVisibilityChange);
  connect();

  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", onVisibilityChange);
    stopWatchingConnection();
    listenForPositions(undefined);
    disconnect();
  };
}
