import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";
import { scrollVirtualListToRow } from "./helpers/virtual-list.js";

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
  base = mkdtempSync(join(tmpdir(), "git-source-"));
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

async function rowOf(page: Page, name: string): Promise<Locator> {
  const list = page.getByRole("list", { name: tt("projects.projectList") });
  return scrollVirtualListToRow(list, list.getByTestId("project-row").filter({ hasText: name }));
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
  await expect((await rowOf(page, names.untracked)).getByTestId("project-git-source")).toHaveText(
    tt("projects.gitStateUntracked"),
  );
  const { dialog } = await openGitSource(page, names.untracked);
  const follow = dialog.getByRole("checkbox", { name: tt("projects.gitFollowWorktrees") });

  await follow.click();

  await expect(dialog).toContainText(tt("format.followRequiresOwnCheckout"));
  await expect(follow).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
