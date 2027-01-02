import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from "@playwright/test";
import { tt } from "./helpers/i18n.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

let base = "";
let repository = "";
let subfolder = "";
let plainFolder = "";
let ownRepository = "";
const suffix = Date.now().toString(36);
const names = {
  subfolder: `Git source subfolder ${suffix}`,
  own: `Git source own ${suffix}`,
  untracked: `Git source untracked ${suffix}`,
};

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], {
    cwd,
    stdio: "ignore",
  });
}

function initRepository(path: string): void {
  mkdirSync(path, { recursive: true });
  git(path, "init", "--initial-branch=main");
  writeFileSync(join(path, "readme.txt"), "fixture\n");
  git(path, "add", ".");
  git(path, "commit", "-m", "fixture");
}

async function addTracked(request: APIRequestContext, name: string, rootPath: string): Promise<void> {
  const created = await request.post("/api/projects", { data: { name, rootPath } });
  expect(created.ok()).toBeTruthy();
  const { id } = (await created.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
}

test.beforeAll(async ({ request }) => {
  base = makeTemporaryDirectory("git-source-");
  // A long folder name, so the dialog has a path that would widen a phone layout if it did not wrap.
  repository = join(base, `monorepo-${"a-very-long-directory-name-".repeat(4)}end`);
  initRepository(repository);
  subfolder = join(repository, "packages", "alpha");
  mkdirSync(subfolder, { recursive: true });
  plainFolder = join(base, "plain");
  mkdirSync(plainFolder);
  ownRepository = join(base, "own");
  initRepository(ownRepository);
  await addTracked(request, names.subfolder, subfolder);
  await addTracked(request, names.own, ownRepository);
  const untracked = join(base, "untracked");
  mkdirSync(untracked);
  expect((await request.post("/api/projects", { data: { name: names.untracked, rootPath: untracked } })).ok()).toBe(
    true,
  );
});

test.afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

/** Opens the project from the management list and returns the reader that holds its actions. */
async function rowOf(page: Page, name: string): Promise<Locator> {
  // On a phone an open project covers the list.
  const back = page.getByRole("button", { name: tt("manage.list") });
  if (await back.isVisible()) await back.click();
  const list = page.getByRole("list", { name: tt("projects.projectList") });
  await list.getByRole("button", { name, exact: true }).click();
  const detail = page.getByTestId("project-detail");
  await expect(detail.getByRole("heading", { level: 1, name })).toBeVisible();
  return detail;
}

async function openGitSource(page: Page, name: string): Promise<{ button: Locator; dialog: Locator }> {
  const button = (await rowOf(page, name)).getByRole("button", { name: tt("projects.setGitSourceLabel", { name }) });
  await button.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: tt("projects.gitSource") });
  await expect(dialog).toBeVisible();
  return { button, dialog };
}

async function useFolder(dialog: Locator, path: string): Promise<void> {
  await dialog.getByRole("textbox").fill(path);
  await dialog.getByRole("button", { name: tt("projects.gitUseFolder") }).click();
}

/** Holds every matching request until `release`, so a test can act while the page waits for the answer. */
async function hold(
  page: Page,
  url: string,
  answer: (route: Route) => Promise<void> = (route) => route.continue(),
): Promise<() => void> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(url, async (route) => {
    await released;
    await answer(route);
  });
  return release;
}

const pickedFolder = { outcome: "folder_picked", path: "/picked/folder", name: "folder" };

