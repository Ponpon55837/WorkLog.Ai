import { defineStore } from "pinia";
import { computed, shallowReactive } from "vue";

/** An editor that is on the page: whether it holds text not saved yet, and how to give that up. */
export interface Draft {
  dirty: () => boolean;
  discard: () => void;
}

/** Every editor registers itself (`useDraftGuard`), for what would drop them all at once: another language remounts the pages. */
export const useDraftsStore = defineStore("drafts", () => {
  const editors = shallowReactive(new Set<Draft>());
  const unsaved = computed(() => [...editors].some((draft) => draft.dirty()));

  function register(draft: Draft): () => void {
    editors.add(draft);
    return () => void editors.delete(draft);
  }

  function discardAll(): void {
    for (const draft of [...editors]) if (draft.dirty()) draft.discard();
  }

  function $reset(): void {
    editors.clear();
  }

  return { unsaved, register, discardAll, $reset };
});
