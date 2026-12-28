// The overview read as one article: what must be seen without opening anything, and what the redraw must not lose.
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const DATE = "2026-09-10";
const made: { root: string; projectId: string }[] = [];

interface Fixture {
  root: string;
  projectId: string;
  sources: string[];
}

async function finalize(request: APIRequestContext, root: string, title: string, key = title): Promise<string> {
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `${key}-${root}`,
      title,
      summary: "Fictional completed work.",
      completedAt: `${DATE}T12:00:00Z`,
      changedFiles: [],
      verification: { status: "passed" },
    },
  });
  expect(saved.ok()).toBeTruthy();
  return ((await saved.json()) as { session: { id: string } }).session.id;
}

/** A tracked project of its own, so each state is read by one test alone. */
async function fixture(request: APIRequestContext, records = 1): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "wi-e2e-article-"));
  const project = (await (
    await request.post("/api/projects", { data: { name: `Fictional article ${root.slice(-6)}`, rootPath: root } })
  ).json()) as { id: string };
  made.push({ root, projectId: project.id });
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const sources: string[] = [];
  for (let index = 0; index < records; index += 1) {
    sources.push(await finalize(request, root, `Fictional source ${index}`));
  }
  return { root, projectId: project.id, sources };
}

async function ask(request: APIRequestContext, { projectId }: Fixture): Promise<string> {
  const asked = await request.post("/api/reports/synthesis-requests", {
    data: { period: "week", date: DATE, projectId },
  });
  return ((await asked.json()) as { request: { id: string } }).request.id;
}

async function summarize(request: APIRequestContext, made: Fixture): Promise<void> {
  const requestId = await ask(request, made);
  await request.get(`/api/reports/synthesis-requests/${requestId}/context`);
  const block = { title: "Fictional outcome", detail: "Fictional evidence.", sourceSessionIds: [made.sources[0]] };
  const saved = await request.post("/api/reports/summaries", {
    data: {
      requestId,
      title: "Fictional weekly summary",
      executiveSummary: "Fictional executive summary.",
      highlights: [block],
      risks: [block],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [made.sources[0]],
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    },
  });
  expect(saved.ok()).toBeTruthy();
}

const open = (page: Page, { projectId }: Fixture) =>
  page.goto(`/reports?period=week&date=${DATE}&project=${projectId}`);
const card = (page: Page) => page.getByTestId("report-synthesis");
const title = (page: Page) => page.locator("[data-report-title]");

/** Seen on the page as it loads: rendered, and inside no fold. */
async function expectInTheOpen(notice: Locator): Promise<void> {
  await expect(notice).toBeVisible();
  await expect(notice.locator("xpath=ancestor-or-self::details")).toHaveCount(0);
}

// Changes are announced by the test, at the moment it chooses.
test.beforeEach(async ({ page }) => {
  await page.route("**/api/events", () => undefined);
});

test.afterAll(async ({ request }) => {
  for (const { root, projectId } of made) {
    await request.patch(`/api/projects/${projectId}`, { data: { status: "ignored" } });
    rmSync(root, { recursive: true, force: true });
  }
});

test("a report with no synthesis is headed by its count and offers one in the open @cross-browser", async ({
  page,
  request,
}) => {
  const data = await fixture(request, 2);
  await open(page, data);
  await expect(title(page)).toHaveText(tt("reports.completedTitle", { count: 2 }));
  await expectInTheOpen(card(page).getByText(tt("reports.thisReportHasNoAi")));
  await expectInTheOpen(card(page).getByRole("button", { name: tt("reports.askAgentToSynthesizeThis") }));
});

test("a synthesis being written says so under the title @cross-browser", async ({ page, request }) => {
  const data = await fixture(request);
  await ask(request, data);
  await open(page, data);
  await expectInTheOpen(card(page).getByText(tt("reports.pasteTheInstructionBelowInto")));
  await expectInTheOpen(card(page).getByRole("button", { name: tt("common.copyAgentInstruction") }));
  await expectInTheOpen(card(page).getByRole("button", { name: tt("reports.cancelThisCleanup") }));
});

