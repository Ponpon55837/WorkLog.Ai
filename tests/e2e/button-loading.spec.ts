import { expect, test } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

// A native `disabled` drops the focus to the page; a loading button stays where the keyboard is.
test("a loading button keeps the focus and ignores a second press @cross-browser", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let writes = 0;
  await page.route("**/api/backups", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    writes += 1;
    await held;
    await route.fulfill({ status: 500, json: { error: "held" } });
  });

  await page.goto("/projects/backup");
  const button = page.getByRole("button", { name: tt("projects.backUpNow") });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-busy", "true");
  await expect(button).toBeDisabled();
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  await button.click({ force: true });
  release();
  await expect(button).toBeEnabled();
  await expect(button).toBeFocused();
  expect(writes).toBe(1);
});
