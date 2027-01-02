import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentReviewedKnowledge,
  AgentReviewVerdict,
  OverturnAgentReviewResult,
  ProjectDataExport,
} from "../../packages/core/src/index.js";
import {
  compareDecisions,
  effectiveDecisionIdSql,
  type DecisionOrderKey,
} from "../../packages/storage/src/agent-decision-order.js";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { expectBoundedPlan } from "../helpers/query-plan.js";
import { buildProjections } from "../helpers/build-projections.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { everyProject } from "../helpers/every-project.js";
import { asRead } from "../helpers/submit-as-read.js";
import { countedUp } from "../helpers/row-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// One effective Agent decision per item (review F1): the list, its count, the reversal read and the reversal write
// agree on it, a reversal undoes exactly the decision the person saw, and only while it and the record still stand.

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const directory = makeTemporaryDirectory("work-intelligence-agent-review-reversal-");
  tempDirs.push(directory);
  const root = join(directory, "workspace");
  mkdirSync(root);
  // On disk: permanent Session deletion takes a backup first.
  const path = join(directory, "data", "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(path);
  buildProjections(store);
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const tick = () => vi.setSystemTime(Date.now() + 60_000);
  let sessions = 0;

  const finalize = (changedFiles: string[]) => {
    tick();
    const key = `session-${++sessions}`;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `Fictional summary for ${key}.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles,
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return result.session.id;
  };
  /** Knowledge recorded in a Session, then touched by a later one: in doubt, so an Agent request holds it. */
  const doubtful = (key: string) => {
    const sessionId = finalize([`src/${key}/seed.ts`]);
    tick();
    const result = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: key,
        sessionId,
        kind: "gotcha",
        title: `Orchard ${key}`,
        body: `${key} body.`,
        appliesTo: [`src/${key}/**`],
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
    finalize([`src/${key}/file.ts`]);
    return { knowledgeId: result.knowledge.id, sessionId };
  };
  let requests = 0;
  /** One Agent request holding the item, answered with `verdict`; `at` fixes the decision time. */
  const decide = (knowledgeId: string, verdict: AgentReviewVerdict["verdict"], at?: number) => {
    tick();
    const key = `review-${++requests}`;
    const request = store.requestAgentReview({ projectRoot: root, idempotencyKey: key });
    if (request.outcome !== "agent_review_request") throw new Error(`Expected a request, got ${request.outcome}.`);
    if (at !== undefined) vi.setSystemTime(at);
    else tick();
    const result = store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId: request.request.id,
        idempotencyKey: `${key}-submit`,
        verdicts: [
          {
            itemKind: "knowledge",
            itemId: knowledgeId,
            verdict,
            reason: `Fictional reason to ${verdict}.`,
          } as AgentReviewVerdict,
        ],
      }),
    );
    if (result.outcome !== "agent_review_verdicts_submitted") throw new Error(`Got ${result.outcome}.`);
    return request.request.id;
  };
  const reviewed = (): AgentReviewedKnowledge[] => {
    const result = store.listAgentReviewedKnowledge({ projectRoot: root });
    if (result.outcome !== "agent_reviewed_knowledge") throw new Error("Expected reviewed Knowledge.");
    return result.items;
  };
  /** Reverses what the person saw in `listed`. */
  const overturn = (listed: AgentReviewedKnowledge): OverturnAgentReviewResult => {
    tick();
    return store.overturnAgentReview({
      projectRoot: root,
      itemKind: "knowledge",
      itemId: listed.knowledge.id,
      expectedRequestId: listed.requestId,
      expectedKnowledgeRevision: listed.knowledgeRevision,
    });
  };
  const knowledge = (id: string) => {
    for (const status of ["active", "archived"] as const) {
      const result = store.searchKnowledge({ projectRoot: root, status, limit: 100 });
      const found = result.outcome === "knowledge" ? result.items.find((item) => item.id === id) : undefined;
      if (found) return found;
    }
    throw new Error("Expected the Knowledge.");
  };
  const decisions = (knowledgeId: string) =>
    db
      .prepare(
        `SELECT id, request_id, verdict, decided_at, decision_sequence, overturned_at FROM agent_review_request_items
         WHERE item_kind = 'knowledge' AND item_id = ? ORDER BY rowid`,
      )
      .all(knowledgeId) as Array<{
      id: string;
      request_id: string;
      verdict: string;
      decided_at: string;
      decision_sequence: number;
      overturned_at: string | null;
    }>;
  const writes = () => ({
    revision: db.prepare("SELECT data_revision FROM change_revisions").get(),
    knowledge: db.prepare("SELECT * FROM knowledge ORDER BY id").all(),
    items: db.prepare("SELECT * FROM agent_review_request_items ORDER BY id").all(),
  });
  return {
    directory,
    path,
    store,
    db,
    root,
    projectId: project.id,
    finalize,
    doubtful,
    decide,
    reviewed,
    overturn,
    knowledge,
    decisions,
    writes,
  };
}

