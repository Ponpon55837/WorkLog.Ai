// #706: a key belongs to one layer, the one on top, even when focus has moved into a layer under it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { filterSelect } from "./helpers/filter-select.js";
import { tt } from "./helpers/i18n.js";
import { openAsk } from "./helpers/pending-list.js";

// Every name carries a run tag: browser projects and in-place retries share one server database.
const tag = `keys${Date.now().toString(36)}`;
const titles = [`Key layer first ${tag}`, `Key layer second ${tag}`] as const;
let root = "";

async function finalize(request: APIRequestContext, title: string): Promise<void> {
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: title,
      title,
      summary: "Fictional session.",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    },
  });
  expect(saved.ok()).toBeTruthy();
}

test.beforeAll(async ({ request }) => {
  root = mkdtempSync(join(tmpdir(), "key-layers-"));
  const created = await request.post("/api/projects", { data: { name: `Key layers ${tag}`, rootPath: root } });
  const { id } = (await created.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  for (const title of titles) await finalize(request, title);
});

test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

// A wide screen reads the record beside the list; below 768px it covers the page, the layering these two cases are about.
const covering = { width: 700, height: 800 };

/** Opens the void dialog over one Session, leaves its field, and lets `j` swap the panel underneath and take focus. */
async function moveFocusUnderDialog(page: Page): Promise<{ panel: Locator; dialog: Locator }> {
  await page.setViewportSize(covering);
  await page.goto(`/sessions?q=${tag}`);
  const panel = page.getByRole("dialog", { name: tt("session.sessionDetails") });
  await page.getByTestId("session-row").getByRole("button", { name: titles[1] }).click();
  await expect(panel.getByRole("heading", { level: 2, name: titles[1] })).toBeVisible();
  await panel.getByRole("button", { name: tt("session.moreActions") }).click();
  await page.getByRole("menuitem", { name: tt("session.voidSession") }).click();
  const dialog = page.getByRole("dialog", { name: tt("session.voidSession") });
  await expect(dialog.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: tt("common.cancel") })).toBeFocused();
  await page.keyboard.press("j");
  await expect(panel.getByRole("heading", { level: 2, name: titles[0] })).toBeVisible();
  await expect(panel).toBeFocused();
  return { panel, dialog };
}

test("@cross-browser focus moved right after the first dialog of a page opened stays where it went", async ({
  page,
}) => {
  await page.setViewportSize(covering);
  await page.goto(`/sessions?q=${tag}`);
  const panel = page.getByRole("dialog", { name: tt("session.sessionDetails") });
  await page.getByTestId("session-row").getByRole("button", { name: titles[1] }).click();
  // Voiding is in the panel's more-actions menu.
  await panel.getByRole("button", { name: tt("session.moreActions") }).click();
  const open = page.getByRole("menuitem", { name: tt("session.voidSession") });
  await expect(open).toBeVisible();
  // What Tab does, in the task that gave the field focus: the browser draws no frame between the two.
  await page.evaluate((cancel) => {
    const leave = ({ target }: FocusEvent): void => {
      if (!(target instanceof HTMLTextAreaElement)) return;
      document.removeEventListener("focusin", leave);
      const buttons = target.closest("[role=dialog]")?.querySelectorAll("button") ?? [];
      const button = [...buttons].find((candidate) => candidate.textContent.trim() === cancel);
      queueMicrotask(() => {
        button?.focus();
        document.body.dataset.left = String(document.activeElement === button);
      });
    };
    document.addEventListener("focusin", leave);
  }, tt("common.cancel"));
  await open.click();
  await expect(page.locator("body")).toHaveAttribute("data-left", "true");
  // Every focus the browser itself still owed has been given by then.
  await page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
  });

  const dialog = page.getByRole("dialog", { name: tt("session.voidSession") });
  await expect(dialog.getByRole("button", { name: tt("common.cancel") })).toBeFocused();
});

test("@cross-browser Esc reaches the dialog after focus moved into the panel under it", async ({ page }) => {
  const { panel, dialog } = await moveFocusUnderDialog(page);

  await page.keyboard.press("Escape");

  await expect(dialog).toBeHidden();
  await expect(panel).toBeVisible();
});

test("@cross-browser Tab goes back to the dialog after focus moved into the panel under it", async ({ page }) => {
  const { dialog } = await moveFocusUnderDialog(page);

  await page.keyboard.press("Tab");

  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
});

test("@cross-browser Esc closes the palette over a menu and leaves the menu open", async ({ page }) => {
  await page.goto("/knowledge/candidates");
  // Design change: the synthesize menu is beside the list, behind its row.
  await openAsk(page, "askCandidatesRow");
  // List filters are native selects now, so the menu under the palette is one that runs an action.
  const trigger = page
    .locator('button[aria-haspopup="menu"]')
    .filter({ hasText: tt("knowledge.synthesizeCandidates") });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: tt("common.searchOrJumpToA") });
  await expect(palette.getByRole("combobox")).toBeFocused();

  await page.keyboard.press("Escape");

  await expect(palette).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
});

test("@cross-browser Esc closes the date menu after Tab moved to the next filter", async ({ page }) => {
  await page.goto("/sessions");
  // The date and void filters sit behind "more filters".
  await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
  const trigger = page.locator('button[aria-haspopup="dialog"]').filter({ hasText: tt("ui.date") });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(filterSelect(page, tt("common.void"))).toBeFocused();

  await page.keyboard.press("Escape");

  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
});
