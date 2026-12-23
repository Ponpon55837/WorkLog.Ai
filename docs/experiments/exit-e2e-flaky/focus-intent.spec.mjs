// The first known root cause: a one-time focus intent was spent on the list before its row went away. HEAD keeps the
// intent, so focus is never lost to the page. WHICH row got it was still a matter of order: VirtualList keys its rows
// by position, so a row focused before the acted row left handed its element, and the focus, to the row after it. The rows
// of this list now carry the item id as their own key, so the second test is declared green.
//   red <=> the old rows are drawn once more between the write and the first list without the row.
import { expect, test } from "@playwright/test";
import { gate, GREEN, holdChangeStream, refreshAll, seed } from "./order.mjs";

/** Closes the first of four items; `oldFirst` answers the list once with the rows from before the write. */
async function closeFirst(page, request, oldFirst) {
  const project = await seed(request, { nextSteps: 4 });
  const servedOld = gate("the answer with the old rows");
  let old;
  let mode = "live";
  await holdChangeStream(page);
  await page.route("**/api/outstanding-items?*", async (route) => {
    if (!route.request().url().includes(`projectId=${project.id}`)) return await route.continue();
    if (mode === "old") {
      await route.fulfill({ json: old });
      return servedOld.open();
    }
    const response = await route.fetch();
    old = await response.json();
    await route.fulfill({ response });
  });
  await page.goto(`/sessions/outstanding?itemProject=${project.id}&itemStatus=pending&itemPage=1&itemSize=10`);
  const rows = page.getByTestId("outstanding-item");
  await expect(rows).toHaveCount(4);
  if (oldFirst) mode = "old";
  const closing = rows.first().locator(".outstanding-items__actions button").first();
  await closing.click();
  if (oldFirst) {
    await servedOld.wait();
    // The write is over and the intent has acted on the old rows once the next row holds the focus.
    await expect(rows.nth(1).locator(".outstanding-items__actions button").first()).toBeFocused();
    mode = "live";
    await refreshAll(page);
  }
  await expect(rows).toHaveCount(3);
  return rows;
}

const action = (row) => row.locator(".outstanding-items__actions button").first();

test("fixed: old rows first, focus still ends inside the list", GREEN, async ({ page, request }) => {
  await closeFirst(page, request, true);
  await expect(page.locator("[data-testid=outstanding-item] .outstanding-items__actions button:focus")).toHaveCount(1);
});

test("repro: old rows first, focus skips the next row", GREEN, async ({ page, request }) => {
  const rows = await closeFirst(page, request, true);
  await expect(action(rows.first())).toBeFocused();
});

test("control: the new rows come first, focus is on the next row", GREEN, async ({ page, request }) => {
  const rows = await closeFirst(page, request, false);
  await expect(action(rows.first())).toBeFocused();
});
