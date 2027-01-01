import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { tt, ttPattern } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Deleting projects leaves audits other specs do not expect, so it runs its own API server and database.
let server: OwnServer;

test.beforeEach(async () => {
  server = await startOwnServer("import-put-back");
});

test.afterEach(async () => {
  await server.stop();
});

function deleteSession(store: WorkIntelligenceStore, sessionId: string): void {
  store.setSessionVoid({ sessionId, voided: true, reason: "Synthetic." });
  store.deleteSession(sessionId);
}

/**
 * The export of the named projects, two Sessions each, all in the server's database. The Session `gone` of the first is
 * then deleted by itself, and after it the projects in `deleted`.
 */
function exportThenDelete(names: readonly string[], deleted: readonly string[]): string {
  const root = dirname(server.database);
  const store = new WorkIntelligenceStore(server.database);
  try {
    const projects = names.map((name) => {
      const projectRoot = makeTemporaryDirectory("project-", root);
      const { id } = store.addProject(name, projectRoot);
      store.updateProject(id, { status: "tracked" });
      const sessions = ["gone", "stays"].map((key) => {
        const saved = store.finalizeSession({
          projectRoot,
          idempotencyKey: `${id}-${key}`,
          title: `${name}: ${key}`,
          summary: "Synthetic Session.",
          changedFiles: [],
          verification: { status: "passed" },
        });
        if (saved.outcome !== "finalized") throw new Error("Expected a fixture Session");
        return saved.session.id;
      });
      return { id, name, sessions };
    });
    const file = join(root, "export.json");
    writeFileSync(file, JSON.stringify(store.exportProjectData({ projectIds: projects.map(({ id }) => id) })));
    deleteSession(store, projects[0]!.sessions[0]!);
    for (const { id, name } of projects) if (deleted.includes(name)) store.deleteProject(id, name);
    return file;
  } finally {
    store.close();
  }
}

function read<T>(query: (store: WorkIntelligenceStore) => T): T {
  const store = new WorkIntelligenceStore(server.database);
  try {
    return query(store);
  } finally {
    store.close();
  }
}

const projectNames = () => read((store) => store.listProjects().map(({ name }) => name)).sort();

async function choose(page: Page, file: string): Promise<Locator> {
  await page.goto(`${server.url}/projects/backup`);
  const backups = page.getByRole("region", { name: tt("projects.dataBackup") });
  await backups.getByLabel(tt("projects.importFile")).setInputFiles(file);
  await expect(backups.getByTestId("project-import-preview")).toBeVisible();
  return backups;
}

/** How many records stay out, with that many Sessions among them. */
const leftOut = (sessions: number) =>
  ttPattern("importPutBack.recordsOfKinds", { kinds: `${tt("labels.dataTable.sessions")} ${sessions}` });

const box = (page: Page, name: string) => page.getByRole("checkbox", { name: tt("importPutBack.putBack", { name }) });

test("puts back the ticked project alone, and only once the import is confirmed", async ({ page }) => {
  const file = exportThenDelete(["Hive", "Orchard", "Meadow"], ["Hive", "Orchard", "Meadow"]);
  const backups = await choose(page, file);
  const putBack = backups.getByTestId("import-put-back");
  await expect(putBack).toBeFocused();
  await expect(putBack.getByRole("checkbox")).toHaveCount(3);
  await expect(putBack.getByRole("checkbox", { checked: true })).toHaveCount(0);
  for (const name of ["Hive", "Orchard", "Meadow"]) {
    await expect(box(page, name)).toHaveAccessibleDescription(leftOut(name === "Hive" ? 1 : 2));
  }
  await expect(putBack.getByTestId("import-deleted-alone")).toHaveText(leftOut(1));
  await expect(backups.getByTestId("project-import-conflicts")).toContainText("0");
  await expect(backups.getByTestId("project-import-conflict-groups")).toHaveCount(0);
  await expect(backups.getByRole("button", { name: tt("projects.confirmAndImport") })).toHaveCount(0);
  await expect(backups.getByTestId("project-import-nothing")).toBeVisible();

  await box(page, "Hive").check();
  await expect(box(page, "Hive")).toHaveAccessibleDescription(tt("importPutBack.willReturn"));
  await expect(box(page, "Orchard")).toHaveAccessibleDescription(leftOut(2));
  await expect(putBack.getByTestId("import-deleted-alone")).toHaveText(leftOut(1));
  expect(projectNames()).toEqual([]);

  await backups.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("projects.import"), exact: true })
    .click();
  const result = backups.getByTestId("import-put-back-result");
  await expect(result).toContainText(tt("importPutBack.resultReturned", { names: "Hive" }));
  await expect(result).toContainText(/Orchard/);
  await expect(result).toContainText(leftOut(1));
  expect(projectNames()).toEqual(["Hive"]);
  expect(read((store) => store.listSessions().map(({ title }) => title))).toEqual(["Hive: stays"]);
});

