import { expect, type Page } from "@playwright/test";
import { textIn, type Locale } from "./i18n.js";

/** The week's overview opens from the reminder's menu, or from the button an empty reader offers. */
export async function openOverview(page: Page, locale: Locale = "zh-TW"): Promise<void> {
  const menu = page
    .getByTestId("attention-reader")
    .getByRole("button", { name: textIn(locale, "attention.preferenceActions") });
  const button = page.getByRole("button", { name: textIn(locale, "dashboard.openOverview") });
  await expect(menu.or(button).first()).toBeVisible();
  if (await menu.isVisible()) {
    await menu.click();
    await page.getByRole("menuitem", { name: textIn(locale, "dashboard.openOverview") }).click();
  } else await button.click();
}
