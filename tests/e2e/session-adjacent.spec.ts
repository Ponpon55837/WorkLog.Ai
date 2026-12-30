// #632: previous and next in the Session panel go past the loaded rows of the work history.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

// The list is virtual: a tall window renders the first rows at once.
test.use({ viewport: { width: 1280, height: 2000 } });

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Every name carries a run tag: browser projects and in-place retries share one server database.
function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Sessions of one project, listed as `Review batch 1` (newest) onward. */
async function sessionsOf(request: APIRequestContext, tag: string, count = 12) {
  const root = mkdtempSync(join(tmpdir(), "adjacent-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name: `Batch ${tag}`, rootPath: root } });
  const project = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const ids: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `adjacent-${tag}-${index}`,
        title: `Review batch ${index} ${tag}`,
        summary: "Fictional session.",
        completedAt: new Date(Date.UTC(2026, 0, 20, 12, 60, -index)).toISOString(),
        changedFiles: ["src/a.ts"],
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      },
    });
    expect(saved.ok()).toBeTruthy();
    ids.push(((await saved.json()) as { session: { id: string } }).session.id);
  }
  return { projectId: project.id, ids };
}

function heading(page: Page, batch: number, tag: string) {
  return page
    .getByRole("region", { name: textIn("zh-TW", "session.sessionDetails") })
    .getByRole("heading", { level: 2, name: `Review batch ${batch} ${tag}`, exact: true });
}

function position(index: number, total: number) {
  return textIn("zh-TW", "attention.position", { index, total });
}

function place(page: Page, text: string) {
  return page.getByRole("region", { name: textIn("zh-TW", "session.sessionDetails") }).getByText(text, { exact: true });
}

async function openRow(page: Page, batch: number, tag: string) {
  await page
    .getByTestId("session-row")
    .getByRole("button", { name: `Review batch ${batch} ${tag}`, exact: true })
    .click();
  await expect(heading(page, batch, tag)).toBeVisible();
}

test("J and K go past the loaded rows, and closing shows the row of the Session read last @cross-browser", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 4400 });
  const tag = runTag();
  const { projectId } = await sessionsOf(request, tag, 52);
  await page.goto(`/sessions?project=${projectId}&q=${tag}`);
  await openRow(page, 50, tag);
  await expect(place(page, position(50, 52))).toBeVisible();

  await page.keyboard.press("j");
  await expect(heading(page, 51, tag)).toBeVisible();
  await expect(place(page, position(51, 52))).toBeVisible();
  await page.keyboard.press("k");
  await expect(heading(page, 50, tag)).toBeVisible();
  await expect(place(page, position(50, 52))).toBeVisible();
  await page.getByRole("button", { name: textIn("zh-TW", "session.nextJ") }).click();
  await expect(heading(page, 51, tag)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: textIn("zh-TW", "session.sessionDetails") })).toHaveCount(0);
  await expect(page).toHaveURL(/[?&]rows=100(?:&|$)/);
  await expect(page).not.toHaveURL(/[?&]session=/);
  await expect(page).toHaveURL(new RegExp(`[?&]project=${projectId}(?:&|$)`));
  await expect(page).toHaveURL(new RegExp(`[?&]q=${tag}(?:&|$)`));
  await expect(page.getByTestId("sessions-shown")).toHaveText(
    textIn("zh-TW", "attention.shownOf", { shown: 52, count: 52 }),
  );
  await expect(page.getByRole("button", { name: `Review batch 51 ${tag}`, exact: true })).toBeInViewport();
  // The longer list does not bring the panel back.
  await expect(page.getByRole("region", { name: textIn("zh-TW", "session.sessionDetails") })).toHaveCount(0);

  // Only the ends of the whole list stop a direction.
  await openRow(page, 52, tag);
  await expect(page.getByRole("button", { name: textIn("zh-TW", "session.nextJ") })).toBeDisabled();
  await expect(page.getByRole("button", { name: textIn("zh-TW", "session.previousK") })).toBeEnabled();
});

test("a Session voided while open says it left the filter and stops both ways @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const { ids } = await sessionsOf(request, tag);
  await page.goto(`/sessions?q=${tag}`);
  await openRow(page, 10, tag);
  expect((await request.patch(`/api/sessions/${ids[9]}/void`, { data: { voided: true, reason: "test" } })).ok()).toBe(
    true,
  );
  await expect(place(page, textIn("zh-TW", "session.noLongerInTheFilter"))).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: textIn("zh-TW", "session.nextJ") })).toBeDisabled();
  await expect(page.getByRole("button", { name: textIn("zh-TW", "session.previousK") })).toBeDisabled();
  await page.keyboard.press("j");
  await expect(heading(page, 10, tag)).toBeVisible();
});
