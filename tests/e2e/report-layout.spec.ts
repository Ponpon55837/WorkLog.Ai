// The report as chapters on the left and reading on the right.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const RECORDS = 200;
const DATE = "2026-09-10";

let root = "";
let projectId = "";

async function finalize(request: APIRequestContext, key: string, title: string, completedAt: string, extra = {}) {
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `${key}-${root}`,
      title,
      summary: "Fictional completed work.",
      completedAt,
      changedFiles: [],
      verification: { status: "passed" },
      ...extra,
    },
  });
  expect(saved.ok()).toBeTruthy();
  return ((await saved.json()) as { session: { id: string } }).session.id;
}

/** A summary of the fixture's week, saved as an Agent would. */
async function summarize(request: APIRequestContext, title: string, source: string) {
  const asked = await request.post("/api/reports/synthesis-requests", {
    data: { period: "week", date: DATE, projectId },
  });
  const requestId = ((await asked.json()) as { request: { id: string } }).request.id;
  await request.get(`/api/reports/synthesis-requests/${requestId}/context`);
  const saved = await request.post("/api/reports/summaries", {
    data: {
      requestId,
      title,
      executiveSummary: "Fictional executive summary.",
      highlights: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [source],
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    },
  });
  expect(saved.ok()).toBeTruthy();
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  root = mkdtempSync(join(tmpdir(), "wi-e2e-report-layout-"));
  const project = await (
    await request.post("/api/projects", { data: { name: `Fictional layout ${root.slice(-6)}`, rootPath: root } })
  ).json();
  projectId = project.id;
  await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } });
  for (let index = 0; index < RECORDS; index += 1) {
    const second = String(index % 60).padStart(2, "0");
    const minute = String(Math.floor(index / 60)).padStart(2, "0");
    const id = await finalize(
      request,
      `layout-${index}`,
      `Fictional record ${String(index).padStart(3, "0")}`,
      `${DATE}T08:${minute}:${second}Z`,
      index === 0 ? { verification: { status: "passed", gaps: ["Fictional gap"] } } : {},
    );
    // The overview then has the two actions no other chapter has.
    if (index === RECORDS - 1) await summarize(request, "Fictional weekly summary", id);
  }
});

test.afterAll(async ({ request }) => {
  await request.patch(`/api/projects/${projectId}`, { data: { status: "ignored" } });
  if (root) rmSync(root, { recursive: true, force: true });
});

// Changes are announced by the test, at the moment it chooses.
test.beforeEach(async ({ page }) => {
  await page.route("**/api/events", () => undefined);
});

const address = (tab: string, more = "") => `/reports${tab}?period=week&date=${DATE}&project=${projectId}${more}`;
const reader = (page: Page) => page.locator(".workbench__reader");
const toolbar = (page: Page) => page.getByRole("toolbar", { name: tt("reports.reportActions") });
const chapter = (page: Page, name: string) => page.getByRole("tab", { name: new RegExp(`^${name}`) });
const announceChange = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

async function places(page: Page): Promise<string> {
  const boxes = [(await reader(page).boundingBox())!.y];
  for (const key of ["reportCopy.basic", "common.export", "reports.previousChapter", "reports.nextChapter"] as const) {
    const box = (await toolbar(page)
      .getByRole("button", { name: tt(key), exact: true })
      .boundingBox())!;
    boxes.push(box.x, box.y);
  }
  return boxes.map(Math.round).join(" ");
}

const scrollToEnd = (page: Page) =>
  page.evaluate(() => {
    for (const element of document.querySelectorAll(".workbench__reader, .workbench__body")) {
      element.scrollTop = element.scrollHeight;
    }
  });

test("the actions on the report and the reader's top stay put with 200 records @cross-browser", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto(address("/raw"));
  await expect(page.getByRole("tabpanel").getByRole("list")).toBeVisible();
  for (const rows of [50, 100, 150, 200]) {
    await expect(page.getByRole("tabpanel").getByRole("listitem")).toHaveCount(rows);
    if (rows < 200) await page.getByTestId("raw-records-more").click();
  }
  await expect(page.getByTestId("raw-records-more")).toHaveCount(0);
  const seen = new Set<string>([await places(page)]);
  for (const key of [
    "common.overview",
    "labels.work",
    "labels.trend",
    "labels.risks",
    "labels.rawRecords",
    "labels.evidence",
  ] as const) {
    await chapter(page, tt(key)).click();
    await expect(page.getByRole("tabpanel")).toBeVisible();
    await expect.poll(() => places(page)).toBe([...seen][0]);
    if (key === "common.overview") {
      await expect(toolbar(page).getByRole("button", { name: tt("reports.moreActions") })).toBeVisible();
      await expect.poll(() => places(page)).toBe([...seen][0]);
    }
    await scrollToEnd(page);
    seen.add(await places(page));
  }
  expect([...seen]).toHaveLength(1);
});

