// Every editor of typed text, and every way out of it. Synthetic data only.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Shop } from "./click-a/shop.js";
import { closeEditorShop, DAY, EDITORS, openEditorShop, type Editor, type Seeded } from "./helpers/editors.js";
import { LANGUAGE_NAMES, textIn, tt } from "./helpers/i18n.js";

const TYPED = " typed by hand";

interface VueRoot {
  __vue_app__: { config: { globalProperties: { $router: { push: (path: string) => Promise<unknown> } } } };
}

let shop: Shop;
let seeded: Seeded;

test.beforeEach(async ({ request }) => {
  ({ shop, seeded } = await openEditorShop(request));
});

test.afterEach(() => closeEditorShop(shop, seeded));

const question = (page: Page): Locator => page.getByRole("dialog", { name: tt("presentation.discard") });

async function answer(page: Page, key: "presentation.keepEditing" | "presentation.discardButton"): Promise<void> {
  await question(page)
    .getByRole("button", { name: tt(key) })
    .click();
  await expect(question(page)).toBeHidden();
}

/** Loads the editor's page by a link inside the App, so that Back and Forward stay inside it. */
async function start(page: Page, editor: Editor): Promise<void> {
  await page.goto(`${shop.server.url}${editor.path(seeded)}`);
  // Until the first page is open, going to another one replaces it, and Back would leave the App.
  await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
  await page.getByTestId("nav-dashboard").click();
  await expect(page).toHaveURL(/\/dashboard/);
  await page.goBack();
  await expect(page).not.toHaveURL(/\/dashboard/);
}

/** Keys, not `fill`: a browser warns of a reload only on a page its user has touched. */
async function type(page: Page, editor: Editor): Promise<Locator> {
  const field = editor.field(editor.dialog(page));
  await field.click();
  await page.keyboard.press("End");
  await field.pressSequentially(TYPED);
  return field;
}

/** Whether a reload is stopped for the user to answer. One that is stays on the page. */
async function reloadWarns(page: Page): Promise<boolean> {
  const warned = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    return true;
  });
  const loaded = page.waitForEvent("domcontentloaded").then(() => false);
  await page.evaluate(() => void setTimeout(() => location.reload(), 0));
  const result = await Promise.race([warned, loaded]);
  (result ? loaded : warned).catch(() => undefined);
  return result;
}

async function chooseLanguage(page: Page, from: "zh-TW" | "en-US", to: "zh-TW" | "en-US"): Promise<void> {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: textIn(from, "common.searchOrJumpToA") });
  await palette.getByRole("combobox").fill("language");
  await palette
    .getByRole("option", { name: textIn(from, "palette.language", { language: LANGUAGE_NAMES[to] }) })
    .click();
}

const CLOSES: [string, (page: Page, dialog: Locator) => Promise<void>][] = [
  ["Esc", (page) => page.keyboard.press("Escape")],
  ["the close button", (_page, dialog) => dialog.getByRole("button", { name: tt("ui.closeDialog") }).click()],
  ["the backdrop", (page) => page.mouse.click(5, 300)],
];

