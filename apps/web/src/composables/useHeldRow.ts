import { onBeforeUpdate, onUpdated, type Ref } from "vue";

/** A browser may place a row between two pixels, so a smaller difference is rounding, not a move. */
const ROUNDING = 1;

/**
 * Keeps the first row in view where it is when an update adds or removes rows above it. Browsers do this themselves,
 * but WebKit leaves it out now and then. Where the browser has already done it, nothing is left to move.
 */
export function useHeldRow(list: Readonly<Ref<HTMLElement | null>>, scrollerSelector: string): void {
  let held: { row: HTMLElement; scroller: HTMLElement; top: number } | undefined;

  onBeforeUpdate(() => {
    held = undefined;
    const scroller = list.value?.closest<HTMLElement>(scrollerSelector);
    // A list at its start shows what is new instead of holding on to a row.
    if (!list.value || !scroller?.scrollTop) return;
    const edge = scroller.getBoundingClientRect().top;
    for (const row of list.value.querySelectorAll<HTMLElement>("[data-row]")) {
      const { top } = row.getBoundingClientRect();
      if (top < edge) continue;
      held = { row, scroller, top };
      return;
    }
  });

  onUpdated(() => {
    if (!held?.row.isConnected) return;
    const moved = held.row.getBoundingClientRect().top - held.top;
    if (Math.abs(moved) >= ROUNDING) held.scroller.scrollTop += moved;
  });
}