test("a record written elsewhere keeps the loaded rows, the open Session and the reading position", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.goto(address("/raw"));
  const panel = page.getByRole("tabpanel");
  const rows = panel.getByTestId("session-row");
  await expect(rows.first()).toBeVisible();
  await panel.getByTestId("raw-records-more").click();
  // The keyboard goes on at the first of the new rows.
  await expect(rows.nth(50).getByRole("button").first()).toBeFocused();
  const shown = panel.getByTestId("raw-records-shown");
  await expect(shown).toHaveText(tt("attention.shownOf", { shown: 100, count: RECORDS }));
  // Design change: the list scrolls with the reader, so the reading position is that of the rows in the window.
  // The rows fill the window, with room left below: a row arriving above can push the reading no further otherwise.
  await rows.nth(1).evaluate((element) => element.scrollIntoView({ block: "start" }));
  expect(await reader(page).evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const read = panel.getByRole("button", { name: (await rows.nth(2).getByRole("button").first().textContent())! });
  const place = async () => Math.round((await read.boundingBox())!.y);
  const before = await place();

  const written = page.waitForResponse((response) => response.url().includes("/api/sessions?"));
  await finalize(request, `layout-late-${Date.now()}`, "Fictional late record", `${DATE}T12:00:00Z`);
  await announceChange(page);
  await written;
  await expect(shown).toHaveText(tt("attention.shownOf", { shown: 100, count: RECORDS + 1 }));
  // The new record pushes the rows down by one; the rows being read stay where they were.
  await expect.poll(async () => Math.abs((await place()) - before)).toBeLessThanOrEqual(1);

  // The open Session and the place under it survive the same.
  const title = await rows.nth(2).getByRole("button").first().textContent();
  await rows.nth(2).getByRole("button").first().click();
  const session = page.locator(".ui-side-panel");
  await expect(session.getByRole("heading", { level: 2, name: title!.trim() })).toBeVisible();
  // F gives an opened record the whole page too, and Esc leaves the full page before closing it.
  const beside = (await session.boundingBox())!.width;
  await page.keyboard.press("f");
  await expect.poll(async () => (await session.boundingBox())!.width).toBeGreaterThan(beside + 200);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await session.boundingBox())!.width).toBe(beside);
  const again = page.waitForResponse((response) => response.url().includes("/api/sessions?"));
  await finalize(request, `layout-later-${Date.now()}`, "Fictional later record", `${DATE}T12:00:01Z`);
  await announceChange(page);
  await again;
  await expect(session.getByRole("heading", { level: 2, name: title!.trim() })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(session).toHaveCount(0);
  await expect(shown).toHaveText(tt("attention.shownOf", { shown: 100, count: RECORDS + 2 }));
});

test("chapters are walked by keyboard and by the toolbar @cross-browser", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(address(""));
  const selected = (name: string) => expect(chapter(page, name)).toHaveAttribute("aria-selected", "true");
  await selected(tt("common.overview"));
  await page.keyboard.press("j");
  await selected(tt("labels.work"));
  await page.keyboard.press("k");
  await selected(tt("common.overview"));
  await toolbar(page)
    .getByRole("button", { name: tt("reports.nextChapter"), exact: true })
    .click();
  await selected(tt("labels.work"));
  await toolbar(page)
    .getByRole("button", { name: tt("reports.previousChapter"), exact: true })
    .click();
  await selected(tt("common.overview"));
  // F gives the reading the whole row, and gives it back.
  await page.keyboard.press("f");
  await expect(chapter(page, tt("common.overview"))).toBeHidden();
  await toolbar(page)
    .getByRole("button", { name: tt("session.exitFullPage"), exact: true })
    .click();
  await chapter(page, tt("common.overview")).focus();
  await page.keyboard.press("ArrowDown");
  await selected(tt("labels.work"));
  await expect(chapter(page, tt("labels.work"))).toBeFocused();
  await page.keyboard.press("End");
  await selected(tt("labels.evidence"));
});

