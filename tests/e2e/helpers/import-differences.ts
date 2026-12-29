import { expect, type Locator, type Page, type Route } from "@playwright/test";
import type { ImportDifferencesQuery, ProjectDataStagedImportOptions } from "../../../packages/core/dist/index.js";
import { DIFFERENCE_PROJECTS, type DifferencesServer } from "../../helpers/import-differences-server.js";

const PLAN_CHANGED = { error: "Fictional: the plan changed.", code: "import_plan_changed" };

/** Answers the import routes from `server`; everything else on the page is the real API. Returns what was imported. */
export async function serveDifferences(
  page: Page,
  server: DifferencesServer,
): Promise<ProjectDataStagedImportOptions[]> {
  const imported: ProjectDataStagedImportOptions[] = [];
  let files = 0;
  const answer = (route: Route, body: unknown) =>
    body === null ? route.fulfill({ status: 409, json: PLAN_CHANGED }) : route.fulfill({ json: body });
  await page.route(/\/api\/import\/staged(\?|$)/, (route) =>
    route.fulfill({
      status: 201,
      json: {
        stagingId: `stage-${(files += 1)}`,
        expiresAt: "",
        header: { schemaVersion: 91, exportedAt: "", scope: {}, projects: DIFFERENCE_PROJECTS },
        preview: server.preview({ strategy: "newer-wins" }),
      },
    }),
  );
  await page.route("**/api/import/staged/*/preview", (route) =>
    answer(route, server.preview(route.request().postDataJSON() as ProjectDataStagedImportOptions)),
  );
  await page.route("**/api/import/staged/*/differences", (route) =>
    answer(route, server.page(route.request().postDataJSON() as ImportDifferencesQuery)),
  );
  await page.route(/\/api\/import\/staged\/[^/]+$/, (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: {} });
    const options = route.request().postDataJSON() as ProjectDataStagedImportOptions;
    const result = server.import(options);
    if (result) imported.push(options);
    return answer(route, result);
  });
  return imported;
}

/** Chooses a file on the backup page; the answers come from `serveDifferences`. */
export async function chooseFile(page: Page): Promise<Locator> {
  await page
    .getByTestId("project-import-dropzone")
    .locator("input[type=file]")
    .setInputFiles({ name: "export.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await expect(page.getByTestId("project-import-preview")).toBeVisible();
  return page.getByTestId("import-differences");
}