test("a failed synthesis says why under the title and offers to retry @cross-browser", async ({ page, request }) => {
  const data = await fixture(request);
  await ask(request, data);
  // Only a timeout fails a request, so the answer is rewritten on its way to the page.
  await page.route("**/api/reports/synthesis-state?**", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { request: { status: string; failureReason?: string } };
    body.request.status = "failed";
    body.request.failureReason = "Fictional failure reason.";
    await route.fulfill({ response, json: body });
  });
  await open(page, data);
  await expectInTheOpen(card(page).getByText(tt("reports.thisCleanupDidNotFinish")));
  await expectInTheOpen(card(page).getByText("Fictional failure reason."));
  await expectInTheOpen(card(page).getByRole("button", { name: tt("reports.retryThisCleanup") }));
});

test("a synthesis heads the article, with its history and regeneration folded @cross-browser", async ({
  page,
  request,
}) => {
  const data = await fixture(request);
  await summarize(request, data);
  await open(page, data);
  await expect(title(page)).toHaveText("Fictional weekly summary");
  await expect(card(page)).toContainText(tt("reports.synthesizedByAgent"));
  for (const id of ["report-synthesis-history", "presentation-history", "report-regenerate"]) {
    await expect(page.getByTestId(id)).not.toHaveAttribute("open");
  }
  await expect(page.getByTestId("report-partial-coverage")).toHaveCount(0);
  await expect(page.getByTestId("report-source-notice")).toHaveCount(0);
});

test("a source changed since the synthesis is marked without opening anything @cross-browser", async ({
  page,
  request,
}) => {
  const data = await fixture(request);
  await summarize(request, data);
  const renamed = await request.patch(`/api/sessions/${data.sources[0]}/title`, {
    data: { title: "Fictional source renamed" },
  });
  expect(renamed.ok()).toBeTruthy();
  await open(page, data);
  const changed = tt("presentation.sourcesChanged", { count: 1 });
  await expectInTheOpen(page.getByTestId("report-source-notice").filter({ hasText: changed }));
  const block = page.locator('[data-section="highlights"]');
  await expectInTheOpen(block.getByTestId("synthesis-block-review").filter({ hasText: changed }));
});

test("a synthesis that covers only part of the period says so under the title @cross-browser", async ({
  page,
  request,
}) => {
  const data = await fixture(request);
  await summarize(request, data);
  await finalize(request, data.root, "Fictional later work");
  await open(page, data);
  await expectInTheOpen(page.getByTestId("report-partial-coverage"));
});

test("the four actions of a section are reached by keyboard @cross-browser", async ({ page, request }) => {
  const data = await fixture(request);
  await summarize(request, data);
  await open(page, data);
  const section = page.locator('[data-section="risks"]');
  const sections = page.getByTestId("synthesis-block");
  const menu = section.getByRole("button", { name: tt("presentation.actions"), exact: true });
  async function choose(name: string): Promise<void> {
    await menu.focus();
    await page.keyboard.press("Enter");
    const item = page.getByRole("menuitem", { name, exact: true });
    await expect(item).toBeVisible();
    for (let step = 0; step < 6; step += 1) {
      if (await item.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press("ArrowDown");
    }
    await expect(item).toBeFocused();
    await page.keyboard.press("Enter");
  }

  await choose(tt("presentation.pin"));
  await expect(sections.first()).toHaveAttribute("data-section", "risks");

  await choose(tt("presentation.editText"));
  const dialog = page.getByRole("dialog", { name: tt("presentation.editTitle"), exact: true });
  await dialog.getByRole("textbox", { name: tt("presentation.blockTitle"), exact: true }).fill("Fictional rewording");
  await dialog.getByRole("button", { name: tt("common.saveChanges"), exact: true }).focus();
  await page.keyboard.press("Enter");
  // Design change: a section of one block is titled by the block itself.
  await expect(section.getByRole("heading", { level: 3 })).toHaveText("Fictional rewording");

  await choose(tt("presentation.restoreBlock"));
  await expect(section.getByRole("heading", { level: 3 })).toHaveText("Fictional outcome");

  await choose(tt("presentation.hide"));
  await expect(section).toHaveCount(0);
  const restore = page.getByRole("button", {
    name: tt("presentation.restore", { title: tt("reports.risksAndLimits") }),
    exact: true,
  });
  await expect(restore).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(section).toBeVisible();
});

test("the version picked by hand and the reading position survive a refetch and other chapters @cross-browser", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  const data = await fixture(request, 3);
  await summarize(request, data);
  await open(page, data);
  const raw = page.getByRole("radio", { name: tt("reports.rawVersion") });
  await raw.click();
  const reader = page.locator(".workbench__reader");
  await reader.evaluate((element) => (element.scrollTop = 250));
  const position = () => reader.evaluate((element) => element.scrollTop);
  const before = await position();
  expect(before).toBeGreaterThan(0);

  const refetched = page.waitForResponse((response) => response.url().includes("/api/reports?"));
  await finalize(request, data.root, "Fictional work written elsewhere");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await refetched;
  await expect(reader).toContainText("Fictional work written elsewhere");
  await expect(raw).toBeChecked();
  await expect.poll(position).toBe(before);

  await page.getByRole("tab", { name: new RegExp(`^${tt("labels.work")}`) }).click();
  await expect(title(page)).toHaveText(tt("reports.headWork"));
  await page.getByRole("tab", { name: new RegExp(`^${tt("common.overview")}`) }).click();
  await expect(raw).toBeChecked();
});

