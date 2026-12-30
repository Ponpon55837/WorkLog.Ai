import { expect, test, type Page } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { tt } from "./helpers/i18n.js";
import { seedLongHistory } from "./helpers/long-history.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

const KNOWLEDGE = 120;
const OPEN_ITEMS = 130;

let server: OwnServer;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startOwnServer("load-more");
  const { root } = seedLongHistory(server.database);
  const store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
  try {
    for (let at = 3; at < KNOWLEDGE; at += 1)
      store.recordKnowledge({
        projectRoot: root,
        idempotencyKey: `load-more-knowledge-${at}`,
        kind: at % 2 ? "pattern" : "gotcha",
        title: `Fictional tide rule ${at}`,
        body: "A made-up rule about the tide.",
      });
    for (let at = 0; at < OPEN_ITEMS / 10; at += 1)
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `load-more-items-${at}`,
        title: `Rope check ${at}`,
        summary: "Fictional summary.",
        changedFiles: [],
        verification: { status: "passed" },
        completedAt: new Date(Date.UTC(2026, 0, 20, 12, at)).toISOString(),
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: Array.from({ length: 10 }, (_, step) => `Coil rope ${at}-${step}`),
        },
      });
  } finally {
    store.close();
  }
});
test.afterAll(() => server?.stop());

const count = (value: number) => value.toLocaleString("en-US");
const shownOf = (shown: number, total: number) => tt("attention.shownOf", { shown: count(shown), count: count(total) });

async function totalOf(page: Page, list: string): Promise<number> {
  const answer = (await (await page.request.get(`${server.url}/api/${list}&page=1&pageSize=1`)).json()) as {
    pageInfo: { total: number };
  };
  return answer.pageInfo.total;
}

/** The place of the focused row in its list, from 0. */
function focusedPlace(page: Page, list: string): Promise<number> {
  return page.evaluate((name) => {
    const row = document.activeElement?.closest("[aria-posinset]");
    if (row && row.closest(`[aria-label="${name}"]`)) return Number(row.getAttribute("aria-posinset")) - 1;
    return [...document.querySelectorAll("[data-knowledge-id]")].findIndex((item) =>
      item.contains(document.activeElement),
    );
  }, list);
}

test("the work history grows by 50 from the keyboard, and the address keeps its length @cross-browser", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const total = await totalOf(page, "sessions?");
  await page.goto(`${server.url}/sessions`);
  const shown = page.getByTestId("sessions-shown");
  const more = page.getByTestId("sessions-more");
  await expect(shown).toHaveText(shownOf(50, total));
  await expect(page.locator(".workbench__head")).toContainText(tt("ui.listTotal", { count: count(total) }));

  await more.focus();
  await page.keyboard.press("Enter");
  await expect(shown).toHaveText(shownOf(100, total));
  await expect.poll(() => focusedPlace(page, tt("sessions.workHistoryList"))).toBe(50);
  await expect(page).toHaveURL(/[?&]rows=100(?:&|$)/);
  await page.reload();
  await expect(shown).toHaveText(shownOf(100, total));

  // A search is another list: it starts at its first rows, and the head says how many it found.
  await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
  await page.getByRole("searchbox", { name: tt("sessions.searchWorkHistory") }).fill("Buoy");
  const found = await totalOf(page, "sessions?q=Buoy");
  await expect(shown).toHaveText(shownOf(50, found));
  await expect(page.locator(".workbench__head")).toContainText(tt("ui.listMatched", { count: count(found) }));
  await expect(page).not.toHaveURL(/[?&]rows=/);
});

test("the longest list says so without a warning, and offers no more rows", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const total = await totalOf(page, "sessions?");
  expect(total).toBeGreaterThan(500);
  await page.goto(`${server.url}/sessions?rows=500`);
  await expect(page.getByTestId("sessions-shown")).toHaveText(shownOf(500, total));
  await expect(page.getByTestId("sessions-capped")).toHaveText(tt("ui.listCapped", { count: 500 }));
  await expect(page.getByTestId("sessions-more")).toHaveCount(0);
  await expect(page.locator(".workbench__foot .ui-flash")).toHaveCount(0);
});

