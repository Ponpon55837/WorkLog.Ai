import { expect, type Locator } from "@playwright/test";

/**
 * Scrolls a virtual list a viewport at a time, wrapping to the top at its end, until `row` is rendered, and returns it.
 * Rows outside the viewport are not in the DOM, so a spec sharing its database with others cannot assume its row is
 * among the first. Wrapping also covers rows that arrive after the first pass, while the list is still loading.
 */
export async function scrollVirtualListToRow(list: Locator, row: Locator): Promise<Locator> {
  await expect(async () => {
    if ((await row.count()) > 0) return;
    await list.evaluate(async (element) => {
      const atEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 1;
      element.scrollTop = atEnd ? 0 : element.scrollTop + element.clientHeight;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    expect(await row.count()).toBeGreaterThan(0);
  }).toPass({ intervals: [0], timeout: 10_000 });
  return row;
}
