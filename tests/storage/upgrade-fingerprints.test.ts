import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_REVIEW_ITEM_KINDS, ATTENTION_KINDS, type AttentionKind } from "../../packages/core/src/index.js";
import { applySchemaMigrations, LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { STORED_TIME_HASHES } from "../../packages/storage/src/stored-time-hashes.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

/*
 * Migration 57 respells stored times without changing the instants (B32). Three stored hashes are taken over time text:
 * an Attention preference's `source_revision` (it applies only while equal to the item's current revision), a cleanup
 * snapshot's `source_fingerprint` and an Agent review item's `fingerprint` (the item is stale once it differs). A
 * respelled source must keep all three current (B32 round 3, item 8).
 */

/** A column the Attention revisions also read while set, standing for a later migration's (B32 round 7, M-1). */
const hashReads = vi.hoisted(() => ({ column: undefined as string | undefined, failed: 0 }));

vi.mock("../../packages/storage/src/attention-service.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/storage/src/attention-service.js")>();
  class AttentionService extends original.AttentionService {
    public override currentRevisions(kind: AttentionKind, projectId: string): Map<string, string> {
      if (hashReads.column) {
        const db = (this as unknown as { db: DatabaseSync }).db;
        try {
          db.prepare(`SELECT ${hashReads.column} FROM schema_migrations LIMIT 1`).all();
        } catch (error) {
          hashReads.failed += 1;
          throw error;
        }
      }
      return super.currentRevisions(kind, projectId);
    }
  }
  return { ...original, AttentionService };
});

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];
const OFFSET_SPELLING = "2026-01-01T08:00:00+08:00";

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open(path: string, backups: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path, { backup: { directory: backups } });
  stores.push(store);
  return store;
}

function close(store: WorkIntelligenceStore): void {
  stores.splice(stores.indexOf(store), 1);
  store.close();
}

const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

/** A tracked project whose one Session leaves an open item, a pending decision and missing metadata. */
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "wi-upgrade-fingerprints-"));
  directories.push(directory);
  const root = join(directory, "orchard");
  mkdirSync(root);
  const path = join(directory, "work.sqlite");
  const backups = join(directory, "backups");
  const store = open(path, backups);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "fingerprint-source",
    title: "Fictional source",
    summary: "Fictional work with an open item.",
    completedAt: "2026-01-01T00:00:00.000Z",
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: "Fictional autonomous decision", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: ["Fictional open item"],
    },
  });
  if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  return { path, backups, store, projectId: project.id, sessionId: result.session.id };
}

