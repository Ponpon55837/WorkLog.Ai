import { expect, test, type Locator, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

async function openDateMenu(page: Page): Promise<Locator> {
  await page.goto("/sessions");
  await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
  await page.getByRole("button", { name: tt("ui.date") }).click();
  const menu = page.getByRole("dialog", { name: tt("ui.chooseDateRange") });
  await expect(menu).toBeVisible();
  return menu;
}

test("starts the weeks of the date menu on Monday @cross-browser", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-18T12:00:00"));
  const menu = await openDateMenu(page);
  // 2024-01-01 is a Monday.
  const narrow = new Intl.DateTimeFormat("zh-TW", { weekday: "narrow" });
  await expect(menu.locator(".ui-date-range__weekdays span")).toHaveText(
    Array.from({ length: 7 }, (_, day) => narrow.format(new Date(2024, 0, 1 + day))),
  );
  // March 2026 begins on a Sunday, so the grid begins on the Monday of the week before.
  const days = menu.locator(".ui-date-range__grid button");
  await expect(days.first()).toHaveText("23");
  await expect(days.nth(6)).toHaveText("1");
});