test("on a narrow screen a chapter replaces the list, and leaving it gives the focus back @cross-browser", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address(""));
  await expect(page.getByRole("tabpanel")).toHaveCount(0);
  await chapter(page, tt("labels.work")).click();
  await expect(page.getByRole("tabpanel")).toBeVisible();
  // Design change: each chapter is headed by what it tells.
  await expect(page.getByRole("heading", { level: 2, name: tt("reports.headWork"), exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tabpanel")).toHaveCount(0);
  await expect(chapter(page, tt("labels.work"))).toBeFocused();
  await chapter(page, tt("labels.risks")).click();
  await toolbar(page)
    .getByRole("button", { name: tt("reports.backToChapters"), exact: true })
    .click();
  await expect(chapter(page, tt("labels.risks"))).toBeFocused();
});

test("the period arrows step one period and stop at the current one @cross-browser", async ({ page }) => {
  await page.goto(address(""));
  const next = page.getByRole("button", { name: tt("reports.nextPeriod"), exact: true });
  await page.getByRole("button", { name: tt("reports.previousPeriod"), exact: true }).click();
  await expect(page).toHaveURL(/date=2026-09-03/);
  await next.click();
  await expect(page).toHaveURL(new RegExp(`date=${DATE}`));
  await page.goto(`/reports?period=week&project=${projectId}`);
  await expect(page.getByRole("tab").first()).toBeVisible();
  await expect(next).toBeDisabled();
  // A disabled arrow has no border or fill to show it, so its own colour has to.
  const colour = (element: Element) => getComputedStyle(element.querySelector("svg")!).color;
  const previous = page.getByRole("button", { name: tt("reports.previousPeriod"), exact: true });
  await expect.poll(() => next.evaluate(colour)).not.toBe(await previous.evaluate(colour));
});

test("the partially verified number opens the Sessions it counts, also after a reload @cross-browser", async ({
  page,
}) => {
  await page.goto(address(""));
  await page.getByTestId("partially-verified-sessions").first().click();
  const filters = page.getByRole("group", { name: tt("ui.appliedFilters") });
  const chips = filters.getByRole("button");
  await expect(page).toHaveURL(/\/sessions\?.*verification=partial/);
  await expect(page.getByTestId("session-row")).toHaveCount(1);
  const opened = { url: page.url(), chips: await chips.allInnerTexts() };
  // The address alone says the filter, its label and the records: the same again after a reload, and in a tab of its own.
  for (const load of [undefined, () => page.reload(), () => page.goto(opened.url)]) {
    await load?.();
    await expect(page.getByTestId("session-row")).toHaveCount(1);
    await expect(page.getByTestId("session-row")).toContainText("Fictional record 000");
    await expect(filters.getByRole("button", { name: new RegExp(tt("common.partiallyVerified")) })).toBeVisible();
    await expect(chips).toHaveText(opened.chips);
    expect(page.url()).toBe(opened.url);
  }
  await filters.getByRole("button", { name: new RegExp(tt("common.partiallyVerified")) }).click();
  await expect(page).not.toHaveURL(/verification=/);
  // Clearing holds as well: no filter comes back with the page.
  const left = page.url();
  await expect.poll(() => page.getByTestId("session-row").count()).toBeGreaterThan(1);
  await page.reload();
  await expect.poll(() => page.getByTestId("session-row").count()).toBeGreaterThan(1);
  expect(page.url()).toBe(left);
  await expect(filters.getByRole("button", { name: new RegExp(tt("common.partiallyVerified")) })).toHaveCount(0);
});

test("a period written on two lines leaves the date button where it is", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 900 });
  const control = page.getByTestId("report-period-date-control");
  const range = page.locator(".reports__range");
  const placed = async (period: string) => {
    // Another year than today's is written at both ends, as around New Year.
    await page.goto(`/reports?period=${period}&date=2020-01-15&project=${projectId}`);
    await expect(range).toContainText("2020");
    const lines = await range.evaluate((element) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      return new Set([...text.getClientRects()].map(({ top }) => Math.round(top))).size;
    });
    return { lines, y: (await control.boundingBox())!.y };
  };
  const day = await placed("day");
  const month = await placed("month");
  expect([day.lines, month.lines]).toEqual([1, 2]);
  expect(month.y).toBe(day.y);
});

