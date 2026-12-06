import { expect, test, type ElectronApplication } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LATEST_SCHEMA_VERSION } from "@work-intelligence/storage";
import { LAST_RELEASED_SCHEMA_VERSION } from "../../../../tests/helpers/schema-versions.js";
import {
  attachLog,
  closeQuietly,
  createSandbox,
  expectTabShown,
  launchApp,
  makeSchemaOlder,
  openTab,
  removeSandbox,
  shellText,
  waitForSnapshot,
  type Sandbox,
} from "./helpers.js";

const upgradeFixtures = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "tests",
  "fixtures",
  "upgrade",
);
const KEPT_TABLES = [
  "projects",
  "sessions",
  "work_events",
  "session_decisions",
  "raw_snapshots",
  "evidence",
  "knowledge",
  "knowledge_pages",
  "outstanding_items",
  "outstanding_item_events",
] as const;

let sandbox: Sandbox | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async ({ browserName: _browserName }, testInfo) => {
  if (sandbox) attachLog(testInfo, sandbox);
  await closeQuietly(app);
  app = undefined;
  if (sandbox) removeSandbox(sandbox);
  sandbox = undefined;
});

function schemaVersion(databasePath: string): number {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return (database.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number })
      .version;
  } finally {
    database.close();
  }
}

function migrationBackups(box: Sandbox): string[] {
  const directory = join(box.home, ".work-intelligence", "backups");
  return existsSync(directory) ? readdirSync(directory).filter((name) => name.includes("pre-migration-")) : [];
}

function rowCounts(databasePath: string): Record<string, number> {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return Object.fromEntries(
      KEPT_TABLES.map((table) => [
        table,
        (database.prepare(`SELECT COUNT(*) AS rows FROM ${table}`).get() as { rows: number }).rows,
      ]),
    );
  } finally {
    database.close();
  }
}

