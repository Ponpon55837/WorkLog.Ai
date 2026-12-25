import { shallowRef, type ShallowRef } from "vue";

const dock = shallowRef<HTMLElement | null>(null);

/** The row of the page on screen where an open record stands beside its list; null while it opens over the page. */
export function useReaderDock(): ShallowRef<HTMLElement | null> {
  return dock;
}
