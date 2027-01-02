import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openSnapshotFingerprints } from "../../packages/storage/src/outstanding-cleanup-service.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copyOf17Database, hashOutcomes, TIME_HASH_FACTS } from "../helpers/time-hash-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { EXERCISED_MIGRATION, INTERRUPTED_UPGRADE_FROM } from "../helpers/schema-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * A read that runs while an upgrade is under way names only columns the database has at that step. Migration 57 reads
 * the open cleanup snapshots' fingerprints (`openSnapshotFingerprints`) on schema 56 and carries them after its own SQL;
 * the Session read it used, `sessionColumns`, lists every column of the latest schema, so the first migration to add a
 * Session column made every upgrade from schema 56 or earlier fail with `no such column`, whatever the data held.
 */

/** A Session column a later migration adds, appended to every `sessionColumns` select list while it is set. */
const later = vi.hoisted(() => ({ column: undefined as string | undefined }));

vi.mock("../../packages/storage/src/session-repository.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/storage/src/session-repository.js")>();
  return {
    ...original,
    sessionColumns: (alias: string, key: readonly string[] = []) =>
      original.sessionColumns(alias, later.column ? [...key, later.column] : key),
  };
});

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  later.column = undefined;
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

describe("the reads an upgrade makes before its schema is whole", () => {
  // The real 1.7.28 file: an open cleanup request whose snapshot fingerprints migration 57 has to carry.
  it("name no Session column a later migration adds, upgrading the schema 46 sample of 1.7.28", () => {
    const copy = copyOf17Database();
    later.column = "column_of_a_later_migration";
    const store = new WorkIntelligenceStore(copy.databasePath, { backup: { directory: join(copy.directory, "b") } });
    later.column = undefined;
    stores.push(store);
    // The reminders 1.7 hid show again: a choice of that release is not read.
    expect(hashOutcomes(store)).toEqual({
      visibleKinds: TIME_HASH_FACTS.hiddenKinds,
      cleanupStale: [false],
      reviewStates: ["decision: open", "knowledge: open"],
    });
  });

  // The snapshot read on the schema of every step the upgrade passes through, from the one migration 57 reads on.
  it("read the open snapshots on the schema of every version from 56 to the latest", () => {
    const directory = makeTemporaryDirectory("work-intelligence-time-reads-");
    directories.push(directory);
    const root = join(directory, "orchard");
    mkdirSync(root);
    const store = new WorkIntelligenceStore(join(directory, "work.sqlite"), {
      backup: { directory: join(directory, "backups") },
    });
    stores.push(store);
    const project = store.addProject("Orchard", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "reads-source",
      title: "Fictional source",
      summary: "Fictional work with an open item.",
      completedAt: "2026-01-01T00:00:00.000Z",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Fictional open item"] },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    const created = store.createOutstandingCleanupRequest({ projectId: project.id, idempotencyKey: "reads-cleanup" });
    if (created.outcome !== "outstanding_cleanup_request_created") throw new Error("Expected a cleanup request.");

    const db = handle(store);
    const read = () => [...openSnapshotFingerprints(db).values()];
    const latest = read();
    expect(latest).toHaveLength(1);
    expect(latest[0]!.stored).toBe(latest[0]!.current);
    expect(INTERRUPTED_UPGRADE_FROM).toBe(EXERCISED_MIGRATION - 1);
    for (let version = LATEST_SCHEMA_VERSION - 1; version >= INTERRUPTED_UPGRADE_FROM; version -= 1) {
      undoMigrationsAfter(db, version);
      // The same fingerprints at every step: the columns they cover are in every schema the read runs on.
      expect(read(), `schema ${version}`).toEqual(latest);
    }
  });
});
