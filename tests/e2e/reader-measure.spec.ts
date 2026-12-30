import { expect, test, type Page } from "@playwright/test";

/** The room left of and right of the text, and the reading area's width. */
async function margins(page: Page) {
  return page.locator(".workbench__main").evaluate((element) => {
    const style = getComputedStyle(element);
    return { left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight), width: element.clientWidth };
  });
}

/** The left margin of a reader that keeps room for a side column, whether or not one stands there. */
const columnLeft = (width: number, viewport: number) =>
  Math.max(viewport < 1280 ? 32 : 48, (width - (width >= 1100 ? 1312 : width >= 900 ? 864 : 640)) / 2);

for (const viewport of [1440, 1920]) {
  test(`a page without a side column is centred at ${viewport}px @cross-browser`, async ({ page }) => {
    await page.setViewportSize({ width: viewport, height: 900 });
    await page.goto("/projects");
    await expect(page.locator(".workbench__main")).toBeVisible();
    const { left, right, width } = await margins(page);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
    expect(Math.abs(width - left - right - 640)).toBeLessThanOrEqual(1);
  });

  // With nothing chosen none of these has its column; the margin is the one a record with a column gets.
  test(`a page that can have a side column keeps its margin at ${viewport}px @cross-browser`, async ({ page }) => {
    await page.setViewportSize({ width: viewport, height: 900 });
    for (const path of ["/dashboard", "/knowledge", "/knowledge/pages", "/knowledge/pending", "/graph/threads"]) {
      await page.goto(path);
      await expect(page.locator(".workbench__main")).toBeVisible();
      await expect(page.locator(".reader-columns--side")).toHaveCount(1);
      const { left, width } = await margins(page);
      expect(Math.abs(left - columnLeft(width, viewport)), path).toBeLessThanOrEqual(1);
    }
  });
}
