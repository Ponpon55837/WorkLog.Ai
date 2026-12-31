import { expect, test } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

/** What the server is made to say waits under History and under Knowledge. */
const WAITING = 9999;

// The navigation changes shape twice; in each it has to stay wholly inside the window, or its entries are out of reach.
for (const [width, height] of [
  [1440, 900],
  [1024, 900],
  [390, 844],
] as const) {
  test(`the navigation is wholly on screen at ${width}px @cross-browser`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/sessions");
    const navigation = page.getByRole("navigation", { name: textIn("zh-TW", "layout.mainMenu") });
    await expect(navigation).toBeVisible();

    const box = (await navigation.boundingBox())!;
    const entry = (await page.getByTestId("nav-sessions").boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    expect(entry.y).toBeGreaterThanOrEqual(box.y);
    expect(entry.y + entry.height).toBeLessThanOrEqual(box.y + box.height);
  });

  test(`the navigation shows names and no numbers at ${width}px while things wait @cross-browser`, async ({ page }) => {
    await page.route("**/api/outstanding-items?*", async (route) => {
      const response = await route.fetch();
      const list = (await response.json()) as { pageInfo: object };
      await route.fulfill({ response, json: { ...list, pageInfo: { ...list.pageInfo, total: WAITING } } });
    });
    await page.route("**/api/knowledge/waiting*", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...((await response.json()) as object), total: WAITING } });
    });
    await page.setViewportSize({ width, height });
    const navigation = page.getByRole("navigation", { name: textIn("zh-TW", "layout.mainMenu") });
    for (const path of ["/sessions", "/knowledge/decisions"]) {
      await page.goto(path);
      await expect(page.getByRole("tab").filter({ hasText: String(WAITING) })).toBeVisible();
      await expect(navigation).not.toContainText(/\d/);
      for (const link of await navigation.locator("a").all()) await expect(link).not.toHaveAttribute("title", /\d/);
    }
  });
}