test("Enter reads the chapter on show and Esc returns to its row, as the key line says @cross-browser", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const data = await fixture(request);
  await open(page, data);
  const chapter = page.getByRole("tab", { name: new RegExp(`^${tt("common.overview")}`) });
  await chapter.focus();
  await page.keyboard.press("Enter");
  await expect(title(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chapter).toBeFocused();
});

/** The preview of a copy, checked against what the server sent for it; the page adds and drops nothing. */
async function expectCopy(page: Page, button: string, path: string, query: Record<string, string>): Promise<void> {
  const sent = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith(path));
  // Design change: copying the version on screen is the item of the toolbar's more-actions menu.
  if (button === tt("reportCopy.presentation")) {
    await page.getByRole("button", { name: tt("reports.moreActions"), exact: true }).click();
    await page.getByRole("menuitem", { name: button, exact: true }).click();
  } else await page.getByRole("button", { name: button, exact: true }).click();
  const response = await sent;
  const params = new URL(response.url()).searchParams;
  expect(Object.fromEntries(Object.keys(query).map((key) => [key, params.get(key)]))).toEqual(query);
  const { content } = (await response.json()) as { content: string };
  const dialog = page.getByRole("dialog", { name: button, exact: true });
  await expect(dialog.getByRole("textbox", { name: tt("reportCopy.preview"), exact: true })).toHaveValue(content);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

/** The downloaded Markdown file holds what the server sent for it. */
async function expectDownload(page: Page, query: Record<string, string>): Promise<void> {
  const sent = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/reports/export");
  await page.getByRole("button", { name: tt("common.export"), exact: true }).click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Markdown" }).click();
  const response = await sent;
  const params = new URL(response.url()).searchParams;
  expect(Object.fromEntries(Object.keys(query).map((key) => [key, params.get(key)]))).toEqual(query);
  const { content } = (await response.json()) as { content: string };
  expect(await readFile(await (await downloaded).path(), "utf8")).toBe(content);
}

test("both copies and the download are the server's export, whichever version is on screen @cross-browser", async ({
  page,
  request,
}) => {
  const data = await fixture(request);
  await summarize(request, data);
  await open(page, data);
  const query = { period: "week", date: DATE, projectId: data.projectId };
  for (const version of ["reports.agentVersion", "reports.rawVersion"] as const) {
    await page.getByRole("radio", { name: tt(version) }).click();
    await expectCopy(page, tt("reportCopy.presentation"), "/presentation/export", { locale: "zh-TW" });
    await expectCopy(page, tt("reportCopy.basic"), "/api/reports/export", query);
    await expectDownload(page, query);
  }
});
