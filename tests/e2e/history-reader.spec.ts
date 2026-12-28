// The work history as a list beside a reader.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

test.use({ viewport: { width: 1440, height: 900 } });

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Every name carries a run tag: browser projects and in-place retries share one server database.
function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

async function trackedProject(request: APIRequestContext, tag: string) {
  const root = mkdtempSync(join(tmpdir(), "reader-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name: `Reader ${tag}`, rootPath: root } });
  const project = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  return { id: project.id, root };
}

/** `Entry 1` is the newest. Every third one failed; the others passed. */
async function save(
  request: APIRequestContext,
  root: string,
  tag: string,
  index: number,
  completedAt?: string,
  nextSteps: string[] = [],
) {
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `reader-${root}-${tag}-${index}`,
      title: `Entry ${index} ${tag}`,
      summary: "Fictional session.",
      completedAt: completedAt ?? new Date(Date.UTC(2026, 0, 20, 12, 0) - index * 60_000).toISOString(),
      changedFiles: ["src/a.ts"],
      verification: { status: index % 3 === 0 ? "failed" : "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
    },
  });
  expect(saved.ok()).toBeTruthy();
}

async function listOf(request: APIRequestContext, count: number) {
  const tag = runTag();
  const project = await trackedProject(request, tag);
  for (let index = 1; index <= count; index += 1) await save(request, project.root, tag, index);
  return { tag, root: project.root, url: `/sessions?project=${project.id}` };
}

const panel = (page: Page) => page.getByRole("region", { name: textIn("zh-TW", "session.sessionDetails") });
const heading = (page: Page, index: number, tag: string) =>
  panel(page).getByRole("heading", { level: 2, name: `Entry ${index} ${tag}`, exact: true });
const row = (page: Page, index: number, tag: string) =>
  page.getByTestId("session-row").getByRole("button", { name: `Entry ${index} ${tag}`, exact: true });

test("the first row is read without entering the address; choosing, J and Esc do @cross-browser", async ({
  page,
  request,
}) => {
  const { tag, url } = await listOf(request, 4);
  await page.goto(url);
  await expect(heading(page, 1, tag)).toBeVisible();
  await expect(row(page, 1, tag)).toHaveAttribute("aria-current", "true");
  await expect(page).not.toHaveURL(/[?&]session=/);
  // Put there without being chosen, the record takes no focus.
  await expect(page.locator("body")).toBeFocused();

  await row(page, 2, tag).focus();
  await page.keyboard.press("Enter");
  await expect(heading(page, 2, tag)).toBeVisible();
  await expect(panel(page)).toBeFocused();
  await expect(page).toHaveURL(/[?&]session=/);
  await page.keyboard.press("j");
  await expect(heading(page, 3, tag)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/[?&]session=/);
  await expect(row(page, 3, tag)).toBeFocused();
});

test("F reads the record across the page and back, the list keeping its place @cross-browser", async ({
  page,
  request,
}) => {
  const { tag, url } = await listOf(request, 4);
  await page.goto(url);
  await expect(heading(page, 1, tag)).toBeVisible();
  const beside = (await panel(page).boundingBox())!;

  await page.keyboard.press("f");
  await expect(row(page, 1, tag)).toBeHidden();
  await expect.poll(async () => (await panel(page).boundingBox())!.width).toBeGreaterThan(beside.width + 300);

  await page.keyboard.press("f");
  await expect(row(page, 1, tag)).toBeVisible();
  await expect.poll(async () => (await panel(page).boundingBox())!.width).toBe(beside.width);
});

test("the result filter narrows the list, and previous and next move through what it shows", async ({
  page,
  request,
}) => {
  const { tag, url } = await listOf(request, 7);
  await page.goto(url);
  await row(page, 3, tag).click();
  await expect(heading(page, 3, tag)).toBeVisible();

  await page.getByRole("combobox", { name: textIn("zh-TW", "common.verification") }).selectOption("failed");
  await expect(page).toHaveURL(/[?&]verification=failed/);
  await expect(page.getByTestId("session-row")).toHaveCount(2);
  await page.keyboard.press("Tab");
  await panel(page).focus();
  await page.keyboard.press("j");
  await expect(heading(page, 6, tag)).toBeVisible();
  // Closing keeps the filter the reader chose while the record was open.
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByTestId("session-row")).toHaveCount(2);
  await expect(page).toHaveURL(/[?&]verification=failed/);
});

test("a write from elsewhere keeps the record read and the place in the list", async ({ page, request }) => {
  const { tag, root, url } = await listOf(request, 30);
  await page.goto(`${url}&size=50`);
  await expect(heading(page, 1, tag)).toBeVisible();
  const list = page.getByRole("list", { name: textIn("zh-TW", "sessions.workHistoryList") });
  await list.evaluate((element) => (element.scrollTop = 600));
  const titleAtTop = () =>
    list.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      return [...element.querySelectorAll(".ui-box-row__link")]
        .find((link) => link.getBoundingClientRect().top >= top)
        ?.textContent?.trim();
    });
  await expect.poll(async () => list.evaluate((element) => element.scrollTop)).toBe(600);
  const before = await titleAtTop();

  await save(request, root, tag, 31, new Date(Date.UTC(2026, 0, 20, 13)).toISOString());
  await expect(page.locator(".workbench__foot")).toContainText("31");
  await expect(heading(page, 1, tag)).toBeVisible();
  await expect.poll(async () => list.evaluate((element) => element.scrollTop)).toBeGreaterThanOrEqual(600);
  expect(await titleAtTop()).toBe(before);
});

