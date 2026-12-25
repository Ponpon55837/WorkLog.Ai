import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

let root = "";
let projectId = "";

test.beforeAll(async ({ request }) => {
  root = mkdtempSync(join(tmpdir(), "boards-fictional-"));
  const project = await request.post("/api/projects", { data: { name: "Board Meadow", rootPath: root } });
  projectId = ((await project.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  for (let i = 1; i <= 3; i++) {
    const response = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `graph-boards-${root}-${i}`,
        title: `Meadow work ${i}`,
        summary: "Fictional evidence.",
        changedFiles: i === 1 ? ["src/meadow.ts", "src/gate.ts"] : ["src/meadow.ts"],
        verification: { status: "passed" },
        completedAt: new Date(Date.now() - (4 - i) * 60_000).toISOString(),
      },
    });
    expect(response.ok()).toBeTruthy();
  }
});
test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await page.route("**/api/events", () => undefined);
});

const title = (page: Page) => page.getByRole("heading", { level: 1, name: tt("nav.workGraph") });
const session = (page: Page) => page.getByRole("region", { name: tt("session.sessionDetails") });

for (const [path, testId, row] of [
  ["timeline", "graph-timeline", "timeline-row"],
  ["hotspots", "graph-hotspots", "hotspot"],
] as const) {
  test(`reads the ${path} list beside its detail by keyboard and on a narrow screen`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/graph/${path}?project=${projectId}`);
    await expect(title(page)).toBeVisible();
    const board = page.getByTestId(testId);
    const rows = board.getByTestId(row);
    const chosen = (index: number) => rows.nth(index).locator("button");
    await expect(chosen(0)).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("j");
    await expect(chosen(1)).toHaveAttribute("aria-current", "true");
    await expect(board.getByTestId("reader-toolbar")).toContainText("2");
    await page.keyboard.press("k");
    await expect(chosen(0)).toHaveAttribute("aria-current", "true");
    expect((await new AxeBuilder({ page }).include(".workbench").analyze()).violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(board.getByTestId("reader-toolbar")).toBeHidden();
    await chosen(1).click();
    await expect(board.getByTestId("reader-toolbar")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(chosen(1)).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("opens a Session of the chosen day beside the timeline and returns to it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/graph/timeline?project=${projectId}`);
  const day = page.locator(".workbench__side").getByTestId("timeline-detail");
  const read = day.getByRole("button", { name: "Meadow work 2", exact: true });
  await read.click();
  await expect(session(page)).toContainText("Meadow work 2");
  await page.keyboard.press("Escape");
  await expect(session(page)).toBeHidden();
  await expect(read).toBeFocused();
});

test("keeps the tab focus while the keyboard moves between the three lists", async ({ page }) => {
  await page.goto(`/graph?project=${projectId}`);
  const tab = (name: string) => page.getByRole("tab", { name });
  await tab(tt("threads.tab")).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/\/graph\/timeline/);
  await expect(tab(tt("graph.timeline"))).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/\/graph\/hotspots/);
  await expect(tab(tt("threads.hotspotsTab"))).toBeFocused();
});
