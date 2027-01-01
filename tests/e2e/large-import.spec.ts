import { Buffer } from "node:buffer";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { expect, test } from "@playwright/test";
import type { ProjectDataExport } from "../../packages/core/dist/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { countedUp } from "../helpers/row-versions.js";
import { tt, ttPattern } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const MIB = 1024 * 1024;
// The Web UI used to refuse anything over 50 MiB; the file below is larger than that and stays under the 256 MiB cap.
const OLD_UI_LIMIT_BYTES = 50 * MIB;
const SESSION_COUNT = 56;
const SUMMARY_BYTES = MIB;
const projectName = `Large Import Fixture ${process.pid}`;

// Runs its own API server and database: the import adds a project, and deleting it afterwards would leave a deletion audit other specs do not expect.
let server: OwnServer | undefined;
let baseUrl = "";
let serverRoot = "";

test.beforeAll(async () => {
  server = await startOwnServer("large-import");
  baseUrl = server.url;
  serverRoot = dirname(server.database);
});

test.afterAll(async () => {
  await server?.stop();
});

function writeLargeExport(directory: string, projectRoot: string): string {
  const fixture = new WorkIntelligenceStore(":memory:");
  try {
    const project = fixture.addProject(projectName, projectRoot);
    fixture.updateProject(project.id, { status: "tracked" });
    const saved = fixture.finalizeSession({
      projectRoot,
      idempotencyKey: `large-import-source-${process.pid}`,
      title: "Large import source Session",
      summary: "Synthetic Session used to size the export.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected fixture Session");
    const bundle = fixture.exportProjectData({ projectIds: [project.id] });
    const template = bundle.tables.sessions[0];
    if (!template) throw new Error("Expected an exported Session");
    const filler = "Synthetic summary text for the large import check. "
      .repeat(Math.ceil(SUMMARY_BYTES / 51))
      .slice(0, SUMMARY_BYTES);
    bundle.tables.work_events = [];
    bundle.tables.sessions = Array.from({ length: SESSION_COUNT }, (_, index) => ({
      ...template,
      id: `large-import-session-${index}`,
      idempotency_key: `large-import-session-${index}`,
      title: `Large import Session ${index}`,
      summary: `${index} ${filler}`,
    }));
    const filePath = join(directory, "large-export.json");
    writeFileSync(filePath, JSON.stringify(bundle));
    return filePath;
  } finally {
    fixture.close();
  }
}

/** The first export with one Session changed after it, which “only add” leaves as it is here, and one Session added. */
function writeConflictingExport(directory: string, sourcePath: string): string {
  const bundle = JSON.parse(readFileSync(sourcePath, "utf8")) as ProjectDataExport;
  const [first] = bundle.tables.sessions;
  if (!first) throw new Error("Expected an exported Session");
  bundle.tables.sessions = [
    { ...first, summary: "Another summary under the same ID.", vv: countedUp(first) },
    { ...first, id: "large-import-added", idempotency_key: "large-import-added", summary: "Added later." },
  ];
  const filePath = join(directory, "conflicting-export.json");
  writeFileSync(filePath, JSON.stringify(bundle));
  return filePath;
}

function totals(added: number, conflicts: number): string {
  const counts = [
    ["common.added", added],
    ["projects.importHistoryUpdated", 0],
    ["projects.keptLocal", 0],
    ["projects.skipped", conflicts],
    ["projects.conflicts", conflicts],
  ] as const;
  return counts.map(([key, value]) => `${tt(key)} ${value}`).join(" · ");
}

test.describe("large project import", () => {
  test("shows the export refusal and the import refusal each with its own sentence", async ({ page, request }) => {
    // An export names its projects, so the button waits for one.
    const rootPath = makeTemporaryDirectory("project-", serverRoot);
    const created = await request.post(`${baseUrl}/api/projects`, { data: { name: "Export Refusal", rootPath } });
    expect(created.ok()).toBe(true);
    const exportRefusal = "資料超過 200,000 筆，匯出的檔案會無法匯入。請改為一次匯出一個專案，或用整份備份。";
    const importRefusal = "匯入檔不可超過 256 MiB。";
    for (const [path, error] of [
      ["**/api/export", exportRefusal],
      ["**/api/import/staged?*", importRefusal],
    ] as const) {
      await page.route(path, (route) => route.fulfill({ status: 413, json: { error, code: "payload_too_large" } }));
    }
    await page.goto(`${baseUrl}/projects/backup`);
    const backups = page.getByRole("region", { name: tt("projects.dataBackup") });

    await backups.getByRole("checkbox", { name: "Export Refusal" }).check();
    await backups.getByRole("button", { name: tt("projectExport.export", { count: 1 }) }).click();
    await expect(backups.getByText(exportRefusal)).toBeVisible();

    await backups
      .getByLabel(tt("projects.importFile"))
      .setInputFiles({ name: "export.json", mimeType: "application/json", buffer: Buffer.from("{}") });
    await expect(backups.getByText(importRefusal)).toBeVisible();
    await expect(backups.getByText(exportRefusal)).toBeVisible();
  });

  test("imports an export over the old 50 MiB limit through the staged upload", async ({ page }) => {
    test.setTimeout(240_000);
    const directory = makeTemporaryDirectory("work-intelligence-e2e-large-import-");
    const projectRoot = makeTemporaryDirectory("project-", directory);
    const filePath = writeLargeExport(directory, projectRoot);
    try {
      expect(statSync(filePath).size).toBeGreaterThan(OLD_UI_LIMIT_BYTES);

      await page.goto(`${baseUrl}/projects/backup`);
      const backups = page.getByRole("region", { name: tt("projects.dataBackup") });
      await backups.getByLabel(tt("projects.importFile")).setInputFiles(filePath);

      const preview = backups.getByTestId("project-import-preview");
      await expect(preview).toBeVisible({ timeout: 120_000 });
      await expect(preview).toContainText(projectName);
      await expect(preview.getByTestId("project-import-additions")).toContainText(String(SESSION_COUNT + 1));

      await preview.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
      const confirmation = page.getByRole("dialog", { name: tt("projects.confirmProjectDataImport") });
      await confirmation.getByRole("button", { name: tt("projects.import"), exact: true }).click();
      await expect(page.getByText(ttPattern("projects.importFinishedAddedSkippedIn"))).toBeVisible({
        timeout: 120_000,
      });

      await page.getByRole("link", { name: tt("projects.goToProjectList") }).click();
      await expect(page.getByText(projectName).first()).toBeVisible();

      await page.goBack();
      const history = backups.getByTestId("project-import-history");
      await history.getByText(tt("projects.recentImports"), { exact: true }).click();
      const items = history.getByTestId("project-import-history-item");
      await expect(items).toHaveCount(1);
      const firstTotals = totals(SESSION_COUNT + 1, 0);
      await expect(items.getByTestId("project-import-history-totals")).toHaveText(firstTotals);

      await backups.getByLabel(tt("projects.importFile")).setInputFiles(writeConflictingExport(directory, filePath));
      await backups
        .getByLabel(tt("projects.importStrategy"))
        .selectOption({ label: tt("projects.importStrategyMerge") });
      await expect(preview.getByTestId("project-import-conflicts")).toContainText("1");
      await preview.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
      await confirmation.getByRole("button", { name: tt("projects.import"), exact: true }).click();
      await expect(items).toHaveCount(2);

      await page.reload();
      await history.getByText(tt("projects.recentImports"), { exact: true }).click();
      await expect(items.getByTestId("project-import-history-totals")).toHaveText([totals(1, 1), firstTotals]);
      await items.first().getByText(tt("projects.breakdownByRecordType")).click();
      await expect(
        items
          .first()
          .getByRole("listitem")
          .filter({ hasText: tt("labels.dataTable.sessions") })
          .first(),
      ).toContainText(`${tt("projects.conflicts")} 1`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
