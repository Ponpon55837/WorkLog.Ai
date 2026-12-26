import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";
import { TOOLS_INSET, toolsInset } from "./helpers/reader-edges.js";

const LONG = 200;
let root = "";
let projectId = "";
let serial = 0;
const longIds: string[] = [];

async function record(
  request: APIRequestContext,
  title: string,
  minutesAgo: number,
  status = "passed",
  projectRoot = root,
) {
  const response = await request.post("/api/work/finalize", {
    data: {
      projectRoot,
      idempotencyKey: `threads-${root}-${serial++}`,
      title,
      summary: `Fictional summary of ${title}.`,
      changedFiles: ["src/pier.ts"],
      verification: { status },
      completedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    },
  });
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { session: { id: string } }).session.id;
}

async function continues(request: APIRequestContext, from: string, to: string): Promise<void> {
  const response = await request.post(`/api/sessions/${from}/links`, {
    data: { relatedSessionId: to, relation: "continues" },
  });
  expect(response.ok()).toBeTruthy();
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  root = mkdtempSync(join(tmpdir(), "threads-fictional-"));
  const project = await request.post("/api/projects", { data: { name: "Thread Harbour", rootPath: root } });
  projectId = ((await project.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  for (let i = 1; i <= LONG; i++) {
    longIds.push(await record(request, `Pier step ${i}`, 10_000 - i, i === 2 ? "failed" : "passed"));
    if (i > 1) await continues(request, longIds[i - 1]!, longIds[i - 2]!);
  }
  const first = await record(request, "Lantern sketch", 30_000);
  await continues(request, await record(request, "Lantern wiring", 29_000, "in_progress"), first);
});
test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  // Other tests write to the same server meanwhile; a test that wants a write to arrive asks for the refresh itself.
  await page.route("**/api/events", () => undefined);
});

const listRows = (page: Page) => page.getByTestId("thread-list-row");
const lineRows = (page: Page) => page.getByTestId("thread-row");
/** The title on the line: the chosen row's detail, read under it, can link the same Session by name. */
const onLine = (page: Page, title: string) => page.locator(".thread-line__title", { hasText: title });
const top = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => element.getBoundingClientRect().top);

async function openLongThread(page: Page): Promise<void> {
  await page.goto(`/graph?project=${projectId}`);
  await expect(page.getByTestId("thread")).toContainText("Pier step 1");
}

/** Opens the fold and reads every page of it. */
async function expandAll(page: Page): Promise<void> {
  await page.getByTestId("thread-fold").click();
  const more = page.getByTestId("thread").getByRole("button", { name: tt("threads.loadMore") });
  await expect(more).toBeVisible();
  for (let shown = await lineRows(page).count(); shown < LONG; shown = await lineRows(page).count()) {
    await more.click();
    await expect.poll(() => lineRows(page).count()).toBeGreaterThan(shown);
  }
}

test("lists threads newest first and reads one as a line with the middle folded", async ({ page }) => {
  await openLongThread(page);
  await expect(listRows(page)).toHaveCount(2);
  await expect(listRows(page).first()).toContainText("Pier step 1");
  await expect(listRows(page).first()).toHaveAttribute("aria-current", "true");
  await expect(listRows(page).first()).toContainText(tt("threads.sessions", { count: LONG }));
  await expect(page.getByTestId("thread-lead")).toContainText(`Pier step ${LONG}`);
  await expect(page.getByTestId("thread-owed")).toContainText("Pier step 2");
  // A failed record is labelled so, once: neither the owed list nor the line adds that verification failed.
  const owed = page.getByTestId("thread-owed").locator("li").filter({ hasText: "Pier step 2" });
  await expect(owed).toContainText(tt("common.failed"));
  await expect(page.getByTestId("thread")).not.toContainText(tt("graph.verificationFailed"));

  const folded = await lineRows(page).count();
  expect(folded).toBeLessThanOrEqual(23);
  const fold = page.getByTestId("thread-fold");
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => lineRows(page).count()).toBeGreaterThan(folded);
  await fold.click();
  await expect(lineRows(page)).toHaveCount(folded);
});

