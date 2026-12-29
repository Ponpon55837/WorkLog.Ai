// The frame every page shares: one search, the key hints, and F.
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

async function seed(request: APIRequestContext) {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const root = mkdtempSync(join(tmpdir(), "frame-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name: `Frame ${tag}`, rootPath: root } });
  const project = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const sessionIds: string[] = [];
  for (let index = 1; index <= 3; index += 1) {
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `frame-${tag}-${index}`,
        title: `Framed ${index} ${tag}`,
        summary: "Fictional session.",
        completedAt: new Date(Date.now() - index * 60_000).toISOString(),
        changedFiles: ["src/a.ts"],
        verification: { status: "passed" },
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: [`Step ${index} ${tag}`],
        },
      },
    });
    expect(saved.ok()).toBeTruthy();
    sessionIds.push(((await saved.json()) as { session: { id: string } }).session.id);
  }
  return { tag, id: project.id, sessionIds };
}

const searchName = textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump");
const hints = (page: Page) =>
  page
    .getByTestId("shell-key-hints")
    .evaluate((element) => [...element.querySelectorAll("[data-hint]")].map((item) => item.getAttribute("data-hint")));

for (const path of ["/dashboard", "/sessions", "/sessions/outstanding", "/knowledge", "/graph", "/reports"]) {
  test(`one search and one hint row on ${path}`, async ({ page, request }) => {
    await seed(request);
    await page.goto(path);
    await expect(page.getByTestId("page-view")).toBeVisible();
    await expect(page.getByRole("button", { name: searchName })).toHaveCount(1);
    await expect(page.getByTestId("shell-key-hints")).toHaveCount(1);
    await expect.poll(() => hints(page)).toContain("search");
    await page.locator("body").press("/");
    await expect(page.getByRole("dialog", { name: textIn("zh-TW", "common.searchOrJumpToA") })).toBeVisible();
  });
}

test("the hints name what the keys do here, and a phone has none", async ({ page, request }) => {
  const { id } = await seed(request);
  await page.goto(`/sessions?project=${id}`);
  await expect.poll(() => hints(page)).toEqual(["step", "read", "back", "search", "full"]);
  // This project's work continues nothing, so there is no thread to step through; other tests add threads of their own.
  await page.goto(`/graph?project=${id}`);
  await expect.poll(() => hints(page)).toEqual(["search"]);
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByTestId("shell-key-hints")).toBeHidden();
});

test("the skip link shows only once Tab reaches it @cross-browser", async ({ page }) => {
  await page.goto("/sessions");
  await expect(page.getByTestId("page-view")).toBeVisible();
  const skip = page.getByRole("link", { name: textIn("zh-TW", "layout.skipToMainContent") });
  await expect(skip).not.toBeInViewport();
  await skip.focus();
  await expect(skip).toBeInViewport();
});

test("F gives an open item the page and returns to the row, Esc included @cross-browser", async ({ page, request }) => {
  const { tag, id } = await seed(request);
  await page.goto(`/sessions/outstanding?itemProject=${id}`);
  const reader = page.getByTestId("outstanding-reader");
  await expect(reader).toContainText(`Step`);
  const row = page.getByTestId("outstanding-item").filter({ hasText: `Step 2 ${tag}` });
  await row.click();
  await expect(reader).toContainText(`Step 2 ${tag}`);
  const box = row.locator(".ui-box-row__link");
  await box.focus();
  // The text keeps to its measure however wide the page is; it is the reading area that grows.
  const area = page.locator(".workbench__reader");
  const beside = (await area.boundingBox())!;

  for (const leave of ["f", "Escape"]) {
    await page.keyboard.press("f");
    await expect(row).toBeHidden();
    await expect.poll(async () => (await area.boundingBox())!.width).toBeGreaterThan(beside.width + 200);
    await page.keyboard.press(leave);
    await expect(row).toBeVisible();
    await expect(box).toBeFocused();
    await expect(reader).toContainText(`Step 2 ${tag}`);
  }
});

// Every page has columns, so an opened record stands in them; the management page is one.
for (const path of ["/dashboard", "/projects"]) {
  test(`F gives a record docked on ${path} the whole page, and Esc leaves it first`, async ({ page }) => {
    const { tag, sessionIds } = await seed(page.request);
    await page.goto(`${path}?session=${sessionIds[0]}`);
    const panel = page.getByRole("region", { name: textIn("zh-TW", "session.sessionDetails") });
    await expect(panel).toContainText(tag);
    const beside = (await panel.boundingBox())!.width;
    await page.keyboard.press("f");
    await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(beside + 200);
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await panel.boundingBox())!.width).toBe(beside);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  });
}

test("stops resizing a record when the system takes the pointer over @cross-browser", async ({ page }) => {
  const { tag, sessionIds } = await seed(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects?session=${sessionIds[0]}`);
  const panel = page.getByRole("region", { name: textIn("zh-TW", "session.sessionDetails") });
  await expect(panel).toContainText(tag);
  const handle = panel.getByRole("separator");
  const width = (await panel.boundingBox())!.width;
  await handle.dispatchEvent("pointerdown", { bubbles: true, button: 0 });
  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointercancel")));
  await page.mouse.move(100, 300);
  await page.mouse.move(200, 300);
  expect((await panel.boundingBox())!.width).toBe(width);
  await expect(page.locator("body")).not.toHaveClass(/is-resizing-panel/);
});
