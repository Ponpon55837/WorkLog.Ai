import { expect, test } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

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
}
