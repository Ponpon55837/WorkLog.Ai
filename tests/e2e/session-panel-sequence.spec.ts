// #647: previous and next in the Session panel move only through the list the panel was opened from.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { filterMenu } from "./helpers/filter-menu.js";
import { textIn } from "./helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Every name carries a run tag: browser projects and in-place retries share one server database.
function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

async function trackedProject(request: APIRequestContext, name: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "rollover-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name, rootPath: root } });
  const project = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  return root;
}

async function finalize(request: APIRequestContext, root: string, title: string): Promise<string> {
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `rollover-${title}`,
      title,
      summary: "Fictional session.",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    },
  });
  expect(saved.ok()).toBeTruthy();
  return ((await saved.json()) as { session: { id: string } }).session.id;
}

async function openReports(page: Page): Promise<void> {
  // Below 640px the sidebar is a drawer behind the header's menu button.
  const menu = page.getByRole("button", { name: textIn("zh-TW", "layout.openMainMenu") });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: textIn("zh-TW", "nav.workReports") }).click();
  // The Sessions page has a project filter of its own; wait until the report page holds the one to open.
  await expect(page.getByTestId("page-view")).toHaveAttribute("data-page", "reports");
}

test("Next from a Session opened in a single-project report stays in that report after a cross-project search @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  for (const side of ["alpha", "beta"] as const) {
    const name = `Rollover ${side === "alpha" ? "Alpha" : "Beta"} ${tag}`;
    await finalize(request, await trackedProject(request, name), `Rollover review ${side} ${tag}`);
  }
  // 1. A search that matches one Session in each project lists both.
  await expect
    .poll(
      async () => ((await (await request.get(`/api/sessions?q=${tag}`)).json()) as { items?: unknown[] }).items?.length,
    )
    .toBe(2);
  await page.goto(`/sessions?q=${tag}`);
  // 2. In the same tab, open project A's report and one Session from the source evidence.
  await openReports(page);
  await filterMenu(page, textIn("zh-TW", "common.project")).click();
  await page.getByRole("menuitemradio", { name: `Rollover Alpha ${tag}`, exact: true }).click();
  await page.getByRole("tab", { name: new RegExp(textIn("zh-TW", "labels.evidence")) }).click();
  await page.getByRole("tabpanel").getByText("Verification Passed").first().click();
  const detail = page.getByRole("dialog").filter({ hasText: `Rollover review alpha ${tag}` });
  await expect(detail).toBeVisible();
  // 3. Next and previous must not leave the report.
  const beta = page.getByRole("dialog").filter({ hasText: `Rollover review beta ${tag}` });
  for (const key of ["j", "k"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(500);
    await expect(beta).toHaveCount(0);
    await expect(detail).toBeVisible();
  }
});

test("Next steps over a Session deleted elsewhere after the list was opened @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const root = await trackedProject(request, `Gone ${tag}`);
  await finalize(request, root, `Gone one ${tag}`);
  const middle = await finalize(request, root, `Gone two ${tag}`);
  await finalize(request, root, `Gone three ${tag}`);
  const heading = (title: string) =>
    page.getByRole("dialog").getByRole("heading", { level: 2, name: title, exact: true });

  await page.goto(`/sessions?q=${tag}`);
  await page
    .getByTestId("session-row")
    .getByRole("button", { name: `Gone three ${tag}` })
    .click();
  await expect(heading(`Gone three ${tag}`)).toBeVisible();
  // Another tab or an Agent deletes the next Session while this panel stays open.
  expect((await request.patch(`/api/sessions/${middle}/void`, { data: { voided: true, reason: "test" } })).ok()).toBe(
    true,
  );
  const removed = await request.delete(`/api/sessions/${middle}`, { data: { confirm: true } });
  expect(removed.ok()).toBeTruthy();
  // The deletion writes a pre-deletion snapshot; remove it so the backup specs that share this server start empty.
  const { backupFileName } = (await removed.json()) as { backupFileName: string };
  expect((await request.delete(`/api/backups/${encodeURIComponent(backupFileName)}`, { data: {} })).ok()).toBe(true);
  await expect(page.getByTestId("session-row").filter({ hasText: `Gone two ${tag}` })).toHaveCount(0, {
    timeout: 15_000,
  });

  await page.keyboard.press("j");
  await expect(heading(`Gone one ${tag}`)).toBeVisible();
  await expect(page.getByRole("button", { name: textIn("zh-TW", "session.nextJ") })).toBeDisabled();
});