async function holdFolderPicker(page: Page): Promise<() => void> {
  return hold(page, "**/api/system/pick-folder", (route) => route.fulfill({ json: pickedFolder }));
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const width of [1280, 375]) {
  test(`a subfolder project is given its checkout and takes it back at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/projects");
    const row = await rowOf(page, names.subfolder);
    await expect(row.getByTestId("project-git-source")).toHaveText(tt("projects.gitStateNone"));
    // The row's buttons move to their own line on a phone instead of squeezing its text.
    expect((await row.getByTestId("project-git-source").boundingBox())!.width).toBeGreaterThan(160);

    const { button, dialog } = await openGitSource(page, names.subfolder);
    const follow = dialog.getByRole("checkbox", { name: tt("projects.gitFollowWorktrees") });
    await follow.click();
    await expect(dialog).toContainText(tt("format.followRequiresOwnCheckout"));
    await expect(follow).not.toBeChecked();
    await expect(follow).toBeEnabled();

    // Refused: the dialog stays open with the reason and nothing changes.
    await useFolder(dialog, plainFolder);
    await expect(dialog).toContainText(tt("format.gitSourceNotCheckout"));
    await useFolder(dialog, ownRepository);
    await expect(dialog).toContainText(tt("format.gitSourceNotContaining"));
    await expect(dialog.getByTestId("git-source-status")).toContainText(tt("projects.gitStateNone"));

    await useFolder(dialog, repository);
    await expect(dialog.getByTestId("git-source-status")).toContainText(tt("projects.gitStateGranted"));
    await expect(dialog.getByTestId("git-source-checkout")).toHaveText(repository);
    await expect(dialog.getByTestId("git-source-subtree")).toHaveText("packages/alpha");
    await expect(follow).toBeDisabled();
    await expect(dialog).toContainText(tt("projects.gitFollowBlockedBySubfolder"));
    await expectNoSidewaysScroll(page);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

    await dialog.getByRole("button", { name: tt("projects.gitClearFolder") }).click();
    await expect(dialog.getByTestId("git-source-status")).toContainText(tt("projects.gitStateNone"));
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
    await expectNoSidewaysScroll(page);
  });
}

test("a checkout project follows worktrees from the keyboard", async ({ page }) => {
  await page.goto("/projects");
  // The common case adds no line to the row.
  await expect((await rowOf(page, names.own)).getByTestId("project-git-source")).toHaveCount(0);

  const { dialog } = await openGitSource(page, names.own);
  const follow = dialog.getByRole("checkbox", { name: tt("projects.gitFollowWorktrees") });
  await follow.focus();
  await page.keyboard.press("Space");
  await expect(dialog.getByTestId("git-source-status")).toContainText(tt("projects.gitFollowOn"));
  await expect(follow).toBeChecked();
  await expect(follow).toBeFocused();
  // "Not following" contains "following", so the status line above also passes before the save has finished.
  await expect(dialog.getByTestId("git-source-status")).not.toContainText(tt("projects.gitFollowOff"));
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect((await rowOf(page, names.own)).getByTestId("project-git-source")).toContainText(
    tt("projects.gitFollowOn"),
  );

  await openGitSource(page, names.own);
  await follow.click();
  await expect(follow).not.toBeChecked();
});

test("a folder that became a checkout while the dialog was open can be followed", async ({ page, request }) => {
  const name = `Git source late ${suffix}`;
  const folder = join(base, "late");
  mkdirSync(folder);
  await addTracked(request, name, folder);
  await page.goto("/projects");
  const { dialog } = await openGitSource(page, name);
  await expect(dialog.getByTestId("git-source-status")).toContainText(tt("projects.gitStateNone"));
  initRepository(folder);

  const follow = dialog.getByRole("checkbox", { name: tt("projects.gitFollowWorktrees") });
  await follow.click();

  await expect(follow).toBeChecked();
  await expect(dialog.getByTestId("git-source-status")).toContainText(tt("projects.gitFollowOn"));
});

test("an untracked plain folder is not read, and following it is refused", async ({ page }) => {
  await page.goto("/projects");
  // The status label already says it is not tracked, so the row adds no line; the dialog says why nothing is read.
  await expect((await rowOf(page, names.untracked)).getByTestId("project-git-source")).toHaveCount(0);
  const { dialog } = await openGitSource(page, names.untracked);
  await expect(dialog.getByTestId("git-source-status")).toContainText(tt("projects.gitStateUntracked"));
  const follow = dialog.getByRole("checkbox", { name: tt("projects.gitFollowWorktrees") });

  await follow.click();

  await expect(dialog).toContainText(tt("format.followRequiresOwnCheckout"));
  await expect(follow).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("a folder picked for a dialog that was closed is not written into the next one", async ({ page }) => {
  const release = await holdFolderPicker(page);
  await page.goto("/projects");
  const { dialog } = await openGitSource(page, names.own);
  const choose = dialog.getByRole("button", { name: tt("projects.chooseFolder") });
  await choose.click();
  await dialog.getByRole("button", { name: tt("common.close"), exact: true }).click();
  await expect(dialog).toBeHidden();
  await openGitSource(page, names.subfolder);

  release();

  await expect(choose).toBeEnabled();
  await expect(dialog.getByRole("textbox")).toHaveValue("");
});

test("a folder picked before the add project dialog closed is dropped", async ({ page }) => {
  const release = await holdFolderPicker(page);
  await page.goto("/projects");
  const add = page.getByRole("button", { name: tt("common.addProject") }).first();
  await add.click();
  const dialog = page.getByRole("dialog", { name: tt("common.addProject") });
  const choose = dialog.getByRole("button", { name: tt("projects.chooseFolder") });
  await choose.click();
  await dialog.getByRole("button", { name: tt("common.cancel") }).click();
  await expect(dialog).toBeHidden();
  await add.click();

  release();

  await expect(choose).toBeEnabled();
  await expect(dialog.getByRole("textbox").nth(1)).toHaveValue("");
});

test("a project removed while its dialog is open does not reopen it when it comes back", async ({ page }) => {
  // No news of other tests' writes, which would have the page read again as this one ends.
  await page.route("**/api/events", () => undefined);
  await page.goto("/projects");
  const { dialog } = await openGitSource(page, names.own);
  let removed = true;
  await page.route("**/api/projects", async (route) => {
    const response = await route.fetch();
    const list = (await response.json()) as { name: string }[];
    await route.fulfill({ response, json: removed ? list.filter((item) => item.name !== names.own) : list });
  });

  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(dialog).toBeHidden();
  removed = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

  await expect(await rowOf(page, names.own)).toBeVisible();
  await expect(dialog).toBeHidden();
});

/** Tab from wherever focus is left must land in the dialog, not on the page behind it. */
async function expectTabStaysIn(page: Page, dialog: Locator): Promise<void> {
  for (const key of ["Tab", "Shift+Tab"]) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(key);
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
}

test("@cross-browser keys stay with the dialog while the folder picker is open", async ({ page }) => {
  const release = await holdFolderPicker(page);
  await page.goto("/projects");
  const { button, dialog } = await openGitSource(page, names.own);
  const choose = dialog.getByRole("button", { name: tt("projects.chooseFolder") });
  await choose.focus();
  await page.keyboard.press("Enter");
  await expect(choose).toBeDisabled();

  await page.keyboard.press("Tab");
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await expectTabStaysIn(page, dialog);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Escape");

  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
  release();
});

test("a repository URL asked to close with Esc stays when the save fails and closes once it is saved", async ({
  page,
}) => {
  const fail = await hold(page, "**/api/projects/*", (route) => route.abort());
  await page.goto("/projects");
  const button = (await rowOf(page, names.own)).getByRole("button", {
    name: tt("projects.setRepositoryUrlLabel", { name: names.own }),
  });
  await button.click();
  const dialog = page.getByRole("dialog", { name: tt("projects.repositoryUrl") });
  await dialog.getByRole("textbox").fill("https://example.invalid/synthetic/own");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("button", { name: tt("common.cancel") })).toHaveAttribute("aria-busy", "true");
  await expect(dialog).toBeVisible();

  fail();
  await expect(dialog.locator(".ui-flash")).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveValue("https://example.invalid/synthetic/own");

  // The list is never read again, and the save still shows as done.
  await page.unroute("**/api/projects/*");
  await hold(page, "**/api/projects");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
});

test("@cross-browser a slow save cannot be closed and keeps Tab in the dialog", async ({ page }) => {
  const release = await hold(page, "**/git-source", (route) => route.abort());
  await page.goto("/projects");
  const { dialog } = await openGitSource(page, names.own);
  const follow = dialog.getByRole("checkbox", { name: tt("projects.gitFollowWorktrees") });
  await follow.focus();
  await page.keyboard.press("Space");
  await expect(follow).toBeDisabled();

  await page.keyboard.press("Tab");
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await expectTabStaysIn(page, dialog);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  const closeButton = dialog.getByRole("button", { name: tt("common.close"), exact: true });
  await expect(closeButton).toBeDisabled();
  await expect(closeButton).toHaveAttribute("aria-busy", "true");

  release();
  await expect(follow).toBeEnabled();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("@cross-browser Esc closes only the dialog on top", async ({ page }) => {
  await page.goto("/projects");
  const { dialog } = await openGitSource(page, names.own);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: tt("common.searchOrJumpToA") });
  await expect(palette.getByRole("combobox")).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  await page.keyboard.press("Escape");

  await expect(palette).toBeHidden();
  // A dialog that is closing stays visible while it fades, so look once no fade is left.
  await expect(page.locator(".ui-dialog-leave-active")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

/** What `var(--attention)` paints, to tell a highlighted line from ordinary text. */
async function attentionColor(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = "var(--attention)";
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  });
}

test("a checkout that cannot be used is highlighted in the row and in the dialog", async ({ page }) => {
  // No news of other tests' writes, which would have the page read again as this one ends.
  await page.route("**/api/events", () => undefined);
  await page.route("**/api/projects", async (route) => {
    const response = await route.fetch();
    const list = (await response.json()) as { name: string; gitSource: object }[];
    const invalid = { state: "invalid", checkoutRoot: "/gone", followWorktrees: false };
    await route.fulfill({
      response,
      json: list.map((item) => (item.name === names.own ? { ...item, gitSource: invalid } : item)),
    });
  });
  await page.goto("/projects");
  const attention = await attentionColor(page);
  await expect((await rowOf(page, names.own)).getByTestId("project-git-source")).toHaveCSS("color", attention);

  const { dialog } = await openGitSource(page, names.own);

  await expect(dialog.getByText(tt("projects.gitStateInvalid"))).toHaveCSS("color", attention);
});

test("the chosen folder fills the field, and neither it nor an error follows to another project", async ({ page }) => {
  await page.route("**/api/system/pick-folder", (route) => route.fulfill({ json: pickedFolder }));
  await page.goto("/projects");
  const { dialog } = await openGitSource(page, names.own);
  await dialog.getByRole("button", { name: tt("projects.chooseFolder") }).click();
  await expect(dialog.getByRole("textbox")).toHaveValue(pickedFolder.path);
  await useFolder(dialog, plainFolder);
  await expect(dialog).toContainText(tt("format.gitSourceNotCheckout"));
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: tt("presentation.discardButton") }).click();
  await expect(dialog).toBeHidden();

  await openGitSource(page, names.subfolder);

  await expect(dialog.getByRole("textbox")).toHaveValue("");
  await expect(dialog).not.toContainText(tt("format.gitSourceNotCheckout"));
});
