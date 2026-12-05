import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copyRows } from "../helpers/repro-fixture.js";
import {
  enterStatState,
  observeReads,
  STAT_STATES,
  takeStats,
  type ObservedRead,
  type StatRow,
} from "../helpers/stat-states.js";

// The reads below plan the same, and so do the same counted work, in every planner statistics state: none, a fresh
// ANALYZE, statistics taken while the tables were small, and a table whose indexes carry statistics of different ages
// (docs/architecture.md, "查詢計畫不依賴統計"). Each read runs on a store opened afresh in each state, so no result cache
// answers it; its statements, their plans, the rows they returned and the VM steps (where Node counts them) must match.

type Project = { id: string; root: string };

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-stat-states-"));
const databasePath = join(directory, "stat-states.sqlite");
let alpha: Project;
let beta: Project;
let old: StatRow[] = [];
let fresh: StatRow[] = [];
let relatedSessionId = "";

function dbOf(store: WorkIntelligenceStore): DatabaseSync {
  return (store as unknown as { db: DatabaseSync }).db;
}

function addProject(store: WorkIntelligenceStore, name: string, status: "tracked" | "paused"): Project {
  const root = join(directory, name);
  mkdirSync(root, { recursive: true });
  const record = store.addProject(`Stat ${name}`, root);
  store.updateProject(record.id, { status });
  return { id: record.id, root };
}

