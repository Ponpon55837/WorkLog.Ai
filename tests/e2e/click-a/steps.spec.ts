// Steps that hold today: after each one the screen, the screen after a reload and the raw REST answer say the same.
// Synthetic data only.
import { expect, test, type Page } from "@playwright/test";
import { tt, ttPattern } from "../helpers/i18n.js";
import { addWork, closeShop, openShop, read, send, type Shop } from "./shop.js";

type Total = { pageInfo: { total: number } };
let shop: Shop;

test.beforeEach(async ({ request }) => {
  shop = await openShop(request);
});

test.afterEach(async () => {
  await closeShop(shop);
});

/** Answers every write with an error, as a server that broke; the returned function ends it. */
async function breakWrites(page: Page): Promise<() => Promise<void>> {
  await page.route("**/api/**", async (route) => {
    if (route.request().method() === "GET") await route.continue();
    else await route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"broken"}' });
  });
  return () => page.unroute("**/api/**");
}

test("a refused save keeps the editor and the text, and one double click saves once", async ({ page, request }) => {
  const id = await addWork(request, shop, "Paint the door");
  await page.goto(`${shop.server.url}/sessions?session=${id}`);
  await page.getByRole("button", { name: tt("session.editSession") }).click();
  const dialog = page.getByRole("dialog", { name: tt("session.editSession") });
  const summary = dialog.getByRole("textbox", { name: ttPattern("session.summary") });
  await summary.fill("Typed by hand.");
  const mend = await breakWrites(page);
  await dialog.getByRole("button", { name: tt("common.saveChanges") }).click();
  await expect(dialog.getByText(tt("session.couldNotUpdateTheSession"))).toBeVisible();
  await expect(summary).toHaveValue("Typed by hand.");
  await mend();

  let writes = 0;
  page.on("request", (sent) => {
    if (sent.method() !== "GET" && sent.url().includes(id)) writes += 1;
  });
  await dialog.getByRole("button", { name: tt("common.saveChanges") }).dblclick();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("main").getByText("Typed by hand.").first()).toBeVisible();
  expect(writes).toBe(1);
  const stored = await read<{ session: { summary: string } }>(request, `${shop.server.url}/api/sessions/${id}`);
  expect(stored.session.summary).toBe("Typed by hand.");
  await page.reload();
  await expect(page.locator("main").getByText("Typed by hand.").first()).toBeVisible();
});

