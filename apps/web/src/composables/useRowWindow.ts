import { computed, nextTick, onBeforeUnmount, shallowRef, triggerRef, watch, type Ref } from "vue";
import {
  heldScrollTop,
  rowAt,
  rowKeys,
  rowLayout,
  spacerShift,
  type RowKey,
  type RowLayout,
} from "../utils/row-layout";

/** A browser may keep a scroll position in whole pixels, so a smaller difference is rounding, not a scroll. */
const SCROLL_ROUNDING = 1;

/** Scroll events come every frame, so this long without one means that the scroll is over. */
const SCROLL_END_MS = 150;

type RowWindowOptions<T> = {
  viewport: Readonly<Ref<HTMLElement | null>>;
  viewportHeight: Readonly<Ref<number>>;
  enabled: () => boolean;
  items: () => readonly T[];
  itemKey: () => ((item: T) => RowKey) | undefined;
  /** A new value is another list, which starts at its top. */
  listId: () => string | undefined;
  estimatedHeight: () => number;
  overscan: () => number;
};

/**
 * Which rows of a long list to draw, and where. This owns the scroll position: the first row in view stays where it is
 * when a height or the items change, so the browser's own scroll anchoring must be off on the viewport.
 */
export function useRowWindow<T>(options: RowWindowOptions<T>) {
  const { viewport, viewportHeight, enabled, items } = options;
  const scrollTop = shallowRef(0);
  /**
   * How far `scrollTop` is ahead of the element's own. Writing the element's would stop a wheel scroll that WebKit is
   * still animating, so until the scroll is over the spacers take up the difference.
   */
  const shift = shallowRef(0);
  const heights = shallowRef(new Map<RowKey, number>());
  let scrollEnd: ReturnType<typeof setTimeout> | undefined;
  const elements = new Map<RowKey, HTMLElement>();
  const keyOfElement = new WeakMap<Element, RowKey>();
  // Read from the observer and never while Vue patches: a layout in the middle of a patch cuts the scroll position to
  // the rows drawn so far. The box size, unlike a bounding rectangle, also ignores the scale of an opening dialog.
  const heightObserver = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);

  const keys = computed(() => rowKeys(items(), options.itemKey()));
  const layout = computed(() => rowLayout(keys.value, heights.value, options.estimatedHeight()));
  const totalHeight = computed(() => layout.value.offsets.at(-1)!);
  const isEmpty = computed(() => !enabled() || items().length === 0);
  const startIndex = computed(() =>
    isEmpty.value ? 0 : Math.max(0, rowAt(layout.value, scrollTop.value) - options.overscan()),
  );
  const endIndex = computed(() =>
    isEmpty.value
      ? 0
      : Math.min(items().length, rowAt(layout.value, scrollTop.value + viewportHeight.value) + options.overscan() + 1),
  );
  const visibleRows = computed(() =>
    items()
      .slice(startIndex.value, endIndex.value)
      .map((item, offset) => {
        const index = startIndex.value + offset;
        return { index, key: keys.value[index]!, item };
      }),
  );
  const topSpacerHeight = computed(() => layout.value.offsets[startIndex.value]! - shift.value);
  const bottomSpacerHeight = computed(() => totalHeight.value - layout.value.offsets[endIndex.value]! + shift.value);

  function measure(entries: readonly ResizeObserverEntry[]): void {
    let changed = false;
    for (const entry of entries) {
      const key = keyOfElement.get(entry.target);
      const height = entry.borderBoxSize[0]?.blockSize ?? 0;
      // A hidden list reports 0 for every row.
      if (key === undefined || height === 0 || heights.value.get(key) === height) continue;
      heights.value.set(key, height);
      changed = true;
    }
    if (changed) triggerRef(heights);
  }

  /** Vue calls this on every render: only a new element is observed, because observing one again reports it again. */
  function setRowElement(key: RowKey, element: unknown): void {
    const previous = elements.get(key);
    if (previous === element) return;
    if (previous) {
      heightObserver?.unobserve(previous);
      elements.delete(key);
    }
    if (!(element instanceof HTMLElement)) return;
    elements.set(key, element);
    keyOfElement.set(element, key);
    heightObserver?.observe(element);
  }

  /** Whether the element is at its end only because the rows drawn are not yet as high as `placed` says. */
  function isCut(element: HTMLElement, placed: RowLayout): boolean {
    const end = placed.offsets.at(-1)! - element.clientHeight;
    const drawnEnd = element.scrollHeight - element.clientHeight;
    return (
      element.scrollTop > drawnEnd - SCROLL_ROUNDING &&
      element.scrollTop <= Math.min(scrollTop.value - shift.value, end) - SCROLL_ROUNDING
    );
  }

  /** Takes over where the element is, unless the browser and not a scroll put it there. */
  function readScrollTop(placed: RowLayout = layout.value): void {
    const element = viewport.value;
    if (!element || isCut(element, placed)) return;
    const top = element.scrollTop + shift.value;
    if (Math.abs(top - scrollTop.value) >= SCROLL_ROUNDING) scrollTop.value = top;
  }

  function writeScrollTop(): void {
    const element = viewport.value;
    if (!enabled() || !element) return;
    const top = scrollTop.value - shift.value;
    if (Math.abs(element.scrollTop - top) >= SCROLL_ROUNDING) element.scrollTop = top;
    readScrollTop();
  }

  /** Leaves the element's own position alone during a scroll; what the spacers cannot take up moves the rows. */
  function updateShift(): void {
    const element = viewport.value;
    if (scrollEnd === undefined || !element) {
      shift.value = 0;
      return;
    }
    const place = { top: element.scrollTop, height: viewportHeight.value, overscan: options.overscan() };
    shift.value = spacerShift(layout.value, place, scrollTop.value - place.top);
    scrollTop.value = place.top + shift.value;
  }

  /** Whether the element was scrolled since it was last read; not so for a position written here. */
  function takeScroll(): boolean {
    const before = scrollTop.value;
    readScrollTop();
    return scrollTop.value !== before;
  }

  function endScroll(): void {
    // A new scroll whose event has not come yet would be undone by writing the position.
    scrollEnd = takeScroll() ? setTimeout(endScroll, SCROLL_END_MS) : undefined;
    updateShift();
  }

  function handleScroll(): void {
    if (!takeScroll()) return;
    clearTimeout(scrollEnd);
    scrollEnd = setTimeout(endScroll, SCROLL_END_MS);
    updateShift();
  }

  async function scrollToIndex(index: number): Promise<void> {
    if (!enabled() || !viewport.value) return;
    viewport.value.scrollTop = (layout.value.offsets[index] ?? 0) - shift.value;
    readScrollTop();
    updateShift();
    await nextTick();
  }

  // At once and only once: `items` may still be the rows of the last list, and a scroll before the next ones is kept.
  watch(options.listId, () => {
    if (!enabled() || !viewport.value) return;
    clearTimeout(scrollEnd);
    scrollEnd = undefined;
    scrollTop.value = 0;
    shift.value = 0;
    viewport.value.scrollTop = 0;
  });
  watch(layout, (after, before) => {
    if (!enabled()) return;
    readScrollTop(before);
    scrollTop.value = heldScrollTop(before, after, scrollTop.value);
    updateShift();
  });
  // A list that was not scrolled by itself has no position to hold.
  watch(enabled, () => {
    scrollTop.value = 0;
    shift.value = 0;
  });
  // The rows and spacers of the new layout must be drawn first, or the browser cuts the position to the old ones.
  watch([layout, shift], writeScrollTop, { flush: "post" });

  onBeforeUnmount(() => {
    clearTimeout(scrollEnd);
    heightObserver?.disconnect();
  });

  return {
    startIndex,
    endIndex,
    visibleRows,
    topSpacerHeight,
    bottomSpacerHeight,
    keys,
    elements,
    setRowElement,
    handleScroll,
    scrollToIndex,
  };
}