function insertLegacyDecisions(
  db: DatabaseSync,
  projectId: string,
  knowledgeId: string,
  rows: Array<{ id: string; verdict: string; decidedAt: string }>,
) {
  for (const row of rows) {
    db.prepare(
      `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
       VALUES (?, ?, ?, 'completed', ?, ?, 1)`,
    ).run(`rq-${row.id}`, projectId, `rq-${row.id}`, row.decidedAt, row.decidedAt);
    db.prepare(
      `INSERT INTO agent_review_request_items
         (id, request_id, project_id, item_kind, item_id, position, fingerprint, verdict, outcome, reason, decided_at)
       VALUES (?, ?, ?, 'knowledge', ?, 0, 'f', ?, 'applied', 'r', ?)`,
    ).run(row.id, `rq-${row.id}`, projectId, knowledgeId, row.verdict, row.decidedAt);
  }
}

describe("one effective Agent decision", () => {
  it("in one millisecond, lists and reverses the later-written verdict even when IDs sort the other way", () => {
    const f = setup();
    const { knowledgeId } = f.doubtful("same-ms");
    const at = Date.UTC(2030, 5, 1);
    f.decide(knowledgeId, "confirm", at);
    f.finalize(["src/same-ms/again.ts"]);
    f.decide(knowledgeId, "archive", at);
    const [first, second] = f.decisions(knowledgeId);
    expect(first!.decided_at).toBe(second!.decided_at);
    expect([first!.decision_sequence, second!.decision_sequence]).toEqual([1, 2]);
    // IDs in the reverse of write order.
    f.db.prepare("UPDATE agent_review_request_items SET id = ? WHERE id = ?").run("zz-first-written", first!.id);
    f.db.prepare("UPDATE agent_review_request_items SET id = ? WHERE id = ?").run("aa-second-written", second!.id);

    const listed = f.reviewed();
    expect(listed.map((item) => item.verdict)).toEqual(["archive"]);
    expect(f.overturn(listed[0]!)).toMatchObject({
      outcome: "agent_review_overturned",
      standing: { verdict: "confirm" },
    });
    expect(f.decisions(knowledgeId).map((row) => [row.id, Boolean(row.overturned_at)])).toEqual([
      ["zz-first-written", false],
      ["aa-second-written", true],
    ]);
    expect(f.knowledge(knowledgeId).status).toBe("active");
  });

  it("orders legacy decisions of one millisecond (sequence 0, as a format-1 import gives) by ID, in the list and the reversal", () => {
    const f = setup();
    const { knowledgeId } = f.doubtful("legacy");
    const time = "2030-02-01T00:00:00.000Z";
    insertLegacyDecisions(f.db, f.projectId, knowledgeId, [
      { id: "z-written-first", verdict: "confirm", decidedAt: time },
      { id: "a-written-second", verdict: "archive", decidedAt: time },
    ]);
    const listed = f.reviewed();
    expect(listed.map((item) => [item.requestId, item.verdict])).toEqual([["rq-z-written-first", "confirm"]]);
    expect(f.overturn(listed[0]!)).toMatchObject({ outcome: "agent_review_overturned" });
    expect(f.decisions(knowledgeId).map((row) => [row.id, Boolean(row.overturned_at)])).toEqual([
      ["z-written-first", true],
      ["a-written-second", false],
    ]);
    expect(f.reviewed().map((item) => item.verdict)).toEqual(["archive"]);
  });

  it("numbers decided rows of one millisecond in row order on upgrade, per item", () => {
    const f = setup();
    const { knowledgeId } = f.doubtful("upgrade");
    const other = f.doubtful("other").knowledgeId;
    undoMigrationsAfter(f.db, 52);
    const time = "2030-02-01T00:00:00.000Z";
    insertLegacyDecisions(f.db, f.projectId, knowledgeId, [
      { id: "c", verdict: "confirm", decidedAt: time },
      { id: "b", verdict: "confirm", decidedAt: time },
      { id: "a", verdict: "archive", decidedAt: "2030-01-31T00:00:00.000Z" },
    ]);
    insertLegacyDecisions(f.db, f.projectId, other, [{ id: "d", verdict: "confirm", decidedAt: time }]);
    f.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(f.db, { timeHashes: null });
    f.db.exec("COMMIT");
    expect(f.db.prepare("SELECT id, decision_sequence FROM agent_review_request_items ORDER BY id").all()).toEqual([
      { id: "a", decision_sequence: 1 },
      { id: "b", decision_sequence: 3 },
      { id: "c", decision_sequence: 2 },
      { id: "d", decision_sequence: 1 },
    ]);
  });

  it("reverses a chain one decision at a time, newest first, back to the baseline", () => {
    const f = setup();
    const { knowledgeId } = f.doubtful("chain");
    expect(f.knowledge(knowledgeId).lastConfirmedAt).toBeUndefined();
    f.decide(knowledgeId, "confirm");
    const confirmedByA = f.knowledge(knowledgeId).lastConfirmedAt;
    f.finalize(["src/chain/b.ts"]);
    f.decide(knowledgeId, "confirm");
    const confirmedByB = f.knowledge(knowledgeId).lastConfirmedAt;
    expect(confirmedByB).not.toBe(confirmedByA);
    f.finalize(["src/chain/c.ts"]);
    f.decide(knowledgeId, "archive");
    expect(f.knowledge(knowledgeId).status).toBe("archived");
    const before = (index: number) =>
      JSON.parse(
        (
          f.db
            .prepare(
              `SELECT before_json FROM knowledge_audit WHERE knowledge_id = ? AND before_json IS NOT NULL
               ORDER BY occurred_at DESC, sequence DESC, id DESC LIMIT 1 OFFSET ?`,
            )
            .get(knowledgeId, index) as { before_json: string }
        ).before_json,
      ) as { status: string };

    expect(f.reviewed().map((item) => item.verdict)).toEqual(["archive"]);
    expect(f.overturn(f.reviewed()[0]!)).toMatchObject({ standing: { verdict: "confirm" } });
    expect(f.knowledge(knowledgeId)).toMatchObject({ status: "active", lastConfirmedAt: confirmedByB });
    expect(before(0).status).toBe("archived");
    expect(f.decisions(knowledgeId).map((row) => Boolean(row.overturned_at))).toEqual([false, false, true]);

    expect(f.reviewed().map((item) => item.verdict)).toEqual(["confirm"]);
    expect(f.overturn(f.reviewed()[0]!)).toMatchObject({ standing: { verdict: "confirm" } });
    expect(f.knowledge(knowledgeId)).toMatchObject({ status: "active", lastConfirmedAt: confirmedByA });
    expect(f.decisions(knowledgeId).map((row) => Boolean(row.overturned_at))).toEqual([false, true, true]);

    expect(f.reviewed().map((item) => item.verdict)).toEqual(["confirm"]);
    const last = f.overturn(f.reviewed()[0]!);
    expect(last).toMatchObject({ outcome: "agent_review_overturned" });
    expect(last).not.toHaveProperty("standing");
    expect(f.knowledge(knowledgeId).lastConfirmedAt).toBeUndefined();
    expect(f.decisions(knowledgeId).map((row) => Boolean(row.overturned_at))).toEqual([true, true, true]);
    expect(f.reviewed()).toEqual([]);
  });

  it("answers a resent reversal with duplicate and leaves the decision that now stands", () => {
    const f = setup();
    const { knowledgeId } = f.doubtful("resent");
    f.decide(knowledgeId, "confirm");
    f.finalize(["src/resent/b.ts"]);
    f.decide(knowledgeId, "archive");
    const seen = f.reviewed()[0]!;
    expect(f.overturn(seen)).toMatchObject({ outcome: "agent_review_overturned" });
    const after = f.writes();
    expect(f.overturn(seen)).toMatchObject({ outcome: "agent_review_overturned", duplicate: true });
    expect(f.writes()).toEqual(after);
    expect(f.decisions(knowledgeId).map((row) => Boolean(row.overturned_at))).toEqual([false, true]);
  });

  it("answers decision_changed when another Agent decision stands since the list was read, and writes nothing", () => {
    const f = setup();
    const { knowledgeId } = f.doubtful("newer-verdict");
    f.decide(knowledgeId, "confirm");
    const seen = f.reviewed()[0]!;
    f.finalize(["src/newer-verdict/b.ts"]);
    const standing = f.decide(knowledgeId, "archive");
    const before = f.writes();
    expect(f.overturn(seen)).toEqual({ outcome: "rejected", reason: "decision_changed", requestId: standing });
    expect(f.writes()).toEqual(before);
  });

  describe("answers knowledge_changed, writing nothing, after any write to the record since the list was read", () => {
    it("a person's edit", () => {
      const f = setup();
      const { knowledgeId } = f.doubtful("edited");
      f.decide(knowledgeId, "confirm");
      const seen = f.reviewed()[0]!;
      f.store.updateKnowledge({ projectRoot: f.root, knowledgeId, title: "Orchard edited by a person" }, "agent");
      const before = f.writes();
      expect(f.overturn(seen)).toMatchObject({ outcome: "rejected", reason: "knowledge_changed" });
      expect(f.writes()).toEqual(before);
    });

    it("permanent deletion of its source Session, which writes no Knowledge audit row", () => {
      const f = setup();
      const { knowledgeId, sessionId } = f.doubtful("deleted-source");
      f.decide(knowledgeId, "confirm");
      const seen = f.reviewed()[0]!;
      const audits = f.db.prepare("SELECT COUNT(*) AS total FROM knowledge_audit WHERE knowledge_id = ?");
      const auditsBefore = audits.get(knowledgeId);
      expect(f.store.setSessionVoid({ sessionId, voided: true, reason: "Recorded as a test." })).toMatchObject({
        outcome: "session_void_updated",
      });
      f.store.deleteSession(sessionId);
      expect(audits.get(knowledgeId)).toEqual(auditsBefore);
      const before = f.writes();
      expect(f.overturn(seen)).toMatchObject({ outcome: "rejected", reason: "knowledge_changed" });
      expect(f.writes()).toEqual(before);
    });

    it("a restore, even of a backup that holds the same change stamp", () => {
      const f = setup();
      const { knowledgeId } = f.doubtful("restored");
      f.decide(knowledgeId, "confirm");
      const seen = f.reviewed()[0]!;
      const backup = join(f.directory, "backup.sqlite");
      f.store.exportTo(backup);
      stores.splice(stores.indexOf(f.store), 1);
      f.store.close();
      restoreDatabase({
        source: backup,
        databasePath: f.path,
        upgradeAllowedAt: databaseName(f.path),
        initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
      });
      const restored = new WorkIntelligenceStore(f.path);
      stores.push(restored);
      const db = (restored as unknown as { db: DatabaseSync }).db;
      // The row and its stamp are as listed; only the database identity tells the revisions apart.
      const { change_seq: stamp } = db.prepare("SELECT change_seq FROM knowledge WHERE id = ?").get(knowledgeId) as {
        change_seq: number;
      };
      expect(seen.knowledgeRevision).toContain(`.${stamp}.`);
      const items = () => db.prepare("SELECT * FROM agent_review_request_items ORDER BY id").all();
      const before = { revision: db.prepare("SELECT data_revision FROM change_revisions").get(), items: items() };
      vi.setSystemTime(Date.now() + 60_000);
      expect(
        restored.overturnAgentReview({
          projectRoot: f.root,
          itemKind: "knowledge",
          itemId: knowledgeId,
          expectedRequestId: seen.requestId,
          expectedKnowledgeRevision: seen.knowledgeRevision,
        }),
      ).toMatchObject({ outcome: "rejected", reason: "knowledge_changed" });
      expect({ revision: db.prepare("SELECT data_revision FROM change_revisions").get(), items: items() }).toEqual(
        before,
      );
    });

    it("an import of a newer copy", () => {
      const f = setup();
      const { knowledgeId } = f.doubtful("imported");
      f.decide(knowledgeId, "confirm");
      const seen = f.reviewed()[0]!;
      const bundle = f.store.exportProjectData(everyProject(f.store));
      const row = bundle.tables.knowledge.find((entry) => entry.id === knowledgeId)!;
      row.title = "Orchard imported from another computer";
      row.vv = countedUp(row);
      row.updated_at = new Date(Date.parse(String(row.updated_at)) + 3_600_000).toISOString();
      const imported = f.store.importProjectData({ bundle, strategy: "newer-wins" });
      expect(imported.updates?.knowledge ?? 0).toBe(1);
      const before = f.writes();
      expect(f.overturn(seen)).toMatchObject({ outcome: "rejected", reason: "knowledge_changed" });
      expect(f.writes()).toEqual(before);
    });
  });
});

