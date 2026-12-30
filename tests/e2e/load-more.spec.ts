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
      store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `load-more-knowledge-${at}`,
          kind: at % 2 ? "pattern" : "gotcha",
          title: `Fictional tide rule ${at}`,
          body: "A made-up rule about the tide.",
        },
        "agent",
      );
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
    // A read is not recorded while the server's own background writes hold the lock.
    await expect
      .poll(
        () => {
          store.recordAgentRead({ tool: "recall_work", agentClient: "codex" });
          return store.listAgentReads().pageInfo.total;
        },
        { intervals: [1], timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(120);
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

test("the longest list of entries points to the filters alone, for it has no dates", async ({ page }) => {
  await page.route(
    (url) => url.pathname === "/api/knowledge",
    async (route) => {
      const response = await route.fetch();
      const answer = (await response.json()) as { items: { id: string }[]; pageInfo: object };
      const asked = Number(new URL(route.request().url()).searchParams.get("page"));
      const items = Array.from({ length: 100 }, (_, at) => ({ ...answer.items[0]!, id: `${asked}-${at}` }));
      const pageInfo = { ...answer.pageInfo, page: asked, total: 900, totalPages: 9 };
      await route.fulfill({ response, json: { ...answer, items, pageInfo } });
    },
  );
  await page.goto(`${server.url}/knowledge/list?rows=500`);
  await expect(page.getByTestId("knowledge-capped")).toHaveText(tt("ui.listCappedUndated", { count: 500 }));
});

for (const [when, told] of [
  ["while the later page is still read", true],
  ["once every page was read", false],
] as const)
  test(`a record voided between two pages leaves no other one out, told of ${when} @cross-browser`, async ({
    page,
  }) => {
    // On a phone every row of the list is drawn.
    await page.setViewportSize({ width: 390, height: 844 });
    const ids = async (pages: number) => {
      const found: string[] = [];
      for (let at = 1; at <= pages; at += 1) {
        const answer = await page.request.get(`${server.url}/api/sessions?page=${at}&pageSize=100`);
        found.push(...((await answer.json()) as { items: { id: string }[] }).items.map(({ id }) => id));
      }
      return found;
    };
    const before = await ids(2);
    let letGo = (): void => undefined;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    let asked = 0;
    await page.route(
      (url) => url.pathname === "/api/sessions" && url.searchParams.get("page") === "2",
      async (route) => {
        asked += 1;
        if (asked === 1) await held;
        await route.continue().catch(() => undefined);
      },
    );
    const projectsRead = () => page.waitForResponse((response) => new URL(response.url()).pathname === "/api/projects");
    const projects = projectsRead();
    const connected = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/events");
    const firstPage = page.waitForResponse((response) => /[?&]page=1&pageSize=100/.test(response.url()));
    await page.goto(`${server.url}/sessions?rows=150`);
    await Promise.all([connected, projects, (await firstPage).finished()]);
    await expect.poll(() => asked).toBe(1);

    const projectsAgain = projectsRead();
    // Another process writes, as an Agent does, and the server finds it by looking.
    const store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
    store.setSessionVoid({ sessionId: before[9]!, voided: true, reason: "Fictional." });
    store.close();
    if (told) {
      // The rest of the page is read again at once; the list lets its read finish first.
      await projectsAgain;
      expect(asked).toBe(1);
    }
    letGo();

    const shown = () =>
      page.getByTestId("session-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-session-id")));
    const expected = [...before.slice(0, 9), ...before.slice(10, 151)];
    await expect.poll(shown).toEqual(expected);
    expect(expected).toContain(before[100]);
    expect(asked).toBeGreaterThan(1);
  });

