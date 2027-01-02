import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { tt } from "./i18n.js";

/** Every request to `url` fails until the returned function is called. */
export async function refuse(page: Page, url: string | RegExp): Promise<() => Promise<void>> {
  const fail = (route: Route) =>
    route.fulfill({ status: 500, json: { code: "internal_error", error: "Fictional failure." } });
  await page.route(url, fail);
  return () => page.unroute(url, fail);
}

/** A read fails, its retry is pressed once the server answers again, and what was read shows in the failure's place. */
export async function expectRetryReads(
  page: Page,
  read: { url: string | RegExp; open: () => Promise<unknown>; failure: Locator; shows: Locator },
): Promise<void> {
  const answer = await refuse(page, read.url);
  await read.open();
  const retry = read.failure.getByRole("button", { name: tt("common.retry"), exact: true });
  await expect(retry).toBeVisible();
  await expect(read.shows).toHaveCount(0);
  await answer();
  await retry.click();
  await expect(read.shows.first()).toBeAttached();
  await expect(retry).toHaveCount(0);
}

/** What the page puts on the clipboard from now on, which no browser lets a test read without asking. */
export async function keepCopies(page: Page): Promise<string[]> {
  const copies: string[] = [];
  await page.exposeFunction("keepCopy", (text: string) => void copies.push(text));
  await page.addInitScript(() => {
    const writeText = (text: string) => (Reflect.get(window, "keepCopy") as (value: string) => Promise<void>)(text);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  });
  return copies;
}