describe("Knowledge change stamp", () => {
  it("moves on every write, whoever issues it, by one counter step, and refuses a given value", () => {
    const f = setup();
    const { knowledgeId } = f.doubtful("stamp");
    const stamp = () =>
      f.db.prepare("SELECT change_seq FROM knowledge WHERE id = ?").get(knowledgeId) as { change_seq: number };
    const counter = () =>
      (f.db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number }).data_revision;
    expect(stamp().change_seq).toBeGreaterThan(0);
    const before = stamp().change_seq;
    const revision = counter();
    f.db.prepare("UPDATE knowledge SET session_id = NULL WHERE id = ?").run(knowledgeId);
    expect(counter()).toBe(revision + 1);
    expect(stamp().change_seq).toBe(revision + 1);
    expect(stamp().change_seq).toBeGreaterThan(before);
    expect(() => f.db.prepare("UPDATE knowledge SET change_seq = ? WHERE id = ?").run(before, knowledgeId)).toThrow(
      /change_seq is assigned by the database/,
    );
    f.db.exec("PRAGMA recursive_triggers = ON");
    f.db.prepare("UPDATE knowledge SET title = 'Recursive' WHERE id = ?").run(knowledgeId);
    expect(counter()).toBe(revision + 2);
    expect(stamp().change_seq).toBe(revision + 2);
  });

  it("is local: not in an export", () => {
    const f = setup();
    f.doubtful("local");
    const bundle = f.store.exportProjectData(everyProject(f.store));
    expect(Object.keys(bundle.tables.knowledge[0]!)).not.toContain("change_seq");
  });
});