test("the summarized and original versions switch, and a past version is removed", async ({ page, request }) => {
  const source = await finalize(request, "layout-source", "Fictional summarized record", `${DATE}T07:00:00Z`);
  for (const title of ["Fictional first version", "Fictional second version"]) {
    await summarize(request, title, source);
  }
  await page.goto(address("/overview"));
  const card = page.getByTestId("report-synthesis");
  const versions = page.getByRole("radiogroup", { name: tt("reports.reportVersion") });
  await expect(card).toContainText("Fictional second version");
  const synthesized = card.locator(".synthesis-presentation__body");
  await versions.getByRole("radio", { name: tt("reports.rawVersion") }).click();
  await expect(synthesized).toBeHidden();
  await expect(page.getByRole("heading", { name: tt("reports.completedWork") })).toBeVisible();
  // The version picked by hand stays picked across chapters.
  await chapter(page, tt("labels.work")).click();
  await chapter(page, tt("common.overview")).click();
  await expect(versions.getByRole("radio", { name: tt("reports.rawVersion") })).toBeChecked();
  await versions.getByRole("radio", { name: tt("reports.agentVersion") }).click();
  await expect(synthesized).toBeVisible();

  await card
    .locator("summary")
    .filter({ hasText: tt("reports.pastVersions") })
    .click();
  // A past version picked by hand stays picked when the data is read again.
  const first = card.getByRole("button", { name: /^Fictional first version/ });
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  const reread = page.waitForResponse((response) => response.url().includes("/api/reports?"));
  await finalize(request, `layout-reread-${Date.now()}`, "Fictional record after the report", `${DATE}T07:30:00Z`);
  await announceChange(page);
  await reread;
  await page.waitForLoadState("networkidle");
  await expect(first).toHaveAttribute("aria-pressed", "true");

  const remove = card.getByRole("button", {
    name: tt("reports.removeVersion", { title: "Fictional first version" }),
  });
  await remove.click();
  await page.getByRole("button", { name: tt("reports.removeVersionConfirm"), exact: true }).click();
  await expect(remove).toHaveCount(0);
  await expect(card).toContainText("Fictional second version");
});

test("a day of the year's activity opens that day's report", async ({ page }) => {
  await page.goto(address("/trend"));
  // The last cell is today, whatever the day the test runs on.
  const day = page
    .getByRole("group", { name: tt("dashboard.activityCalendarLabel") })
    .locator("[data-date]")
    .last();
  const date = await day.getAttribute("data-date");
  await day.click();
  await expect(page).toHaveURL(/\/reports\/overview\?.*period=day/);
  await expect(chapter(page, tt("common.overview"))).toHaveAttribute("aria-selected", "true");
  // Today is the default date and is left out of the address.
  expect(new URL(page.url()).searchParams.get("date") ?? date).toBe(date);
  await expect(page.getByTestId("report-period-date-control")).toContainText(date!.replaceAll("-", "/"));
});

test("every chapter has no serious axe violations @accessibility", async ({ page }) => {
  for (const tab of ["/overview", "/work", "/trend", "/risks", "/raw", "/evidence"]) {
    await page.goto(address(tab));
    await expect(page.getByRole("tabpanel")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).include(".workbench").analyze();
    expect(violations.filter((violation) => ["critical", "serious"].includes(violation.impact ?? ""))).toEqual([]);
  }
});

for (const width of [700, 390, 375]) {
  test(`the bar of report actions stays inside the reader at ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(address("/overview", "&section=overview"));
    await expect(toolbar(page)).toBeVisible();
    const { scrolls, bar, view } = await reader(page).evaluate((element) => {
      const box = element.querySelector("[data-reader-bar]")!.getBoundingClientRect();
      return { scrolls: element.scrollWidth - element.clientWidth, bar: box, view: element.getBoundingClientRect() };
    });
    expect(scrolls).toBe(0);
    expect(bar.left).toBeGreaterThanOrEqual(view.left);
    expect(bar.right).toBeLessThanOrEqual(view.right);
  });
}
