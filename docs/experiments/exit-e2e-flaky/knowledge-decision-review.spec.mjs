// Case 2, a product error. An invalidation aborts the request in flight and asks again only for an entry that still has an
// observer. The decisions query observes through the first component that used its store; once that page is left the entry
// has no observer for good, while the knowledge page still waits for it.
//   red <=> the store was created on another page AND the invalidation falls while the first answer is in flight.
import { expect, test } from "@playwright/test";
import { gate, GREEN, holdChangeStream, redUntilRepaired, refreshAll, seed, variant } from "./order.mjs";

/** Holds the first list request until `release`, and reports when it arrived and when the browser gave it up. */
async function holdFirst(page) {
  const arrived = gate("the first decisions request");
  const release = gate("the release of the decisions request");
  let count = 0;
  await holdChangeStream(page);
  await page.route("**/api/session-decisions?*limit=200*", async (route) => {
    count += 1;
    if (count === 1) {
      arrived.open();
      await release.wait();
    }
    // An aborted request has nobody left to answer.
    await route.continue().catch((error) => {
      if (!route.request().failure()) throw error;
    });
  });
  return { arrived, release, count: () => count };
}

const decisionsTab = (page) => page.getByRole("tab", { name: "待確認決策" });

test(
  "repro: from the overview, refreshed while the first answer is in flight",
  redUntilRepaired("element(s) not found"),
  async ({ page, request }) => {
    await seed(request, { decisions: 1 });
    const first = await holdFirst(page);
    await page.goto("/");
    await expect(page.getByTestId("dashboard-insights")).toBeVisible();
    await page.getByTestId("nav-knowledge").click();
    await first.arrived.wait();
    await refreshAll(page);
    first.release.open();
    if (variant === "head") {
      await expect(page.locator("#main-content, main").first()).toContainText("正在載入工作知識");
      // Not slowness: a second refresh does not ask again either.
      await refreshAll(page);
    }
    await expect(decisionsTab(page)).toBeVisible();
  },
);

test("control: same page change, same hold, no refresh", GREEN, async ({ page, request }) => {
  await seed(request, { decisions: 1 });
  const first = await holdFirst(page);
  await page.goto("/");
  await expect(page.getByTestId("dashboard-insights")).toBeVisible();
  await page.getByTestId("nav-knowledge").click();
  await first.arrived.wait();
  first.release.open();
  await expect(decisionsTab(page)).toBeVisible();
});

test("control: same hold, same refresh, the knowledge page opened first", GREEN, async ({ page, request }) => {
  await seed(request, { decisions: 1 });
  const first = await holdFirst(page);
  await page.goto("/knowledge");
  await first.arrived.wait();
  await refreshAll(page);
  first.release.open();
  await expect(decisionsTab(page)).toBeVisible();
  expect(first.count(), "the aborted request was replaced").toBeGreaterThan(1);
});