function finalize(store: WorkIntelligenceStore, project: Project, key: string, completedAt: string, files: string[]) {
  const result = store.finalizeSession({
    projectRoot: project.root,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: `${key} summary.`,
    completedAt,
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: ["Follow up"] },
    changedFiles: files,
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(`Could not finalize ${key}: ${result.outcome}`);
  return result.session.id;
}

const stamp = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString();

/** Adds `count` rows of each kind from index `from`, by copying the rows a real write made. */
function grow(db: DatabaseSync, projects: Project[], from: number, count: number) {
  const session = db.prepare("SELECT * FROM sessions WHERE idempotency_key = 'seed-alpha-0'").get() as Record<
    string,
    unknown
  >;
  const item = db
    .prepare("SELECT * FROM outstanding_items WHERE source_session_id = ?")
    .get(String(session.id)) as Record<string, unknown>;
  const knowledge = db.prepare("SELECT * FROM knowledge WHERE idempotency_key = 'seed-knowledge'").get() as Record<
    string,
    unknown
  >;
  const addSession = copyRows(db, "sessions", session);
  const addItem = copyRows(db, "outstanding_items", item);
  const addKnowledge = copyRows(db, "knowledge", knowledge);
  const addRequest = db.prepare(
    `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
     VALUES (?, ?, ?, 'completed', ?, ?, 0)`,
  );
  const addVerdict = db.prepare(
    `INSERT INTO agent_review_request_items
       (id, request_id, project_id, item_kind, item_id, position, fingerprint, verdict, outcome, reason, decided_at,
        overturned_at)
     VALUES (?, ?, ?, 'knowledge', ?, 0, 'f', 'confirm', ?, 'Synthetic reason.', ?, NULL)`,
  );
  const addCleanup = db.prepare(
    `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
     VALUES (?, ?, ?, 'completed', ?, ?, 0)`,
  );
  db.exec("BEGIN");
  for (let index = from; index < from + count; index += 1) {
    // Alpha holds half the Sessions, beta a third, the paused project the rest.
    const project = projects[index % 6 < 3 ? 0 : index % 6 < 5 ? 1 : 2]!;
    const id = `st-session-${index}`;
    addSession({
      id,
      project_id: project.id,
      idempotency_key: id,
      external_session_id: null,
      completed_at: stamp(index),
      created_at: stamp(index),
      updated_at: stamp(index),
      commit_sha: index % 97 === 0 ? `abc${String(index).padStart(4, "0")}` : null,
      voided_at: index % 10 === 7 ? stamp(index) : null,
      changed_files_json: JSON.stringify([`src/area-${index % 40}.ts`, "src/shared.ts"]),
    });
    if (index % 2 === 0) {
      addItem({ id: `st-item-${index}`, source_session_id: id, project_id: project.id, position: 0 });
    }
    if (index % 5 === 0) {
      const knowledgeId = `st-knowledge-${index}`;
      addKnowledge({
        id: knowledgeId,
        idempotency_key: knowledgeId,
        project_id: project.id,
        created_at: stamp(index),
        updated_at: stamp(index),
        applies_to_json: JSON.stringify([`src/area-${index % 40}.ts`]),
      });
      addRequest.run(`st-request-${index}`, project.id, `st-request-${index}`, stamp(index), stamp(index));
      addVerdict.run(`st-verdict-${index}`, `st-request-${index}`, project.id, knowledgeId, "applied", stamp(index));
      addCleanup.run(`st-cleanup-${index}`, project.id, `st-cleanup-${index}`, stamp(index), stamp(index));
    }
  }
  db.exec("COMMIT");
}

beforeAll(() => {
  const store = new WorkIntelligenceStore(databasePath);
  try {
    alpha = addProject(store, "alpha", "tracked");
    beta = addProject(store, "beta", "tracked");
    const paused = addProject(store, "paused", "tracked");
    const first = finalize(store, alpha, "seed-alpha-0", stamp(-10), ["src/shared.ts", "src/area-1.ts"]);
    relatedSessionId = finalize(store, alpha, "seed-alpha-1", stamp(-9), ["src/shared.ts", "src/area-2.ts"]);
    finalize(store, beta, "seed-beta-0", stamp(-8), ["src/shared.ts"]);
    finalize(store, paused, "seed-paused-0", stamp(-7), ["src/shared.ts"]);
    const recorded = store.recordKnowledge({
      projectRoot: alpha.root,
      idempotencyKey: "seed-knowledge",
      kind: "gotcha",
      title: "Seed rule",
      body: "Seed rule body.",
      appliesTo: ["src/area-1.ts"],
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Could not record the seed Knowledge.");
    store.requestKnowledgePageUpdate({ projectRoot: alpha.root, slug: "pitfalls" });
    const saved = store.saveKnowledgePage({
      projectRoot: alpha.root,
      slug: "pitfalls",
      idempotencyKey: "seed-page",
      sections: [{ heading: "Seed", content: "Seed page content.", sourceSessionIds: [first] }],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Could not save the seed page: ${saved.outcome}`);
    const db = dbOf(store);
    const projects = [alpha, beta, paused];
    grow(db, projects, 0, 60);
    old = takeStats(db);
    grow(db, projects, 60, 3000);
    store.updateProject(paused.id, { status: "paused" });
    // The page's review cursor sits on the 30th newest alpha Session, reviewed through the current data revision.
    const cursor = db
      .prepare(
        `SELECT id, completed_at FROM sessions WHERE project_id = ? AND voided_at IS NULL
         ORDER BY completed_at DESC, id DESC LIMIT 1 OFFSET 29`,
      )
      .get(alpha.id) as { id: string; completed_at: string };
    db.prepare(
      `UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ?,
         reviewed_through_revision = (SELECT data_revision FROM change_revisions WHERE singleton = 1)
       WHERE project_id = ? AND slug = 'pitfalls'`,
    ).run(cursor.completed_at, cursor.id, alpha.id);
    // The first related-work read indexes the copied Sessions; every read after it only reads.
    store.getRelatedWork(relatedSessionId);
    fresh = takeStats(db);
  } finally {
    store.close();
  }
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** Each read whose plan must not depend on the planner statistics. */
const READS: Record<string, (store: WorkIntelligenceStore) => unknown> = {
  "getKnowledgePageContext (review, cursor near newest)": (store) =>
    store.getKnowledgePageContext({ projectRoot: alpha.root, slug: "pitfalls", reviewOnly: true }),
  "getKnowledgePageContext (full review)": (store) =>
    store.getKnowledgePageContext({ projectRoot: alpha.root, slug: "pitfalls" }),
  "listOutstandingCleanupRequests (all projects)": (store) => store.listOutstandingCleanupRequests({}),
  "listOutstandingCleanupRequests (one project)": (store) =>
    store.listOutstandingCleanupRequests({ projectId: alpha.id }),
  "listAgentReviewedKnowledge (one project)": (store) =>
    store.listAgentReviewedKnowledge({ projectRoot: alpha.root, limit: 50 }),
  "listAgentReviewedKnowledge (all projects)": (store) => store.listAgentReviewedKnowledge({ limit: 50 }),
  getRelatedWork: (store) => store.getRelatedWork(relatedSessionId),
  "getAttention (one project's Knowledge)": (store) => store.getAttention({ projectId: alpha.id, kind: "knowledge" }),
  "listSessionsPage (all projects)": (store) => store.listSessionsPage({ trackedOnly: true, page: 1, pageSize: 20 }),
  "listSessionsPage (all projects, page 20)": (store) =>
    store.listSessionsPage({ trackedOnly: true, page: 20, pageSize: 20 }),
  "listSessionsPage (date range)": (store) =>
    store.listSessionsPage({ trackedOnly: true, from: "2026-02-01", to: "2026-02-10", page: 1, pageSize: 20 }),
  "listSessionsPage (one project, date range)": (store) =>
    store.listSessionsPage({
      projectId: alpha.id,
      trackedOnly: true,
      from: "2026-02-01",
      to: "2026-02-10",
      page: 1,
      pageSize: 20,
    }),
  "listSessionsByCursor (all projects)": (store) => store.listSessionsByCursor({ trackedOnly: true }, { limit: 20 }),
  "Session digests (one project + pending items)": (store) => {
    const page = store.listSessionsPage({ projectId: alpha.id, trackedOnly: true, page: 1, pageSize: 100 });
    return { page, pending: store.pendingOutstandingItemsForSessions(page.items.map(({ id }) => id)) };
  },
  "listSessionsForAgent (commit prefix)": (store) =>
    store.listSessionsForAgent({ commitSha: "abc0", page: 1, pageSize: 20 }),
  "listOutstandingItems (one project, source date range)": (store) =>
    store.listOutstandingItems({
      projectId: alpha.id,
      status: "pending",
      from: "2026-02-01",
      to: "2026-02-20",
      page: 1,
      pageSize: 20,
    }),
};

function observe(state: (typeof STAT_STATES)[number], read: (store: WorkIntelligenceStore) => unknown) {
  const store = new WorkIntelligenceStore(databasePath);
  try {
    const db = dbOf(store);
    enterStatState(db, state, old, fresh);
    return observeReads(db, () => read(store));
  } finally {
    store.close();
  }
}

/** The plan and work of each statement, without the text of the result. */
function shape(reads: ObservedRead[]) {
  return reads.map(({ sql, plan, rows, vmSteps }) => ({ sql: sql.replace(/\s+/g, " ").trim(), plan, rows, vmSteps }));
}

describe("reads whose plan does not depend on the planner statistics", () => {
  it("has statistics that differ between the states", () => {
    expect(old.length).toBeGreaterThan(0);
    expect(fresh.map((row) => row.stat)).not.toEqual(old.map((row) => row.stat));
  });

  for (const [name, read] of Object.entries(READS)) {
    it(`${name}: the same statements, plans, rows and VM steps in every statistics state`, () => {
      const none = observe("none", read);
      expect(none.reads.length, name).toBeGreaterThan(0);
      for (const state of STAT_STATES.slice(1)) {
        const other = observe(state, read);
        const expected = shape(none.reads);
        const actual = shape(other.reads);
        if (process.env.STAT_STATES_DEBUG) {
          actual.forEach((entry, index) => {
            const base = expected[index];
            if (JSON.stringify(entry) !== JSON.stringify(base))
              console.log(
                `${name} [${state}] #${index}\n  ${entry.sql.slice(0, 300)}\n  NONE ${JSON.stringify({ ...base, sql: undefined })}\n  THIS ${JSON.stringify({ ...entry, sql: undefined })}`,
              );
          });
        }
        expect(actual.length, `${name} [${state}]: statements`).toBe(expected.length);
        actual.forEach((entry, index) => expect(entry, `${name} [${state}]: ${entry.sql}`).toEqual(expected[index]));
        expect(other.result, `${name} [${state}]`).toEqual(none.result);
      }
    });
  }
});
