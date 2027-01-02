// The controls of the work graph's three tabs: each is used once, and what it changes is read from the page.
import { expect, test, type Page } from "@playwright/test";
import { addProject, addWork, closeShop, type Shop } from "./click-a/shop.js";
import { expectRetryReads, keepCopies } from "./helpers/controls.js";
import { filterSelect } from "./helpers/filter-select.js";
import { tt } from "./helpers/i18n.js";
import { seedLongHistory } from "./helpers/long-history.js";
import { startOwnServer } from "./helpers/own-server.js";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const LEFT = 26;

let farm: Shop;
let meadow: Shop;
let harbourId = "";
let threadId = "";

test.beforeAll(async ({ request }) => {
  const server = await startOwnServer("controls-graph");
  harbourId = seedLongHistory(server.database, { threads: 1, alone: 0 }).projectId;
  farm = await addProject(request, server, "Hillside farm");
  meadow = await addProject(request, server, "Quiet meadow");
  await addWork(request, farm, "Barn cleared", { changedFiles: ["src/barn.ts"], completedAt: daysAgo(60) });
  const left = Array.from({ length: LEFT }, (_, index) => `Oil hinge ${index + 1}`);
  threadId = await addWork(request, farm, "Fence planned", {
    changedFiles: ["src/fence.ts", "docs/plan.md"],
    nextSteps: left.slice(0, LEFT / 2),
    completedAt: daysAgo(3),
  });
  await addWork(request, farm, "Fence built", {
    changedFiles: ["src/fence.ts", "docs/plan.md"],
    nextSteps: left.slice(LEFT / 2),
    parentSessionId: threadId,
    completedAt: daysAgo(2),
  });
  await addWork(request, farm, "Gate hung", { changedFiles: ["src/fence.ts"], completedAt: daysAgo(1) });
});
test.afterAll(() => closeShop(farm));

const open = (page: Page, tab: string, project: string) =>
  page.goto(`${farm.server.url}/graph${tab}?project=${project}`);
const files = (page: Page) => page.getByRole("list", { name: tt("graph.hotspotFileList") }).locator("code");
const entries = (page: Page) => page.getByTestId("timeline-row").locator(".graph-row__title");
const searchFor = (page: Page) => page.getByRole("searchbox", { name: tt("graph.findFileName") });
const threads = (page: Page) => page.getByTestId("thread-list-row");
const owed = (page: Page) => page.getByTestId("thread-owed");

