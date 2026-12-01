import type { Locator } from "@playwright/test";

/**
 * Scrolls a virtual list from the top, a viewport at a time, until `row` is rendered, and returns it. Rows outside the
 * viewport are not in the DOM, so a spec sharing its database with others cannot assume its row is among the first.
 */
export async function scrollVirtualListToRow(list: Locator, row: Locator): Promise<Locator> {
  await list.evaluate((element) => {
    element.scrollTop = 0;
  });
  while ((await row.count()) === 0) {
    const reachedEnd = await list.evaluate(async (element) => {
      const before = element.scrollTop;
      element.scrollTop += element.clientHeight;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return element.scrollTop === before;
    });
    if (reachedEnd && (await row.count()) === 0) {
      throw new Error("The virtual list has no row matching the locator after scrolling to its end.");
    }
  }
  return row;
}
