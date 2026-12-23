// Known unstable, red on this machine at HEAD: not an order but a width. The actions of a reminder row do not wrap, so a
// long "snoozed until" text pushes "restore" past the edge of a 375 px page, where it is cut and takes no click.
//   red <=> the middle of the button lies outside the box. The fonts of the machine and the length of the date decide.
/* global localStorage */
import { expect, test } from "@playwright/test";
import { GREEN, holdChangeStream, RED, seed } from "./order.mjs";

const LONG_DATE = "2026-11-30T22:48:00Z";

async function snoozedRow(page, request, width) {
  await page.addInitScript(() => localStorage.setItem("work-intelligence:locale", "en-US"));
  await holdChangeStream(page);
  await page.setViewportSize({ width, height: 900 });
  const project = await seed(request, { decisions: 1 });
  const visible = await (await request.get(`/api/attention?projectId=${project.id}&kind=decision`)).json();
  await page.route("**/api/attention?*view=suppressed*", async (route) => {
    const suppressed = await (await route.fetch()).json();
    const items = [{ ...visible.items[0], preference: { state: "snoozed", snoozedUntil: LONG_DATE } }];
    await route.fulfill({ json: { ...suppressed, total: 1, items } });
  });
  await page.goto(`/dashboard?attentionProject=${project.id}&attentionKind=decision&attentionView=suppressed`);
  const restore = page.getByTestId("attention-box").getByRole("button", { name: "Restore reminder" });
  await expect(restore).toBeVisible();
  return restore;
}

test("repro: en-US, 375 px, a long date", RED("locator.click: Timeout"), async ({ page, request }) => {
  const restore = await snoozedRow(page, request, 375);
  await restore.click({ timeout: 2_000, trial: true });
});

test("control: en-US, 1440 px, the same date", GREEN, async ({ page, request }) => {
  const restore = await snoozedRow(page, request, 1440);
  await restore.click({ timeout: 2_000, trial: true });
});

test("suggestion: the actions wrap inside the row", GREEN, async ({ page, request }) => {
  const restore = await snoozedRow(page, request, 375);
  // Through the element's own style: the page's content policy refuses an added style sheet.
  await restore.evaluate((button) => {
    const actions = button.closest(".ui-box-row__trailing");
    Object.assign(actions.style, { flex: "0 1 auto", flexWrap: "wrap" });
    actions.parentElement.style.flexWrap = "wrap";
  });
  await restore.click({ timeout: 2_000, trial: true });
  await expect(restore).toBeInViewport({ ratio: 1 });
});
