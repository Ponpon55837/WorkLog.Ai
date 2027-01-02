// Finding B2: what is typed while a save is under way is gone once the save succeeds, and nothing says so.
import { expect, test } from "@playwright/test";
import { letPass } from "../../helpers/waits.js";
import { closeEditorShop, EDITORS, openEditorShop } from "../helpers/editors.js";

const MORE = " and more";

// A Git folder keeps its dialog open after a save, and empties the field on purpose.
for (const editor of EDITORS.filter(({ staysOpen }) => !staysOpen)) {
  test(`B2: ${editor.name} keeps what is typed while it is being saved`, async ({ page, request }) => {
    const { shop, seeded } = await openEditorShop(request);
    try {
      await page.goto(`${shop.server.url}${editor.path(seeded)}`);
      await editor.open(page);
      const dialog = editor.dialog(page);
      const field = editor.field(dialog);
      await field.fill("https://example.invalid/first");
      let sent = false;
      let release = (): void => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route("**/api/**", async (route) => {
        if (route.request().method() !== "GET") {
          sent = true;
          await released;
        }
        await route.continue();
      });
      await editor.save(dialog, seeded);
      await expect.poll(() => sent).toBe(true);
      // Keys, as a hand sends them: a field that is locked while saving takes none.
      await field.click({ force: true });
      await page.keyboard.press("End");
      await page.keyboard.type(MORE);
      const taken = (await field.inputValue()).endsWith(MORE);
      release();
      await letPass(1000, "a dialog that stays open with the text says nothing to wait for");
      test.fail(true, "B2: the dialog closes over the text it took while saving");
      expect({ closed: await dialog.isHidden(), taken }).not.toEqual({ closed: true, taken: true });
    } finally {
      await closeEditorShop(shop, seeded);
    }
  });
}