test("counts the Sessions deleted by themselves the same with every project ticked", async ({ page }) => {
  const backups = await choose(page, exportThenDelete(["Hive"], ["Hive"]));
  await box(page, "Hive").check();
  await expect(backups.getByTestId("import-deleted-alone")).toHaveText(leftOut(1));
});

test("offers no choice for Sessions deleted by themselves, and says how many stay out", async ({ page }) => {
  const backups = await choose(page, exportThenDelete(["Hive"], []));
  await expect(backups.getByTestId("import-deleted-alone")).toHaveText(leftOut(1));
  await expect(backups.getByTestId("import-put-back")).toHaveCount(0);
});

test("names the project already here that the records go to", async ({ page }) => {
  const file = exportThenDelete(["Hive", "Orchard"], ["Orchard"]);
  const { rootPath, id } = read((store) => store.listProjects().find(({ name }) => name === "Hive")!);
  read((store) => {
    store.deleteProject(id, "Hive");
    store.addProject("Hive again", rootPath);
  });
  await choose(page, file);
  await box(page, "Hive").check();
  await expect(box(page, "Hive")).toHaveAccessibleDescription(tt("importPutBack.willJoin", { path: rootPath }));
});

test("cannot import while the choice is previewed or its preview failed", async ({ page }) => {
  const backups = await choose(page, exportThenDelete(["Hive", "Orchard"], ["Hive"]));
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/import/staged/*/preview", async (route) => {
    await held;
    await route.fulfill({ status: 500, json: { error: "Fictional failure.", code: "internal_error" } });
  });
  const importButton = backups.getByRole("button", { name: tt("projects.confirmAndImport") });
  const putBack = backups.getByTestId("import-put-back");
  await box(page, "Hive").check();
  await expect(putBack.getByRole("status")).toContainText(tt("importPutBack.loading"));
  await expect(importButton).toHaveCount(0);
  await expect(box(page, "Hive")).toBeFocused();

  release();
  await expect(putBack.getByRole("status")).toContainText(tt("importPutBack.failed"));
  await expect(importButton).toHaveCount(0);
  await expect(box(page, "Hive")).toBeChecked();

  await page.unroute("**/api/import/staged/*/preview");
  await putBack.getByRole("button", { name: tt("projects.previewAgain") }).click();
  await expect(importButton).toBeVisible();
});

test("asks again when another tab put the project back first", async ({ page, context }) => {
  const file = exportThenDelete(["Hive"], ["Hive"]);
  const backups = await choose(page, file);
  await box(page, "Hive").check();
  const importButton = backups.getByRole("button", { name: tt("projects.confirmAndImport") });
  await expect(importButton).toBeVisible();

  const other = await context.newPage();
  const otherBackups = await choose(other, file);
  await box(other, "Hive").check();
  await otherBackups.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
  await other
    .getByRole("dialog")
    .getByRole("button", { name: tt("projects.import"), exact: true })
    .click();
  await expect(otherBackups.getByTestId("import-put-back-result")).toBeVisible();

  await importButton.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("projects.import"), exact: true })
    .click();
  await expect(backups.getByTestId("project-import-plan-changed")).toBeVisible();
  await expect(backups.getByTestId("project-import-nothing")).toBeVisible();
  expect(projectNames()).toEqual(["Hive"]);
});
