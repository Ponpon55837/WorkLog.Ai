import { expect, test, type Page } from "@playwright/test";
import { textIn, ttPattern } from "./helpers/i18n.js";
import { TEN_THOUSANDS, USAGE_PROJECTS, usageScanFixture } from "./helpers/usage-fixture.js";

async function mockUsage(page: Page, scan: "ok" | "error"): Promise<void> {
  await page.route("**/api/usage/projects", (route) => route.fulfill({ json: USAGE_PROJECTS }));
  await page.route("**/api/usage/scan", (route) =>
    scan === "ok"
      ? route.fulfill({ json: usageScanFixture() })
      : route.fulfill({ status: 500, json: { code: "usage_failed", error: "internal detail" } }),
  );
}

for (const width of [1440, 375]) {
  test(`usage page shows headline tokens, composition, trend, models and the 5-hour block at ${width}`, async ({
    page,
  }) => {
    await mockUsage(page, "ok");
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/usage");

    const summary = page.getByTestId("usage-summary");
    await expect(summary).toBeVisible();
    await expect(summary).toContainText(textIn("zh-TW", "usage.whereTitle"));
    // Design change: the headline number is the page title, not a card.
    await expect(page.getByRole("heading", { level: 1 })).toContainText(`210 ${TEN_THOUSANDS}`);
    await expect(summary).toContainText(`3,840 ${TEN_THOUSANDS}`);
    await expect(summary).not.toContainText(/費用|額度|成本/);

    const composition = page.getByTestId("usage-composition");
    await composition.getByText(textIn("zh-TW", "usage.compositionTitle")).click();
    await expect(composition).toContainText(textIn("zh-TW", "usage.compositionCounted"));
    await expect(composition).toContainText(textIn("zh-TW", "usage.compositionCache"));
    await expect(composition).toContainText(textIn("zh-TW", "usage.cacheReadMultiple", { multiple: "18.3" }));

    await expect(page.getByRole("img", { name: textIn("zh-TW", "usage.trendLabel") })).toBeVisible();
    const blocks = page.getByTestId("usage-blocks");
    await expect(blocks).toContainText("Claude");
    await expect(blocks.getByRole("meter").or(blocks.getByRole("img")).first()).toBeVisible();
    // Design change: models and conversations are collapsed sections of the reading column.
    await page.getByTestId("usage-models").getByText(textIn("zh-TW", "usage.modelsTitle")).click();
    await page.getByTestId("usage-sessions").getByText(textIn("zh-TW", "usage.sessionsTitle")).click();
    await expect(page.getByTestId("usage-models")).toContainText(textIn("zh-TW", "usage.modelUnlabelled"));
    await expect(page.getByTestId("usage-models").getByRole("row")).toHaveCount(4);
    await expect(page.getByTestId("usage-sessions").getByRole("row")).toHaveCount(3);

    const overflow = await page.evaluate(() => ({
      x: document.documentElement.scrollWidth - window.innerWidth,
      y: document.documentElement.scrollHeight - window.innerHeight,
    }));
    expect(overflow.x).toBeLessThanOrEqual(0);
    expect(overflow.y).toBeLessThanOrEqual(0);

    if (width >= 1440) {
      // Design change: there is no side column of controls; what stays in place while reading is the toolbar.
      await page.locator(".workbench__reader").evaluate((column) => column.scrollTo(0, column.scrollHeight));
      await expect(page.getByRole("button", { name: textIn("zh-TW", "manage.nextItem") })).toBeInViewport();
    }
  });
}

test("the days under the chart stand clear of one another on a phone @cross-browser", async ({ page }) => {
  await mockUsage(page, "ok");
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/usage");
  const days = page.getByTestId("usage-trend").locator(".ui-stacked-bar__tick span");
  await expect(days.first()).toBeVisible();
  const edges = await days.evaluateAll((all) =>
    all.map((day) => day.getBoundingClientRect()).map(({ left, right }) => ({ left, right })),
  );
  expect(edges.length).toBeGreaterThan(3);
  for (const [index, { left }] of edges.slice(1).entries())
    expect(left - edges[index]!.right, `day ${index + 1} to the next`).toBeGreaterThanOrEqual(4);
});

