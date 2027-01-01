import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Gate L-g1: a maintenance command's schema verdict (`assertSchemaVersionSupported`) is given under the exclusive lock,
// so no upgrade can land between the verdict and the command's writes. Told by order, not timing: when the verdict
// reads the applied versions, the connection is already in exclusive locking mode and holds the lock, so another
// connection cannot even read the file.
interface VerdictMoment {
  readonly lockingMode: string;
  readonly otherReader: "read" | "busy";
}

const moments: VerdictMoment[] = [];
let databasePathUnderTest: string | undefined;

vi.mock("../../packages/storage/src/schema-migrations.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/storage/src/schema-migrations.js")>();
  return {
    ...original,
    getAppliedSchemaVersions: (db: DatabaseSync) => {
      if (databasePathUnderTest) {
        const row = db.prepare("PRAGMA locking_mode").get() as { locking_mode: string };
        const other = new DatabaseSync(databasePathUnderTest, { readOnly: true });
        let otherReader: VerdictMoment["otherReader"];
        try {
          other.prepare("SELECT count(*) FROM sqlite_master").get();
          otherReader = "read";
        } catch (error) {
          if (!/database is locked/.test(String(error))) throw error;
          otherReader = "busy";
        } finally {
          other.close();
        }
        moments.push({ lockingMode: row.locking_mode.toLowerCase(), otherReader });
      }
      return original.getAppliedSchemaVersions(db);
    },
  };
});

const { acquireMaintenanceLock } = await import("../../packages/storage/src/database-initialization.js");
const { openDatabaseConnection } = await import("../../packages/storage/src/database-connection.js");
const { WorkIntelligenceStore } = await import("../../packages/storage/src/store.js");

const tempDirs: string[] = [];

afterEach(() => {
  databasePathUnderTest = undefined;
  moments.splice(0);
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

it("gives a maintenance command's schema verdict under the exclusive lock it writes under", () => {
  const root = makeTemporaryDirectory("work-intelligence-maintenance-order-");
  tempDirs.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  new WorkIntelligenceStore(databasePath).close();
  const db = openDatabaseConnection(databasePath);
  try {
    databasePathUnderTest = databasePath;
    acquireMaintenanceLock(db, (error) => (error instanceof Error ? error : new Error(String(error))));
    databasePathUnderTest = undefined;
  } finally {
    db.close();
  }

  expect(moments).toEqual([{ lockingMode: "exclusive", otherReader: "busy" }]);
});
