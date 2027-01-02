// The controls of the reports page that lead from a line of the report to the work behind it.
import { expect, test } from "@playwright/test";
import { closeEditorShop, DAY, openEditorShop, type Seeded } from "./helpers/editors.js";
import { addWork, send, type Shop } from "./click-a/shop.js";
import { tt } from "./helpers/i18n.js";

let shop: Shop;
let seeded: Seeded | undefined;

test.beforeAll(async ({ request }) => {
  ({ shop, seeded } = await openEditorShop(request));
  await addWork(request, shop, "Choose the paint", {
    completedAt: `${DAY}T05:00:00.000Z`,
    decisions: [{ text: "Blue it is", origin: "agent_autonomous" }],
  });
  await send(request, "patch", `${shop.server.url}/api/sessions/${seeded.work}/title`, {
    title: "Paint the back door",
  });
});

test.afterAll(() => closeEditorShop(shop, seeded));

test.describe("the reports page @cross-browser", () => {
  test("a decision that waits is decided in the work it was made in", async ({ page }) => {
    await page.goto(`${shop.server.url}/reports/risks?period=day&date=${DAY}`);
    await page
      .getByTestId("report-agent-autonomous-decisions")
      .getByRole("button", { name: tt("reports.decide"), exact: true })
      .click();
    const panel = page.getByRole("region", { name: tt("session.sessionDetails") });
    await expect(panel.getByRole("heading", { name: "Choose the paint" })).toBeVisible();
    await expect(panel).toContainText("Blue it is");
  });

  test("the sources that changed since a synthesis are opened from the notice", async ({ page }) => {
    await page.goto(`${shop.server.url}/reports/overview?period=day&date=${DAY}`);
    await page
      .getByTestId("report-source-notice")
      .getByRole("button", { name: tt("presentation.openSources") })
      .click();
    const panel = page.getByRole("region", { name: tt("session.sessionDetails") });
    await expect(panel.getByRole("heading", { name: "Paint the back door" })).toBeVisible();
  });
});
