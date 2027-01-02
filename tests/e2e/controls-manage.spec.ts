// The controls of a project's own page under management.
import { renameSync, rmSync } from "node:fs";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { addProject, closeShop, openShop, read, type Shop } from "./click-a/shop.js";
import { tt } from "./helpers/i18n.js";

let shop: Shop;

const storedProject = async (request: APIRequestContext, id: string) =>
  (await read<{ id: string; status: string; rootPath: string }[]>(request, `${shop.server.url}/api/projects`)).find(
    (project) => project.id === id,
  );

test.beforeAll(async ({ request }) => {
  shop = await openShop(request);
});

test.afterAll(() => closeShop(shop));

test.describe("a project's page @cross-browser", () => {
  test("a project is ignored from its menu", async ({ page, request }) => {
    const name = "Harbour shed";
    const shed = await addProject(request, shop.server, name);
    await page.goto(`${shop.server.url}/projects`);
    await page.getByTestId("project-row").getByRole("button", { name }).click();
    const detail = page.getByTestId("project-detail");
    const menu = detail.getByRole("button", { name: tt("manage.projectActions", { name }) });
    await menu.click();
    await page.getByRole("menuitem", { name: tt("manage.ignoreProject") }).click();
    await expect(detail).toContainText(tt("manage.recordIgnoredHint"));
    await expect(menu).toHaveCount(0);
    expect((await storedProject(request, shed.id))?.status).toBe("ignored");
    rmSync(shed.root, { recursive: true, force: true });
  });

  test("a project whose folder moved is pointed at the new one", async ({ page, request }) => {
    const name = "Harbour boat";
    const boat = await addProject(request, shop.server, name);
    const moved = `${boat.root}-moved`;
    renameSync(boat.root, moved);
    await page.route("**/api/system/pick-folder", (route) =>
      route.fulfill({ json: { outcome: "folder_picked", path: moved, name } }),
    );
    await page.goto(`${shop.server.url}/projects`);
    await page.getByTestId("project-row").getByRole("button", { name }).click();
    const relocate = page.getByRole("button", { name: tt("projects.relocateAction") });
    await relocate.click();
    await page
      .getByRole("dialog", { name: tt("projects.relocateConfirm", { name }) })
      .getByRole("button", { name: tt("projects.confirmNewLocation") })
      .click();
    await expect(relocate).toHaveCount(0);
    await expect(page.getByTestId("project-detail")).toContainText(moved);
    expect((await storedProject(request, boat.id))?.rootPath).toBe(moved);
    rmSync(moved, { recursive: true, force: true });
  });
});