/** How many pixels of the focused row are clipped by what it scrolls in; all of them with something over it. */
function focusedRowHidden(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const row = document.activeElement?.closest(".ui-box-row");
    if (!row) return Infinity;
    const [entry] = await new Promise<IntersectionObserverEntry[]>((resolve) =>
      new IntersectionObserver(resolve).observe(row),
    );
    const { top, bottom, left, width, height } = row.getBoundingClientRect();
    const covered = [top + 2, bottom - 2].some((y) => !row.contains(document.elementFromPoint(left + width / 2, y)));
    return covered ? height : height * (1 - entry!.intersectionRatio);
  });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  for (const [name, path] of [
    ["sessions", "/sessions"],
    ["outstanding", "/sessions/outstanding"],
    ["knowledge", "/knowledge/list"],
    ["raw-records", "/reports/raw"],
    ["agent-reads", "/system-status?section=reads"],
  ] as const)
    test(`the first new row of ${name} is seen from its top to its bottom at ${width} @cross-browser`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.goto(server.url + path);
      for (const rows of [100, 150]) {
        const more = page.getByTestId(`${name}-more`);
        // The shorter lists end at their second batch.
        if (rows > 100 && (await more.count()) === 0) break;
        await more.click();
        await expect(page.getByTestId(`${name}-shown`)).toContainText(new RegExp(`${rows}|${KNOWLEDGE}|${OPEN_ITEMS}`));
        // The list leaves a scroll within a pixel of its place alone, and the days of the rows move with the clock.
        await expect.poll(() => focusedRowHidden(page)).toBeLessThanOrEqual(1);
      }
    });

test("open items are searched by their words, grow by 50 and are selected across batches @cross-browser", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const total = await totalOf(page, "outstanding-items?q=coil%20rope");
  expect(total).toBeGreaterThan(100);
  await page.goto(`${server.url}/sessions/outstanding`);
  await page.getByRole("searchbox", { name: tt("outstanding.searchItems") }).fill("coil rope");
  const shown = page.getByTestId("outstanding-shown");
  await expect(page.locator(".workbench__head")).toContainText(tt("ui.listMatched", { count: count(total) }));
  await expect(shown).toHaveText(shownOf(50, total));
  await expect(page).toHaveURL(/[?&]itemQ=coil/);
  await page.getByTestId("outstanding-more").click();
  await expect(shown).toHaveText(shownOf(100, total));

  await page.getByRole("button", { name: tt("outstanding.selectItems") }).click();
  await page.getByRole("checkbox", { name: tt("outstanding.selectAllOpenItemsOn") }).click();
  const summary = page.getByTestId("outstanding-selection-summary");
  await expect(summary).toHaveText(tt("outstanding.selectedPage", { count: 100 }));
  await page.getByRole("button", { name: tt("outstanding.selectAllMatching", { count: count(total) }) }).click();
  await expect(summary).toHaveText(tt("outstanding.selectedAll", { count: count(total) }));

  await page.reload();
  await expect(page.getByRole("searchbox", { name: tt("outstanding.searchItems") })).toHaveValue("coil rope");
  await expect(shown).toHaveText(shownOf(100, total));
  await page.getByRole("searchbox", { name: tt("outstanding.searchItems") }).fill("no such rope");
  await expect(page.getByTestId("outstanding-items-empty")).toContainText(tt("outstanding.noItemsMatchSearch"));
});

test("words found only in the title of the work list its open items @cross-browser", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const answer = await page.request.get(`${server.url}/api/outstanding-items?q=check%2012&page=1&pageSize=50`);
  const { items } = (await answer.json()) as { items: { text: string; sourceSessionTitle: string }[] };
  expect(items).toHaveLength(10);
  for (const item of items) {
    expect(item.text).not.toContain("check");
    expect(item.sourceSessionTitle).toBe("Rope check 12");
  }
  await page.goto(`${server.url}/sessions/outstanding`);
  await expect(page.locator(".workbench__head")).toContainText(tt("ui.listTotal", { count: OPEN_ITEMS }));
  await page.getByRole("searchbox", { name: tt("outstanding.searchItems") }).fill("check 12");
  await expect(page.locator(".workbench__head")).toContainText(tt("ui.listMatched", { count: 10 }));
  await expect(page.getByTestId("outstanding-item")).toHaveCount(10);
  await expect(page.getByTestId("outstanding-item").first()).toContainText("Coil rope 12-");
});

test("the result menu lists the work with a next step still open @cross-browser", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const total = await totalOf(page, "sessions?openItems=only");
  const all = await totalOf(page, "sessions?");
  expect(total).toBeGreaterThan(0);
  expect(total).toBeLessThan(all);
  await page.goto(`${server.url}/sessions?verification=open_next_step`);
  await expect(page.locator(".workbench__head")).toContainText(tt("ui.listTotal", { count: count(total) }));
  // Beside "the next step" the word "verification" would call it an outcome of the checks, which it is not.
  await expect(page.locator(".ui-filter-chips")).toContainText(
    tt("ui.filterValue", { label: tt("sessions.result"), value: tt("sessions.openNextStep") }),
  );
});