test("searches the thread list by the titles of its ends", async ({ page }) => {
  await openLongThread(page);
  await page.getByLabel(tt("threads.search")).fill("Lantern");
  await expect(listRows(page)).toHaveCount(1);
  await expect(page.getByTestId("thread")).toContainText("Lantern wiring");
  await expect(page).toHaveURL(/q=Lantern/);
  await page.getByLabel(tt("threads.search")).fill("zz-no-such-thread");
  await expect(listRows(page)).toHaveCount(0);
  await expect(page.getByText(tt("threads.noMatch"))).toBeVisible();
});

test("keeps the page actions and the side column in place beside 200 rows", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLongThread(page);
  const side = page.locator(".workbench__side");
  await expect(side.getByTestId("thread-detail")).toContainText(`Pier step ${LONG}`);
  const next = page.getByRole("button", { name: tt("threads.next") });
  const before = await next.boundingBox();

  await expandAll(page);
  await expect(lineRows(page)).toHaveCount(LONG);

  const tops = new Set<number>();
  const main = page.locator(".workbench__main");
  for (const at of [0, 0.25, 0.5, 0.75, 1]) {
    await main.evaluate((element, part) => element.scrollTo(0, part * element.scrollHeight), at);
    tops.add(await top(page, ".workbench__side"));
    expect(await next.boundingBox()).toEqual(before);
  }
  expect(await main.evaluate((element) => element.scrollTop)).toBeGreaterThan(1000);
  expect([...tops]).toHaveLength(1);
});

test("moves between threads by keyboard and returns focus on a narrow screen", async ({ page }) => {
  await openLongThread(page);
  await expect(listRows(page)).toHaveCount(2);
  await page.keyboard.press("j");
  await expect(listRows(page).nth(1)).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("thread")).toContainText("Lantern wiring");
  await page.keyboard.press("k");
  await expect(listRows(page).first()).toHaveAttribute("aria-current", "true");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("thread")).toBeHidden();
  await listRows(page).nth(1).click();
  await expect(page.getByTestId("thread")).toContainText("Lantern wiring");
  await page.keyboard.press("Escape");
  await expect(listRows(page).nth(1)).toBeFocused();
});

test("opens the whole Session from the chosen row and returns", async ({ page }) => {
  // With the side column: the button that opened it stands there.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLongThread(page);
  const read = page.getByTestId("thread-detail").getByRole("button", { name: tt("threads.readWholeSession") });
  await read.click();
  const panel = page.getByRole("region", { name: tt("session.sessionDetails") });
  await expect(panel).toContainText(`Pier step ${LONG}`);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(read).toBeFocused();
});

test("has no axe violations in the thread view @accessibility", async ({ page }) => {
  await openLongThread(page);
  await expect(page.getByTestId("thread-detail")).toContainText(`Pier step ${LONG}`);
  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    if (size.width < 768) await listRows(page).first().click();
    const results = await new AxeBuilder({ page }).include(".workbench").analyze();
    expect(results.violations).toEqual([]);
  }
});

test("keeps the chosen thread and record in the address across a reload and a copied link", async ({
  page,
  context,
  browserName,
}) => {
  await openLongThread(page);
  await expect(page).not.toHaveURL(/thread=/);
  await listRows(page).nth(1).click();
  await expect(page.getByTestId("thread")).toContainText("Lantern wiring");
  await onLine(page, "Lantern sketch").click();
  await expect(page).toHaveURL(/thread=[^&]+&member=[^&]+|member=[^&]+&thread=[^&]+/);

  await page.reload();
  await expect(page.getByTestId("thread-detail")).toContainText("Fictional summary of Lantern sketch.");
  await expect(listRows(page).nth(1)).toHaveAttribute("aria-current", "true");

  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: tt("threads.copyLink") }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(page.url());
  }
});

