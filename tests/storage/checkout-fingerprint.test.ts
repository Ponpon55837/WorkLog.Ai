import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openSnapshotFingerprints } from "../../packages/storage/src/outstanding-cleanup-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * The cleanup review's source fingerprint covers `checkout` only for a Session that has one (migration 68, A-U6): a
 * snapshot taken before the column existed is not stale for a Session that still has none, and a Session whose source
 * changes with its commit and branch unchanged is stale, because the evidence level a reviewer saw changed.
 */

const OID = "c".repeat(40);
const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open() {
  const directory = makeTemporaryDirectory("work-intelligence-checkout-fingerprint-");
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
    idempotencyKey: "fingerprint-source",
    title: "Fictional source",
    summary: "Fictional work with an open item.",
    completedAt: "2026-01-01T00:00:00.000Z",
    git: { branch: "main", commitSha: OID },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Fictional open item"] },
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  const created = store.createOutstandingCleanupRequest({
    projectId: project.id,
    idempotencyKey: "fingerprint-cleanup",
  });
  if (created.outcome !== "outstanding_cleanup_request_created") throw new Error("Expected a cleanup request.");
  const db = (store as unknown as { db: DatabaseSync }).db;
  return { db, sessionId: finalized.session.id, read: () => [...openSnapshotFingerprints(db).values()] };
}

describe("the cleanup fingerprint and sessions.checkout", () => {
  it("is the fingerprint of before the column for a Session without a source", () => {
    const { read } = open();
    const [only] = read();
    expect(only!.stored).toBe(only!.current);
  });

  it("makes a snapshot stale when only the source changes, and current again when it is NULL again", () => {
    const { db, sessionId, read } = open();
    db.prepare("UPDATE sessions SET checkout = 'main' WHERE id = ?").run(sessionId);
    expect(read()[0]!.current).not.toBe(read()[0]!.stored);
    db.prepare("UPDATE sessions SET checkout = 'linked:wt' WHERE id = ?").run(sessionId);
    const linked = read()[0]!.current;
    db.prepare("UPDATE sessions SET checkout = 'main' WHERE id = ?").run(sessionId);
    expect(read()[0]!.current).not.toBe(linked);
    db.prepare("UPDATE sessions SET checkout = NULL WHERE id = ?").run(sessionId);
    expect(read()[0]!.current).toBe(read()[0]!.stored);
  });
});
