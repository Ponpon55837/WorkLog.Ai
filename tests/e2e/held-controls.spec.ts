import { expect, test, type Browser, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";
import { seedLongHistory } from "./helpers/long-history.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

/** `first-load-still` proves that what is held does not move. This proves that it is always let go. */

let server: OwnServer;
const newest = { session: "", knowledge: "" };

/** Every page that holds back something that can be pressed, at a width where it does. */
const PAGES = [
  { path: "/dashboard", width: 390 },
  { path: "/knowledge/decisions", width: 1440 },
  { path: "/reports", width: 1440 },
  { path: "/projects/backup", width: 1440 },
  { path: "/system-status", width: 1440 },
  { path: "/usage", width: 1440 },
  { path: "/sessions?session=:session", width: 1440 },
  { path: "/knowledge/list?knowledge=:knowledge", width: 1440 },
] as const;

/** How long something may stay held, `base.css`, and the time to look. */
const LIMIT = 5_000;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startOwnServer("held-controls");
  seedLongHistory(server.database);
  const first = async (list: string) => {
    const answer = (await (await fetch(`${server.url}/api/${list}?page=1&pageSize=1`)).json()) as {
      items: { id: string }[];
    };
    return answer.items[0]!.id;
  };
  newest.session = await first("sessions");
  newest.knowledge = await first("knowledge");
});
test.afterAll(() => server?.stop());

const address = (path: string) =>
  server.url + path.replace(/:(session|knowledge)/, (_, kind: keyof typeof newest) => newest[kind]);

/** What is on the page and out of sight only because it is held, by the words on it. */
function held(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-held]")]
      .filter((element) => getComputedStyle(element).visibility === "hidden" && element.offsetParent)
      .map((element) => element.textContent!.trim().slice(0, 40)),
  );
}

async function openPage(browser: Browser, width: number): Promise<Page> {
  // A window each: the second tab of one window is drawn once a second.
  return (await browser.newContext({ viewport: { width, height: 1200 } })).newPage();
}

/** Every address the page reads as it opens. */
async function readsOf(browser: Browser, { path, width }: (typeof PAGES)[number]): Promise<string[]> {
  const page = await openPage(browser, width);
  const reads = new Set<string>();
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/") && pathname !== "/api/events") reads.add(pathname);
  });
  await page.goto(address(path));
  await expect(page.locator("[data-held]").first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect.poll(() => held(page), { timeout: LIMIT / 2 }).toEqual([]);
  await page.context().close();
  return [...reads];
}

/** Runs `look` for every read of the page, a few windows at a time. */
async function forEachRead(
  browser: Browser,
  shown: (typeof PAGES)[number],
  look: (page: Page, read: string) => Promise<void>,
): Promise<void> {
  const reads = await readsOf(browser, shown);
  expect(reads.length).toBeGreaterThan(2);
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let read = reads.shift(); read; read = reads.shift()) {
        const page = await openPage(browser, shown.width);
        await look(page, read);
        await page.context().close();
      }
    }),
  );
}

for (const shown of PAGES)
  test.describe(`what is held on ${shown.path} @cross-browser`, () => {
    test.beforeEach(() => test.setTimeout(90_000));

    test("is let go when any one read fails", async ({ browser }) => {
      await forEachRead(browser, shown, async (page, read) => {
        await page.route(
          (url) => url.pathname === read,
          (route) => route.fulfill({ status: 500, json: { error: "Fictional failure" } }),
        );
        await page.goto(address(shown.path));
        await page.waitForTimeout(500);
        // Sooner than the longest hold, so it is the failure that let go.
        await expect.soft(async () => expect(await held(page), read).toEqual([])).toPass({ timeout: LIMIT / 2 });
      });
    });

    test("is let go when any one read never answers", async ({ browser }) => {
      let waited = 0;
      await forEachRead(browser, shown, async (page, read) => {
        await page.route(
          (url) => url.pathname === read,
          () => undefined,
        );
        await page.goto(address(shown.path));
        await page.waitForTimeout(1_000);
        if ((await held(page)).length > 0) waited += 1;
        await expect.soft(async () => expect(await held(page), read).toEqual([])).toPass({ timeout: 2 * LIMIT });
      });
      expect(waited).toBeGreaterThan(0);
    });

    test("is let go after leaving before the answer and coming back", async ({ browser }) => {
      const page = await openPage(browser, shown.width);
      const all = (url: URL) => url.pathname.startsWith("/api/") && url.pathname !== "/api/events";
      const reads = await readsOf(browser, shown);
      const shell = new Set(["/api/projects", "/api/health", "/api/dashboard"]);
      const late = (url: URL) => all(url) && reads.includes(url.pathname) && !shell.has(url.pathname);
      await page.route(late, () => undefined);
      await page.goto(address(shown.path));
      await page.waitForTimeout(500);
      const here = new URL(page.url()).pathname;
      await page.locator(`nav a[href]:not([href^="${here}"])`).filter({ visible: true }).last().click();
      await expect.poll(() => new URL(page.url()).pathname).not.toBe(here);
      await page.waitForTimeout(200);
      await page.unroute(late);
      await page.goBack();
      await expect.poll(() => new URL(page.url()).pathname).toBe(here);
      await expect(page.locator("[data-held]").first()).toBeVisible({ timeout: LIMIT / 2 });
      await expect.poll(() => held(page), { timeout: LIMIT / 2 }).toEqual([]);
      await page.context().close();
    });
  });

for (const reducedMotion of ["no-preference", "reduce"] as const)
  test(`the groups to confirm wait for one that never answers no longer than that, motion: ${reducedMotion} @cross-browser`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await page.route(
      (url) => url.pathname === "/api/session-decisions",
      () => undefined,
    );
    await page.goto(`${server.url}/knowledge/decisions`);
    const list = page.getByTestId("knowledge-pending");
    await expect(list).toBeVisible();
    await page.waitForTimeout(1_500);
    // Until then the first rows would be pushed down by the group that is late.
    expect(await held(page)).toHaveLength(1);
    await expect(list.locator("[data-pending-key]")).toHaveCount(0);
    const row = page.getByTestId("knowledge-candidates").locator("[data-pending-key]").first();
    await expect(row).toBeVisible({ timeout: 2 * LIMIT });
    // The record that opens beside the list holds its own actions until its own read is back.
    await expect.poll(() => held(page), { timeout: LIMIT / 2 }).toEqual([]);
    await expect(list.locator('[data-pending-key^="ask-"]')).toHaveCount(2);
    await row.getByRole("button").first().click();
    await expect(
      page
        .locator(".workbench__reader")
        .getByRole("button", { name: tt("knowledge.accept"), exact: true })
        .first(),
    ).toBeVisible();
  });
