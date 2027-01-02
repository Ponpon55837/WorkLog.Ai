import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { restoreFromBackup } from "../../apps/server/src/backup-restore.js";
import { inspectDatabaseReadOnlyMetadata } from "../../apps/server/src/database-inspection.js";
import { maintainForApp } from "../../apps/server/src/database-maintenance-app.js";
import { collectDoctorFindings } from "../../apps/server/src/doctor-core.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A current database, with `orphans` stored rows that refer to a project that is not there. */
function database(orphans: number): { root: string; path: string } {
  const root = makeTemporaryDirectory("wi-violation-report-");
  roots.push(root);
  const path = join(root, "live.sqlite");
  const store = new WorkIntelligenceStore(path);
  for (let index = 0; index < orphans; index += 1) store.addProject(`Apiary ${index}`, join(root, `apiary-${index}`));
  store.close();
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, project_id TEXT REFERENCES projects(id))");
  for (let index = 0; index < orphans; index += 1) db.exec("INSERT INTO notes (project_id) VALUES ('gone')");
  db.close();
  return { root, path };
}

describe("rows that point nowhere are counted where the user looks (#665)", () => {
  it("counts them with the integrity check and leaves the database healthy", async () => {
    const { path } = database(2);
    await expect(inspectDatabaseReadOnlyMetadata(path, { checkIntegrity: true })).resolves.toMatchObject({
      state: "ok",
      integrity: "ok",
      foreignKeyViolations: 2,
    });
  });

  it("says nothing when there are none, or when no check was asked for", async () => {
    const whole = await inspectDatabaseReadOnlyMetadata(database(0).path, { checkIntegrity: true });
    expect(whole).not.toHaveProperty("foreignKeyViolations");
    const unchecked = await inspectDatabaseReadOnlyMetadata(database(1).path);
    expect(unchecked).not.toHaveProperty("foreignKeyViolations");
  });

  it("returns the count to the App's integrity check", async () => {
    const { path } = database(1);
    await expect(maintainForApp({ mode: "check", databasePath: path })).resolves.toEqual({
      mode: "check",
      status: "ok",
      foreignKeyViolations: 1,
    });
  });

  it.each([
    ["zh-TW", "另外有 2 筆資料指向不存在的項目；它們保持原樣。"],
    ["en-US", "2 stored row(s) point to an item that does not exist; they are left as they are."],
  ] as const)("says it in the %s health report without marking the database unhealthy", async (language, text) => {
    const { root, path } = database(2);
    const home = join(root, "home");
    const findings = await collectDoctorFindings({
      language,
      repositoryRoot: join(root, "repository"),
      homeDirectory: home,
      // The doctor probes the API port; never let a test fall back to the real default port 3210.
      environment: { HOME: home, WORK_INTELLIGENCE_DB: path, WORK_INTELLIGENCE_PORT: "65533" },
      userServiceStatus: {
        supported: false,
        state: "unsupported",
        manager: null,
        enabled: false,
        running: false,
        configPath: join(root, "service.conf"),
        databasePath: path,
        backupDirectory: join(root, "backups"),
        logPath: join(root, "server.log"),
      },
      userServiceNode: null,
    });
    const finding = findings.find((item) => item.detail.includes(text));
    expect(finding?.severity).toBe("ok");
  });

  it("returns the count with a restore", () => {
    const { root, path } = database(3);
    const target = join(root, "restored.sqlite");
    expect(
      restoreFromBackup({ source: path, databasePath: target, upgradeAllowedAt: databaseName(target) }),
    ).toMatchObject({ status: "ok", foreignKeyViolations: 3 });
  });
});
