// The controls of the usage page that decide whose numbers are scanned.
import { expect, test, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";
import { USAGE_PROJECTS, usageScanFixture } from "./helpers/usage-fixture.js";

const PROJECT_IDS = USAGE_PROJECTS.items.map(({ id }) => id);

async function openPicker(page: Page) {
  await page.route("**/api/usage/projects", (route) => route.fulfill({ json: USAGE_PROJECTS }));
  const scans: unknown[] = [];
  await page.route("**/api/usage/scan", (route) => {
    scans.push(route.request().postDataJSON());
    return route.fulfill({ json: usageScanFixture() });
  });
  await page.goto("/usage");
  await expect.poll(() => scans.length).toBe(1);
  await page.getByText(tt("manage.usageProjects")).click();
  return { scans, all: page.getByRole("checkbox", { name: tt("common.allProjects") }) };
}

test.describe("the usage page @cross-browser", () => {
  test("every project is scanned once chosen, from the picker", async ({ page }) => {
    const { scans, all } = await openPicker(page);
    await expect(all).not.toBeChecked();
    await all.check();
    await page
      .getByTestId("usage-controls")
      .getByRole("button", { name: tt("usage.scan") })
      .click();
    await expect.poll(() => scans.length).toBe(2);
    expect(scans[1]).toMatchObject({ all: true });
    await expect(page.getByTestId("usage-selection-changed")).toHaveCount(0);
  });

  test("a project added to the choice is scanned from the notice about it", async ({ page }) => {
    const { scans } = await openPicker(page);
    await page.getByRole("checkbox", { name: USAGE_PROJECTS.items[1]!.name }).check();
    const notice = page.getByTestId("usage-selection-changed");
    await notice.getByRole("button", { name: tt("usage.scan") }).click();
    await expect.poll(() => scans.length).toBe(2);
    expect(scans[1]).toMatchObject({ projectIds: PROJECT_IDS.slice(0, 2) });
    await expect(notice).toHaveCount(0);
  });
});
