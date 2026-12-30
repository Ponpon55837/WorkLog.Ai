import { onBeforeUnmount, watch, type Ref, type WatchSource } from "vue";

/**
 * A filter change applies at once and a search once typing stops; both start the list over at its first rows. A length
 * that arrives with them (back/forward) is kept and applies them at once.
 */
export function useListReload(options: {
  load: () => unknown;
  /** How many rows the list shows. */
  rows: Ref<number>;
  filters: WatchSource[];
  search?: Ref<string>;
  debounceMs?: number;
}): { reloadNow: () => void } {
  let timer: number | undefined;

  function cancelPending(): void {
    window.clearTimeout(timer);
    timer = undefined;
  }

  function loadNow(): void {
    cancelPending();
    void options.load();
  }

  const { rows, search } = options;
  const sources: WatchSource[] = [...options.filters, ...(search ? [search] : []), rows];

  watch(sources, (next, previous) => {
    const changed = (index: number): boolean => next[index] !== previous[index];
    const rowsIndex = sources.length - 1;
    const filtersChanged = options.filters.some((_, index) => changed(index));
    const searchChanged = search !== undefined && changed(rowsIndex - 1);

    if (searchChanged && changed(rowsIndex)) {
      const length = rows.value;
      loadNow();
      rows.value = length;
    } else if (filtersChanged) {
      loadNow();
    } else if (searchChanged) {
      cancelPending();
      timer = window.setTimeout(loadNow, options.debounceMs ?? 300);
    }
  });

  onBeforeUnmount(cancelPending);

  return { reloadNow: loadNow };
}