test("rows that could not be read leave the list as it is, and are asked for again @cross-browser", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const total = await totalOf(page, "sessions?");
  await page.goto(`${server.url}/sessions`);
  await expect(page.getByTestId("sessions-shown")).toHaveText(shownOf(50, total));
  await page.route("**/api/sessions?*pageSize=100*", (route) => route.fulfill({ status: 500, json: {} }));
  await page.getByTestId("sessions-more").click();
  await expect(page.locator(".workbench__foot")).toContainText(tt("ui.couldNotLoadMore"));
  await expect(page.getByTestId("sessions-shown")).toHaveText(shownOf(50, total));
  await expect(page.getByTestId("session-row").first()).toBeVisible();
  await page.unroute("**/api/sessions?*pageSize=100*");
  await page.getByTestId("sessions-more").click();
  await expect(page.getByTestId("sessions-shown")).toHaveText(shownOf(100, total));
  await expect(page.locator(".workbench__foot")).not.toContainText(tt("ui.couldNotLoadMore"));
});

test("the open item read counts among all of them, and J goes on past the loaded ones @cross-browser", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${server.url}/sessions/outstanding`);
  const reader = page.getByTestId("outstanding-reader");
  const place = (index: number) => tt("attention.position", { index, total: OPEN_ITEMS });
  await expect(page.locator(".workbench__head")).toContainText(tt("ui.listTotal", { count: OPEN_ITEMS }));
  await expect(reader).toContainText(place(1));

  // The last loaded row is opened, and the next one is not loaded yet.
  const list = page.getByRole("list", { name: tt("outstanding.openItemsList") });
  const last = list.locator('[aria-posinset="50"]');
  await expect(async () => {
    await list.evaluate((element) => (element.scrollTop = element.scrollHeight));
    await expect(last).toBeVisible({ timeout: 500 });
  }).toPass();
  await last.getByRole("button").first().click();
  await expect(reader).toContainText(place(50));
  await page.keyboard.press("j");
  await expect(reader).toContainText(place(51));
  await expect(page.getByTestId("outstanding-shown")).toHaveText(shownOf(100, OPEN_ITEMS));

  // A longer list is the same one: the item being read stays open.
  await page.getByTestId("outstanding-more").click();
  await expect(page.getByTestId("outstanding-shown")).toHaveText(shownOf(OPEN_ITEMS, OPEN_ITEMS));
  await expect(page.getByTestId("outstanding-more")).toHaveCount(0);
  await expect(reader).toContainText(place(51));
});

test("the entries grow with focus on the first new one, and count one way in list and reader @cross-browser", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${server.url}/knowledge/list`);
  const shown = page.getByTestId("knowledge-shown");
  await expect(shown).toHaveText(shownOf(50, KNOWLEDGE));
  // Nothing narrows the list, so its title says one number.
  await expect(page.getByTestId("knowledge-list-title")).toContainText(
    tt("knowledge.listTotal", { total: count(KNOWLEDGE) }),
  );
  await expect(page.locator(".workbench__reader")).toContainText(
    tt("attention.position", { index: 1, total: KNOWLEDGE }),
  );
  const before = await page
    .locator("[data-knowledge-id]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-knowledge-id")));
  await page.getByTestId("knowledge-more").click();
  await expect(shown).toHaveText(shownOf(100, KNOWLEDGE));
  const focused = () =>
    page.evaluate(() => document.activeElement?.closest("[data-knowledge-id]")?.getAttribute("data-knowledge-id"));
  await expect.poll(focused).toBeTruthy();
  expect(before).not.toContain(await focused());
});

test("on a phone the list grows in the page @cross-browser", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const total = await totalOf(page, "sessions?");
  await page.goto(`${server.url}/sessions`);
  await expect(page.getByTestId("session-row")).toHaveCount(50);
  await page.getByTestId("sessions-more").click();
  await expect(page.getByTestId("session-row")).toHaveCount(100);
  await expect(page.getByTestId("sessions-shown")).toHaveText(shownOf(100, total));
  await expect(page.getByTestId("session-row").nth(50).getByRole("button").first()).toBeFocused();

  await page.goto(`${server.url}/sessions/outstanding`);
  await page.getByTestId("outstanding-more").click();
  await expect(page.getByTestId("outstanding-item")).toHaveCount(100);
  await expect(page.getByTestId("outstanding-item").nth(50).getByRole("button").first()).toBeFocused();
});
