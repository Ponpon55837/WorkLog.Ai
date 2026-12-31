import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { tt } from "./helpers/i18n.js";
import { filterSelect } from "./helpers/filter-select.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

/** Two projects of one name and one size: what is picked by the label on screen is what the action reaches. */

const BETA = "api · beta/api";
const ALPHA = "api · alpha/api";

let server: OwnServer;
let here: WorkIntelligenceStore;
let ids: { alpha: string; beta: string };
let theirs: string;

const open = (path: string) => new WorkIntelligenceStore(path, { backup: { directory: `${path}-backups` } });

test.beforeEach(async () => {
  server = await startOwnServer("project-namesakes");
  here = open(server.database);
  const register = (folder: string) => {
    const root = join(dirname(server.database), folder, "api");
    mkdirSync(root, { recursive: true });
    const { id } = here.addProject("api", root);
    here.updateProject(id, { status: "tracked" });
    const saved = here.finalizeSession({
      projectRoot: root,
      idempotencyKey: folder,
      title: "Fix the login",
      summary: "As saved.",
      completedAt: "2026-03-02T09:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session");
    return { id, sessionId: saved.session.id };
  };
  const made = [register("alpha"), register("beta")];
  ids = { alpha: made[0]!.id, beta: made[1]!.id };
  const everything = (store: WorkIntelligenceStore) => store.exportProjectData({ projectIds: [ids.alpha, ids.beta] });
  const there = open(join(dirname(server.database), "there.sqlite"));
  there.importProjectData({ bundle: everything(here), strategy: "newer-wins" });
  for (const id of [ids.alpha, ids.beta]) there.updateProject(id, { status: "tracked" });
  const change = (store: WorkIntelligenceStore, sessionId: string, summary: string) => {
    const input = { sessionId, idempotencyKey: `${sessionId}-${summary}`, mode: "replace" as const, summary };
    const saved = store.updateSessionSummary(input);
    if (saved.outcome !== "summary_updated") throw new Error(`Expected a new summary, got ${saved.outcome}`);
  };
  for (const { sessionId } of made) change(here, sessionId, "Local");
  for (const { sessionId } of made) change(there, sessionId, "Theirs");
  theirs = join(dirname(server.database), "theirs.json");
  writeFileSync(theirs, JSON.stringify(everything(there)));
  there.close();
});

test.afterEach(async () => {
  here.close();
  await server.stop();
});

/** The summary each project's one Session holds now. */
const summaries = () => {
  const bundle = here.exportProjectData({ projectIds: [ids.alpha, ids.beta] });
  const of = (projectId: string) => bundle.tables.sessions.find((session) => session.project_id === projectId)!.summary;
  return { alpha: of(ids.alpha), beta: of(ids.beta) };
};

async function chooseTheirFile(page: Page): Promise<void> {
  await page.goto(`${server.url}/projects/backup`);
  await page.getByTestId("project-import-dropzone").locator("input[type=file]").setInputFiles(theirs);
  await expect(page.getByTestId("project-import-preview")).toBeVisible();
}

async function importNow(page: Page): Promise<void> {
  await page.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("projects.import"), exact: true })
    .click();
  await expect(page.getByTestId("import-differences-result")).toBeVisible();
}

/** Chooses the option that starts with a label; a count follows some of them. */
async function choose(page: Page, filter: string, label: string): Promise<void> {
  const select = filterSelect(page, filter);
  const option = select.locator("option").filter({ hasText: label });
  await select.selectOption((await option.getAttribute("value"))!);
}

test("the import scope takes in only the project whose label was chosen", async ({ page }) => {
  await chooseTheirFile(page);
  await choose(page, tt("projects.importScope"), BETA);
  await expect(page.getByTestId("project-import-selected-projects")).not.toContainText(ALPHA);
  await importNow(page);
  expect(summaries()).toEqual({ alpha: "Local", beta: "Theirs" });
});

test("the difference filter and the bulk choice reach only the filtered project", async ({ page }) => {
  await chooseTheirFile(page);
  const box = page.getByTestId("import-differences");
  await choose(page, tt("importDifferences.project"), BETA);
  await expect(box.getByTestId("import-difference")).toHaveCount(1);
  await expect(box.getByTestId("import-difference")).toContainText(BETA);
  await box
    .getByRole("radiogroup", { name: new RegExp(tt("importDifferences.bulkLabel")) })
    .getByRole("radio", { name: tt("importDifferences.takeLocal") })
    .click();
  await importNow(page);
  expect(summaries()).toEqual({ alpha: "Theirs", beta: "Local" });
});

test("the export holds only the project whose box was ticked", async ({ page }) => {
  await page.goto(`${server.url}/projects/backup`);
  const box = page.getByTestId("project-export");
  await box.getByRole("checkbox", { name: BETA }).check();
  await expect(box.getByTestId("project-export-summary")).toContainText(BETA);
  const downloading = page.waitForEvent("download");
  await box.getByRole("button", { name: tt("projectExport.export", { count: 1 }) }).click();
  const file = JSON.parse(readFileSync(await (await downloading).path(), "utf8")) as {
    tables: { projects: Array<{ id: string }> };
  };
  expect(file.tables.projects.map(({ id }) => id)).toEqual([ids.beta]);
});

test("permanent deletion says which of the two it deletes", async ({ page }) => {
  await page.goto(`${server.url}/projects`);
  await page.getByTestId("project-row").filter({ hasText: BETA }).getByRole("button").first().click();
  await page.getByRole("button", { name: tt("projects.permanentlyDelete", { name: BETA }) }).click();
  const dialog = page.getByRole("dialog", { name: tt("projects.permanentlyDeleteProjectData") });
  await expect(dialog).toContainText(BETA);
  await expect(dialog).not.toContainText(ALPHA);
  await dialog.getByLabel(tt("projects.typeTheProjectNameTo")).fill("api");
  await dialog.getByRole("button", { name: tt("projects.deletePermanently"), exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(here.listProjects().map(({ id }) => id)).toEqual([ids.alpha]);
});
