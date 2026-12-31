import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

let root = "";
let projectId = "";

test.beforeEach(async ({ request }) => {
  root = mkdtempSync(join(tmpdir(), "outstanding-focus-fictional-"));
  const created = await request.post("/api/projects", { data: { name: "Focus Orchard", rootPath: root } });
  projectId = ((await created.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `focus-${projectId}`,
      title: "Fictional focus source",
      summary: "Fictional session.",
      // Older than every other spec's Sessions, so its items never reach the top of shared lists.
      completedAt: "2024-01-15T00:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["first", "second", "third", "fourth"].map((step) => `Fictional ${step} step`),
      },
    },
  });
  expect(saved.ok()).toBeTruthy();
});

test.afterEach(async ({ request }) => {
  await request.patch(`/api/projects/${projectId}`, { data: { status: "ignored" } });
  rmSync(root, { recursive: true, force: true });
});

const action = (row: Locator): Locator => row.locator(".ui-box-row__link");

for (const width of [1280, 375]) {
  test(`focus stays on the next item when the old rows are drawn once more after a close ${width} @cross-browser`, async ({
    page,
  }) => {
    let drawOld = false;
    let old: unknown;
    // Left unanswered, so the only refresh is the one this test asks for.
    await page.route("**/api/events", () => undefined);
    await page.route("**/api/outstanding-items?*", async (route) => {
      if (!route.request().url().includes(`projectId=${projectId}`)) return await route.fallback();
      if (drawOld) return await route.fulfill({ json: old });
      const response = await route.fetch();
      old = await response.json();
      await route.fulfill({ response });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/sessions/outstanding?itemProject=${projectId}&itemStatus=pending`);
    const rows = page.getByTestId("outstanding-item");
    await expect(rows).toHaveCount(4);
    const nextId = (await rows.nth(1).getAttribute("data-item-id"))!;
    const nextText = (await action(rows.nth(1)).innerText()).trim();

    drawOld = true;
    const reader = page.getByTestId("outstanding-reader");
    await action(rows.first()).click();
    await reader.getByRole("button", { name: tt("outstanding.markDoneAction"), exact: true }).click();
    // On a phone the reader covers the list, so there is no row to hold the focus; the page must not.
    const focusKept = async (): Promise<void> => {
      if (width >= 768) await expect(action(page.locator(`[data-item-id="${nextId}"]`))).toBeFocused();
      else await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
    };
    await focusKept();
    drawOld = false;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

    await expect(reader).toContainText(nextText);
    if (width >= 768) await expect(rows).toHaveCount(3);
    await focusKept();
    // A read still on its way has nothing left to answer.
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
}

for (const width of [1280, 375]) {
  test(`focus stays on its item when an earlier one is closed elsewhere ${width} @cross-browser`, async ({
    page,
    request,
  }) => {
    await page.route("**/api/events", () => undefined);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/sessions/outstanding?itemProject=${projectId}&itemStatus=pending`);
    const rows = page.getByTestId("outstanding-item");
    await expect(rows).toHaveCount(4);
    const [closedId, focusedId] = await Promise.all(
      [0, 2].map(async (index) => (await rows.nth(index).getAttribute("data-item-id"))!),
    );
    const focused = action(page.locator(`[data-item-id="${focusedId}"]`));
    await focused.focus();

    expect((await request.patch(`/api/outstanding-items/${closedId}`, { data: { status: "completed" } })).ok()).toBe(
      true,
    );
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

    await expect(rows).toHaveCount(3);
    await expect(focused).toBeFocused();
  });
}