function digestOf(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

test("a database of the last release's schema is updated by one press of 先備份再更新資料庫, after a backup", async () => {
  test.setTimeout(180_000);
  const box = await createSandbox({ withDatabase: true });
  sandbox = box;
  makeSchemaOlder(box.databasePath);
  expect(schemaVersion(box.databasePath)).toBe(LAST_RELEASED_SCHEMA_VERSION);
  app = await launchApp(box);

  const window = await app.firstWindow({ timeout: 45_000 });
  const refused = await waitForSnapshot(app, (state) => state.owner === "NEEDS_REPAIR" && state.repairWindowOpen);
  expect(refused.recentErrors).toContain("SCHEMA_UPDATE_NOT_APPROVED");
  await expectTabShown(window, "status");
  const text = await shellText(window);
  await expect(window.locator("#panel-status")).toContainText(text.databaseStatuses["needs-migration"] as string);
  await expect(window.locator("#panel-status")).toContainText(text.repairOwnMigrationNote);
  await expect(window.locator("#panel-status")).not.toContainText(
    text.databaseStatuses["unsupported-schema"] as string,
  );

  const approve = window.locator('#panel-status [data-id="approve-migration"]');
  await expect(approve).toHaveText(text.actionApproveMigration);
  await expect(approve).toHaveClass(/primary/);
  // Retrying alone cannot update the database: it steps back while the update waits.
  await expect(window.locator('#panel-status [data-id="retry-start"]')).not.toHaveClass(/primary/);
  // The Data tab offers the same button.
  await openTab(window, "data");
  await expect(window.locator('#panel-data [data-id="approve-migration"]')).toBeVisible();
  await openTab(window, "status");

  await approve.click();
  // The refusal stays the latest error until the start lands, so no fail-fast here.
  const ready = await waitForSnapshot(app, (state) => state.owner === "MANAGED" && state.backend !== null, 90_000);
  expect(ready.owner).toBe("MANAGED");
  expect(schemaVersion(box.databasePath)).toBe(LATEST_SCHEMA_VERSION);
  expect(migrationBackups(box)).toHaveLength(1);
  // The settings still name the same file: nothing was picked or moved.
  const settings = JSON.parse(readFileSync(join(box.dataDirectory, "desktop-settings.json"), "utf8")) as {
    desired: { databasePath: string };
  };
  expect(settings.desired.databasePath).toBe(box.databasePath);
});

test("on a sync folder the update is not offered in place: 複製到本機資料夾後更新 updates a local copy and keeps the original", async () => {
  test.setTimeout(180_000);
  const box = await createSandbox({ withDatabase: true });
  sandbox = box;
  makeSchemaOlder(box.databasePath);
  const risks = join(box.root, "storage-risk.json");
  writeFileSync(risks, JSON.stringify({ [box.databasePath]: "cloud-sync" }));
  const before = digestOf(box.databasePath);
  app = await launchApp(box, {
    WORK_INTELLIGENCE_DESKTOP_TEST_STORAGE_RISK_FILE: risks,
    WORK_INTELLIGENCE_DESKTOP_TEST_AUTOCONFIRM_COPY: "1",
  });

  const window = await app.firstWindow({ timeout: 45_000 });
  await waitForSnapshot(
    app,
    (state) => state.owner === "NEEDS_REPAIR" && state.recentErrors.includes("SCHEMA_UPDATE_NOT_APPROVED"),
    60_000,
  );
  const text = await shellText(window);
  const copy = window.locator('#panel-status [data-id="copy-to-local"]');
  await expect(copy).toHaveText(text.actionCopyAndMigrate, { timeout: 30_000 });
  await expect(copy).toHaveClass(/primary/);
  await expect(window.locator("#panel-status")).toContainText(text.repairOwnMigrationCopyNote);
  await expect(window.locator('[data-id="approve-migration"]')).toHaveCount(0);

  await copy.click();
  const switched = await waitForSnapshot(app, (state) => state.owner === "MANAGED" && state.backend !== null, 90_000);
  expect(switched.owner).toBe("MANAGED");
  const settings = JSON.parse(readFileSync(join(box.dataDirectory, "desktop-settings.json"), "utf8")) as {
    desired: { databasePath: string };
  };
  expect(basename(settings.desired.databasePath)).toBe("work-intelligence-local.sqlite");
  expect(schemaVersion(settings.desired.databasePath)).toBe(LATEST_SCHEMA_VERSION);
  // The original on the sync folder is neither updated nor changed.
  expect(digestOf(box.databasePath)).toBe(before);
});

/**
 * The user's path after installing a new version over an old one: the settings already name the database, the App just
 * starts. The test above rewinds a fresh database to the last release's schema; these start from the committed samples of real older
 * releases, the newest (1.6.63, the reported upgrade) and the oldest.
 */
for (const fixture of ["schema-34.sqlite", "schema-31.sqlite"]) {
  test(`an App upgrade over ${fixture} offers 需要更新資料庫 and one press updates it with one backup`, async () => {
    test.setTimeout(180_000);
    const box = await createSandbox({ withDatabase: false });
    sandbox = box;
    copyFileSync(join(upgradeFixtures, fixture), box.databasePath);
    const oldVersion = schemaVersion(box.databasePath);
    expect(oldVersion).toBeLessThan(LATEST_SCHEMA_VERSION);
    const before = rowCounts(box.databasePath);
    expect(before.sessions).toBeGreaterThan(0);
    app = await launchApp(box);

    const window = await app.firstWindow({ timeout: 45_000 });
    await waitForSnapshot(
      app,
      (state) => state.owner === "NEEDS_REPAIR" && state.recentErrors.includes("SCHEMA_UPDATE_NOT_APPROVED"),
      60_000,
    );
    await expectTabShown(window, "status");
    const text = await shellText(window);
    const status = window.locator("#panel-status");
    await expect(status).toContainText(text.databaseStatuses["needs-migration"] as string);
    await expect(status).not.toContainText(text.databaseStatuses["unsupported-schema"] as string);
    // One primary action, and it is the update itself: nothing to pick first.
    const approve = status.locator('[data-id="approve-migration"]');
    await expect(approve).toHaveText(text.actionApproveMigration);
    await expect(status.locator(".btn--primary")).toHaveCount(1);
    await expect(approve).toHaveClass(/primary/);
    expect(migrationBackups(box)).toHaveLength(0);

    await approve.click();
    const ready = await waitForSnapshot(app, (state) => state.owner === "MANAGED" && state.backend !== null, 90_000);
    expect(ready.backend).not.toBeNull();
    expect(schemaVersion(box.databasePath)).toBe(LATEST_SCHEMA_VERSION);
    expect(migrationBackups(box)).toHaveLength(1);
    expect(rowCounts(box.databasePath)).toEqual(before);
    const settings = JSON.parse(readFileSync(join(box.dataDirectory, "desktop-settings.json"), "utf8")) as {
      desired: { databasePath: string };
    };
    expect(settings.desired.databasePath).toBe(box.databasePath);
  });
}

/**
 * issue 677: a write cut off in the configured database leaves a hot rollback journal. The start only reads, so it stops
 * with the card that says so; the user, who knows whether the file was replaced by hand, presses
 * 「撤銷沒有完成的變更」, SQLite undoes the write and the service starts on the file as it was before it.
 */
test("a hot journal beside the configured database stops the start; 撤銷沒有完成的變更 undoes it and the service starts", async () => {
  test.setTimeout(180_000);
  const box = await createSandbox({ withDatabase: true });
  sandbox = box;
  const writer = new DatabaseSync(box.databasePath);
  writer.exec("PRAGMA journal_mode = DELETE");
  writer.close();
  const script = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(box.databasePath)});
    db.exec("PRAGMA cache_size = 2; BEGIN IMMEDIATE; CREATE TABLE half_done (v BLOB)");
    db.exec("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000) INSERT INTO half_done SELECT randomblob(600) FROM c");
    process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["-e", script]);
  const journal = `${box.databasePath}-journal`;
  expect(existsSync(journal)).toBe(true);
  const file = digestOf(box.databasePath);
  const journalDigest = digestOf(journal);
  app = await launchApp(box);

  const window = await app.firstWindow({ timeout: 45_000 });
  await waitForSnapshot(
    app,
    (state) => state.owner === "NEEDS_REPAIR" && state.recentErrors.includes("DB_NEEDS_RECOVERY"),
  );
  // The start wrote nothing: both files are as the cut-off write left them.
  expect(digestOf(box.databasePath)).toBe(file);
  expect(digestOf(journal)).toBe(journalDigest);
  await expectTabShown(window, "status");
  const text = await shellText(window);
  await expect(window.locator("#panel-status")).toContainText(text.unfinishedChange.allowed);
  const undo = window.locator('#panel-status [data-id="undo-unfinished-change"]');
  await expect(undo).toHaveText(text.actionUndoUnfinishedChange);
  // Maintenance would open the file for writing, so the Data tab's card is off and says why.
  await openTab(window, "data");
  await expect(window.locator('#panel-data [data-id="maintenance-blocked"]')).toBeVisible();
  await expect(window.locator('#panel-data [data-id="maintenance-run"]')).toBeDisabled();
  await expect(window.locator('#panel-data [data-id="maintenance-check"]')).toBeDisabled();
  await openTab(window, "status");

  await undo.click();
  await waitForSnapshot(app, (state) => state.owner === "MANAGED" && state.backend !== null, 90_000);
  expect(existsSync(journal)).toBe(false);
  const database = new DatabaseSync(box.databasePath, { readOnly: true });
  try {
    const tables = database.prepare("SELECT name FROM sqlite_master WHERE name = 'half_done'").all();
    expect(tables).toEqual([]);
  } finally {
    database.close();
  }
});
