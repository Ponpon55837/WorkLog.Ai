import { computed, onScopeDispose, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, type RouteLocationNormalized } from "vue-router";
import { useDraftsStore } from "../stores/drafts";
import { confirmAction } from "./useConfirm";
import { t } from "../i18n";

export interface DraftGuardOptions {
  /** The editor is open and holds something other than when it opened. */
  dirty: () => boolean;
  /** Closes the editor. While `busy`, it does what closing means during a save: nothing, or close once saved. */
  discard: () => void;
  /** A save is running: closing has nothing to ask. */
  busy: () => boolean;
  /**
   * For an editor that goes with its page: the query keys that say what the page is about. Without it the editor stays
   * open over another page, and a navigation asks nothing.
   */
  subject?: readonly string[];
}

/** True when there is nothing unsaved, or its user chose to give it up. */
export async function mayDiscard(dirty: boolean): Promise<boolean> {
  if (!dirty) return true;
  return confirmAction({
    title: t("presentation.discard"),
    message: t("presentation.discardText"),
    confirmLabel: t("presentation.discardButton"),
    cancelLabel: t("presentation.keepEditing"),
    danger: true,
  });
}

/** Whether the draft differs from what it held when its editor opened. */
export function useDraftBaseline(open: () => boolean, draft: () => unknown): () => boolean {
  const opened = ref("");
  watch(
    open,
    (value) => {
      if (value) opened.value = JSON.stringify(draft());
    },
    // After every watcher that fills the form for what was opened.
    { immediate: true, flush: "post" },
  );
  return () => open() && JSON.stringify(draft()) !== opened.value;
}

/**
 * The one guard of an editor: every way out of a changed draft asks first. `requestClose` is for the editor's own ways
 * to close and answers whether it closed; a reload, another page and another language are watched from here.
 */
export function useDraftGuard(options: DraftGuardOptions): { requestClose: () => Promise<boolean> } {
  const { discard, busy, subject } = options;
  const dirty = computed(options.dirty);

  async function requestClose(): Promise<boolean> {
    if (busy()) {
      discard();
      return false;
    }
    const confirmed = await mayDiscard(dirty.value);
    if (confirmed) discard();
    return confirmed;
  }

  async function mayLeave(): Promise<boolean> {
    if (!dirty.value) return true;
    const confirmed = await mayDiscard(true);
    if (confirmed) discard();
    return confirmed;
  }

  function warnBeforeUnload(event: BeforeUnloadEvent): void {
    event.preventDefault();
  }

  /** A change of address that keeps the page's subject (a filter written back, say) passes without asking. */
  function sameSubject(to: RouteLocationNormalized, from: RouteLocationNormalized): boolean {
    return (
      to.name === from.name &&
      to.params.tab === from.params.tab &&
      (subject ?? []).every((key) => to.query[key] === from.query[key])
    );
  }

  if (subject) {
    onBeforeRouteLeave(mayLeave);
    onBeforeRouteUpdate((to, from) => sameSubject(to, from) || mayLeave());
  }

  const unregister = useDraftsStore().register({ dirty: () => dirty.value, discard });
  // Only while there is something to lose: a page that always listens cannot be kept by the browser for going back.
  watch(
    dirty,
    (value, _previous, onCleanup) => {
      if (!value) return;
      window.addEventListener("beforeunload", warnBeforeUnload);
      onCleanup(() => window.removeEventListener("beforeunload", warnBeforeUnload));
    },
    { immediate: true },
  );
  onScopeDispose(unregister);

  return { requestClose };
}
