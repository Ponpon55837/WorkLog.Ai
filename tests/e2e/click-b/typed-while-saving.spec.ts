// Finding B2: what was typed while a save was under way was gone once the save succeeded, and nothing said so.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Shop } from "../click-a/shop.js";
import { closeEditorShop, EDITORS, openEditorShop, type Seeded } from "../helpers/editors.js";
import { tt } from "../helpers/i18n.js";

const MORE = " and more";

let shop: Shop;
let seeded: Seeded;

test.beforeEach(async ({ request }) => {
  ({ shop, seeded } = await openEditorShop(request));
});
test.afterEach(() => closeEditorShop(shop, seeded));

interface HeldWrites {
  /** Resolves once a write is under way. */
  sent: () => Promise<void>;
  /** Lets it through to the server, or answers it with a failure. */
  release: (outcome: "stored" | "failed") => void;
}

async function holdWrites(page: Page): Promise<HeldWrites> {
  let waiting: ((outcome: "stored" | "failed") => void)[] = [];
  await page.route("**/api/**", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    const outcome = await new Promise<"stored" | "failed">((resolve) => waiting.push(resolve));
    return outcome === "stored" ? route.continue() : route.fulfill({ status: 500, json: { error: "Fictional" } });
  });
  return {
    sent: async () => {
      await expect.poll(() => waiting.length).toBeGreaterThan(0);
    },
    release: (outcome) => {
      waiting.forEach((resolve) => resolve(outcome));
      waiting = [];
    },
  };
}

/** Keys, as a hand sends them, at the spot of the field. */
async function typeAt(page: Page, field: Locator): Promise<void> {
  const box = (await field.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press("End");
  await page.keyboard.type(MORE);
}

/** Remembers the button a save was pressed with, to press it again with the focus left in the field. */
const watchPresses = (dialog: Locator): Promise<void> =>
  dialog.evaluate((element) => {
    element.addEventListener("click", (event) => {
      element.querySelector("[data-pressed]")?.removeAttribute("data-pressed");
      (event.target as Element).closest("button")?.setAttribute("data-pressed", "");
    });
  });

for (const editor of EDITORS) {
  test.describe(`B2: ${editor.name} @cross-browser`, () => {
    test("takes no keys while it is saved", async ({ page }) => {
      await page.goto(`${shop.server.url}${editor.path(seeded)}`);
      await editor.open(page);
      const dialog = editor.dialog(page);
      const field = editor.field(dialog);
      await field.fill("https://example.invalid/first");
      const writes = await holdWrites(page);
      await editor.save(dialog, seeded);
      await writes.sent();
      const saved = await field.inputValue();
      await typeAt(page, field);
      await expect(field).toHaveValue(saved);
      writes.release("stored");
      if (editor.staysOpen) await expect(field).toHaveValue("");
      else await expect(dialog).toBeHidden();
    });

    test("keeps the text and the focus when the save fails", async ({ page }) => {
      await page.goto(`${shop.server.url}${editor.path(seeded)}`);
      await editor.open(page);
      const dialog = editor.dialog(page);
      const field = editor.field(dialog);
      await field.fill("https://example.invalid/first");
      const writes = await holdWrites(page);
      await watchPresses(dialog);
      await editor.save(dialog, seeded);
      await writes.sent();
      const typed = await field.inputValue();
      writes.release("failed");
      const body = dialog.locator("[inert]");
      await expect(body).toHaveCount(0);
      await expect(field).toHaveValue(typed);

      await field.focus();
      await dialog.locator("[data-pressed]").evaluate((button: HTMLButtonElement) => button.click());
      await writes.sent();
      await expect(body).toHaveCount(1);
      await page.keyboard.type(MORE);
      await expect(field).toHaveValue(typed);
      writes.release("failed");
      await expect(body).toHaveCount(0);
      await expect(field).toBeFocused();
      await page.keyboard.press("End");
      await page.keyboard.type(MORE);
      await expect(field).toHaveValue(typed + MORE);
    });

    test("asked to close by Esc during the save, closes once saved", async ({ page }) => {
      await page.goto(`${shop.server.url}${editor.path(seeded)}`);
      await editor.open(page);
      const dialog = editor.dialog(page);
      await editor.field(dialog).fill("https://example.invalid/first");
      const writes = await holdWrites(page);
      await editor.save(dialog, seeded);
      await writes.sent();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect(page.getByRole("dialog", { name: tt("presentation.discard") })).toBeHidden();
      writes.release("stored");
      await expect(dialog).toBeHidden();
    });
  });
}
