import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { ProjectDataExport } from "../../packages/core/dist/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { tt } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

/** Two computers with the API of the first: what the page shows and imports is what the core planned and wrote. */

const TITLES = ["Round the yield report", "Name the hives", "Sort the orchard list"] as const;

let server: OwnServer;
let here: WorkIntelligenceStore;
let there: WorkIntelligenceStore;
let projectId: string;
let sessionIds: string[];

const open = (path: string) => new WorkIntelligenceStore(path, { backup: { directory: `${path}-backups` } });
const everything = (store: WorkIntelligenceStore): ProjectDataExport =>
  store.exportProjectData({ projectIds: [projectId] });

function summaries(store: WorkIntelligenceStore): string[] {
  const byId = new Map(everything(store).tables.sessions.map(({ id, summary }) => [id, String(summary)]));
  return sessionIds.map((id) => byId.get(id)!);
}

function change(store: WorkIntelligenceStore, sessionId: string, summary: string): void {
  // An import adds a project paused.
  store.updateProject(projectId, { status: "tracked" });
  const saved = store.updateSessionSummary({
    sessionId,
    idempotencyKey: `${sessionId}-${summary}`,
    mode: "replace",
    summary,
  });
  if (saved.outcome !== "summary_updated") throw new Error(`Expected a new summary, got ${saved.outcome}`);
}

test.beforeEach(async () => {
  server = await startOwnServer("import-differences");
  here = open(server.database);
  const root = join(dirname(server.database), "hive");
  mkdirSync(root);
  projectId = here.addProject("Hive", root).id;
  here.updateProject(projectId, { status: "tracked" });
  sessionIds = TITLES.map((title, index) => {
    const saved = here.finalizeSession({
      projectRoot: root,
      idempotencyKey: `real-${index}`,
      title,
      summary: `Synthetic ${index}.`,
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session");
    return saved.session.id;
  });
  there = open(join(dirname(server.database), "there.sqlite"));
  there.importProjectData({ bundle: everything(here), strategy: "newer-wins" });
  for (const id of sessionIds) change(here, id, "Local");
  for (const id of sessionIds) change(there, id, "Theirs");
});

test.afterEach(async () => {
  here.close();
  there.close();
  await server.stop();
});

async function chooseTheirFile(page: Page) {
  const path = join(dirname(server.database), "theirs.json");
  writeFileSync(path, JSON.stringify(everything(there)));
  await page.getByTestId("project-import-dropzone").locator("input[type=file]").setInputFiles(path);
  await expect(page.getByTestId("project-import-preview")).toBeVisible();
  return page.getByTestId("import-differences");
}

const side = (page: Page, name: string, value: "local" | "file") =>
  page
    .getByRole("radiogroup", { name: tt("importDifferences.chooseFor", { name }) })
    .getByRole("radio", { name: tt(`importDifferences.${value}`), exact: true });

async function importNow(page: Page): Promise<void> {
  await page.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("projects.import"), exact: true })
    .click();
}

test("writes the sides chosen on the page, and the other computer is not asked again", async ({ page }) => {
  await page.goto(`${server.url}/projects/backup`);
  const box = await chooseTheirFile(page);
  for (const title of TITLES) await expect(side(page, title, "file")).toBeChecked();
  await side(page, TITLES[1], "local").click();
  await box
    .getByRole("button", {
      name: tt("importDifferences.differenceActionOf", {
        action: tt("importDifferences.showDifference"),
        name: TITLES[0],
      }),
    })
    .click();
  await expect(box.getByTestId("import-difference-field").first()).toContainText("Theirs");
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`))).toEqual([]);

  await importNow(page);
  await expect(page.getByTestId("import-differences-result")).toHaveText(
    tt("importDifferences.took", { file: 2, local: 1 }),
  );
  expect(summaries(here)).toEqual(["Theirs", "Local", "Theirs"]);

  const back = there.importProjectData({ bundle: everything(here), strategy: "newer-wins" });
  expect(back.taken).toBeUndefined();
  expect(summaries(there)).toEqual(["Theirs", "Local", "Theirs"]);
  await expect(await chooseTheirFile(page)).toHaveCount(0);
});

test("reads the differences again when the data here changed after the preview, and writes nothing before", async ({
  page,
}) => {
  await page.goto(`${server.url}/projects/backup`);
  await chooseTheirFile(page);
  await expect(side(page, TITLES[0], "file")).toBeChecked();
  change(here, sessionIds[0]!, "Local again");
  const refused = page.waitForResponse((response) => response.status() === 409);
  await importNow(page);
  await refused;
  await expect(page.getByText(tt("projects.importPlanChanged"))).toBeVisible();
  expect(summaries(here)).toEqual(["Local again", "Local", "Local"]);
  await expect(side(page, TITLES[0], "local")).toBeChecked();
});

for (const [width, locale] of [
  [1440, "zh-TW"],
  [1440, "en-US"],
  [390, "zh-TW"],
  [390, "en-US"],
] as const) {
  test.describe(`at ${width} in ${locale}`, () => {
    test.use({ viewport: { width, height: 900 }, locale });

    test("has no accessibility violation and no sideways scroll", async ({ page }) => {
      await page.goto(`${server.url}/projects/backup`);
      const box = await chooseTheirFile(page);
      await box.locator("button[aria-expanded]").first().click();
      await expect(box.getByTestId("import-difference-field").first()).toBeVisible();
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`))).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        0,
      );
      if (process.env.WI_SHOTS) await box.screenshot({ path: `${process.env.WI_SHOTS}/${width}-${locale}.png` });
    });
  });
}
