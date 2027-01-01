/*
 * Two places the rows of `write-retry-contract.ts` do not reach: a rule confirmed without a key, where the
 * `it.fails` says what would hold if a resend met the contract, and the read that completes a request.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { watchWrites } from "../helpers/write-faults.js";
import { expectOutcome, recorded, session, type World } from "../helpers/write-retry-flows.js";
import { confirmedByReview } from "../helpers/write-retry-flows-reviews.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

let world: World;

beforeEach(() => {
  const directory = makeTemporaryDirectory("work-intelligence-write-retry-gaps-");
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const { id: projectId } = store.addProject("Fictional orchard", root);
  store.updateProject(projectId, { status: "tracked" });
  // As the app's sweep leaves them: a verdict is refused while they have never been built.
  buildProjections(store);
  world = { store, root, projectId, directory };
});

afterEach(() => {
  world.store.close();
  rmSync(world.directory, { recursive: true, force: true });
});

describe("a rule confirmed without a key, sent again", () => {
  const confirm = (knowledgeId: string) =>
    expectOutcome(
      world.store.updateKnowledge({ projectRoot: world.root, knowledgeId, confirm: true }, "agent"),
      "knowledge_updated",
    );

  const confirmations = (knowledgeId: string) =>
    (
      world.store.databaseHandle
        .prepare("SELECT COUNT(*) AS n FROM knowledge_feedback WHERE knowledge_id = ? AND kind = 'manual_confirm'")
        .get(knowledgeId) as { n: number }
    ).n;

  /** `withdrawConfirmation` of the first confirmation, after it was made and sent `times` times. */
  const withdrawnAfter = (times: number) => {
    const knowledgeId = recorded(world, `sent-${times}`);
    const since = new Date().toISOString();
    for (let send = 0; send < times; send += 1) confirm(knowledgeId);
    const service = Reflect.get(world.store, "knowledgeService") as KnowledgeService;
    return service.withdrawConfirmation(world.projectId, knowledgeId, since)?.withdrawn;
  };

  it("stores a second confirmation", () => {
    const knowledgeId = recorded(world, "twice");
    confirm(knowledgeId);
    confirm(knowledgeId);
    expect(confirmations(knowledgeId)).toBe(2);
  });

  it("withdraws a confirmation sent once", () => {
    expect(withdrawnAfter(1)).toBe(true);
  });

  // The second send counts as a later confirmation, which stands. No store method withdraws a confirmation made by
  // `updateKnowledge` alone, so today only a caller of the service sees this.
  it.fails("withdraws a confirmation sent twice, as one sent once", () => {
    expect(withdrawnAfter(2)).toBe(true);
  });

  it("does not keep an Agent's confirmation from being overturned when the review's verdicts are sent again", () => {
    const { knowledgeId, requestId, sent, revision } = confirmedByReview(world);
    const resent = world.store.submitAgentReviewVerdicts({
      requestId,
      idempotencyKey: "verdicts",
      verdicts: [sent],
    });
    expect(resent).toMatchObject({ duplicate: true });
    expect(
      world.store.overturnAgentReview({
        projectRoot: world.root,
        itemKind: "knowledge",
        itemId: knowledgeId,
        expectedRequestId: requestId,
        expectedKnowledgeRevision: revision,
      }),
    ).toMatchObject({ reviewedKnowledge: { action: "confirmation_withdrawn" } });
  });
});

describe("the read of a metadata backfill request that has nothing left to fill", () => {
  /** The request's read with its second transaction failing, and the database before it. */
  const readCutOff = () => {
    session(world, "bare", 1, { changedFiles: [] });
    const db = world.store.databaseHandle;
    db.exec("UPDATE sessions SET verification_json = NULL, changed_files_json = '[]'");
    const { request } = expectOutcome(
      world.store.createMetadataBackfillRequest({ projectId: world.projectId }),
      "metadata_backfill_request",
    );
    db.exec(`UPDATE sessions SET verification_json = '{"status":"passed"}', changed_files_json = '["src/a.ts"]'`);
    const before = fingerprintConnection(db);
    const statusOf = () =>
      (db.prepare("SELECT status FROM metadata_backfill_requests WHERE id = ?").get(request.id) as { status: string })
        .status;
    // BEGIN, the claim, the mark of activity, then the completion: all one transaction.
    watchWrites(db, 5);
    expect(() => world.store.getMetadataBackfillContext({ requestId: request.id })).toThrow("synthetic");
    return { db, before, statusOf, read: () => world.store.getMetadataBackfillContext({ requestId: request.id }) };
  };

  it("leaves the database as before when it is refused", () => {
    const { db, before } = readCutOff();
    expect(fingerprintConnection(db)).toEqual(before);
  });

  it("completes the request when it is sent again", () => {
    const { statusOf, read } = readCutOff();
    expect(statusOf()).toBe("pending");
    read();
    expect(statusOf()).toBe("completed");
  });
});