test.describe("the work graph @cross-browser", () => {
  for (const { control, use, listed } of [
    {
      control: "the period",
      use: (page: Page) => filterSelect(page, tt("graph.chooseHotspotPeriod")).selectOption("30"),
      listed: ["src/fence.ts", "docs/plan.md"],
    },
    {
      control: "the grouping",
      use: (page: Page) =>
        page
          .getByRole("radiogroup", { name: tt("graph.hotspotGrouping") })
          .getByRole("radio", { name: tt("graph.folder") })
          .click(),
      listed: ["src", "docs"],
    },
  ])
    test(`${control} changes which files are listed`, async ({ page }) => {
      await open(page, "/hotspots", farm.id);
      await expect(files(page)).toHaveText(["src/fence.ts", "docs/plan.md", "src/barn.ts"]);
      await use(page);
      await expect(files(page)).toHaveText(listed);
    });

  test("finding a file name narrows the files", async ({ page }) => {
    test.fail(true, "The page never sends what was typed, so the list stays as it was.");
    await open(page, "/hotspots", farm.id);
    await expect(files(page)).toHaveCount(3);
    await searchFor(page).fill("plan");
    await expect(files(page)).toHaveText(["docs/plan.md"], { timeout: 2_000 });
  });

  test("clearing a search that found nothing empties the box", async ({ page }) => {
    await open(page, "/hotspots", meadow.id);
    await searchFor(page).fill("plan");
    await expect(page.getByText(tt("graph.noFileMatches", { text: "plan" }))).toBeVisible();
    await page.getByRole("button", { name: tt("graph.clearSearch") }).click();
    await expect(searchFor(page)).toHaveValue("");
    await expect(page.getByText(tt("graph.noHotspotsInThisPeriod"))).toBeVisible();
  });

  for (const { tab, label, none, shows } of [
    { tab: "", label: "threads.chooseProject", none: "threads.none", shows: threads },
    {
      tab: "/timeline",
      label: "graph.chooseTimelineProjectScope",
      none: "graph.noRecordsInThisPeriod",
      shows: entries,
    },
    { tab: "/hotspots", label: "graph.chooseHotspotProjectScope", none: "graph.noHotspotsInThisPeriod", shows: files },
  ] as const) {
    test(`the project chosen on ${tab || "/threads"} decides what is listed`, async ({ page }) => {
      await open(page, tab, meadow.id);
      await expect(page.getByRole("tabpanel")).toContainText(tt(none));
      await filterSelect(page, tt(label)).selectOption({ label: "Hillside farm" });
      await expect(shows(page).filter({ hasText: /fence/i }).first()).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`project=${farm.id}`));
    });

    test(`projects that could not be read on ${tab || "/threads"} are read again`, async ({ page }) => {
      await expectRetryReads(page, {
        url: /\/api\/projects$/,
        open: () => open(page, tab, farm.id),
        failure: page.getByTestId("graph-project-data-error"),
        shows: filterSelect(page, tt(label)).getByRole("option", { name: "Hillside farm" }),
      });
    });
  }

  test("the timeline's period decides which work is listed", async ({ page }) => {
    await open(page, "/timeline", farm.id);
    await expect(entries(page).first()).toHaveText("Gate hung");
    const period = filterSelect(page, tt("graph.chooseTimelinePeriod"));
    await period.selectOption("7");
    await expect(entries(page)).toHaveText(["Gate hung", "Fence built", "Fence planned"]);
    await period.selectOption("90");
    await expect(entries(page)).toHaveText(["Gate hung", "Fence built", "Fence planned", "Barn cleared"]);
  });

  test("the timeline's view turns the chart into a table", async ({ page }) => {
    await open(page, "/timeline", farm.id);
    const chart = page.getByRole("region", { name: tt("graph.timelineChartScrollsHorizontallyThe") });
    await expect(chart).toBeVisible();
    await page
      .getByRole("radiogroup", { name: tt("graph.timelineView") })
      .getByRole("radio", { name: tt("graph.tableView") })
      .click();
    await expect(chart).toHaveCount(0);
    await expect(page.getByRole("table").first()).toContainText("Gate hung");
  });

  test("everything a thread still owes is listed in two steps", async ({ page }) => {
    await open(page, "", farm.id);
    await expect(owed(page).getByRole("listitem")).toHaveCount(5);
    await owed(page)
      .getByRole("button", { name: tt("threads.showAllOwed", { count: LEFT }) })
      .click();
    await expect(owed(page).getByRole("listitem")).toHaveCount(20);
    await owed(page)
      .getByRole("button", { name: tt("threads.loadMore") })
      .click();
    await expect(owed(page).getByRole("listitem")).toHaveCount(LEFT);
    await expect(owed(page).getByRole("button", { name: tt("threads.loadMore") })).toHaveCount(0);
  });

  for (const width of [1440, 1000])
    test(`the thread's link is copied from the reader at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const copies = await keepCopies(page);
      await open(page, "", farm.id);
      await page.getByRole("button", { name: tt("threads.copyLink") }).click();
      await expect(page.getByText(tt("threads.linkCopied"))).toBeVisible();
      expect(copies).toHaveLength(1);
      expect(new URL(copies[0]!).searchParams.get("thread")).toBe(threadId);
      await page.goto(copies[0]!);
      await expect(page.getByTestId("thread")).toContainText("Fence planned");
    });

  for (const { what, url, shows } of [
    { what: "the list of threads", url: "**/api/threads?*", shows: "thread-list-row" },
    { what: "a thread", url: /\/api\/threads\/[^/?]+/, shows: "thread" },
  ])
    test(`${what} that could not be read is read again`, async ({ page }) => {
      await expectRetryReads(page, {
        url,
        open: () => open(page, "", farm.id),
        failure: page.getByRole("tabpanel"),
        shows: page.getByTestId(shows),
      });
    });

  test("more records can be read into the two ends of a connection", async ({ page }) => {
    await open(page, "", harbourId);
    await page.getByRole("button", { name: tt("threads.moreActions") }).click();
    await page.getByRole("menuitem", { name: tt("threads.findConnection") }).click();
    const finder = page.getByTestId("graph-path");
    const ends = finder.getByLabel(tt("threads.pathFrom")).locator("option");
    const more = finder.getByRole("button", { name: tt("graph.loadMoreData") });
    await expect(more).toBeVisible();
    const before = await ends.count();
    await more.click();
    await expect.poll(() => ends.count()).toBeGreaterThan(before);
  });
});
