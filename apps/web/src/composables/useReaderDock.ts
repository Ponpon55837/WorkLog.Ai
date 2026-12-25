import { shallowRef, type ShallowRef } from "vue";

const dock = shallowRef<HTMLElement | null>(null);

/** Where the page on screen shows a record beside its list; null while the record opens over the page. */
export function useReaderDock(): ShallowRef<HTMLElement | null> {
  return dock;
}