test("the browser's Back does not drop what was typed", async ({ page, request }) => {
  await addWork(request, shop, "Paint the door");
  await page.goto(`${shop.server.url}/dashboard`);
  await page.getByRole("link", { name: tt("nav.history"), exact: true }).click();
  // Today lists the same work under the same name until the history has come.
  await expect(page.getByRole("heading", { name: tt("nav.history"), level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Paint the door", exact: true }).click();
  await page.getByRole("button", { name: tt("session.editSession") }).click();
  const summary = page
    .getByRole("dialog", { name: tt("session.editSession") })
    .getByRole("textbox", { name: ttPattern("session.summary") });
  await summary.fill("Typed by hand.");
  const before = page.url();
  await page.goBack();
  await expect(page).not.toHaveURL(before);
  // A draft dropped by the page that Back opens goes only once that page has drawn.
  await page.waitForTimeout(500);
  await expect(summary).toHaveValue("Typed by hand.");
});

test("the history counts every work, not the rows that are loaded", async ({ page, request }) => {
  for (let index = 0; index < 55; index += 1) {
    await addWork(request, shop, `Work ${index}`, {
      verification: { status: index % 5 === 0 ? "failed" : "passed" },
    });
  }
  const all = await read<Total>(request, `${shop.server.url}/api/sessions?page=1&pageSize=10`);
  expect(all.pageInfo.total).toBe(55);
  await page.goto(`${shop.server.url}/sessions`);
  await expect(page.getByText(tt("ui.listTotal", { count: 55 }), { exact: true })).toBeVisible();
  await page.goto(`${shop.server.url}/sessions?verification=failed`);
  await expect(page.getByText(tt("ui.listTotal", { count: 11 }), { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(tt("ui.listTotal", { count: 11 }), { exact: true })).toBeVisible();
});

test("a batch that stops half-way says how far it came", async ({ page, request }) => {
  const steps = (from: number) => Array.from({ length: 20 }, (_, index) => `Step ${from + index}`);
  for (let index = 0; index < 6; index += 1) {
    await addWork(request, shop, `Work ${index}`, { nextSteps: steps(index * 20) });
  }
  await page.goto(`${shop.server.url}/sessions/outstanding`);
  await page.getByRole("button", { name: tt("outstanding.selectItems") }).click();
  await page.getByRole("checkbox", { name: tt("outstanding.selectAllOpenItemsOn") }).check();
  await page.getByRole("button", { name: tt("outstanding.selectAllMatching", { count: 120 }) }).click();
  let batches = 0;
  await page.route("**/api/outstanding-items/batch", async (route) => {
    batches += 1;
    if (batches === 1) await route.continue();
    else await route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"broken"}' });
  });
  await page
    .getByTestId("outstanding-batch-toolbar")
    .getByRole("button", { name: ttPattern("session.completedShort") })
    .click();
  await expect(page.getByText(ttPattern("outstanding.partiallyUpdated", { updated: 100, total: 120 }))).toBeVisible();
  const left = await read<Total>(request, `${shop.server.url}/api/outstanding-items?status=pending&page=1&pageSize=1`);
  expect(left.pageInfo.total).toBe(20);
});

test("a voided work leaves the count, says so, and comes back", async ({ page, request }) => {
  const id = await addWork(request, shop, "Paint the door");
  await addWork(request, shop, "Oil the hinge");
  await page.goto(`${shop.server.url}/sessions?session=${id}`);
  await expect(page.getByText(tt("ui.listTotal", { count: 2 }), { exact: true })).toBeVisible();
  await page.getByRole("button", { name: tt("session.moreActions") }).click();
  await page.getByRole("menuitem", { name: tt("session.voidSession") }).click();
  const dialog = page.getByRole("dialog", { name: tt("session.voidSession") });
  await dialog.getByRole("textbox").fill("Recorded twice");
  const mend = await breakWrites(page);
  await dialog.getByRole("button", { name: tt("common.void") }).click();
  await expect(dialog.getByText(tt("session.couldNotVoid"))).toBeVisible();
  await mend();
  await dialog.getByRole("button", { name: tt("common.void") }).click();
  await expect(page.getByText(tt("session.thisSessionIsVoided"))).toBeVisible();
  await expect(page.getByText(tt("ui.listTotal", { count: 1 }), { exact: true })).toBeVisible();
  const left = await read<Total>(request, `${shop.server.url}/api/sessions?page=1&pageSize=1`);
  expect(left.pageInfo.total).toBe(1);
  await page.getByRole("button", { name: tt("session.restore"), exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("session.restore") })
    .click();
  await expect(page.getByText(tt("ui.listTotal", { count: 2 }), { exact: true })).toBeVisible();
});

test("an Agent's change to the same work is not overwritten by an open editor", async ({ page, request }) => {
  const id = await addWork(request, shop, "Paint the door");
  await page.goto(`${shop.server.url}/sessions?session=${id}`);
  await page.getByRole("button", { name: tt("session.editSession") }).click();
  const dialog = page.getByRole("dialog", { name: tt("session.editSession") });
  await dialog.getByRole("textbox", { name: ttPattern("session.title") }).fill("Paint the gate");
  await send(request, "patch", `${shop.server.url}/api/sessions/${id}/summary`, {
    idempotencyKey: "meanwhile",
    mode: "replace",
    summary: "The Agent wrote this meanwhile.",
  });
  const save = dialog.getByRole("button", { name: tt("common.saveChanges") });
  await save.click();
  // The editor may first show what changed; a second save then keeps both.
  await page.waitForTimeout(500);
  if (await dialog.count()) await save.click();
  await expect(dialog).toHaveCount(0);
  const { session } = await read<{ session: { title: string; summary: string } }>(
    request,
    `${shop.server.url}/api/sessions/${id}`,
  );
  expect(session).toMatchObject({ title: "Paint the gate", summary: "The Agent wrote this meanwhile." });
});