test("opens the fold up to the record an address names inside it", async ({ page }) => {
  await openLongThread(page);
  await page.getByTestId("thread-fold").click();
  await page
    .getByTestId("thread")
    .getByRole("button", { name: tt("threads.loadMore") })
    .click();
  await page.getByRole("button", { name: "Pier step 30", exact: true }).click();
  await expect(page).toHaveURL(/member=/);

  await page.reload();
  await expect(page.getByTestId("thread-detail")).toContainText("Fictional summary of Pier step 30.");
  await expect(page.getByRole("button", { name: "Pier step 30", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("reads a thread on the full page and finds connections at any width, with or without threads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLongThread(page);
  const full = page.getByRole("button", { name: tt("session.fullPage") });
  await full.click();
  await expect(listRows(page).first()).toBeHidden();
  const reader = await page.locator(".workbench__reader").boundingBox();
  const row = await page.locator(".workbench").boundingBox();
  expect(reader!.width).toBe(row!.width);
  await page.keyboard.press("Escape");
  await expect(listRows(page).first()).toBeVisible();
  await page.keyboard.press("f");
  await expect(listRows(page).first()).toBeHidden();
  await page.keyboard.press("f");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel(tt("threads.search")).fill("zz-no-such-thread");
  await expect(listRows(page)).toHaveCount(0);
  // With nothing to read there is no reader to hold the menu: the list's blank space offers it.
  await page.getByRole("button", { name: tt("threads.findConnection") }).click();
  await expect(page.getByTestId("graph-path")).toBeVisible();
});

test("keeps the reader's buttons at its right edge, above the column, and says each row's verification", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLongThread(page);
  await expect(listRows(page).first().getByRole("img")).toHaveAccessibleName(/.+/);
  const toolbar = page.getByTestId("reader-toolbar");
  await expect(toolbar).toHaveCount(1);
  await expect(page.locator(".workbench__side").getByTestId("reader-toolbar")).toBeVisible();
  expect(Math.abs((await toolsInset(page)) - TOOLS_INSET)).toBeLessThanOrEqual(1);
  // The heading is the largest text of the reader.
  const sizes = await page
    .locator(".workbench__reader *")
    .evaluateAll((elements) =>
      elements.map((element) => ({ tag: element.tagName, size: parseFloat(getComputedStyle(element).fontSize) })),
    );
  const largest = Math.max(...sizes.map(({ size }) => size));
  expect(sizes.filter(({ size }) => size === largest).every(({ tag }) => tag === "H2")).toBe(true);
});

test("chooses a record by its whole row, and reads and leaves by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLongThread(page);
  const row = lineRows(page).nth(0);
  await row.locator(".thread-line__time").click({ force: true });
  await expect(row.locator(".thread-line__title")).toHaveAttribute("aria-pressed", "true");

  const chosen = listRows(page).first();
  await chosen.press("Enter");
  await expect(page.locator(".workbench__main")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chosen).toBeFocused();
});

// These come last: they add records, and the tests above count the threads.
test("keeps the loaded rows, the chosen record and the scroll position across a write elsewhere", async ({
  page,
  request,
}) => {
  // Wide enough for the side column, so the line scrolls in a column of its own.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLongThread(page);
  await page.getByTestId("thread-fold").click();
  const more = page.getByTestId("thread").getByRole("button", { name: tt("threads.loadMore") });
  await more.click();
  await more.click();
  // The first and last rows outside the fold, and three pages of twenty inside it.
  await expect.poll(() => lineRows(page).count()).toBeGreaterThan(60);
  const shown = await lineRows(page).count();
  await page.getByRole("button", { name: "Pier step 30", exact: true }).click();
  await expect(page.getByTestId("thread-detail")).toContainText("Fictional summary of Pier step 30.");
  const main = page.locator(".workbench__main");
  await main.evaluate((element) => element.scrollTo(0, 600));

  const added = await record(request, `Pier step ${LONG + 1}`, 1);
  await continues(request, added, longIds.at(-1)!);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByTestId("thread-lead")).toContainText(`Pier step ${LONG + 1}`);

  // The new record joins the end of the line, and the loaded pages stay.
  await expect(page.getByTestId("thread-fold")).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => lineRows(page).count()).toBeGreaterThanOrEqual(shown);
  await expect(page.getByRole("button", { name: "Pier step 30", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("thread-detail")).toContainText("Fictional summary of Pier step 30.");
  expect(await main.evaluate((element) => element.scrollTop)).toBe(600);
});

test("keeps every loaded page of the thread list across a write elsewhere", async ({ page, request }) => {
  test.setTimeout(90_000);
  const harbour = mkdtempSync(join(tmpdir(), "threads-list-fictional-"));
  const project = await request.post("/api/projects", { data: { name: "Kite Field", rootPath: harbour } });
  const listProjectId = ((await project.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${listProjectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  const pair = async (name: string, minutesAgo: number) => {
    const start = await record(request, `${name} start`, minutesAgo + 1, "passed", harbour);
    await continues(request, await record(request, `${name} end`, minutesAgo, "passed", harbour), start);
  };
  // Twenty threads make a page: two full pages and part of a third.
  for (let i = 1; i <= 45; i++) await pair(`Kite ${i}`, 2_000 - i * 10);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/graph?project=${listProjectId}`);
  const more = page.getByTestId("thread-list").getByRole("button", { name: tt("threads.loadMore") });
  await more.click();
  await expect(listRows(page)).toHaveCount(40);
  await more.click();
  await expect(listRows(page)).toHaveCount(45);
  const chosen = listRows(page).filter({ hasText: "Kite 3 start" });
  await chosen.click();
  await expect(page.getByTestId("thread")).toContainText("Kite 3 end");
  const body = page.locator(".workbench__list .workbench__body");
  const scrolled = await body.evaluate((element) => element.scrollTop);
  expect(scrolled).toBeGreaterThan(500);

  await pair("Kite new", 1);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(listRows(page)).toHaveCount(46);
  await expect(listRows(page).first()).toContainText("Kite new start");
  await expect(chosen).toHaveAttribute("aria-current", "true");
  await expect(chosen).toBeInViewport();
  await expect(page.getByTestId("thread")).toContainText("Kite 3 end");
  // Not sent back to the top; a browser that anchors the scroll moves it by the row added above.
  expect(await body.evaluate((element) => element.scrollTop)).toBeGreaterThanOrEqual(scrolled);
  rmSync(harbour, { recursive: true, force: true });
});

test("keeps the chosen record when an earlier one becomes the thread's start", async ({ page, request }) => {
  const harbour = mkdtempSync(join(tmpdir(), "threads-start-fictional-"));
  const project = await request.post("/api/projects", { data: { name: "Reed Marsh", rootPath: harbour } });
  const startProjectId = ((await project.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${startProjectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  const start = await record(request, "Reed middle", 50, "passed", harbour);
  await continues(request, await record(request, "Reed end", 40, "passed", harbour), start);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/graph?project=${startProjectId}`);
  await listRows(page).first().click();
  await onLine(page, "Reed middle").click();
  await expect(page.getByTestId("thread-detail")).toContainText("Fictional summary of Reed middle.");

  await continues(request, start, await record(request, "Reed beginning", 90, "passed", harbour));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(listRows(page).first()).toContainText("Reed beginning");
  await expect(listRows(page).first()).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("thread-detail")).toContainText("Fictional summary of Reed middle.");
  await expect(page.getByTestId("reader-toolbar")).toContainText(tt("attention.position", { index: 1, total: 1 }));
  await expect(page).not.toHaveURL(new RegExp(`thread=${start}`));
  rmSync(harbour, { recursive: true, force: true });
});

test("a link to a record that is not in the thread reads no other one", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const none = "00000000-0000-4000-8000-000000000000";
  await page.goto(`/graph?project=${projectId}&thread=${longIds[0]}&member=${none}`);
  const refusal = page.locator(".ui-empty", { hasText: tt("threads.memberNotInThread") });
  await expect(refusal).toBeVisible();
  await expect(page.getByTestId("thread-detail")).toHaveCount(0);
  await lineRows(page).last().click();
  await expect(page.getByTestId("thread-detail")).toContainText(`Pier step ${LONG}`);
  await expect(refusal).toHaveCount(0);

  // A thread that is gone shows none, not the newest.
  await page.goto(`/graph?project=${projectId}&thread=${none}`);
  await expect(page.locator(".workbench__main .ui-flash")).toBeVisible();
  await expect(page.getByTestId("thread")).toHaveCount(0);
  await expect(page.getByTestId("thread-detail")).toHaveCount(0);
});

test("a link to a record inside a fold opens the fold and reads that record", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/graph?project=${projectId}&thread=${longIds[0]}&member=${longIds[99]}`);
  await expect(page.getByTestId("thread-fold").first()).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("thread-detail")).toContainText("Pier step 100");
});
