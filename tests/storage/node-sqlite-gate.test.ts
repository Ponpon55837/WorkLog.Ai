import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MINIMUM_NODE_VERSION } from "../../packages/shared/src/index.js";
import { repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import { DatabaseInitializationError, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const RUNNING_NODE_VERSION = process.versions.node;
const directories: string[] = [];

/** The gate reads `process.versions.node`, so a supported Node.js stands in for an older one by overriding it. */
function runAs(version: string): void {
  Object.defineProperty(process.versions, "node", { value: version, configurable: true, enumerable: true });
}

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), "wi-node-gate-"));
  directories.push(directory);
  return join(directory, "synthetic.sqlite");
}

function expectGateError(open: () => unknown): void {
  let thrown: unknown;
  try {
    open();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DatabaseInitializationError);
  expect(thrown).toMatchObject({ code: "NODE_SQLITE_UNSUPPORTED" });
  expect((thrown as Error).message).toContain(`Node.js ${MINIMUM_NODE_VERSION} 以上`);
}

afterEach(() => {
  runAs(RUNNING_NODE_VERSION);
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("Node.js minimum gate at database open", () => {
  it("refuses to open a new database before migrating it", () => {
    runAs("24.22.2");
    const path = databasePath();

    expectGateError(() => new WorkIntelligenceStore(path));
    runAs(MINIMUM_NODE_VERSION);
    const store = new WorkIntelligenceStore(path);
    // The refused open wrote no schema, so a supported Node.js later initializes the file from scratch.
    expect(store.listProjects()).toEqual([]);
    store.close();
  });

  // 24.14.0 binds `?NNN` and opened the database before 1.8; 24.22.2 is the last release below the minimum.
  it.each(["24.14.0", "24.22.2", "v24.6.0"])(
    "refuses Node.js %s in every open mode and in the stored-time repair",
    (version) => {
      const path = databasePath();
      new WorkIntelligenceStore(path).close();
      runAs(version);

      expectGateError(() => new WorkIntelligenceStore(path));
      expectGateError(() => new WorkIntelligenceStore(path, { mode: "existing", expectedSchemaVersion: 1 }));
      expectGateError(() => new WorkIntelligenceStore(path, { mode: "read-only", expectedSchemaVersion: 1 }));
      expectGateError(() => repairStoredTimes({ databasePath: path }));
      expect(existsSync(path)).toBe(true);
    },
  );

  it.each([MINIMUM_NODE_VERSION, "24.23.0", "26.14.0"])("opens on Node.js %s", (version) => {
    const path = databasePath();
    runAs(version);
    const store = new WorkIntelligenceStore(path);
    expect(store.listProjects()).toEqual([]);
    store.close();
  });
});
