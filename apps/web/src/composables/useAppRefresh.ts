import { useQueryCache } from "@pinia/colada";
import { getActivePinia } from "pinia";
import { watch } from "vue";
import { EVENT_STREAM_RETRY_SECONDS } from "@work-intelligence/core";
import { queryKeys } from "../stores/query-keys";
import { useApi } from "./useApi";
import { updateApiConnection, useApiConnection } from "./useApiConnection";

const RECONNECT_MS = EVENT_STREAM_RETRY_SECONDS * 1_000;

/** Invalidates every query, asks the enabled and observed ones again, and rejects when one of those reads fails. */
export async function invalidateActiveQueries(): Promise<void> {
  const pinia = getActivePinia();
  if (!pinia) return;
  const cache = useQueryCache(pinia);
  await cache.invalidateQueries();
  // Pinia Colada resolves even when a reload fails; the failure stays on the entry.
  const [failed] = cache.getEntries({ active: true, status: "error" });
  if (failed) throw failed.state.value.error;
}

export function invalidateAgentReadQueries(): void {
  const pinia = getActivePinia();
  if (pinia) {
    void useQueryCache(pinia)
      .invalidateQueries({ key: queryKeys.agentReads.all })
      .catch(() => undefined);
  }
}

export function startAppRefreshEvents(): () => void {
  let source: EventSource | undefined;
  let stopped = false;
  /** The stream has failed since it was last open: events may have been missed, and the failure was already told. */
  let interrupted = false;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  const { client } = useApi();
  const { isApiOffline } = useApiConnection();

  function invalidate(): void {
    void invalidateActiveQueries().catch(() => undefined);
  }

  const stopWatchingConnection = watch(isApiOffline, (isOffline, wasOffline) => {
    if (wasOffline && !isOffline && document.visibilityState === "visible") {
      invalidate();
    }
  });

  function onOpen(): void {
    // Coming back from offline already asks everything again, through the watcher above.
    const asksAgain = isApiOffline.value;
    updateApiConnection(true);
    if (interrupted && !asksAgain) invalidate();
    interrupted = false;
  }

  function onError(): void {
    if (!interrupted) updateApiConnection(false);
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
    source = client.openChangeStream(
      () => {
        if (document.visibilityState === "visible") {
          invalidate();
        }
      },
      onOpen,
      () => document.visibilityState === "visible" && invalidateAgentReadQueries(),
    );
    source.addEventListener("error", onError);
  }

  function disconnect(): void {
    clearTimeout(reconnect);
    source?.close();
    source = undefined;
    interrupted = false;
  }

  function onVisibilityChange(): void {
    if (document.visibilityState === "visible") {
      connect();
      // The stream is closed while hidden, so catch up immediately when the tab returns.
      invalidate();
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
    disconnect();
  };
}