for (const editor of EDITORS) {
  test.describe(editor.name, () => {
    test("closes without a question while nothing was typed", async ({ page }) => {
      await start(page, editor);
      const dialog = editor.dialog(page);
      for (const [name, close] of CLOSES) {
        await editor.open(page);
        await expect(editor.field(dialog), name).toBeVisible();
        await close(page, dialog);
        await expect(dialog, name).toBeHidden();
        await expect(question(page), name).toBeHidden();
      }
      await editor.open(page);
      await editor.field(dialog).click();
      expect(await reloadWarns(page)).toBe(false);
    });

    test("asks before Esc, its close button, the backdrop and another language drop a draft", async ({ page }) => {
      await start(page, editor);
      await editor.open(page);
      const dialog = editor.dialog(page);
      const field = await type(page, editor);
      const draft = await field.inputValue();
      expect(draft).toContain(TYPED.trim());
      for (const [name, close] of CLOSES) {
        await close(page, dialog);
        await expect(question(page), name).toBeVisible();
        await answer(page, "presentation.keepEditing");
        await expect(field, name).toHaveValue(draft);
      }
      await chooseLanguage(page, "zh-TW", "en-US");
      await expect(question(page)).toBeVisible();
      await answer(page, "presentation.keepEditing");
      await expect(field).toHaveValue(draft);

      await chooseLanguage(page, "zh-TW", "en-US");
      await answer(page, "presentation.discardButton");
      await expect(page.getByTestId("nav-knowledge")).toContainText(textIn("en-US", "nav.knowledge"));
      await expect(page.getByRole("dialog")).toHaveCount(0);
      // Nothing is left to ask about.
      await chooseLanguage(page, "en-US", "zh-TW");
      await expect(page.getByTestId("nav-knowledge")).toContainText(tt("nav.knowledge"));
      expect(await reloadWarns(page)).toBe(false);
    });

    test("keeps a draft through a reload and another page", async ({ page }) => {
      await start(page, editor);
      const here = page.url();
      await editor.open(page);
      const field = await type(page, editor);
      const draft = await field.inputValue();
      expect(await reloadWarns(page)).toBe(true);
      await expect(field).toHaveValue(draft);

      await page.goForward();
      if (editor.overlay) {
        await expect(page).toHaveURL(/\/dashboard/);
        await expect(question(page)).toBeHidden();
        await expect(field).toHaveValue(draft);
        return;
      }
      await expect(question(page)).toBeVisible();
      await answer(page, "presentation.keepEditing");
      await expect(field).toHaveValue(draft);
      await expect(page).toHaveURL(here);
      await page.goForward();
      await answer(page, "presentation.discardButton");
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(editor.dialog(page)).toBeHidden();
      expect(await reloadWarns(page)).toBe(false);
    });

    test("has nothing to ask once saved", async ({ page }) => {
      await start(page, editor);
      await editor.open(page);
      const dialog = editor.dialog(page);
      await type(page, editor);
      await editor.save(dialog, seeded);
      if (editor.staysOpen) await expect(editor.field(dialog)).toHaveValue("");
      else await expect(dialog).toBeHidden();
      expect(await reloadWarns(page)).toBe(false);
      await page.getByTestId("nav-dashboard").click();
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(question(page)).toBeHidden();
    });
  });
}

test("a link in the void dialog asks for the reason before it leaves", async ({ page, context }) => {
  const editor = EDITORS.find(({ name }) => name === "a void reason")!;
  await start(page, editor);
  const here = page.url();
  await editor.open(page);
  const dialog = editor.dialog(page);
  const field = await type(page, editor);
  await dialog
    .locator("summary")
    .filter({ hasText: tt("session.voidImpactShowList") })
    .click();
  const link = dialog.getByRole("link", { name: "notes" });

  const opened = context.waitForEvent("page");
  await link.click({ modifiers: ["ControlOrMeta"] });
  await (await opened).close();
  await expect(question(page)).toBeHidden();

  await link.click();
  await answer(page, "presentation.keepEditing");
  await expect(field).toHaveValue(TYPED);
  await expect(page).toHaveURL(here);

  await link.click();
  await answer(page, "presentation.discardButton");
  await expect(page).toHaveURL(new RegExp(`knowledgePage=${seeded.page}`));
  await expect(dialog).toBeHidden();
});

test("a report block draft is asked for when the report turns to another day", async ({ page }) => {
  const editor = EDITORS.find(({ name }) => name === "a report block")!;
  await page.goto(`${shop.server.url}${editor.path(seeded).replace(DAY, "2026-09-09")}`);
  await expect(page.getByTestId("nav-reports")).toBeVisible();
  // The page's own arrows replace the address; a link, as from the heatmap, leaves the day before in the history.
  await page.evaluate(
    (path) =>
      (document.querySelector("#app") as unknown as VueRoot).__vue_app__.config.globalProperties.$router.push(path),
    editor.path(seeded),
  );
  await editor.open(page);
  const field = await type(page, editor);
  await page.goBack();
  await answer(page, "presentation.keepEditing");
  await expect(field).toHaveValue(`Paint${TYPED}`);
  await page.goBack();
  await answer(page, "presentation.discardButton");
  await expect(page).toHaveURL(/2026-09-09/);
});
