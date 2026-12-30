import { expect, test, type Page } from "@playwright/test";
import { DifferencesServer, differenceRow, manyDifferences, sideTaken } from "../helpers/import-differences-server.js";
import { chooseFile, serveDifferences } from "./helpers/import-differences.js";
import { tt } from "./helpers/i18n.js";

const three = () =>
  new DifferencesServer([
    differenceRow(1, { name: "Round the yield report", newer: "file" }),
    differenceRow(2, { name: "Name the hives", newer: "local" }),
    differenceRow(3, { name: "Sort the orchard list", newer: null }),
  ]);

const choiceOf = (page: Page, name: string) =>
  page.getByRole("radiogroup", { name: tt("importDifferences.chooseFor", { name }) });
const side = (page: Page, name: string, value: "local" | "file") =>
  choiceOf(page, name).getByRole("radio", { name: tt(`importDifferences.${value}`), exact: true });
const bulk = (page: Page, take: "takeNewer" | "takeLocal" | "takeFile") =>
  page.getByTestId("import-differences").getByRole("radio", { name: tt(`importDifferences.${take}`), exact: true });

async function importNow(page: Page): Promise<void> {
  await page.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("projects.import"), exact: true })
    .click();
}

test("shows both sides of every record, and imports what the page shows", async ({ page }) => {
  const server = three();
  const imported = await serveDifferences(page, server);
  await page.goto("/projects/backup");
  const box = await chooseFile(page);
  await expect(box).toBeFocused();
  await expect(side(page, "Round the yield report", "file")).toBeChecked();
  await expect(side(page, "Name the hives", "local")).toBeChecked();
  await expect(choiceOf(page, "Sort the orchard list").getByRole("radio", { checked: true })).toHaveCount(0);

  await box
    .getByRole("button", {
      name: tt("importDifferences.differenceActionOf", {
        action: tt("importDifferences.showDifference"),
        name: "Sort the orchard list",
      }),
    })
    .click();
  const field = box.getByTestId("import-difference-field");
  await expect(field.locator("mark")).toHaveText(["Local", "File"]);

  await side(page, "Sort the orchard list", "file").click();
  const willTake = tt("importDifferences.willTake", { file: 2, local: 1 });
  await expect(page.getByTestId("import-differences-summary")).toHaveText(willTake);
  await expect(page.getByTestId("import-differences-taken")).toHaveText(willTake);
  await page.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("paragraph")).toHaveText([
    tt("projects.recordsWillBeAddedAnd", { additions: 0, updates: 0, keptLocal: 0, skipped: 0, conflicts: 0 }),
    willTake,
    tt("importDifferences.onlyInBackup"),
  ]);
  await dialog.getByRole("button", { name: tt("projects.import"), exact: true }).click();
  await expect(page.getByTestId("import-differences-result")).toHaveText(
    tt("importDifferences.took", { file: 2, local: 1 }),
  );
  await expect(page.getByTestId("project-import-result")).toContainText(
    tt("projects.importFinishedAddedSkippedIn", { value: 0, updates: 2, value2: 0, value3: 0 }),
  );
  expect(server.rows.map((row) => sideTaken(row, imported[0]!))).toEqual(["file", "local", "file"]);
});

test("chooses for all 1,240 records with 50 of them listed, and leaves the ones chosen by hand", async ({ page }) => {
  const server = new DifferencesServer(manyDifferences(1_240));
  const imported = await serveDifferences(page, server);
  await page.goto("/projects/backup");
  const box = await chooseFile(page);
  await expect(page.getByTestId("import-differences-covers")).toHaveText(
    tt("importDifferences.bulkAll", { count: "1,240" }),
  );
  await expect(page.getByTestId("import-differences-shown")).toHaveText(
    tt("attention.shownOf", { shown: "50", count: "1,240" }),
  );
  await side(page, "Session 0", "file").click();
  await bulk(page, "takeLocal").click();
  await expect(side(page, "Session 0", "file")).toBeChecked();
  await expect(side(page, "Session 1", "local")).toBeChecked();
  await expect(page.getByTestId("import-differences-picked")).toContainText(
    tt("importDifferences.picked", { count: 1 }),
  );
  await expect(page.getByTestId("import-differences-summary")).toHaveText(
    tt("importDifferences.willTake", { file: 1, local: "1,239" }),
  );

  await box.getByRole("button", { name: tt("attention.loadMore") }).click();
  await expect(page.getByTestId("import-differences-shown")).toHaveText(
    tt("attention.shownOf", { shown: "100", count: "1,240" }),
  );
  expect(await box.getByTestId("import-difference").count()).toBeLessThan(40);

  await importNow(page);
  await expect(page.getByTestId("import-differences-result")).toBeVisible();
  const sides = server.rows.map((row) => sideTaken(row, imported[0]!));
  expect([sides[0], new Set(sides.slice(1))]).toEqual(["file", new Set(["local"])]);
});

test("limits a choice for many to one project", async ({ page }) => {
  await serveDifferences(page, new DifferencesServer(manyDifferences(70)));
  await page.goto("/projects/backup");
  const box = await chooseFile(page);
  const orchard = manyDifferences(70).filter(({ projectId }) => projectId === "orchard").length;
  await box.getByLabel(tt("importDifferences.project")).selectOption("orchard");
  await expect(page.getByTestId("import-differences-covers")).toHaveText(
    tt("importDifferences.bulkScope", { count: orchard }),
  );
  await expect(side(page, "Session 12", "local")).toBeChecked();
  await bulk(page, "takeFile").click();
  await expect(side(page, "Session 12", "file")).toBeChecked();
  await box.getByLabel(tt("importDifferences.project")).selectOption("");
  await expect(box).toContainText(tt("importDifferences.bulkMixed"));
  await expect(side(page, "Session 0", "local")).toBeChecked();
  await expect(side(page, "Session 6", "local")).toBeChecked();
});

test("can be chosen by keyboard alone", async ({ page }) => {
  await serveDifferences(page, three());
  await page.goto("/projects/backup");
  await chooseFile(page);
  await page.keyboard.press("Tab");
  await expect(bulk(page, "takeNewer")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(bulk(page, "takeLocal")).toBeChecked();
  await expect(side(page, "Round the yield report", "local")).toBeChecked();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("import-difference-field")).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowLeft");
  await expect(side(page, "Round the yield report", "file")).toBeChecked();
});

test("cannot import before the list was read, and says so", async ({ page }) => {
  const server = three();
  await serveDifferences(page, server);
  await page.route("**/api/import/staged/*/differences", (route) =>
    route.fulfill({ status: 500, json: { error: "Fictional failure.", code: "internal_error" } }),
  );
  await page.goto("/projects/backup");
  await chooseFile(page);
  const importButton = page.getByRole("button", { name: tt("projects.confirmAndImport") });
  await expect(page.getByTestId("import-differences-failed")).toContainText(tt("importDifferences.blocked"));
  await expect(importButton).toBeDisabled();
  await page.unroute("**/api/import/staged/*/differences");
  await serveDifferences(page, server);
  await page.getByTestId("import-differences-failed").getByRole("button").click();
  await expect(importButton).toBeEnabled();
});

test("changes nothing on the page without such records", async ({ page }) => {
  await serveDifferences(page, new DifferencesServer([], { writesData: true, additions: { sessions: 2 } }));
  await page.goto("/projects/backup");
  await expect(await chooseFile(page)).toHaveCount(0);
  await expect(page.getByTestId("import-differences-taken")).toHaveCount(0);
  await expect(page.getByRole("button", { name: tt("projects.confirmAndImport") })).toBeEnabled();
});
