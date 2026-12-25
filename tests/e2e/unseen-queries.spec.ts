import { expect, test, type Page } from "@playwright/test";
import { goToPage } from "./helpers/nav.js";

type AppRoot = Element & {
  __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
};

/** What one change notification reads on the page that is open now. */
async function readsOfOneRefresh(page: Page): Promise<string[]> {
  const reads: string[] = [];
  const record = (request: { url(): string }): void => {
    const { pathname, search } = new URL(request.url());
    reads.push(pathname + search);
  };
  page.on("request", record);
  const shell = page.waitForResponse("**/api/attention?*");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await shell;
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  page.off("request", record);
  return reads;
}

/** The sidebar count asks the same address for one row, on every page. */
const isCandidateList = (read: string): boolean =>
  read.startsWith("/api/knowledge/candidates") && !/[?&]limit=1(&|$)/.test(read);
const isGraphPath = (read: string): boolean => read.startsWith("/api/graph/path");

test.beforeEach(async ({ page }) => {
  // Left unanswered, so the only refresh is the one a test asks for.
  await page.route("**/api/events", () => undefined);
});

test("reads the Knowledge candidates only while the Knowledge page is open", async ({ page }) => {
  await page.goto("/knowledge/items");
  await expect(page.locator('[data-page="knowledge"]')).toBeVisible();
  expect((await readsOfOneRefresh(page)).filter(isCandidateList)).not.toEqual([]);

  await goToPage(page, "zh-TW", "usage");
  await expect(page.locator('[data-page="usage"]')).toBeVisible();
  expect((await readsOfOneRefresh(page)).filter(isCandidateList)).toEqual([]);
});

test("reads a graph path only while the graph page is open", async ({ page }) => {
  await page.goto("/graph");
  await expect(page.locator('[data-page="graph"]')).toBeVisible();
  const asked = page.waitForResponse("**/api/graph/path?*");
  await page.evaluate(() => {
    const { $pinia } = (document.querySelector("#app") as AppRoot).__vue_app__.config.globalProperties;
    const graph = $pinia._s.get("graph") as { findGraphPath(from: string, to: string): void };
    graph.findGraphPath("session:fictional-a", "session:fictional-b");
  });
  await asked;
  expect((await readsOfOneRefresh(page)).filter(isGraphPath)).toHaveLength(1);

  await goToPage(page, "zh-TW", "usage");
  await expect(page.locator('[data-page="usage"]')).toBeVisible();
  expect((await readsOfOneRefresh(page)).filter(isGraphPath)).toEqual([]);
});
