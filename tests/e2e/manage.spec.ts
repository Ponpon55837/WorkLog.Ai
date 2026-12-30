import { openStatusFold } from "./helpers/status-fold.js";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

/** The management pages share one list: these use synthetic project lists so the shared database stays as it was. */
const project = (index: number, updatedAt = "2031-01-01T00:00:00.000Z") => ({
  id: `manage-${index}`,
  name: `Synthetic project ${index}`,
  rootPath: `/synthetic/manage/${index}`,
  status: "paused",
  createdAt: updatedAt,
  updatedAt,
  folderStatus: "found",
  gitSource: { state: "own", followWorktrees: false },
});

async function serveProjects(page: Page, current: () => unknown[]): Promise<void> {
  // Server events would reread other lists in the middle of a measurement.
  await page.route("**/api/events", () => undefined);
  await page.route("**/api/projects", (route: Route) =>
    route.request().method() === "GET" ? route.fulfill({ json: current() }) : route.continue(),
  );
}

const addButton = (page: Page) => page.getByRole("button", { name: tt("common.addProject"), exact: true });
const rows = (page: Page) => page.getByTestId("project-row");
const row = (page: Page, index: number) =>
  page
    .getByRole("list", { name: tt("projects.projectList") })
    .getByRole("button", { name: `Synthetic project ${index}`, exact: true });
const heading = (page: Page) => page.getByTestId("page-view").getByRole("heading", { level: 1 });

/**
 * How far down the page frame an element starts. With the events blocked, the app's "cannot reach" banner comes and
 * goes above the frame, so positions are taken from the frame and not from the window.
 */
const inFrame = (page: Page, selector: Locator) =>
  selector.evaluate(
    (element) => element.getBoundingClientRect().top - element.closest(".workbench")!.getBoundingClientRect().top,
  );