describe("decision order", () => {
  it("compares in Node as SQLite does, bytes for the ID tie", () => {
    const keys: DecisionOrderKey[] = [
      { decided_at: "2030-01-01T00:00:00.000Z", decision_sequence: 0, id: "\u{1F600}" },
      { decided_at: "2030-01-01T00:00:00.000Z", decision_sequence: 0, id: "～" },
      { decided_at: "2030-01-01T00:00:00.000Z", decision_sequence: 2, id: "a" },
      { decided_at: "2030-01-01T00:00:00.000Z", decision_sequence: 1, id: "b" },
      { decided_at: "2029-12-31T00:00:00.000Z", decision_sequence: 9, id: "c" },
    ];
    const f = setup();
    const { knowledgeId } = f.doubtful("order");
    f.db.exec("DROP INDEX idx_agent_review_items_effective");
    for (const key of keys) {
      insertLegacyDecisions(f.db, f.projectId, knowledgeId, [
        { id: key.id, verdict: "confirm", decidedAt: key.decided_at! },
      ]);
      f.db
        .prepare("UPDATE agent_review_request_items SET decision_sequence = ? WHERE id = ?")
        .run(key.decision_sequence, key.id);
    }
    const sqlOrder = (
      f.db
        .prepare(
          `SELECT id FROM agent_review_request_items WHERE item_id = ?
           ORDER BY decided_at DESC, decision_sequence DESC, id DESC`,
        )
        .all(knowledgeId) as Array<{ id: string }>
    ).map((row) => row.id);
    expect([...keys].sort((left, right) => compareDecisions(right, left)).map((key) => key.id)).toEqual(sqlOrder);
  });

  it("finds the effective decision by one index search, without a sort", () => {
    const f = setup();
    const call = {
      sql: `SELECT id FROM agent_review_request_items WHERE id = ${effectiveDecisionIdSql("?", "?", "?")}`,
      parameters: ["p", "knowledge", "k"],
    };
    const index = /^idx_agent_review_items_effective$/;
    expectBoundedPlan(f.db, call, { index, columns: ["project_id"] });
  });
});

