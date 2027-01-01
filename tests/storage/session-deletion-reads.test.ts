import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observeReads } from "../helpers/observe-reads.js";
import { useSequentialIds } from "../helpers/sequential-ids.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// 10 and 1,000 unrelated proposals: the deleted Session's evidence reads the same keys in both (useSequentialIds).
useSequentialIds();

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open(path: string): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

function finalize(store: WorkIntelligenceStore, root: string, key: string, nextSteps: string[] = []): string {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Synthetic ${key}`,
    summary: `Synthetic summary for ${key}.`,
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(`Expected finalized, received ${result.outcome}.`);
  return result.session.id;
}

/**
 * A database file with a voided Session to delete, and another Session whose outstanding item later cleanup proposals
 * are about and cite. Copies of one file share every ID, so two copies differ only by what is added to each.
 */
function deletionFile() {
  const directory = makeTemporaryDirectory("work-intelligence-session-delete-reads-");
  directories.push(directory);
  const root = join(directory, "workspace");
  mkdirSync(root);
  const path = join(directory, "base.db");
  const { store, db } = open(path);
  const project = store.addProject("Deletion reads", root);
  store.updateProject(project.id, { status: "tracked" });
  const other = finalize(store, root, "other", ["Synthetic item cleaned up."]);
  const voided = finalize(store, root, "voided");
  store.setSessionVoid({ sessionId: voided, voided: true, reason: "Recorded as a test." });
  const item = db.prepare("SELECT id, updated_at FROM outstanding_items WHERE source_session_id = ?").get(other) as {
    id: string;
    updated_at: string;
  };
  store.close();
  stores.splice(stores.indexOf(store), 1);
  return { directory, path, projectId: project.id, other, voided, item };
}

/**
 * A copy of `file` with `count` completed cleanup requests, each with one accepted proposal about the other Session's
 * item that cites the other Session: proposals and evidence that have nothing to do with the voided Session.
 */
function withProposals(file: ReturnType<typeof deletionFile>, count: number) {
  const path = join(file.directory, `proposals-${count}.db`);
  copyFileSync(file.path, path);
  const opened = open(path);
  const at = "2026-10-01T00:00:00.000Z";
  const statements = [
    `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
     VALUES ('r-' || ?1, ?2, 'k-' || ?1, 'completed', ?3, ?3, 1)`,
    `INSERT INTO outstanding_cleanup_submissions (id, request_id, project_id, idempotency_key, payload_hash, created_at)
     VALUES ('s-' || ?1, 'r-' || ?1, ?2, 'k', 'hash', ?3)`,
    `INSERT INTO outstanding_cleanup_request_items (id, request_id, project_id, item_id, source_session_id, position, text,
       item_updated_at, source_updated_at, source_fingerprint, source_completed_at)
     VALUES ('i-' || ?1, 'r-' || ?1, ?2, ?4, ?5, 0, 'Synthetic item.', ?6, ?3, 'fp', ?3)`,
    `INSERT INTO outstanding_cleanup_proposals (id, request_id, project_id, request_item_id, submission_id, target_status,
       reason, review_status, created_at, decided_at)
     VALUES ('p-' || ?1, 'r-' || ?1, ?2, 'i-' || ?1, 's-' || ?1, 'completed', 'Synthetic reason.', 'accepted', ?3, ?3)`,
    `INSERT INTO outstanding_cleanup_proposal_evidence (id, proposal_id, project_id, session_id, session_updated_at,
       session_fingerprint, session_completed_at)
     VALUES ('e-' || ?1, 'p-' || ?1, ?2, ?5, ?3, 'fp', ?3)`,
  ].map((sql) => opened.db.prepare(sql));
  const values = [file.projectId, at, file.item.id, file.other, file.item.updated_at];
  for (let index = 0; index < count; index += 1)
    for (const statement of statements) {
      // Each statement binds the first values up to the highest it names.
      const used = Math.max(...[...statement.sourceSQL.matchAll(/\?(\d)/g)].map((match) => Number(match[1])));
      statement.run(String(index), ...values.slice(0, used - 1));
    }
  return opened;
}

/** The voided Session's deletion on a copy with `count` unrelated proposals: its pending-cleanup check's reads. */
function checkReads(file: ReturnType<typeof deletionFile>, count: number) {
  const { store, db } = withProposals(file, count);
  const { result, reads } = observeReads(db, () => store.deleteSession(file.voided));
  expect(result).toMatchObject({ outcome: "session_deleted", sessionId: file.voided });
  // The other Session's evidence stays: the cascade removed only the deleted Session's rows.
  expect((db.prepare("SELECT COUNT(*) AS n FROM outstanding_cleanup_proposal_evidence").get() as { n: number }).n).toBe(
    count,
  );
  return reads.filter((read) => /outstanding_cleanup_proposal_evidence/.test(read.sql));
}

describe("deleting a Session reads the cleanup evidence that cites it, not every proposal", () => {
  it("seeks the evidence's Session key for the check and for the cascade", () => {
    const file = deletionFile();
    const reads = checkReads(file, 10);
    // Checked before the backup and again inside the transaction.
    expect(reads).toHaveLength(2);
    for (const read of reads) {
      expect(read.plan).toMatch(
        /^SEARCH e USING (COVERING )?INDEX idx_outstanding_cleanup_evidence_session \(session_id=\? AND project_id=\?\)$/m,
      );
      expect(read.plan).not.toMatch(/\bSCAN\b/);
    }
    // The foreign key's cascade on the Session's evidence seeks the same index.
    const { db } = open(file.path);
    const plan = (db.prepare("EXPLAIN QUERY PLAN DELETE FROM sessions WHERE id = ?").all("x") as { detail: string }[])
      .map((row) => row.detail)
      .join("\n");
    expect(plan).toMatch(
      /SEARCH outstanding_cleanup_proposal_evidence USING COVERING INDEX idx_outstanding_cleanup_evidence_session/,
    );
    expect(plan).not.toMatch(/SCAN outstanding_cleanup_proposal_evidence/);
  });

  // O(the deleted Session's evidence): proposals that do not cite it are not in the range the check reads.
  it.runIf(vmStepsAvailable())("takes the same steps behind 10 and 1,000 unrelated proposals", () => {
    const file = deletionFile();
    const few = checkReads(file, 10).map(({ sql, rows, vmSteps }) => ({ sql, rows, vmSteps }));
    const many = checkReads(file, 1_000).map(({ sql, rows, vmSteps }) => ({ sql, rows, vmSteps }));
    expect(few).toHaveLength(2);
    expect(many).toEqual(few);
  });
});
