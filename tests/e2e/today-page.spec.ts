import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { tt, ttPattern } from "./helpers/i18n.js";
import { openOverview } from "./helpers/overview.js";
import { startOwnServer } from "./helpers/own-server.js";

const roots: string[] = [];

async function project(request: APIRequestContext, name: string): Promise<{ id: string; root: string }> {
  const root = mkdtempSync(join(tmpdir(), "today-page-fictional-"));
  roots.push(root);
  const response = await request.post("/api/projects", { data: { name, rootPath: root } });
  expect(response.ok()).toBeTruthy();
  const { id } = (await response.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  return { id, root };
}

async function finalize(
  request: APIRequestContext,
  root: string,
  key: string,
  decisions: string[],
  verification: Record<string, unknown> = { status: "passed" },
  nextSteps: string[] = [],
): Promise<void> {
  const response = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `today-${root}-${key}`,
      title: `Fictional work ${key}`,
      summary: "Fictional summary.",
      changedFiles: [],
      verification,
      workSummary: {
        outcomes: [`Outcome of ${key}`],
        scope: [],
        decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" })),
        verification: [],
        nextSteps,
      },
    },
  });
  expect(response.ok()).toBeTruthy();
}

const decisions = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${prefix} fictional decision ${index}`);

const listUrl = (id: string): string => `/dashboard?attentionProject=${id}&attentionKind=decision`;

const rows = (page: Page): Locator => page.getByTestId("attention-box").locator("[data-row]");

const rowButton = (page: Page, index: number): Locator => rows(page).nth(index).getByRole("button");

const current = (page: Page): Locator => page.getByTestId("attention-box").locator('[aria-current="true"]');

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const bounds = await locator.boundingBox();
  expect(bounds).not.toBeNull();
  return bounds!;
}

test.afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("walks the pointers with J and K, and Esc hands the keyboard back to the row @cross-browser", async ({
  page,
  request,
}) => {
  const { id, root } = await project(request, "Today Keys");
  await finalize(request, root, "keys", decisions("Keys", 3));
  await page.goto(listUrl(id));
  const reader = page.getByTestId("attention-reader");
  await expect(rows(page)).toHaveCount(3);
  const titles = await rows(page).getByRole("button").allTextContents();
  // A wide screen opens the first pointer without writing it into the address.
  await expect(reader.getByRole("heading", { level: 2 })).toHaveText(titles[0]!);
  expect(new URL(page.url()).search).toBe(`?attentionProject=${id}&attentionKind=decision`);

  await page.keyboard.press("j");
  await expect(rowButton(page, 1)).toBeFocused();
  await expect(reader.getByRole("heading", { level: 2 })).toHaveText(titles[1]!);
  await page.keyboard.press("k");
  await expect(rowButton(page, 0)).toBeFocused();
  await reader.getByRole("button", { name: tt("attention.next"), exact: true }).click();
  await expect(current(page)).toHaveText(titles[1]!);
  await reader.getByRole("button", { name: tt("attention.previous"), exact: true }).click();
  await expect(current(page)).toHaveText(titles[0]!);
  await expect(reader.getByRole("button", { name: tt("attention.previous"), exact: true })).toBeDisabled();

  await page.keyboard.press("Escape");
  await expect(reader).toHaveCount(0);
  await expect(rowButton(page, 0)).toBeFocused();
  await expect(page.getByText(tt("dashboard.nothingSelected"))).toBeVisible();
});

test("settles a decision from the reader and moves on to the next one @cross-browser", async ({ page, request }) => {
  const { id, root } = await project(request, "Today Review");
  await finalize(request, root, "review", decisions("Review", 3));
  await page.goto(listUrl(id));
  const reader = page.getByTestId("attention-reader");
  await expect(rows(page)).toHaveCount(3);
  const titles = await rows(page).getByRole("button").allTextContents();
  // The middle one, so that the next pointer is not also the first, which a wide screen opens on its own.
  await rowButton(page, 1).click();
  await reader.getByRole("button", { name: tt("common.confirm"), exact: true }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(reader.getByRole("heading", { level: 2 })).toHaveText(titles[2]!);
  await expect(current(page)).toHaveText(titles[2]!);
});

test("on a narrow screen settles the first pointer from its card and returns to the row it left @cross-browser", async ({
  page,
  request,
}) => {
  const { id, root } = await project(request, "Today Narrow");
  await finalize(request, root, "narrow", decisions("Narrow", 3));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(listUrl(id));
  const list = page.getByTestId("attention-box");
  const card = list.locator(".attention__card");
  await expect(card).toBeVisible();
  await expect(list.getByRole("heading", { name: tt("attention.upNext") })).toBeVisible();
  await expect(page.getByTestId("attention-reader")).toHaveCount(0);

  await rowButton(page, 1).click();
  await expect(page.getByTestId("attention-reader")).toBeVisible();
  await expect(list).toHaveCount(0);
  await page.getByRole("button", { name: tt("attention.backToList"), exact: true }).click();
  await expect(rowButton(page, 1)).toBeFocused();

  const second = (await card.locator(".attention__card-title").textContent())!;
  await card.getByRole("button", { name: tt("common.confirm"), exact: true }).click();
  await expect(card.locator(".attention__card-title")).not.toHaveText(second);
  await expect(rows(page)).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("keeps the page's own controls in place and the reader still, however long the list is @cross-browser", async ({
  page,
  request,
}) => {
  const { id, root } = await project(request, "Today Long");
  await finalize(request, root, "long-0", decisions("Long 0", 2));
  await page.goto(listUrl(id));
  await expect(rows(page)).toHaveCount(2);
  const controls = [
    page.getByRole("combobox").first(),
    page.getByRole("button", { name: tt("dashboard.previousWeek") }),
  ];
  const before = [];
  for (const control of controls) before.push(await box(control));

  for (let index = 1; index < 10; index++)
    await finalize(request, root, `long-${index}`, decisions(`Long ${index}`, 20));
  await finalize(request, root, "long-10", decisions("Long 10", 18));
  await page.reload();
  await expect(rows(page)).toHaveCount(50);
  await expect(page.getByTestId("attention-box")).toContainText("200");
  for (const [index, control] of controls.entries()) {
    const after = await box(control);
    // Nothing above the list moves.
    expect({ x: after.x, y: after.y }).toEqual({ x: before[index]!.x, y: before[index]!.y });
  }

  const reader = page.getByRole("region", { name: tt("dashboard.readerLabel") });
  const list = page.locator(".workbench__body");
  const height = await list.evaluate((element) => element.scrollHeight - element.clientHeight);
  expect(height).toBeGreaterThan(1000);
  const tops = new Set<number>();
  const lefts = new Set<number>();
  for (let offset = 0; offset <= height; offset += 200) {
    await list.evaluate((element, top) => (element.scrollTop = top), offset);
    const bounds = await box(reader);
    tops.add(bounds.y);
    lefts.add(bounds.x);
  }
  expect([tops.size, lefts.size]).toEqual([1, 1]);
  // The week's link ends the list: it follows the last row and never lies over one.
  await list.evaluate((element) => (element.scrollTop = element.scrollHeight));
  const last = await box(page.getByTestId("session-row").last());
  const week = await box(page.getByRole("link", { name: ttPattern("dashboard.weekTotal") }));
  expect(week.y).toBeGreaterThanOrEqual(last.y + last.height);

  // Picking another pointer half way down leaves the list where it was.
  await list.evaluate((element) => (element.scrollTop = 600));
  // Rows wholly inside the list: a click on one cut off by its edge would be scrolled into view by the browser.
  const inside = await rows(page).evaluateAll((elements) => {
    const frame = elements[0]!.closest(".workbench__body")!.getBoundingClientRect();
    return elements.flatMap((element, index) => {
      const bounds = element.getBoundingClientRect();
      return bounds.top >= frame.top && bounds.bottom <= frame.bottom ? [index] : [];
    });
  });
  expect(inside.length).toBeGreaterThan(3);
  for (const index of [inside[1]!, inside[3]!, inside[2]!]) {
    await rowButton(page, index).click();
    await expect(rowButton(page, index)).toHaveAttribute("aria-current", "true");
    expect(await list.evaluate((element) => element.scrollTop)).toBe(600);
  }
});

test("a write from another tab keeps the selected pointer and where the list was @cross-browser", async ({
  page,
  request,
}) => {
  // The notice is given by the test, at the one moment it matters.
  await page.route("**/api/events", () => undefined);
  const { id, root } = await project(request, "Today Refresh");
  for (let index = 0; index < 3; index++)
    await finalize(request, root, `refresh-${index}`, decisions(`Refresh ${index}`, 12));
  await page.setViewportSize({ width: 1440, height: 600 });
  await page.goto(listUrl(id));
  await expect(rows(page)).toHaveCount(36);
  await rowButton(page, 5).click();
  const selected = (await current(page).textContent())!;
  const list = page.locator(".workbench__body");
  await list.evaluate((element) => (element.scrollTop = 200));
  const scrolled = await list.evaluate((element) => element.scrollTop);
  expect(scrolled).toBe(200);
  const rowTop = (await box(current(page))).y;

  await finalize(request, root, "refresh-new", ["Written from another tab"]);
  const reread = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/attention");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await reread;
  await expect(page.getByTestId("attention-box")).toContainText("37");

  await expect(rows(page)).toHaveCount(37);
  await expect(current(page)).toHaveText(selected);
  await expect(page.getByTestId("attention-reader").getByRole("heading", { level: 2 })).toHaveText(selected);
  // The new record is listed above the selected one. The browser's own scroll
  // anchoring moves the offset by that row's height, so what the reader was looking at stays where it was.
  expect((await box(current(page))).y).toBe(rowTop);
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThanOrEqual(scrolled);
});

// The finished-today list is cut from the newest records of the whole database, so the tests that count it have one each.
test.describe("with a database of its own", () => {
  const ownTest = test.extend<{ ownUrl: string }>({
    ownUrl: async ({ browserName: _browser }, use) => {
      const server = await startOwnServer("today-page");
      await use(server.url);
      await server.stop();
    },
    baseURL: async ({ ownUrl }, use) => use(ownUrl),
  });

  ownTest(
    "says what was finished today and leads to the week, the day and the overview @cross-browser",
    async ({ page, request }) => {
      const { id, root } = await project(request, "Today Done");
      await finalize(request, root, "done-a", [], { status: "passed", gaps: ["Fictional gap"] });
      await finalize(request, root, "done-b", []);
      await page.goto(`/dashboard?attentionProject=${id}`);
      const done = page.getByRole("list", { name: tt("dashboard.completedTodayList") });
      await expect(done.getByTestId("session-row")).toHaveCount(2);
      // The second line is the project and the record's own summary.
      await expect(done).toContainText("Today Done · Fictional summary.");

      await done.getByRole("button", { name: "Fictional work done-b" }).click();
      await expect(
        page.getByTestId("session-row").filter({ hasText: "done-b" }).locator('[aria-current="true"]'),
      ).toHaveCount(1);
      await expect(page).toHaveURL(/session=/);
      await page.keyboard.press("Escape");
      await expect(page).not.toHaveURL(/session=/);

      const week = page.getByRole("link", { name: ttPattern("dashboard.weekTotalAllProjects") });
      await expect(week).toHaveAttribute("href", "/reports?period=week");

      await openOverview(page);
      await expect(page.getByTestId("dashboard-activity")).toBeVisible();
      await expect(page.getByTestId("dashboard-insights")).toBeVisible();
      await expect(page.getByTestId("partially-verified-sessions")).toHaveAttribute(
        "href",
        /\/sessions\?verification=partial&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/,
      );
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("dashboard-activity")).toHaveCount(0);

      const day = page.locator('[aria-current="date"]');
      await day.click();
      await expect(page).toHaveURL(/\/reports\?.*period=day/);

      // The history list reads the link: the partly verified record is listed and the other is not.
      await page.goto(`/dashboard?attentionProject=${id}`);
      await openOverview(page);
      await page.getByTestId("partially-verified-sessions").click();
      await expect(page).toHaveURL(/\/sessions\?.*verification=partial/);
      const listed = page.getByTestId("session-row");
      await expect(listed.filter({ hasText: "Fictional work done-a" }).first()).toBeVisible();
      await expect(listed.filter({ hasText: "Fictional work done-b" })).toHaveCount(0);
    },
  );

  ownTest(
    "a merged row at the head of the list opens with its first record selected @cross-browser",
    async ({ page, request }) => {
      const { id, root } = await project(request, "Today Merged");
      await finalize(request, root, "merged", decisions("Merged", 4));
      await page.goto(`/dashboard?attentionProject=${id}`);
      const group = page.getByTestId("attention-box").getByTestId("attention-group");
      const title = group.getByRole("button", { name: tt("attention.groupTitles.decision", { count: 4 }) });
      await expect(title).toHaveAttribute("aria-expanded", "true");
      await expect(rows(page)).toHaveCount(3);
      await expect(rowButton(page, 0)).toHaveAttribute("aria-current", "true");
      const reader = page.getByTestId("attention-reader");
      await expect(reader.getByRole("heading", { level: 2 })).toHaveText(await rowButton(page, 0).innerText());
      // All four of the merged row, though it lists three; today's one finished work is no reminder.
      await expect(reader).toContainText(tt("attention.position", { index: 1, total: 4 }));

      // Folding it by hand stays folded.
      await title.click();
      await expect(title).toHaveAttribute("aria-expanded", "false");
      await expect(rows(page)).toHaveCount(0);
    },
  );

  ownTest(
    "the reader counts what is not loaded yet, as the foot does, and reads on through it @cross-browser",
    async ({ page, request }) => {
      const { id, root } = await project(request, "Today Unloaded");
      await finalize(request, root, "unloaded", decisions("Unloaded", 4), undefined, ["Fictional next step"]);
      // One row at a time: the merged row of four first, the open item only after more is loaded.
      await page.route("**/api/attention?*", (route) =>
        route.continue({ url: route.request().url().replace("rows=50", "rows=1").replace("rows=100", "rows=2") }),
      );
      await page.goto(`/dashboard?attentionProject=${id}`);
      const reader = page.getByTestId("attention-reader");
      const foot = page.getByTestId("attention-shown");
      const next = reader.getByRole("button", { name: tt("attention.next") });
      // Five reminders, as the foot says; today's one finished work is no reminder.
      const at = (index: number) => tt("attention.position", { index, total: 5 });
      await expect(foot).toHaveText(tt("attention.shownOf", { shown: 4, count: 5 }));
      await expect(reader).toContainText(at(1));
      await next.click();
      await next.click();
      await expect(reader).toContainText(at(3));

      await next.click();
      await expect(reader).toContainText(at(5));
      // Everything is listed now, and the total has not moved.
      await expect(foot).toHaveCount(0);

      await next.click();
      const panel = page.locator(".ui-side-panel");
      await expect(panel).toBeVisible();
      await expect(panel).not.toContainText(ttPattern("attention.position"));
      await page.keyboard.press("k");
      await expect(reader).toContainText(at(5));
    },
  );
});

for (const width of [1440, 390] as const) {
  test(`the page has no axe violations at ${width} @accessibility @cross-browser`, async ({ page, request }) => {
    const { id, root } = await project(request, `Today Axe ${width}`);
    await finalize(request, root, "axe", decisions("Axe", 4));
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/dashboard?attentionProject=${id}`);
    await expect(page.getByTestId("attention-box").getByTestId("attention-group")).toBeVisible();
    const check = async (): Promise<void> => {
      const result = await new AxeBuilder({ page }).include("#main").analyze();
      expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.html}`)).toEqual([]);
    };
    await check();
    await openOverview(page);
    await expect(page.getByTestId("dashboard-insights")).toBeVisible();
    await check();
  });
}
