import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const TYPED = "Fictional text not saved yet";
// The dialogs are centred, so the left edge of the page is backdrop.
const OUTSIDE = { x: 5, y: 300 };
let root = "";
let projectId = "";

test.beforeAll(async ({ request }) => {
  root = mkdtempSync(join(tmpdir(), "dialog-backdrop-fictional-"));
  const created = await request.post("/api/projects", { data: { name: "Backdrop Orchard", rootPath: root } });
  projectId = ((await created.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
});

test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  const databasePath = process.env.WORK_INTELLIGENCE_E2E_DB;
  if (!databasePath || !projectId) return;
  const db = new DatabaseSync(databasePath, { timeout: 5_000 });
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  } finally {
    db.close();
  }
});

async function openDialog(page: Page): Promise<{ dialog: Locator; field: Locator }> {
  await page.goto(`/knowledge/pages?project=${projectId}`);
  // Design change: the button is the row below the list.
  await page.getByRole("button", { name: tt("knowledge.newPageRow") }).click();
  const dialog = page.getByRole("dialog", { name: tt("knowledge.customKnowledgePage") });
  const field = dialog.getByLabel(tt("knowledge.title"), { exact: true });
  await field.fill(TYPED);
  return { dialog, field };
}

async function openPalette(page: Page): Promise<{ dialog: Locator; field: Locator }> {
  await page.goto("/sessions");
  await expect(page.getByTestId("nav-knowledge")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: tt("common.searchOrJumpToA") });
  const field = dialog.getByRole("combobox");
  await field.fill(TYPED);
  return { dialog, field };
}

/** What was typed is asked about first; the palette's search is not text anyone keeps. */
async function discardDraft(page: Page): Promise<void> {
  await page
    .getByRole("dialog", { name: tt("presentation.discard") })
    .getByRole("button", { name: tt("presentation.discardButton") })
    .click();
}

async function centerOf(field: Locator): Promise<{ x: number; y: number }> {
  const box = (await field.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  // A dialog that closes has left the page within these frames.
  await page.evaluate(async () => {
    for (let frame = 0; frame < 20; frame += 1) await new Promise((done) => requestAnimationFrame(done));
  });
}

for (const [name, open] of [
  ["dialog", openDialog],
  ["command palette", openPalette],
] as const) {
  test(`@cross-browser ${name} stays open unless press and release are both on the backdrop`, async ({ page }) => {
    const { dialog, field } = await open(page);
    const inside = await centerOf(field);

    await drag(page, inside, OUTSIDE);
    await expect(field).toHaveValue(TYPED);
    await drag(page, OUTSIDE, inside);
    await expect(field).toHaveValue(TYPED);

    await page.mouse.click(OUTSIDE.x, OUTSIDE.y);
    if (name === "dialog") await discardDraft(page);
    await expect(dialog).toBeHidden();
  });
}

test("@cross-browser Esc and the close button still close the dialog", async ({ page }) => {
  const { dialog } = await openDialog(page);
  await page.keyboard.press("Escape");
  await discardDraft(page);
  await expect(dialog).toBeHidden();

  await openDialog(page);
  await dialog.getByRole("button", { name: tt("ui.closeDialog") }).click();
  await discardDraft(page);
  await expect(dialog).toBeHidden();
});

/** Holds every write to the address until the returned function lets it fail. */
async function holdWrites(page: Page, address: string): Promise<() => void> {
  let failSave = (): void => undefined;
  const held = new Promise<void>((resolve) => (failSave = resolve));
  await page.route(address, async (route) => {
    if (route.request().method() === "GET") return await route.fallback();
    await held;
    await route.fulfill({ status: 500, json: { error: "fixture", code: "internal_error" } });
  });
  return failSave;
}

test("@cross-browser a busy dialog ignores the backdrop", async ({ page }) => {
  const failSave = await holdWrites(page, "**/api/projects");
  await page.goto("/projects");
  const add = page.getByRole("button", { name: tt("common.addProject") }).first();
  await add.click();
  const dialog = page.getByRole("dialog", { name: tt("common.addProject") });
  const field = dialog.getByLabel(tt("projects.projectName"));
  const save = dialog.getByRole("button", { name: tt("common.addProject") });
  await field.fill(TYPED);
  await dialog.getByLabel(tt("projects.workspaceRoot")).fill("/fictional/backdrop");
  await save.click();
  await expect(dialog.getByRole("button", { name: tt("ui.closeDialog") })).toBeDisabled();

  await page.mouse.click(OUTSIDE.x, OUTSIDE.y);
  await expect(field).toHaveValue(TYPED);
  failSave();
  await expect(save).toBeEnabled();
  await expect(field).toHaveValue(TYPED);

  await page.mouse.click(OUTSIDE.x, OUTSIDE.y);
  await discardDraft(page);
  await expect(dialog).toBeHidden();
});

test("@cross-browser a backdrop click while a page request saves waits for the answer and stays when it fails", async ({
  page,
}) => {
  const { dialog, field } = await openDialog(page);
  const failSave = await holdWrites(page, "**/api/knowledge-pages/**");
  await dialog.getByLabel(tt("knowledge.slug")).fill("fictional-page");
  await dialog.getByLabel(tt("knowledge.theQuestionThisPageAnswers")).fill("Is it kept?");
  await dialog.getByRole("button", { name: tt("knowledge.createAndRequestWriting") }).click();

  await page.mouse.click(OUTSIDE.x, OUTSIDE.y);
  await expect(dialog.getByRole("button", { name: tt("common.cancel") })).toHaveAttribute("aria-busy", "true");
  await expect(field).toHaveValue(TYPED);
  failSave();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(field).toHaveValue(TYPED);

  await page.mouse.click(OUTSIDE.x, OUTSIDE.y);
  await discardDraft(page);
  await expect(dialog).toBeHidden();
});
