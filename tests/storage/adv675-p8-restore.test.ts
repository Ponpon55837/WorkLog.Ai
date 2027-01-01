// rt-675e L-1: a version read before a restore does not write after it. A Session's `writeRevision` is
// hash(database_id).change_seq; a restore gives the database a new id, so a row that comes back with the counter it
// had when an editor read it is still another version. Without the database identity in the comparison, an editor
// that read before the restore would save over text it never saw. Synthetic data only.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { backupDatabase, restoreDatabase } from "../../packages/storage/src/backup.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { initializeStaging } from "../helpers/restore-world.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const roots: string[] = [];
const stores: WorkIntelligenceStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const open = (path: string): WorkIntelligenceStore => {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return store;
};
const close = (store: WorkIntelligenceStore): void => {
  stores.splice(stores.indexOf(store), 1);
  store.close();
};

it("after backup, write and restore, a save or a selection against the version read before the restore is refused", () => {
  const root = makeTemporaryDirectory("adv675-p8-restore-");
  roots.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const backupDirectory = join(root, "backups");
  let store = open(databasePath);
  const project = store.addProject("Restore", join(root, "project"));
  store.updateProject(project.id, { status: "tracked" });
  const made = store.finalizeSession({
    projectRoot: join(root, "project"),
    idempotencyKey: "restore",
    title: "Restore",
    summary: "Kept <private>synthetic phrase kilo-0042</private> here.",
    completedAt: "2031-03-01T00:00:00.000Z",
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
  } as never) as Any;
  const sessionId = made.session.id as string;
  const read = () => store.getSessionById(sessionId) as Any;
  const seqOf = (version: string) => version.split(".").pop();
  // The editor reads: this is the version it will save against.
  const before = read().writeRevision as string;
  const db = new DatabaseSync(databasePath);
  const backup = backupDatabase(db, databasePath, { directory: backupDirectory }).created;
  db.close();
  // Another write, then the backup is restored: the row is back at the counter the editor read.
  const moved = store.updateSessionSummary({
    sessionId,
    idempotencyKey: "later",
    summary: "Later text.",
  } as never) as Any;
  expect(moved.outcome).toBe("summary_updated");
  expect(read().writeRevision).not.toBe(before);
  close(store);
  restoreDatabase({
    source: join(backupDirectory, backup.fileName),
    databasePath,
    upgradeAllowedAt: databaseName(databasePath),
    backup: { directory: backupDirectory },
    initializeStaging,
  });
  store = open(databasePath);
  const after = read().writeRevision as string;
  expect(seqOf(after)).toBe(seqOf(before));
  expect(after).not.toBe(before);
  const stored = JSON.stringify(read());

  const save = (store as Any).saveSessionEdits(
    {
      sessionId,
      idempotencyKey: "stale-save",
      baseVersion: before,
      title: "Saved over",
    },
    "web",
  ) as Any;
  expect(save.outcome).toBe("session_edits_stale");
  expect(save.currentVersion).toBe(after);
  const text = "Replaced <private>x</private>.";
  const selection = store.updateSessionSummary({
    sessionId,
    idempotencyKey: "stale-selection",
    mode: "replace",
    summary: text,
    privateSelection: { baseVersion: before, blocks: [{ start: 9, end: text.length - 1 }] },
  } as never) as Any;
  expect(selection).toMatchObject({ outcome: "private_selection_rejected", reason: "stale_version" });
  expect(JSON.stringify(read())).toBe(stored);
  // Read again and the same keys write.
  const again = (store as Any).saveSessionEdits(
    {
      sessionId,
      idempotencyKey: "stale-save",
      baseVersion: after,
      title: "Saved",
    },
    "web",
  ) as Any;
  expect(again.outcome).toBe("session_edits_saved");
});
