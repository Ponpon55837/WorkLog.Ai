// The controls of the backup page that choose what an import or an export takes.
import { expect, test, type Page } from "@playwright/test";
import { DifferencesServer, differenceRow, manyDifferences } from "../helpers/import-differences-server.js";
import { expectRetryReads } from "./helpers/controls.js";
import { filterSelect } from "./helpers/filter-select.js";
import { tt } from "./helpers/i18n.js";
import { chooseFile, serveDifferences } from "./helpers/import-differences.js";

const side = (page: Page, name: string, value: "local" | "file") =>
  page
    .getByRole("radiogroup", { name: tt("importDifferences.chooseFor", { name }) })
    .getByRole("radio", { name: tt(`importDifferences.${value}`), exact: true });

async function openDifferences(page: Page, server: DifferencesServer) {
  await serveDifferences(page, server);
  await page.goto("/projects/backup");
  return chooseFile(page);
}

test.describe("the backup page @cross-browser", () => {
  test("the kind decides which records are listed and how many a choice for many covers", async ({ page }) => {
    const rows = manyDifferences(40);
    const box = await openDifferences(page, new DifferencesServer(rows));
    const pages = rows.filter(({ table }) => table === "knowledge_pages");
    await filterSelect(box, tt("importDifferences.kind")).selectOption("knowledge_pages");
    await expect(page.getByTestId("import-differences-covers")).toHaveText(
      tt("importDifferences.bulkScope", { count: pages.length }),
    );
    await expect(box.getByTestId("import-difference")).toHaveCount(pages.length);
    await expect(box.getByTestId("import-difference").first()).toContainText(pages[0]!.name);
  });

  test("records chosen by hand follow the choice for all again", async ({ page }) => {
    const box = await openDifferences(page, new DifferencesServer(manyDifferences(6)));
    await expect(side(page, "Session 1", "file")).toBeChecked();
    await side(page, "Session 1", "local").click();
    const picked = page.getByTestId("import-differences-picked");
    await expect(picked).toContainText(tt("importDifferences.picked", { count: 1 }));
    await box.getByRole("button", { name: tt("importDifferences.dropPicks", { count: 1 }) }).click();
    await expect(side(page, "Session 1", "file")).toBeChecked();
    await expect(picked).toHaveCount(0);
  });

  test("a comparison the data moved on from is made again", async ({ page }) => {
    const server = new DifferencesServer(manyDifferences(6));
    const box = await openDifferences(page, server);
    server.revision += 1;
    await filterSelect(box, tt("importDifferences.kind")).selectOption("knowledge_pages");
    const outdated = page.getByTestId("import-differences-outdated");
    await expect(box.getByTestId("import-difference")).toHaveCount(0);
    await outdated.getByRole("button", { name: tt("projects.previewAgain") }).click();
    await expect(outdated).toHaveCount(0);
    await expect(box.getByTestId("import-difference").first()).toBeVisible();
  });

  test("a long text shows the part that differs, all of it, and the part again", async ({ page }) => {
    const around = "Word of the tide. ".repeat(20);
    const row = differenceRow(1, {
      newer: "file",
      fields: [{ field: "summary", local: `Start. ${around}Low.`, file: `Start. ${around}High.` }],
    });
    const box = await openDifferences(page, new DifferencesServer([row]));
    const action = tt("importDifferences.showDifference");
    await box
      .getByRole("button", { name: tt("importDifferences.differenceActionOf", { action, name: row.name }) })
      .click();
    const field = box.getByTestId("import-difference-field");
    await expect(field).toContainText("Low");
    await expect(field).not.toContainText("Start.");
    await field.getByRole("button", { name: tt("importDifferences.showWhole") }).click();
    await expect(field).toContainText("Start.");
    await field.getByRole("button", { name: tt("importDifferences.showPart") }).click();
    await expect(field).not.toContainText("Start.");
  });

  test("the projects of an export that could not be read are read again", async ({ page }) => {
    const box = page.getByTestId("project-export");
    await expectRetryReads(page, {
      url: /\/api\/projects$/,
      open: () => page.goto("/projects/backup"),
      failure: box,
      shows: box
        .getByRole("list", { name: tt("projectExport.list") })
        .or(box.getByText(tt("projectExport.noProjects"))),
    });
  });
});
