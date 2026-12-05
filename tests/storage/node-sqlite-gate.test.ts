import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MINIMUM_NODE_VERSION } from "../../packages/shared/src/index.js";
import { repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import { DatabaseInitializationError, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

// Stands in for a node:sqlite older than 24.7.0, which throws `column index out of range` on `?NNN`.
const runtime = vi.hoisted(() => ({ bindsPositionalParameters: true }));

vi.mock("@work-intelligence/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/shared/src/index.js")>()),
  bindsPositionalParameters: () => runtime.bindsPositionalParameters,
}));

const directories: string[] = [];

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
  runtime.bindsPositionalParameters = true;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("Node.js minimum gate at database open", () => {
  it("refuses to open a new database before migrating it", () => {
    runtime.bindsPositionalParameters = false;
    const path = databasePath();

    expectGateError(() => new WorkIntelligenceStore(path));
    runtime.bindsPositionalParameters = true;
    const store = new WorkIntelligenceStore(path);
    // The refused open wrote no schema, so a supported Node.js later initializes the file from scratch.
    expect(store.listProjects()).toEqual([]);
    store.close();
  });

  it("refuses an existing database in every open mode and in the stored-time repair", () => {
    const path = databasePath();
    new WorkIntelligenceStore(path).close();
    runtime.bindsPositionalParameters = false;

    expectGateError(() => new WorkIntelligenceStore(path));
    expectGateError(() => new WorkIntelligenceStore(path, { mode: "existing", expectedSchemaVersion: 1 }));
    expectGateError(() => new WorkIntelligenceStore(path, { mode: "read-only", expectedSchemaVersion: 1 }));
    expectGateError(() => repairStoredTimes({ databasePath: path }));
    expect(existsSync(path)).toBe(true);
  });
});
