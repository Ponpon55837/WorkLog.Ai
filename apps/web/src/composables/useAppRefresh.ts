import { useQueryCache } from "@pinia/colada";
import { getActivePinia } from "pinia";
import { watch } from "vue";
import { queryKeys } from "../stores/query-keys";
import { useApi } from "./useApi";
import { updateApiConnection, useApiConnection } from "./useApiConnection";

/** How long after the server refused the change stream another one is opened. */
const RECONNECT_DELAY_MS = 5_000;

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
  let retry: ReturnType<typeof setTimeout> | undefined;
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

  function disconnect(): void {
    clearTimeout(retry);
    source?.close();
    source = undefined;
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
      () => updateApiConnection(true),
      () => document.visibilityState === "visible" && invalidateAgentReadQueries(),
    );
    const opened = source;
    opened.addEventListener("error", () => {
      updateApiConnection(false);
      // A lost connection is retried by the browser; an answer that was not the stream closes it for good.
      if (opened === source && opened.readyState === EventSource.CLOSED) {
        disconnect();
        retry = setTimeout(connect, RECONNECT_DELAY_MS);
      }
    });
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
