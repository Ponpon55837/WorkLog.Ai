import { nextTick, onBeforeUnmount, watch } from "vue";
import { useSessionsStore } from "../stores/sessions";
import { useMediaQuery } from "./useMediaQuery";

/**
 * Beside a wide Session list, the first row is read without being chosen: each time the list becomes another list
 * (`listKey`), unless a chosen Session is open or the one the address named could not be opened. Closing it leaves the
 * reader empty until the list changes again.
 */
export function watchListPreview(options: {
  /** False while the page shows something other than this list. */
  active: () => boolean;
  /** Names the list on screen; null while it is loading. */
  listKey: () => string | null;
  firstId: () => string | undefined;
}): void {
  const sessionsStore = useSessionsStore();
  const wide = useMediaQuery("(min-width: 768px)");
  let seen: string | null = null;

  function dismiss(): void {
    seen = null;
    sessionsStore.previewDeclined = false;
    sessionsStore.dropPreview();
  }

  function preview(): void {
    const key = options.listKey();
    if (!wide.value || !options.active()) return dismiss();
    if (key === null) return;
    const id = options.firstId();
    if (!id) return dismiss();
    if (key === seen) return;
    const arriving = seen === null;
    seen = key;
    if (sessionsStore.refusal) {
      if (arriving) return;
      sessionsStore.refusal = "";
    }
    if (sessionsStore.previewDeclined) {
      sessionsStore.previewDeclined = false;
      return;
    }
    if (sessionsStore.turnedBack) {
      sessionsStore.turnedBack = false;
      return;
    }
    const chosen = sessionsStore.selectedDetail !== null && !sessionsStore.previewing;
    // A link names its Session in the address before that Session has loaded.
    if (!chosen && !new URLSearchParams(window.location.search).has("session"))
      void sessionsStore.openListedSession(id, { preview: true });
  }

  watch([options.active, options.listKey, () => Boolean(options.firstId()), wide], preview, { immediate: true });
  // Closing returns to the row of the record that was read, which previous and next may have moved from the one opened.
  watch(
    () => sessionsStore.selectedDetail?.session.id,
    async (id, previous) => {
      if (id || !previous) return;
      await nextTick();
      const active = document.activeElement;
      if (active === document.body || active?.closest("[data-session-id]"))
        document.querySelector<HTMLElement>(`[data-session-id="${previous}"] button`)?.focus();
    },
  );
  onBeforeUnmount(dismiss);
}

/** Opens a row the reader chose, and moves the keyboard to the record. */
export async function openBesideList(sessionId: string): Promise<void> {
  const sessionsStore = useSessionsStore();
  const focusRecord = (): void => document.querySelector<HTMLElement>(".ui-side-panel--in-page")?.focus();
  // Already beside the list (previewed): the keyboard goes there at once, so Esc typed straight after is heard.
  if (sessionsStore.selectedDetail?.session.id === sessionId) focusRecord();
  if ((await sessionsStore.openListedSession(sessionId)) !== "shown") return;
  await nextTick();
  focusRecord();
}
