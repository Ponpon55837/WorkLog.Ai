import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const NAME = `Fictional one-line project ${process.pid}`;
let folder = "";

// A project with no work yet has no second line in the list.
test.beforeAll(async ({ request }) => {
  folder = mkdtempSync(join(tmpdir(), "one-line-row-"));
  const added = await request.post("/api/projects", { data: { name: NAME, rootPath: folder } });
  expect(added.ok()).toBe(true);
});
test.afterAll(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
});

for (const width of [1440, 960, 375]) {
  test(`the state of a one-line row is level with its name at ${width}px @cross-browser`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/projects");
    const row = page.getByTestId("project-row").filter({ hasText: NAME });
    const center = async (selector: string) => {
      const box = (await row.locator(selector).boundingBox())!;
      return box.y + box.height / 2;
    };
    await expect(row).toBeVisible();
    await expect
      .poll(async () => Math.abs((await center(".ui-box-row__link")) - (await center(".manage-list__state"))))
      .toBeLessThanOrEqual(1);
  });
}
