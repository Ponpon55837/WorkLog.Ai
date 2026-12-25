// #647: previous and next in the Session panel move only through the list the panel was opened from.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { goToPage } from "./helpers/nav.js";
import { filterSelect } from "./helpers/filter-select.js";
import { textIn } from "./helpers/i18n.js";

// Design change: the page names the generated verification evidence with its result.
const verificationPassed = `${textIn("zh-TW", "common.verification")}：${textIn("zh-TW", "common.passed")}`;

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

// A deletion writes a pre-deletion snapshot; remove it so the backup specs that share this server start empty.
async function deleteSession(request: APIRequestContext, sessionId: string): Promise<void> {
  expect(
    (await request.patch(`/api/sessions/${sessionId}/void`, { data: { voided: true, reason: "test" } })).ok(),
  ).toBe(true);
  const removed = await request.delete(`/api/sessions/${sessionId}`, { data: { confirm: true } });
  expect(removed.ok()).toBeTruthy();
  const { backupFileName } = (await removed.json()) as { backupFileName: string };
  expect((await request.delete(`/api/backups/${encodeURIComponent(backupFileName)}`, { data: {} })).ok()).toBe(true);
}

function panelHeading(page: Page, title: string) {
  return page.locator(".ui-side-panel").getByRole("heading", { level: 2, name: title, exact: true });
}

async function openReports(page: Page): Promise<void> {
  // A narrow window holds Reports in the "More" menu of the bottom bar.
  await goToPage(page, "zh-TW", "reports");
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
  // The cross-project list opens a Session once, so a list it leaves behind could be reused by the next entry.
  await page
    .getByTestId("session-row")
    .getByRole("button", { name: `Rollover review beta ${tag}` })
    .click();
  await expect(panelHeading(page, `Rollover review beta ${tag}`)).toBeVisible();
  await expect(
    page
      .locator(".ui-side-panel")
      .getByText(new RegExp(`^${textIn("zh-TW", "session.readerPosition", { index: "[12]", total: 2 })}$`)),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/[?&]session=/);
  // 2. In the same tab, open project A's report and one Session from the source evidence.
  await openReports(page);
  await filterSelect(page, textIn("zh-TW", "common.project")).selectOption({ label: `Rollover Alpha ${tag}` });
  await page.getByRole("tab", { name: new RegExp(textIn("zh-TW", "labels.evidence")) }).click();
  await page.getByRole("tabpanel").getByText(verificationPassed).first().click();
  // Design change: beside the report the Session panel is a region of the page, not a dialog over it.
  const detail = page.locator(".ui-side-panel").filter({ hasText: `Rollover review alpha ${tag}` });
  await expect(detail).toBeVisible();
  // 3. Next and previous must not leave the report.
  const beta = page.locator(".ui-side-panel").filter({ hasText: `Rollover review beta ${tag}` });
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
  const heading = (title: string) => panelHeading(page, title);

  await page.goto(`/sessions?q=${tag}`);
  await page
    .getByTestId("session-row")
    .getByRole("button", { name: `Gone three ${tag}` })
    .click();
  await expect(heading(`Gone three ${tag}`)).toBeVisible();
  // Another tab or an Agent deletes the next Session while this panel stays open.
  await deleteSession(request, middle);
  await expect(page.getByTestId("session-row").filter({ hasText: `Gone two ${tag}` })).toHaveCount(0, {
    timeout: 15_000,
  });

  await page.keyboard.press("j");
  await expect(heading(`Gone one ${tag}`)).toBeVisible();
  await expect(page.getByRole("button", { name: textIn("zh-TW", "session.nextJ") })).toBeDisabled();
});

test("a row chosen before the panel has loaded opens in the panel and in the address @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const root = await trackedProject(request, `Early ${tag}`);
  const chosen = await finalize(request, root, `Early one ${tag}`);
  // The panel code loads lazily after the first page; hold it until the row is chosen, as on a slow device.
  let releasePanel = () => {};
  const panelHeld = new Promise<void>((resolve) => (releasePanel = resolve));
  let panelRequested = false;
  await page.route(/\/assets\/AppOverlays-[^/]*\.js$/, async (route) => {
    panelRequested = true;
    await panelHeld;
    await route.continue();
  });

  await page.goto(`/sessions?q=${tag}`);
  await page
    .getByTestId("session-row")
    .getByRole("button", { name: `Early one ${tag}` })
    .click();
  await expect.poll(() => panelRequested).toBe(true);
  await expect(page).toHaveURL(new RegExp(`[?&]session=${chosen}(?:&|$)`));
  releasePanel();
  await expect(panelHeading(page, `Early one ${tag}`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]session=${chosen}(?:&|$)`));
});

test("Back to the address of a Session deleted since puts the address back on the Session shown @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const root = await trackedProject(request, `Back ${tag}`);
  const gone = await finalize(request, root, `Back gone ${tag}`);
  const shown = await finalize(request, root, `Back shown ${tag}`);

  await page.goto(`/sessions?q=${tag}`);
  await page
    .getByTestId("session-row")
    .getByRole("button", { name: `Back gone ${tag}` })
    .click();
  await expect(page).toHaveURL(new RegExp(`[?&]session=${gone}(?:&|$)`));
  // In-app navigation adds a history entry; there the palette opens the other Session. The sidebar link is clicked
  // through the DOM because on a phone the open panel covers the navigation.
  await page.locator('nav a[href="/dashboard"]').first().dispatchEvent("click");
  await expect(page).not.toHaveURL(/[?&]session=/);
  await page.getByRole("button", { name: textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump") }).click();
  const palette = page.getByRole("dialog", { name: textIn("zh-TW", "common.searchOrJumpToA") });
  await palette.getByRole("combobox").fill(`Back shown ${tag}`);
  await palette
    .getByRole("option", { name: new RegExp(`Back shown ${tag}`) })
    .first()
    .click();
  // Design change: on the first page an opened Session stands in the reader column, not in a dialog over the page.
  await expect(
    page.locator(".ui-side-panel").getByRole("heading", { name: `Back shown ${tag}`, exact: true, level: 2 }),
  ).toBeVisible();
  await deleteSession(request, gone);

  await page.goBack();
  await expect(page.locator(".ui-toast").first()).toBeVisible();
  // The panel still shows the Session it had, so the address (and Copy link) must name that one, not the deleted one.
  await expect(panelHeading(page, `Back shown ${tag}`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]session=${shown}(?:&|$)`));
});