test("the page's actions stay where they are however long the list is", async ({ page, request }) => {
  test.setTimeout(120_000);
  const { tag, root, url } = await listOf(request, 2);
  const places = async () => {
    const search = page.getByRole("searchbox", { name: textIn("zh-TW", "sessions.searchWorkHistory") });
    const project = page.locator(".workbench__head .page-header__actions");
    const result = page.getByRole("combobox", { name: textIn("zh-TW", "common.verification") });
    return Promise.all([search, project, result].map(async (target) => (await target.boundingBox())!.y));
  };
  await page.goto(`${url}&size=all`);
  await expect(heading(page, 1, tag)).toBeVisible();
  const openSearch = () => page.getByRole("button", { name: textIn("zh-TW", "sessions.moreFilters") }).click();
  await openSearch();
  const short = await places();
  for (let index = 3; index <= 200; index += 1) await save(request, root, tag, index);
  await page.reload();
  await expect(page.locator(".workbench__foot")).toContainText("200");
  await openSearch();
  const list = page.getByRole("list", { name: textIn("zh-TW", "sessions.workHistoryList") });
  await list.evaluate((element) => (element.scrollTop = element.scrollHeight));
  expect(await places()).toEqual(short);
});

test("leaving the list takes the unchosen record with it", async ({ page, request }) => {
  const { tag, url } = await listOf(request, 2);
  await page.goto(url);
  await expect(heading(page, 1, tag)).toBeVisible();
  await page.getByRole("tab", { name: new RegExp(textIn("zh-TW", "common.openItems")) }).click();
  await expect(page).toHaveURL(/\/sessions\/outstanding/);
  await expect(page.locator(".ui-side-panel")).toHaveCount(0);
});

test("a narrow screen opens a record only when asked", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { tag, url } = await listOf(request, 2);
  await page.goto(url);
  await expect(row(page, 1, tag)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(panel(page)).toHaveCount(0);
  await row(page, 1, tag).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row(page, 1, tag)).toBeFocused();
});

/** Sessions that each leave one open item behind, `Step 1` the newest. */
async function openItems(request: APIRequestContext, count: number) {
  const tag = runTag();
  const project = await trackedProject(request, tag);
  for (let index = 1; index <= count; index += 1) {
    await save(request, project.root, tag, index, undefined, [`Step ${index} ${tag}`]);
  }
  return { tag, root: project.root, url: `/sessions/outstanding?itemProject=${project.id}` };
}

test("an open item is read beside the list, and closing its source Session returns to the link @cross-browser", async ({
  page,
  request,
}) => {
  const { tag, url } = await openItems(request, 3);
  await page.goto(url);
  const reader = page.getByTestId("outstanding-reader");
  const title = (index: number) => reader.getByRole("heading", { level: 2, name: `Step ${index} ${tag}` });
  await expect(title(1)).toBeVisible();
  await page.keyboard.press("j");
  await expect(title(2)).toBeVisible();
  await page.keyboard.press("k");
  await expect(title(1)).toBeVisible();

  const source = reader.getByRole("button", {
    name: textIn("zh-TW", "outstanding.readWholeSession", { title: `Entry 1 ${tag}` }),
  });
  await source.focus();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(source).toBeFocused();
});

test("a write from elsewhere keeps the place in the open items", async ({ page, request }) => {
  const { tag, root, url } = await openItems(request, 30);
  await page.goto(`${url}&itemSize=50`);
  const list = page.getByRole("list", { name: textIn("zh-TW", "outstanding.openItemsList") });
  await expect(list.getByRole("listitem").first()).toBeVisible();
  await list.evaluate((element) => (element.scrollTop = 600));
  const titleAtTop = () =>
    list.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      return [...element.querySelectorAll(".ui-box-row__link")]
        .find((link) => link.getBoundingClientRect().top >= top)
        ?.textContent?.trim();
    });
  await expect.poll(async () => list.evaluate((element) => element.scrollTop)).toBe(600);
  // The virtual list draws the rows of the new position a frame later.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const before = await titleAtTop();

  const newer = new Date(Date.UTC(2026, 0, 20, 13)).toISOString();
  await save(request, root, tag, 31, newer, [`Step 31 ${tag}`]);
  await expect(page.locator(".ui-pagination")).toContainText("31");
  await expect.poll(async () => list.evaluate((element) => element.scrollTop)).toBeGreaterThanOrEqual(600);
  expect(await titleAtTop()).toBe(before);
});
