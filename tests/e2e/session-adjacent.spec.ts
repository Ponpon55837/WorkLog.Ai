// #632: previous and next in the Session panel cross the pages of the work history.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

// The list is virtual: a tall window renders all ten rows of a page.
test.use({ viewport: { width: 1280, height: 2000 } });

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Every name carries a run tag: browser projects and in-place retries share one server database.
function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Twelve Sessions of one project, listed as `Review batch 1` (newest) to `Review batch 12`. */
async function twelveSessions(request: APIRequestContext, tag: string) {
  const root = mkdtempSync(join(tmpdir(), "adjacent-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name: `Batch ${tag}`, rootPath: root } });
  const project = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const ids: string[] = [];
  for (let index = 1; index <= 12; index += 1) {
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `adjacent-${tag}-${index}`,
        title: `Review batch ${index} ${tag}`,
        summary: "Fictional session.",
        completedAt: new Date(Date.UTC(2026, 0, 20, 12, 60 - index)).toISOString(),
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
  return textIn("zh-TW", "session.readerPosition", { index, total });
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

test("J and K cross the page boundary, and closing shows the page of the Session read last @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const { projectId } = await twelveSessions(request, tag);
  await page.goto(`/sessions?project=${projectId}&q=${tag}&size=10`);
  await openRow(page, 10, tag);
  await expect(place(page, position(10, 12))).toBeVisible();

  await page.keyboard.press("j");
  await expect(heading(page, 11, tag)).toBeVisible();
  await expect(place(page, position(11, 12))).toBeVisible();
  await page.keyboard.press("k");
  await expect(heading(page, 10, tag)).toBeVisible();
  await expect(place(page, position(10, 12))).toBeVisible();
  await page.getByRole("button", { name: textIn("zh-TW", "session.nextJ") }).click();
  await expect(heading(page, 11, tag)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: textIn("zh-TW", "session.sessionDetails") })).toHaveCount(0);
  await expect(page).toHaveURL(/[?&]page=2(?:&|$)/);
  await expect(page).not.toHaveURL(/[?&]session=/);
  await expect(page).toHaveURL(new RegExp(`[?&]project=${projectId}(?:&|$)`));
  await expect(page).toHaveURL(new RegExp(`[?&]q=${tag}(?:&|$)`));
  await expect(page.getByTestId("session-row")).toHaveCount(2);
  await expect(page.getByRole("button", { name: `Review batch 11 ${tag}`, exact: true })).toBeVisible();
  // The page does not bring the panel back.
  await expect(page.getByRole("region", { name: textIn("zh-TW", "session.sessionDetails") })).toHaveCount(0);

  // Only the ends of the whole list stop a direction.
  await openRow(page, 12, tag);
  await expect(page.getByRole("button", { name: textIn("zh-TW", "session.nextJ") })).toBeDisabled();
  await expect(page.getByRole("button", { name: textIn("zh-TW", "session.previousK") })).toBeEnabled();
});

test("a Session voided while open says it left the filter and stops both ways @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const { ids } = await twelveSessions(request, tag);
  await page.goto(`/sessions?q=${tag}&size=10`);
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