/** Measured once the shell has dropped its padding for a column page. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator(".app-shell__content")).toHaveCSS("padding-top", "0px");
}

test("200 projects move neither the add button nor the reader @cross-browser", async ({ page }) => {
  await serveProjects(page, () => Array.from({ length: 200 }, (_, index) => project(index)));
  for (const width of [1800, 1440, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    await open(page, "/projects");
    await expect(rows(page)).toHaveCount(200);
    const buttonPlace = async () => {
      const box = (await addButton(page).boundingBox())!;
      return { x: box.x, width: box.width, height: box.height, y: await inFrame(page, addButton(page)) };
    };
    const before = await buttonPlace();
    const readerTop = () => inFrame(page, page.locator(".workbench__reader"));
    const tops = new Set<number>([await readerTop()]);
    for (const step of [0.25, 0.5, 1]) {
      await page.locator(".workbench__body").evaluate((element, share) => {
        element.scrollTop = element.scrollHeight * share;
      }, step);
      tops.add(await readerTop());
      expect(await buttonPlace()).toEqual(before);
    }
    expect(await page.locator(".workbench__body").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await page.locator("#main").evaluate((element) => element.scrollTop)).toBe(0);
    expect(tops.size).toBe(1);
  }
});

test("a write from elsewhere keeps the loaded rows, the chosen project and the scroll place @cross-browser", async ({
  page,
}) => {
  let list = Array.from({ length: 150 }, (_, index) => project(index));
  await serveProjects(page, () => list);
  await page.setViewportSize({ width: 1440, height: 700 });
  await open(page, "/projects");
  await row(page, 120).click();
  await expect(heading(page)).toHaveText("Synthetic project 120");
  const place = () => inFrame(page, row(page, 120));
  const column = () => page.locator(".workbench__body").evaluate((element) => element.scrollTop);
  const before = { place: await place(), column: await column() };
  expect(before.column).toBeGreaterThan(0);

  // Another client adds a project; the list is read again when this tab is looked at.
  list = [project(500, "2031-02-01T00:00:00.000Z"), ...list];
  await page.waitForTimeout(5_200);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(rows(page)).toHaveCount(151);
  await expect(heading(page)).toHaveText("Synthetic project 120");
  await expect(row(page, 120)).toHaveAttribute("aria-current", "true");
  expect(Math.abs((await place()) - before.place)).toBeLessThanOrEqual(1);
  expect(await column()).toBeGreaterThanOrEqual(before.column);
});

test("j and k move through the list, and Escape goes back to it @keyboard @cross-browser", async ({ page }) => {
  await serveProjects(page, () => [project(1), project(2), project(3)]);
  await open(page, "/projects");
  await expect(heading(page)).toHaveText("Synthetic project 1");
  await page.keyboard.press("j");
  await expect(heading(page)).toHaveText("Synthetic project 2");
  await expect(row(page, 2)).toBeFocused();
  await page.keyboard.press("k");
  await expect(row(page, 1)).toBeFocused();
  // Past the last project come the data sections.
  for (let step = 0; step < 3; step += 1) await page.keyboard.press("j");
  await expect(page).toHaveURL(/\/projects\/backup$/);
  await expect(page.getByTestId("manage-backup")).toBeFocused();

  await page.getByRole("region", { name: tt("projects.dataBackup") }).focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("manage-backup")).toBeFocused();

  // A field keeps its own keys.
  await page.getByTestId("manage-preferences").click();
  const field = page.getByLabel(tt("systemStatus.openFilesInAnEditor"), { exact: true });
  await field.focus();
  await page.keyboard.press("j");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/section=preferences$/);
  await expect(field).toBeFocused();
  await page.getByTestId("manage-backup").click();

  // An open dialog keeps the keys.
  await addButton(page).click();
  await page.getByRole("dialog").getByRole("button").first().focus();
  await page.keyboard.press("j");
  await expect(page).toHaveURL(/\/projects\/backup$/);
});

test("on a phone one column shows, and going back returns to the chosen item @keyboard @cross-browser", async ({
  page,
}) => {
  await serveProjects(page, () => [project(1), project(2)]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/projects");
  await expect(page.getByTestId("project-detail")).toHaveCount(0);
  await row(page, 2).click();
  await expect(heading(page)).toHaveText("Synthetic project 2");
  await expect(rows(page)).toHaveCount(0);
  await page.getByRole("button", { name: tt("manage.list") }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(row(page, 2)).toBeFocused();
  await page.getByTestId("manage-preferences").click();
  await expect(page.getByTestId("preferences")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByTestId("manage-preferences")).toBeFocused();
});

test("an older reads link opens the reads section, and a new section starts at its top @cross-browser", async ({
  page,
}) => {
  await page.goto("/system-status?readsPage=1&readsSize=20");
  await expect(page.getByTestId("manage-reads")).toHaveAttribute("aria-current", "page");
  await page.setViewportSize({ width: 1440, height: 360 });
  await open(page, "/system-status");
  // Design change: the connection details are a collapsed section.
  await openStatusFold(page, "connections");
  await expect(page.getByTestId("mcp-connection")).toBeVisible();
  const reader = page.locator(".workbench__reader");
  await reader.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await reader.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.getByTestId("manage-agents").click();
  await expect(page.getByTestId("agent-connections")).toBeVisible();
  await expect.poll(() => reader.evaluate((element) => element.scrollTop)).toBe(0);
});

test("the reminder that deleted text is still in the file stays until it is closed @cross-browser", async ({
  page,
}) => {
  let list = [project(1), project(2)];
  await serveProjects(page, () => list);
  // Nothing is deleted: a real deletion would leave an audit row other specs expect not to exist.
  await page.route("**/api/projects/manage-1", (route) => {
    list = [project(2)];
    const keptByRestore = { folder: "/synthetic/data", count: 2 };
    return route.fulfill({ json: { backupFileName: "synthetic.sqlite", fileRewritten: false, keptByRestore } });
  });
  await page.clock.install();
  await page.goto("/projects");
  const name = "Synthetic project 1";
  await page.getByRole("button", { name: tt("projects.permanentlyDelete", { name }) }).click();
  const dialog = page.getByRole("dialog", { name: tt("projects.permanentlyDeleteProjectData") });
  await dialog.getByLabel(tt("projects.typeTheProjectNameTo")).fill(name);
  await dialog.getByRole("button", { name: tt("projects.deletePermanently"), exact: true }).click();
  await expect(dialog).toBeHidden();
  const reminder = page.getByText(tt("common.databaseFileNotRewritten"));
  // Once in the notice on the page and once in the toast, which is not one that leaves by itself.
  await expect(reminder).toHaveCount(2);
  await expect(page.getByTestId("deletion-kept-by-restore")).toHaveText(
    tt("projects.keptByRestoreMayHoldProject", { count: 2, folder: "/synthetic/data" }),
  );
  await page.clock.fastForward("01:00");
  await expect(reminder).toHaveCount(2);
  await page.getByTestId("manage-usage").click();
  await expect(page).toHaveURL(/\/usage$/);
  await expect(reminder).toHaveCount(2);
});

test("no section is wider than its column @cross-browser", async ({ page }) => {
  await serveProjects(page, () => [project(1)]);
  for (const width of [390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of ["/usage", "/system-status", "/projects/backup", "/projects/import"]) {
      await page.goto(path);
      await expect(heading(page)).toBeVisible();
      const excess = await page.locator(".workbench__reader").evaluate((reader) => {
        const edge = reader.getBoundingClientRect().right;
        return [...reader.querySelectorAll("header, header button")].filter(
          (element) => element.getBoundingClientRect().right > edge + 1,
        ).length;
      });
      expect(excess, `${path} at ${width}`).toBe(0);
    }
  }
});

test("the management sections have no serious axe violations @accessibility", async ({ page }) => {
  await serveProjects(page, () => [project(1), { ...project(2), folderStatus: "missing" }]);
  for (const path of [
    "/projects",
    "/projects/import",
    "/projects/deletion-audit",
    "/usage",
    "/system-status?section=agents",
    "/system-status?section=reads",
    "/system-status?section=preferences",
  ]) {
    await page.goto(path);
    await expect(heading(page)).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations.filter((violation) => ["critical", "serious"].includes(violation.impact ?? ""));
    expect(serious, path).toEqual([]);
  }
});
