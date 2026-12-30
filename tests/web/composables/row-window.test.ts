import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref, shallowRef, type EffectScope } from "vue";
import { useRowWindow } from "../../../apps/web/src/composables/useRowWindow";

const VIEWPORT = 400;
const ROWS = Array.from({ length: 100 }, (_, index) => `row ${index}`);

class FakeElement {
  scrollTop = 0;
  clientHeight = VIEWPORT;
  scrollHeight = 100_000;
}

let reportHeights: (entries: { target: FakeElement; borderBoxSize: { blockSize: number }[] }[]) => void;
let scope: EffectScope;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: typeof reportHeights) {
        reportHeights = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  scope = effectScope();
});

afterEach(() => {
  scope.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function openList() {
  const viewport = new FakeElement();
  const listId = ref("first");
  const items = shallowRef(ROWS);
  const itemKey = (item: string) => item;
  const rows = scope.run(() =>
    useRowWindow<string>({
      viewport: shallowRef(viewport as unknown as HTMLElement),
      viewportHeight: ref(VIEWPORT),
      enabled: () => true,
      items: () => items.value,
      itemKey: () => itemKey,
      listId: () => listId.value,
      estimatedHeight: () => 100,
      overscan: () => 4,
    }),
  )!;
  return {
    viewport,
    listId,
    rows,
    /** Scrolls and waits until the scroll is over. */
    scrollTo: async (top: number) => {
      viewport.scrollTop = top;
      rows.handleScroll();
      vi.advanceTimersByTime(1_000);
      await nextTick();
    },
    measure: async (key: string, height: number) => {
      const element = new FakeElement();
      rows.setRowElement(key, element);
      reportHeights([{ target: element, borderBoxSize: [{ blockSize: height }] }]);
      await nextTick();
    },
  };
}

describe("useRowWindow, when another list is named while the items are still the last ones", () => {
  it("goes to the top at once", async () => {
    const { viewport, listId, scrollTo } = openList();
    await scrollTo(3_000);
    listId.value = "second";
    await nextTick();
    expect(viewport.scrollTop).toBe(0);
  });

  it("keeps a later scroll when a row turns out higher", async () => {
    const { viewport, listId, scrollTo, measure } = openList();
    await scrollTo(3_000);
    listId.value = "second";
    await nextTick();
    await scrollTo(2_000);
    await measure("row 17", 150);
    expect(viewport.scrollTop).toBe(2_050);
  });

  it("keeps a later scrollToIndex when a row turns out higher", async () => {
    const { viewport, listId, rows, measure } = openList();
    listId.value = "second";
    await nextTick();
    await rows.scrollToIndex(20);
    await measure("row 17", 150);
    expect(viewport.scrollTop).toBe(2_050);
  });
});

describe("useRowWindow, while the browser is still scrolling", () => {
  it.each([
    ["near the top", 200, "row 1"],
    ["near the end", 9_500, "row 94"],
    ["in the middle", 3_000, "row 28"],
  ])("leaves the element's position alone %s when a row turns out higher", async (_, top, row) => {
    const { viewport, rows, measure } = openList();
    viewport.scrollTop = top;
    rows.handleScroll();
    await measure(row, 150);
    expect(viewport.scrollTop).toBe(top);
    expect(rows.topSpacerHeight.value).toBeGreaterThanOrEqual(0);
    expect(rows.bottomSpacerHeight.value).toBeGreaterThanOrEqual(0);
  });

  it("puts the held row in place once the scroll is over", async () => {
    const { viewport, rows, measure } = openList();
    viewport.scrollTop = 3_000;
    rows.handleScroll();
    await measure("row 28", 150);
    vi.advanceTimersByTime(1_000);
    await nextTick();
    expect(viewport.scrollTop).toBe(3_050);
  });

  it("keeps a new scroll whose event has not come when the last one is over", async () => {
    const { viewport, rows, measure } = openList();
    viewport.scrollTop = 3_000;
    rows.handleScroll();
    await measure("row 28", 150);
    viewport.scrollTop = 2_940;
    vi.advanceTimersByTime(150);
    await nextTick();
    // The scroll is still going on, so the position is left alone and the spacers keep the row 50 lower.
    expect(viewport.scrollTop).toBe(2_940);
    vi.advanceTimersByTime(1_000);
    await nextTick();
    expect(viewport.scrollTop).toBe(2_990);
  });
});
