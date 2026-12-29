import type { Locator, Page } from "@playwright/test";
import { textIn } from "./i18n.js";

type Locale = Parameters<typeof textIn>[0];
type Key = Parameters<typeof textIn>[1];

const LABELS = {
  usage: "nav.usage",
  graph: "nav.workGraph",
  projects: "nav.projects",
  reports: "nav.workReports",
  "system-status": "nav.systemStatus",
} as const satisfies Record<string, Key>;

/** A menu of the main navigation; its name may carry a status after the visible label. */
export function navMenu(page: Page, locale: Locale, label: "nav.manage" | "nav.more"): Locator {
  return page
    .getByRole("navigation", { name: textIn(locale, "layout.mainMenu") })
    .getByRole("button", { name: new RegExp(`^${textIn(locale, label)}`) });
}

/** Goes to a page through the navigation: its own entry, or the menu that holds it at this width. */
export async function goToPage(page: Page, locale: Locale, name: string): Promise<void> {
  const entry = page.getByTestId(`nav-${name}`);
  if (await entry.isVisible()) {
    await entry.click();
    return;
  }
  const more = navMenu(page, locale, "nav.more");
  await ((await more.isVisible()) ? more : navMenu(page, locale, "nav.manage")).click();
  await page.getByRole("menuitem", { name: textIn(locale, LABELS[name as keyof typeof LABELS]), exact: true }).click();
}
