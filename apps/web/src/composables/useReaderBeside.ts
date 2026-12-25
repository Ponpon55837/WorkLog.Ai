import { computed, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from "vue";

/** The reader width where the Workbench puts the side column beside the record. */
const SIDE_COLUMN_WIDTH = 900;

/** The element in the side column that takes the reader's tools, while the reader is wide enough to have that column. */
export function useReaderBeside(slot: Readonly<Ref<HTMLElement | null>>): ComputedRef<HTMLElement | null> {
  const beside = ref(false);
  let observer: ResizeObserver | undefined;

  watch(
    slot,
    (element) => {
      observer?.disconnect();
      const reader = element?.closest<HTMLElement>(".workbench__reader");
      if (!reader || typeof ResizeObserver === "undefined") return;
      // Hidden under a docked Session the reader measures nothing: the tools stay where they were.
      observer = new ResizeObserver(() => {
        if (reader.clientWidth > 0) beside.value = reader.clientWidth >= SIDE_COLUMN_WIDTH;
      });
      observer.observe(reader);
    },
    { flush: "post" },
  );

  onBeforeUnmount(() => observer?.disconnect());

  return computed(() => (beside.value ? slot.value : null));
}
