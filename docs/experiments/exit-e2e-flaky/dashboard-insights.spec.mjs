// Case 5, a test that waits for a button the app may take away. Once the stub answers well, any refresh repairs the box
// and removes "retry".
//   red <=> a refresh is answered between the change of the stub and the click.
import { expect, test } from "@playwright/test";
import { GREEN, holdChangeStream, RED, refreshAll } from "./order.mjs";

async function failedBox(page) {
  const stub = { mode: "failure", answered: 0 };
  await holdChangeStream(page);
  await page.route("**/api/reports?**", async (route) => {
    if (stub.mode === "failure") {
      await route.fulfill({ status: 500, json: { error: "fixture", code: "internal_error" } });
    } else {
      const base = await (await route.fetch()).json();
      await route.fulfill({ json: { ...base, totals: { ...base.totals, sessions: 0 } } });
    }
    stub.answered += 1;
  });
  await page.goto("/");
  const box = page.getByTestId("dashboard-insights");
  const retry = box.getByRole("button", { name: "重試" });
  await expect(retry).toBeVisible();
  return { box, retry, stub };
}

const EMPTY = "本週尚無完成的工作記錄";

test("repro: a refresh repairs the box before the click", RED("locator.click: Timeout"), async ({ page }) => {
  const { box, retry, stub } = await failedBox(page);
  stub.mode = "empty";
  await refreshAll(page);
  await expect(box).not.toContainText("重試");
  await expect(box).toContainText(EMPTY);
  await retry.click({ timeout: 3_000 });
});

test("control: the same refresh before the stub changes", GREEN, async ({ page }) => {
  const { box, retry, stub } = await failedBox(page);
  const before = stub.answered;
  await refreshAll(page);
  await expect.poll(() => stub.answered).toBeGreaterThan(before);
  await expect(retry).toBeVisible();
  stub.mode = "empty";
  await retry.click();
  await expect(box).toContainText(EMPTY);
});

test("suggestion: assert the recovered box, whoever asked again", GREEN, async ({ page }) => {
  const { box, retry, stub } = await failedBox(page);
  stub.mode = "empty";
  await refreshAll(page);
  await expect(async () => {
    if (await retry.isVisible()) await retry.click({ timeout: 500 });
    await expect(box).toContainText(EMPTY, { timeout: 500 });
  }).toPass({ timeout: 4_000 });
});