test("projects that share a folder are grouped, selectable as a whole, and show their unallocated conversations", async ({
  page,
}) => {
  await mockUsage(page, "ok");
  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto("/usage");

  // Design change: the project picker is a collapsed section.
  await page.getByText(textIn("zh-TW", "manage.usageProjects")).click();
  const group = page.getByTestId("usage-group");
  await expect(group).toContainText("Fictional Barn, Fictional Mill");
  await group.getByRole("button", { name: textIn("zh-TW", "usage.groupSelect") }).click();
  await expect(page.getByRole("checkbox", { name: "Fictional Barn" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Fictional Mill" })).toBeChecked();
  await expect(group.getByRole("button", { name: textIn("zh-TW", "usage.groupClear") })).toBeVisible();

  const shared = page.getByTestId("usage-shared");
  await shared.getByText(textIn("zh-TW", "usage.sharedTitle")).click();
  await expect(shared).toContainText(
    textIn("zh-TW", "usage.sharedUnallocated", { projects: "Fictional Barn, Fictional Mill" }),
  );
  await expect(shared.getByTestId("usage-allocated")).toHaveCount(2);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("the range stays on screen and the scan button follows the list however many projects are tracked", async ({
  page,
}) => {
  const items = Array.from({ length: 30 }, (_, index) => ({
    id: `usage-many-${index}`,
    name: `Fictional Field ${index + 1}`,
    current: false,
    sources: { claudeFolders: 1, codexFiles: 0 },
  }));
  await page.route("**/api/usage/projects", (route) => route.fulfill({ json: { items, groups: [] } }));
  await page.route("**/api/usage/scan", (route) => route.fulfill({ json: usageScanFixture() }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/usage");

  // Design change: the range is the page's action row; the scan button is at the end of the project picker.
  const scan = page.getByTestId("usage-scan");
  const range = page.getByRole("radiogroup", { name: textIn("zh-TW", "usage.range") });
  await page.getByText(textIn("zh-TW", "manage.usageProjects")).click();
  const controls = page.getByTestId("usage-controls");
  await expect(controls.getByTestId("usage-project")).toHaveCount(30);
  await expect(range).toBeInViewport({ ratio: 1 });

  await controls.getByTestId("usage-project").last().scrollIntoViewIfNeeded();
  await expect(controls.getByRole("checkbox", { name: "Fictional Field 30" })).toBeInViewport();
  // The project rows scroll inside their own box, so the button below them is a short scroll away.
  await scan.scrollIntoViewIfNeeded();
  await expect(scan).toBeInViewport({ ratio: 1 });
});

// Design change: one reading column replaces the side column and the rows of cards.
test("the usage sections stack in one column with the daily chart first", async ({ page }) => {
  await mockUsage(page, "ok");
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto("/usage");
  await expect(page.getByTestId("usage-summary")).toBeVisible();

  const box = async (testId: string) => {
    const bounds = await page.getByTestId(testId).boundingBox();
    if (!bounds) throw new Error(`${testId} is not rendered`);
    return {
      left: Math.round(bounds.x),
      width: Math.round(bounds.width),
      top: bounds.y,
      end: bounds.y + bounds.height,
    };
  };
  // Polled, because the cards settle a few pixels after their entrance.
  await expect(async () => {
    const trend = await box("usage-trend");
    const main = await box("usage-summary");
    const blocks = await box("usage-blocks");
    expect(main.top).toBeGreaterThanOrEqual(trend.end);
    expect(blocks.top).toBeGreaterThanOrEqual(main.end);
    expect([main.left, main.width]).toEqual([trend.left, trend.width]);
    expect([blocks.left, blocks.width]).toEqual([trend.left, trend.width]);
    expect(trend.width).toBeLessThanOrEqual(640);
  }).toPass();
});

test("a failed scan shows an error with a retry that loads the result", async ({ page }) => {
  await mockUsage(page, "error");
  await page.goto("/usage");
  const error = page.getByTestId("usage-error");
  await expect(error).toBeVisible();
  await expect(error).not.toContainText("internal detail");

  await page.unroute("**/api/usage/scan");
  await page.route("**/api/usage/scan", (route) => route.fulfill({ json: usageScanFixture() }));
  await error.getByRole("button", { name: textIn("zh-TW", "common.retry") }).click();
  await expect(page.getByTestId("usage-summary")).toBeVisible();
});

test("the scan note says how many earlier parent conversations were read", async ({ page }) => {
  const scan = usageScanFixture();
  await page.route("**/api/usage/projects", (route) => route.fulfill({ json: USAGE_PROJECTS }));
  await page.route("**/api/usage/scan", (route) =>
    route.fulfill({ json: { ...scan, cache: { ...scan.cache, parentProbes: 2 } } }),
  );
  await page.goto("/usage");
  await expect(page.getByText(ttPattern("usage.cacheNoteWithParents", { parentProbes: 2 }))).toBeVisible();
});

test("forks without their complete parent raise a warning that is absent otherwise", async ({ page }) => {
  await mockUsage(page, "ok");
  await page.goto("/usage");
  await expect(page.getByTestId("usage-summary")).toBeVisible();
  await expect(page.getByTestId("usage-fork-unverified")).toHaveCount(0);

  await page.unroute("**/api/usage/scan");
  await page.route("**/api/usage/scan", (route) =>
    route.fulfill({
      json: { ...usageScanFixture(), unreadableFiles: 1, forkParents: { unreadableFiles: 1, unverifiedForks: 2 } },
    }),
  );
  await page.reload();
  await expect(page.getByTestId("usage-fork-unverified")).toContainText(
    textIn("zh-TW", "usage.forkUnverifiedDescription", { count: 2 }),
  );
  await expect(page.getByTestId("usage-unreadable")).toContainText(
    textIn("zh-TW", "usage.unreadableDescription", { count: 1 }),
  );
});

test("damaged records of no known project raise a warning that is absent otherwise", async ({ page }) => {
  await mockUsage(page, "ok");
  await page.goto("/usage");
  await expect(page.getByTestId("usage-summary")).toBeVisible();
  await expect(page.getByTestId("usage-unattributed")).toHaveCount(0);

  await page.unroute("**/api/usage/scan");
  await page.route("**/api/usage/scan", (route) =>
    route.fulfill({ json: { ...usageScanFixture(), unattributedFiles: 3 } }),
  );
  await page.reload();
  await expect(page.getByTestId("usage-unattributed")).toContainText(
    textIn("zh-TW", "usage.unattributedDescription", { count: 3 }),
  );
});