describe("decision sequence in export and import", () => {
  function importInto(bundle: ProjectDataExport) {
    const directory = makeTemporaryDirectory("work-intelligence-agent-review-reversal-import-");
    tempDirs.push(directory);
    const target = new WorkIntelligenceStore(join(directory, "target.sqlite"));
    stores.push(target);
    const result = target.importProjectData({ bundle, strategy: "merge" });
    expect(Object.values(result.conflicts).reduce((sum, count) => sum + (count ?? 0), 0)).toBe(0);
    return (target as unknown as { db: DatabaseSync }).db;
  }

  it("keeps the sequence through a round trip and gives a format-1 row 0", () => {
    const f = setup();
    const { knowledgeId } = f.doubtful("transfer");
    f.decide(knowledgeId, "confirm");
    f.finalize(["src/transfer/b.ts"]);
    f.decide(knowledgeId, "confirm");
    // Each decision by its ID, in the order it was written; the export lists rows in no promised order.
    const [first, second] = f.decisions(knowledgeId).map((row) => row.id);
    const bundle = f.store.exportProjectData(everyProject(f.store));
    const exported = Object.fromEntries(
      bundle.tables.agent_review_request_items.map((row) => [row.id, row.decision_sequence]),
    );
    expect(exported).toEqual({ [first!]: 1, [second!]: 2 });
    const sequences = (db: DatabaseSync) =>
      Object.fromEntries(
        (
          db.prepare("SELECT id, decision_sequence FROM agent_review_request_items").all() as Array<{
            id: string;
            decision_sequence: number;
          }>
        ).map((row) => [row.id, row.decision_sequence]),
      );
    expect(sequences(importInto(bundle))).toEqual({ [first!]: 1, [second!]: 2 });

    const formatOne: ProjectDataExport = {
      ...bundle,
      formatVersion: 1,
      tables: {
        ...bundle.tables,
        agent_review_request_items: bundle.tables.agent_review_request_items.map(
          ({ decision_sequence: _omitted, ...row }) => row,
        ),
      },
    };
    expect(sequences(importInto(formatOne))).toEqual({ [first!]: 0, [second!]: 0 });
  });
});
