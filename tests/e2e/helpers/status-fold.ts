import type { Page } from "@playwright/test";

/** Opens a collapsed section of System status; one with something wrong is already open. */
export async function openStatusFold(
  page: Page,
  fold: "autostart" | "files" | "maintenance" | "connections",
): Promise<void> {
  const details = page.getByTestId(`status-fold-${fold}`);
  if ((await details.getAttribute("open")) === null) await details.locator("summary").first().click();
}
