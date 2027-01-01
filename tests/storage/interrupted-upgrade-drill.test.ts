import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { inspectDatabase } from "../helpers/old-writer-barrier.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import {
  EXERCISED_MIGRATION,
  INTERRUPTED_UPGRADE_FROM,
  LAST_RELEASED_SCHEMA_VERSION,
  migrationsAfter,
  MIN_INTERRUPTED_UPGRADE_WAL_BYTES,
} from "../helpers/schema-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// The interruption drills (migration-interruption, upgrade-space, upgrade-kill-process, database-initialization and the
// desktop smoke) are only as strong as the upgrade they interrupt. These checks fail when a change of the starting
// version, or a later migration, leaves them drilling a small step instead of migration 57.
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("the interrupted-upgrade drill", () => {
  it("runs the exercised migration", () => {
    expect(migrationsAfter(INTERRUPTED_UPGRADE_FROM)).toContain(EXERCISED_MIGRATION);
    expect(migrationsAfter(LAST_RELEASED_SCHEMA_VERSION)).toContain(EXERCISED_MIGRATION);
  });

  it("refuses a version no migration has", () => {
    expect(() => migrationsAfter(INTERRUPTED_UPGRADE_FROM + 0.5)).toThrow(RangeError);
  });

  it("writes at least the WAL the full-disk and kill drills rely on", () => {
    const root = makeTemporaryDirectory("work-intelligence-drill-wal-");
    roots.push(root);
    const databasePath = join(root, "work-intelligence.sqlite");
    createOldSchemaDatabase(databasePath, join(root, "project"));
    const store = new WorkIntelligenceStore(databasePath, { backup: { directory: join(root, "backups") } });
    try {
      // Read while the upgrading connection is still open: closing it checkpoints and removes the WAL.
      const wal = statSync(`${databasePath}-wal`).size;
      expect(wal).toBeGreaterThanOrEqual(MIN_INTERRUPTED_UPGRADE_WAL_BYTES);
    } finally {
      store.close();
    }
  });

  it("rewinds a file with data to the last release's schema, which upgrades to the latest", () => {
    const root = makeTemporaryDirectory("work-intelligence-drill-release-");
    roots.push(root);
    const databasePath = join(root, "work-intelligence.sqlite");
    createOldSchemaDatabase(databasePath, join(root, "project"), LAST_RELEASED_SCHEMA_VERSION);
    expect(inspectDatabase(databasePath).highestMigration).toBe(LAST_RELEASED_SCHEMA_VERSION);
    new WorkIntelligenceStore(databasePath, { backup: { directory: join(root, "backups") } }).close();
    expect(inspectDatabase(databasePath)).toMatchObject({ integrity: "ok", highestMigration: LATEST_SCHEMA_VERSION });
  });
});