/** As a 1.7 writer could have stored it: the same instant with an offset, before the hashes are taken. */
function respellAsSeventeen(store: WorkIntelligenceStore, sessionId: string): void {
  const db = handle(store);
  // 1.7 had no instant triggers: the snapshot it takes copies the offset spelling too.
  const triggers = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_%'")
    .all() as Array<{ name: string }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER ${name}`);
  db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(OFFSET_SPELLING, sessionId);
}

function upgradeFrom56(here: ReturnType<typeof fixture>, store: WorkIntelligenceStore): WorkIntelligenceStore {
  undoMigrationsAfter(handle(store), 56);
  close(store);
  const upgraded = open(here.path, here.backups);
  expect(handle(upgraded).prepare("SELECT completed_at FROM sessions WHERE id = ?").get(here.sessionId)).toEqual({
    completed_at: "2026-01-01T00:00:00.000Z",
  });
  return upgraded;
}

/** A schema 56 file whose outstanding item is hidden over a Session time 1.7 spelled with an offset; closed. */
function hiddenOutstanding() {
  const here = fixture();
  respellAsSeventeen(here.store, here.sessionId);
  const attention = here.store.getAttention();
  if (attention.outcome !== "attention") throw new Error("Expected Attention.");
  const item = attention.items.find((candidate) => candidate.kind === "outstanding");
  if (!item) throw new Error("Expected an outstanding item.");
  const hidden = here.store.updateAttentionPreference({
    projectId: here.projectId,
    kind: "outstanding",
    sourceId: item.sourceId,
    sourceRevision: item.sourceRevision,
    expectedRevision: 0,
    action: "hide",
  });
  expect(hidden.outcome).toBe("attention_preference");
  undoMigrationsAfter(handle(here.store), 56);
  close(here.store);
  return here;
}

describe("hashes over stored time text across migration 57 (B32 round 3, item 8)", () => {
  it("keeps a hidden or snoozed Attention item hidden when its source time was respelled", () => {
    const here = fixture();
    respellAsSeventeen(here.store, here.sessionId);
    const before = here.store.getAttention();
    if (before.outcome !== "attention") throw new Error("Expected Attention.");
    const kinds = ["decision", "outstanding", "metadata"] as const;
    for (const kind of kinds) {
      const item = before.items.find((candidate) => candidate.kind === kind);
      if (!item) throw new Error(`Expected a ${kind} item.`);
      const hidden = here.store.updateAttentionPreference({
        projectId: here.projectId,
        kind,
        sourceId: item.sourceId,
        sourceRevision: item.sourceRevision,
        expectedRevision: 0,
        action: kind === "metadata" ? "snooze" : "hide",
      });
      expect(hidden.outcome).toBe("attention_preference");
    }
    expect(before.items.filter((item) => (kinds as readonly string[]).includes(item.kind))).toHaveLength(3);
    // A preference already out of date before the upgrade stays so: only a current hash is carried.
    const db = handle(here.store);
    db.prepare(
      `INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, snoozed_until, revision, updated_at)
       VALUES ('outdated', ?, 'cleanup', 'gone', 'outdated-revision', 'hidden', NULL, 1, '2026-01-01T00:00:00.000Z')`,
    ).run(here.projectId);

    const upgraded = upgradeFrom56(here, here.store);
    const after = upgraded.getAttention();
    if (after.outcome !== "attention") throw new Error("Expected Attention.");
    expect(after.items.filter((item) => (kinds as readonly string[]).includes(item.kind))).toEqual([]);
    expect(after.suppressedCount).toBe(3);
    expect(
      handle(upgraded).prepare("SELECT source_revision FROM attention_preferences WHERE id = 'outdated'").get(),
    ).toEqual({ source_revision: "outdated-revision" });
  });

  // B32 round 6: the readers stubbed `getProjectById` as unavailable, and a catch-all stepped past the error, so no
  // hidden Knowledge item's revision was ever carried: one whose time was respelled came back after the upgrade.
  it("keeps a hidden Knowledge item hidden when its time was respelled", () => {
    const here = fixture();
    const root = (
      handle(here.store).prepare("SELECT root_path FROM projects WHERE id = ?").get(here.projectId) as {
        root_path: string;
      }
    ).root_path;
    const recorded = here.store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "doubted",
      kind: "gotcha",
      title: "Fictional doubted rule",
      body: "Fictional rule body.",
      appliesTo: ["src/fictional.ts"],
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const contradicting = here.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "doubting",
      title: "Fictional contradiction",
      summary: "Fictional work that contradicts the rule.",
      contradictedKnowledgeIds: [recorded.knowledge.id],
      // A later change to a file the rule applies to: its staleness is read, which names its project.
      changedFiles: ["src/fictional.ts"],
    });
    if (contradicting.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    respellAsSeventeen(here.store, here.sessionId);
    handle(here.store)
      .prepare("UPDATE knowledge SET updated_at = ? WHERE id = ?")
      .run(OFFSET_SPELLING, recorded.knowledge.id);
    const knowledgeItems = (store: WorkIntelligenceStore) => {
      const attention = store.getAttention({ kind: "knowledge" });
      if (attention.outcome !== "attention") throw new Error("Expected Attention.");
      return attention;
    };
    const item = knowledgeItems(here.store).items.find((candidate) => candidate.sourceId === recorded.knowledge.id);
    if (!item) throw new Error("Expected the doubted Knowledge in Attention.");
    const hidden = here.store.updateAttentionPreference({
      projectId: here.projectId,
      kind: "knowledge",
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: 0,
      action: "hide",
    });
    expect(hidden.outcome).toBe("attention_preference");

    const upgraded = upgradeFrom56(here, here.store);
    expect(
      handle(upgraded).prepare("SELECT updated_at FROM knowledge WHERE id = ?").get(recorded.knowledge.id),
    ).toEqual({ updated_at: "2026-01-01T00:00:00.000Z" });
    const after = knowledgeItems(upgraded);
    expect(after.items.map((candidate) => candidate.sourceId)).not.toContain(recorded.knowledge.id);
    expect(after.suppressedCount).toBe(1);
  });

  it("keeps an open cleanup snapshot current when its source Session's time was respelled", () => {
    const here = fixture();
    respellAsSeventeen(here.store, here.sessionId);
    const created = here.store.createOutstandingCleanupRequest({
      projectId: here.projectId,
      idempotencyKey: "cleanup",
    });
    if (created.outcome !== "outstanding_cleanup_request_created") throw new Error("Expected a cleanup request.");
    const read = (store: WorkIntelligenceStore) => {
      const context = store.getOutstandingCleanupContext({ requestId: created.request.id });
      if (context.outcome !== "outstanding_cleanup_context") throw new Error("Expected the snapshot.");
      return context.items.map((item) => ({ text: item.text, stale: item.stale }));
    };
    expect(read(here.store)).toEqual([{ text: "Fictional open item", stale: false }]);

    const upgraded = upgradeFrom56(here, here.store);
    expect(read(upgraded)).toEqual([{ text: "Fictional open item", stale: false }]);
  });

  // B32 round 7, M-2: a Knowledge record that names files reads its project for its staleness. The readers once could not,
  // and the error left every review item of the file uncarried: this Knowledge item turned stale, as would any other
  // item whose sources were respelled.
  it("keeps every open Agent review item open when its Knowledge's confirmation time was respelled", () => {
    const here = fixture();
    const root = (
      handle(here.store).prepare("SELECT root_path FROM projects WHERE id = ?").get(here.projectId) as {
        root_path: string;
      }
    ).root_path;
    const recorded = here.store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "rule",
      kind: "gotcha",
      title: "Fictional rule",
      body: "Fictional rule body.",
      appliesTo: ["src/fictional.ts"],
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const contradicting = here.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "contradicting",
      title: "Fictional contradiction",
      summary: "Fictional work that contradicts the rule.",
      contradictedKnowledgeIds: [recorded.knowledge.id],
      changedFiles: ["src/fictional.ts"],
    });
    if (contradicting.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    respellAsSeventeen(here.store, here.sessionId);
    handle(here.store)
      .prepare("UPDATE knowledge SET last_confirmed_at = ? WHERE id = ?")
      .run(OFFSET_SPELLING, recorded.knowledge.id);
    const requested = here.store.requestAgentReview({ projectRoot: root, idempotencyKey: "review" });
    if (requested.outcome !== "agent_review_request") throw new Error(`Expected a request, got ${requested.outcome}.`);
    const states = (store: WorkIntelligenceStore) => {
      const context = store.getAgentReviewContext({ requestId: requested.request.id });
      if (context.outcome !== "agent_review_context") throw new Error("Expected the context.");
      return context.items.map((item) => `${item.itemKind}: ${item.state}`).sort();
    };
    expect(states(here.store)).toEqual(["decision: open", "knowledge: open"]);

    const upgraded = upgradeFrom56(here, here.store);
    expect(
      handle(upgraded).prepare("SELECT last_confirmed_at FROM knowledge WHERE id = ?").get(recorded.knowledge.id),
    ).toEqual({ last_confirmed_at: "2026-01-01T00:00:00.000Z" });
    expect(states(upgraded)).toEqual(["decision: open", "knowledge: open"]);
  });

  // B32 round 8: an upgrade stops when a hash's SQL reads what schema 56 lacks, but only the kinds a test hides or holds
  // in review are read in development; for any other kind the gap first shows as an upgrade that fails on every start.
  // Every Attention kind is hidden and every Agent review item kind is held here, so a gap in any of them fails this test.
  it("carries a hidden item of every Attention kind and an open review item of every kind", () => {
    const here = fixture();
    const root = (
      handle(here.store).prepare("SELECT root_path FROM projects WHERE id = ?").get(here.projectId) as {
        root_path: string;
      }
    ).root_path;
    const recorded = here.store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "every-rule",
      kind: "gotcha",
      title: "Fictional doubted rule",
      body: "Fictional rule body.",
      appliesTo: ["src/fictional.ts"],
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const contradicting = here.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "every-contradiction",
      title: "Fictional contradiction",
      summary: "Fictional work that contradicts the rule.",
      contradictedKnowledgeIds: [recorded.knowledge.id],
      changedFiles: ["src/fictional.ts"],
    });
    if (contradicting.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    const candidates = here.store.requestKnowledgeCandidates(root);
    if (candidates.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
    const proposed = here.store.submitKnowledgeCandidates({
      requestId: candidates.request.id,
      candidates: [
        {
          sourceSessionId: here.sessionId,
          kind: "gotcha",
          title: "Fictional candidate",
          body: "Fictional candidate body.",
          appliesTo: ["src/other.ts"],
          rationale: "Fictional rationale.",
        },
      ],
    });
    if (proposed.outcome !== "knowledge_candidates_submitted") throw new Error("Expected a candidate.");
    expect(here.store.requestReportSynthesis({ projectRoot: root, period: "day", date: "2026-01-01" }).outcome).toBe(
      "report_synthesis_request",
    );
    expect(here.store.requestMetadataBackfill({ projectRoot: root }).outcome).toBe("metadata_backfill_request");
    expect(here.store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" }).outcome).toBe(
      "knowledge_page_update_requested",
    );
    // A page with content, whose own readers run too: a page never written stops before its cited Sessions are read.
    const read = here.store.getKnowledgePageContext({ projectRoot: root, slug: "architecture" });
    if (read.outcome !== "knowledge_page_context") throw new Error("Expected the page's context.");
    const saved = here.store.saveKnowledgePage({
      projectRoot: root,
      slug: "architecture",
      idempotencyKey: "every-page",
      reviewToken: read.reviewToken!,
      sections: [{ heading: "Orchard", content: "Fictional content.", sourceSessionIds: [here.sessionId] }],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Expected a saved page, got ${saved.outcome}.`);
    expect(here.store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" }).outcome).toBe(
      "knowledge_page_update_requested",
    );
    respellAsSeventeen(here.store, here.sessionId);

    const before = here.store.getAttention();
    if (before.outcome !== "attention") throw new Error("Expected Attention.");
    const hiddenKinds = new Set<AttentionKind>();
    for (const item of before.items) {
      if (hiddenKinds.has(item.kind)) continue;
      const hidden = here.store.updateAttentionPreference({
        projectId: here.projectId,
        kind: item.kind,
        sourceId: item.sourceId,
        sourceRevision: item.sourceRevision,
        expectedRevision: 0,
        action: "hide",
      });
      expect(hidden.outcome).toBe("attention_preference");
      hiddenKinds.add(item.kind);
    }
    // A new kind has to be hidden here too.
    expect([...hiddenKinds].sort()).toEqual([...ATTENTION_KINDS].sort());
    const review = here.store.requestAgentReview({ projectRoot: root, idempotencyKey: "every-review" });
    if (review.outcome !== "agent_review_request") throw new Error(`Expected a request, got ${review.outcome}.`);
    const states = (store: WorkIntelligenceStore) => {
      const context = store.getAgentReviewContext({ requestId: review.request.id });
      if (context.outcome !== "agent_review_context") throw new Error("Expected the context.");
      return context.items.map((item) => `${item.itemKind}: ${item.state}`).sort();
    };
    // A new review item kind has to be held here too (L-3, B32 round 9): the kinds come from the one list the schema's
    // CHECK is asserted to allow, not from a list written out here.
    const itemKindCheck = (
      handle(here.store)
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_review_request_items'")
        .get() as { sql: string }
    ).sql.match(/item_kind IN \(([^)]*)\)/)?.[1];
    expect(
      itemKindCheck
        ?.split(",")
        .map((kind) => kind.trim().replace(/'/g, ""))
        .sort(),
    ).toEqual([...AGENT_REVIEW_ITEM_KINDS].sort());
    const everyItemKindOpen = AGENT_REVIEW_ITEM_KINDS.map((kind) => `${kind}: open`).sort();
    expect(states(here.store)).toEqual(everyItemKindOpen);

    const upgraded = upgradeFrom56(here, here.store);
    // The upgrade ran every later migration too, so a merged migration that breaks a carried hash fails here.
    expect(handle(upgraded).prepare("SELECT max(version) AS v FROM schema_migrations").get()).toEqual({
      v: LATEST_SCHEMA_VERSION,
    });
    const after = upgraded.getAttention();
    if (after.outcome !== "attention") throw new Error("Expected Attention.");
    expect(after.items.filter((item) => hiddenKinds.has(item.kind))).toEqual([]);
    expect(after.suppressedCount).toBe(ATTENTION_KINDS.length);
    expect(states(upgraded)).toEqual(everyItemKindOpen);
  });

  // M-1 (B32 round 7): the hashes are computed by this build's services, whose SQL is written for the latest schema, but
  // migration 57 reads them on schema 56. A missing column was stepped past, so a column that a later migration adds and
  // a hash reads made every hidden item of that kind come back without a word. No error is stepped past now: such a read
  // stops the upgrade, here and in development. `schema_migrations.report`, which migration 57 itself adds, stands for
  // the later migration's column; a name no schema has stands for a hash SQL that names a column wrongly.
  for (const column of ["report", "renamed_report"]) {
    it(`stops the upgrade when a hash reads a column schema 56 lacks (${column})`, () => {
      const here = hiddenOutstanding();
      // Two snapshots an earlier upgrade kept. An upgrade that rolls back removes nothing, and starts that fail every time
      // use the one backup the first of them wrote (#676).
      const earlier = [
        "work-pre-migration-v46-20250101T000000Z.sqlite",
        "work-pre-migration-v56-20250201T000000Z.sqlite",
      ];
      mkdirSync(here.backups, { recursive: true });
      for (const name of earlier) writeFileSync(join(here.backups, name), "earlier snapshot");
      hashReads.column = column;
      try {
        for (let start = 0; start < 3; start += 1) {
          expect(() => open(here.path, here.backups)).toThrow(
            expect.objectContaining({ code: "DATABASE_MIGRATION_FAILED" }),
          );
        }
        expect(hashReads.failed).toBeGreaterThan(0);
      } finally {
        hashReads.column = undefined;
      }
      const kept = readdirSync(here.backups);
      expect(kept).toEqual(expect.arrayContaining(earlier));
      expect(kept).toHaveLength(earlier.length + 1);
      const db = new DatabaseSync(here.path);
      try {
        expect(db.prepare("SELECT max(version) AS v FROM schema_migrations").get()).toEqual({ v: 56 });
        expect(db.prepare("SELECT completed_at FROM sessions WHERE id = ?").get(here.sessionId)).toEqual({
          completed_at: OFFSET_SPELLING,
        });
      } finally {
        db.close();
      }
    });
  }

  // S-g (B32 round 6): the hash reads run inside the upgrade's transaction and stepped past every error. SQLite rolls a
  // whole transaction back on SQLITE_FULL, IOERR or NOMEM in a read (a sort spilling to a full temporary folder), so the
  // rest of the upgrade ran in autocommit and the file was left half schema 56, half 57. A read that fails once (here an
  // SQL function that throws) has to end the upgrade with nothing written.
  it("rolls the whole upgrade back when reading a hash fails", () => {
    const here = fixture();
    respellAsSeventeen(here.store, here.sessionId);
    const attention = here.store.getAttention();
    if (attention.outcome !== "attention") throw new Error("Expected Attention.");
    const item = attention.items.find((candidate) => candidate.kind === "outstanding");
    if (!item) throw new Error("Expected an outstanding item.");
    const hidden = here.store.updateAttentionPreference({
      projectId: here.projectId,
      kind: "outstanding",
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: 0,
      action: "hide",
    });
    expect(hidden.outcome).toBe("attention_preference");
    undoMigrationsAfter(handle(here.store), 56);
    close(here.store);

    const db = new DatabaseSync(here.path);
    try {
      // The outstanding kind's revision is a json_array; the first call fails as a read on a full disk would.
      let failed = false;
      db.function("json_array", { varargs: true }, (...values) => {
        if (!failed) {
          failed = true;
          throw new Error("injected read failure");
        }
        return JSON.stringify(values);
      });
      expect(() =>
        runImmediateTransaction(db, () => applySchemaMigrations(db, { timeHashes: STORED_TIME_HASHES })),
      ).toThrow("injected read failure");
      expect(failed).toBe(true);
      expect(db.isTransaction).toBe(false);
      expect(db.prepare("SELECT max(version) AS v FROM schema_migrations").get()).toEqual({ v: 56 });
      expect(db.prepare("SELECT completed_at FROM sessions WHERE id = ?").get(here.sessionId)).toEqual({
        completed_at: OFFSET_SPELLING,
      });
      expect(
        db
          .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_%'")
          .get(),
      ).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});
