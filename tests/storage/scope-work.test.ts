import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { SESSION_NOT_IN_PROGRESS_SQL } from "../../packages/storage/src/session-repository.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { ledgerKeyProblems } from "../helpers/ledger-key.js";
import { observeReads, type ObservedRead } from "../helpers/observe-reads.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { useSequentialIds } from "../helpers/sequential-ids.js";
import { buildProjections } from "../helpers/build-projections.js";

// E1 and E2 hold reads before and after rows are added: the ids follow creation order in every file (useSequentialIds).
useSequentialIds();

// A read's work grows only with its scope (docs/architecture.md, "跨專案讀取由專案驅動"). Driven from the tracked
// projects in scope, a read costs W = c0 + wP * P + wN * N: P the tracked projects in scope, N the rows the answer must
// read. Two equalities pin that form with no constant, each on copies of one fixture that differ only in what the
// equality adds:
// - E1: rows outside the scope (300 Sessions of a paused project, with their items, Knowledge, events and Agent
//   reviews, and 20 empty paused projects) add no work: the same statements, rows and VM steps.
// - E2: two batches of P empty tracked projects add the same work each: statements, rows and VM steps.
// Statements that read a `search_*` table are left out one by one: full-text and path search are driven by those
// tables, which no index leads with a project, so a hit outside the scope is read before it is dropped. E1 holds each
// statement on its own; the statements listed in `PHASE_3`, each by read and text, do not meet it yet, and each must
// still miss it, so an entry that meets it is removed.

type Store = WorkIntelligenceStore;

type Project = { id: string; root: string };

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-scope-work-"));
const databasePath = join(directory, "scope-work.sqlite");
let alpha: Project;
let beta: Project;
/** A project whose Sessions, added last, the reads exclude; paused after setup. */
let paused: Project;
/** A tracked project with one outstanding item per 20 Sessions (contracts3 L1). */
let sparse: Project;
let relatedSessionId = "";
let seedKnowledgeId = "";
/** The nodes of a graph page without `pageSize`, as the graph reports it. */
let graphDefaultNodes = 0;

function dbOf(store: WorkIntelligenceStore): DatabaseSync {
  return (store as unknown as { db: DatabaseSync }).db;
}

function addProject(store: WorkIntelligenceStore, name: string, status: "tracked" | "paused"): Project {
  const root = join(directory, name);
  mkdirSync(root, { recursive: true });
  const record = store.addProject(`Scope ${name}`, root);
  store.updateProject(record.id, { status });
  return { id: record.id, root };
}

const stamp = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString();

function finalize(
  store: WorkIntelligenceStore,
  project: Project,
  key: string,
  completedAt: string,
  files: string[],
  decisions: Array<{ text: string; origin: "agent_autonomous" }> = [],
) {
  const result = store.finalizeSession({
    projectRoot: project.root,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: `${key} summary.`,
    completedAt,
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions, verification: [], nextSteps: ["Follow up"] },
    changedFiles: files,
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(`Could not finalize ${key}: ${result.outcome}`);
  return result.session.id;
}

type Placement = { project: Project; voided: boolean };

/**
 * Where row `index` goes: alpha holds half the Sessions, beta a third, the paused and the sparse project a twelfth
 * each; a Session is voided on index 6 of every 10, so some voided Sessions carry an item and the live-Session checks
 * drop rows.
 */
function spread(projects: Project[]): (index: number) => Placement {
  return (index) => ({
    project: projects[index % 6 < 3 ? 0 : index % 6 < 5 ? 1 : index % 12 === 5 ? 2 : 3]!,
    voided: index % 10 === 6,
  });
}

/**
 * Adds `count` Sessions of the paused project that are a year long and end after every range read here: the rows a
 * period's long-Session walk would meet if it were not led by the project.
 */
function growLong(db: DatabaseSync, count: number) {
  const seed = db.prepare("SELECT * FROM sessions WHERE idempotency_key = 'seed-paused-0'").get() as Record<
    string,
    unknown
  >;
  const add = copyRows(db, "sessions", seed);
  for (let index = 0; index < count; index += 1) {
    const id = `long-paused-${index}`;
    add({
      id,
      idempotency_key: id,
      started_at: "2025-12-01T00:00:00.000Z",
      completed_at: "2027-06-01T00:00:00.000Z",
    });
  }
}

/** Adds `count` rows of each kind from index `from`, by copying the rows a real write made. */
function grow(db: DatabaseSync, from: number, count: number, place: (index: number) => Placement) {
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
  const decision = db.prepare("SELECT * FROM session_decisions WHERE session_id = ?").get(String(session.id)) as Record<
    string,
    unknown
  >;
  const addSession = copyRows(db, "sessions", session);
  const addDecision = copyRows(db, "session_decisions", decision);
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
  const addCandidate = db.prepare(
    `INSERT INTO knowledge_candidates
       (id, request_id, project_id, session_id, kind, title, body, rationale, status, created_at, decided_at, reviewed_by)
     VALUES (?, 'st-candidates', ?, ?, 'gotcha', ?, 'Synthetic candidate body.', 'Synthetic.', ?, ?, ?, ?)`,
  );
  const addCleanup = db.prepare(
    `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
     VALUES (?, ?, ?, 'completed', ?, ?, 0)`,
  );
  const addEvent = db.prepare(
    `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at)
     VALUES (?, ?, 'execution', ?, NULL, ?)`,
  );
  db.exec("BEGIN");
  for (let index = from; index < from + count; index += 1) {
    const { project, voided } = place(index);
    const id = `st-session-${index}`;
    const decided = index % 3 === 0 ? null : stamp(index);
    addSession({
      id,
      project_id: project.id,
      idempotency_key: id,
      external_session_id: null,
      completed_at: stamp(index),
      created_at: stamp(index),
      updated_at: stamp(index),
      commit_sha: index % 97 === 0 ? `abc${String(index).padStart(4, "0")}` : null,
      // Voided on an even index, so some voided Sessions carry an item and the live-Session checks drop rows.
      voided_at: voided ? stamp(index) : null,
      changed_files_json: JSON.stringify([`src/area-${index % 40}.ts`, "src/shared.ts"]),
      // One Session in 7 records a decision, so a walk for decisions passes Sessions without one.
      work_summary_json: index % 7 === 0 ? session.work_summary_json : JSON.stringify({ decisions: [] }),
    });
    if (index % 7 === 0) addDecision({ id: `st-decision-${index}`, session_id: id, project_id: project.id });
    // Two events per Session, so a read by Session walks its events and a text search reaches them.
    for (const step of [0, 1]) addEvent.run(`st-event-${index}-${step}`, id, `Step ${step} of ${index}.`, stamp(index));
    if (index % 4 === 0) {
      const status = decided === null ? "proposed" : index % 3 === 1 ? "accepted" : "rejected";
      const reviewer = decided === null ? null : index % 8 === 0 ? "agent" : "user";
      addCandidate.run(
        `st-candidate-${index}`,
        project.id,
        id,
        `Candidate ${index}`,
        status,
        stamp(index),
        decided,
        reviewer,
      );
    }
    // The sparse project has one item per 20 of its Sessions (it holds every 12th index), the others one per two.
    if (project === sparse ? index % 240 === 11 : index % 2 === 0) {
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
    paused = addProject(store, "paused", "tracked");
    sparse = addProject(store, "sparse", "tracked");
    const first = finalize(
      store,
      alpha,
      "seed-alpha-0",
      stamp(-10),
      ["src/shared.ts", "src/area-1.ts"],
      [{ text: "Seed decision.", origin: "agent_autonomous" }],
    );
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
    seedKnowledgeId = recorded.knowledge.id;
    store.requestKnowledgePageUpdate({ projectRoot: alpha.root, slug: "pitfalls" });
    const saved = store.saveKnowledgePage({
      projectRoot: alpha.root,
      slug: "pitfalls",
      idempotencyKey: "seed-page",
      sections: [{ heading: "Seed", content: "Seed page content.", sourceSessionIds: [first] }],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Could not save the seed page: ${saved.outcome}`);
    const db = dbOf(store);
    db.prepare(
      `INSERT INTO knowledge_candidate_requests (id, project_id, status, requested_at, completed_at)
       VALUES ('st-candidates', ?, 'completed', ?, ?)`,
    ).run(alpha.id, stamp(-6), stamp(-6));
    const place = spread([alpha, beta, paused, sparse]);
    grow(db, 0, 3060, place);
    // The newest rows are ones the reads exclude, so each walk passes them before its first row: first 150 voided
    // alpha Sessions, then 150 Sessions of the project paused below.
    grow(db, 3060, 150, () => ({ project: alpha, voided: true }));
    grow(db, 3210, 150, () => ({ project: paused, voided: false }));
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
    // The first related-work read indexes the copied Sessions, the first search the copied Knowledge; every read after
    // them only reads.
    store.getRelatedWork(relatedSessionId);
    store.recall({ q: "summary" });
    const graph = store.getGraph({});
    if (graph.outcome !== "graph") throw new Error(`Could not read the graph: ${graph.outcome}`);
    graphDefaultNodes = graph.truncation.nodeLimit;
    buildProjections(store);
  } finally {
    store.close();
  }
});

/** The first page and a continuation page of the sparse project's pending items, at one page size. */
const OUTSTANDING_PAGES = [1, 2] as const;
function outstandingPage(page: number) {
  return (store: Store) => store.listOutstandingItems({ projectId: sparse.id, status: "pending", page, pageSize: 5 });
}
const CASES = ["first page", "deep page", "no hit", "prefix excluded"] as const;

/**
 * A read, given the tracked projects added to the file since setup (`added`, 0 for any file but E2's): a read whose page
 * bound counts project rows widens that bound by them, so the rest of its answer stays the same (E2).
 */
type Read = (store: WorkIntelligenceStore, added?: number) => unknown;

/** Each read held to E1 and E2. */
const READS: Record<string, Read> = {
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
  "listSessionsForAgent (commit prefix)": (store) => store.listSessionsForAgent({ commitSha: "abc0", limit: 20 }),
  "listOutstandingItems (one project)": (store) =>
    store.listOutstandingItems({ projectId: alpha.id, status: "pending", page: 1, pageSize: 20 }),
  "listOutstandingItemIds (one project)": (store) =>
    store.listOutstandingItemIds({ projectId: alpha.id, status: "pending", limit: 20 }),
  "listOutstandingItems (one project, source date range)": (store) =>
    store.listOutstandingItems({
      projectId: alpha.id,
      status: "pending",
      from: "2026-02-01",
      to: "2026-02-20",
      page: 1,
      pageSize: 20,
    }),
  "getGraph (all projects)": (store, added = 0) =>
    store.getGraph(added === 0 ? {} : { pageSize: graphDefaultNodes + added }),
  getDashboardSummary: (store) => store.getDashboardSummary(),
  "previewMetadataBackfill (all projects)": (store) => store.previewMetadataBackfill({ limit: 20 }),
  ...gapReads(),
  ...Object.fromEntries(
    OUTSTANDING_PAGES.map((page) => [`listOutstandingItems (sparse project, page ${page})`, outstandingPage(page)]),
  ),
};

/** The next-page cursor of a result whose completeness carries one. */
function nextCursor(result: unknown): string {
  const completeness = (result as { completeness?: { nextCursor?: string }; recent?: unknown }).completeness;
  if (!completeness?.nextCursor) throw new Error("The first page has no next page.");
  return completeness.nextCursor;
}

/**
 * The reads the contracts stream did not cover (redesign G3-2), each in four cases: its first page; a deep page (a
 * later page or cursor, or for a read with no pages the widest scope); a filter nothing matches; and a scope whose
 * newest rows the read excludes (the voided alpha Sessions and the paused project's Sessions added last), so the
 * walk passes them before its first row.
 */
function gapReads(): Record<string, Read> {
  const reads: Record<string, Record<(typeof CASES)[number], Read>> = {
    "recall (FTS)": {
      "first page": (store) => store.recall({ q: "summary", limit: 8 }),
      "deep page": (store) => store.recall({ q: "summary", from: "2026-01-03", to: "2026-01-06", limit: 8 }),
      "no hit": (store) => store.recall({ q: "zzzqqq", limit: 8 }),
      "prefix excluded": (store) => store.recall({ q: "summary", projectRoot: alpha.root, limit: 8 }),
    },
    "getContext (FTS and recent decisions)": {
      "first page": (store) => store.getContext(alpha.root, { task: "summary" }),
      "deep page": (store) => store.getContext(beta.root, { task: "summary", paths: ["src/area-3.ts"] }),
      "no hit": (store) => store.getContext(sparse.root, { task: "zzzqqq" }),
      "prefix excluded": (store) => store.getContext(undefined, { task: "summary" }),
    },
    "searchKnowledge (list)": {
      "first page": (store) => store.searchKnowledge({ projectId: alpha.id, page: 1, pageSize: 20 }),
      "deep page": (store) => store.searchKnowledge({ projectId: alpha.id, page: 12, pageSize: 20 }),
      "no hit": (store) => store.searchKnowledge({ projectId: sparse.id, status: "archived", page: 1, pageSize: 20 }),
      "prefix excluded": (store) => store.searchKnowledge({ page: 1, pageSize: 20 }),
    },
    "searchKnowledge (query)": {
      "first page": (store) => store.searchKnowledge({ projectId: alpha.id, q: "seed rule", page: 1, pageSize: 20 }),
      "deep page": (store) => store.searchKnowledge({ projectId: alpha.id, q: "seed rule", page: 6, pageSize: 20 }),
      "no hit": (store) => store.searchKnowledge({ projectId: alpha.id, q: "zzzqqq", page: 1, pageSize: 20 }),
      "prefix excluded": (store) => store.searchKnowledge({ q: "seed rule", page: 1, pageSize: 20 }),
    },
    searchKnowledgeCompactForAgent: {
      "first page": (store) => store.searchKnowledgeCompactForAgent({ projectId: alpha.id, q: "seed rule", limit: 20 }),
      "deep page": (store) => store.searchKnowledgeCompactForAgent({ projectId: alpha.id, limit: 100 }),
      "no hit": (store) => store.searchKnowledgeCompactForAgent({ projectId: alpha.id, q: "zzzqqq", limit: 20 }),
      "prefix excluded": (store) => store.searchKnowledgeCompactForAgent({ q: "seed rule", limit: 20 }),
    },
    "getReport (decisions, events, evidence)": {
      "first page": (store) => store.getReport({ language: "zh-TW", period: "month", date: "2026-02-11" }),
      "deep page": (store) =>
        store.getReport({ language: "zh-TW", period: "year", date: "2026-02-11", evidencePage: 2 }),
      "no hit": (store) => store.getReport({ language: "zh-TW", period: "month", date: "2025-06-11" }),
      "prefix excluded": (store) =>
        store.getReport({ language: "zh-TW", period: "month", date: "2026-05-20", projectId: alpha.id }),
    },
    listKnowledgeCandidates: {
      "first page": (store) => store.listKnowledgeCandidates({ projectRoot: alpha.root, limit: 20 }),
      "deep page": (store) => {
        const first = store.listKnowledgeCandidates({ projectRoot: alpha.root, status: "proposed", limit: 20 });
        return store.listKnowledgeCandidates({
          projectRoot: alpha.root,
          status: "proposed",
          limit: 20,
          cursor: nextCursor(first),
        });
      },
      "no hit": (store) => store.listKnowledgeCandidates({ projectRoot: sparse.root, reviewedBy: "agent", limit: 20 }),
      "prefix excluded": (store) => store.listKnowledgeCandidates({ status: "accepted", limit: 20 }),
    },
    "getAttention (counts)": {
      "first page": (store) => store.getAttention({}),
      "deep page": (store) => store.getAttention({ kind: "outstanding", page: 2, pageSize: 1 }),
      "no hit": (store) => store.getAttention({ projectId: sparse.id, kind: "decision" }),
      "prefix excluded": (store) => store.getAttention({ projectId: alpha.id, kind: "metadata" }),
    },
    "getGraph (totals)": {
      "first page": (store) => store.getGraph({ projectId: alpha.id, pageSize: 60 }),
      "deep page": (store) => {
        const first = store.getGraph({ projectId: beta.id, pageSize: 60 });
        return store.getGraph({
          projectId: beta.id,
          pageSize: 60,
          cursor: (first as { nextCursor?: string }).nextCursor,
        });
      },
      "no hit": (store) => store.getGraph({ projectId: sparse.id, pageSize: 3 }),
      "prefix excluded": (store, added = 0) => store.getGraph({ pageSize: 60 + added }),
    },
    getFileHistory: {
      "first page": (store) => store.getFileHistory({ projectRoot: alpha.root, paths: ["src/area-3.ts"] }),
      "deep page": (store) => {
        const first = store.getFileHistory({ projectRoot: alpha.root, paths: ["src/area-3.ts"], limit: 10 });
        const path = (first as { files?: Array<{ recent: unknown }> }).files?.[0]?.recent;
        return store.getFileHistory({
          projectRoot: alpha.root,
          paths: ["src/area-3.ts"],
          limit: 10,
          cursor: nextCursor(path),
        });
      },
      "no hit": (store) => store.getFileHistory({ projectRoot: alpha.root, paths: ["src/none.ts"] }),
      "prefix excluded": (store) => store.getFileHistory({ projectRoot: alpha.root, paths: ["src/shared.ts"] }),
    },
    "listSessionsPage (text query)": {
      // Tracked only, as every product caller asks (the Web, REST and MCP lists).
      "first page": (store) => store.listSessionsPage({ query: "summary", trackedOnly: true, page: 1, pageSize: 20 }),
      "deep page": (store) => store.listSessionsPage({ query: "summary", trackedOnly: true, page: 10, pageSize: 20 }),
      "no hit": (store) => store.listSessionsPage({ query: "zzzqqq", trackedOnly: true, page: 1, pageSize: 20 }),
      "prefix excluded": (store) =>
        store.listSessionsPage({ query: "step", projectId: alpha.id, trackedOnly: true, page: 1, pageSize: 20 }),
    },
    getSessionDetail: {
      "first page": (store) => store.getSessionDetail(relatedSessionId),
      "deep page": (store) => store.getSessionDetail("st-session-2800"),
      "no hit": (store) => store.getSessionDetail("st-session-missing"),
      "prefix excluded": (store) => store.getSessionDetail("st-session-3100"),
    },
    getKnowledgeHistory: {
      "first page": (store) => store.getKnowledgeHistory({ projectRoot: alpha.root, knowledgeId: seedKnowledgeId }),
      "deep page": (store) => {
        const first = store.getKnowledgeHistory({ projectRoot: alpha.root, knowledgeId: seedKnowledgeId, limit: 1 });
        const completeness = first.outcome === "knowledge_history" ? first.history.completeness : undefined;
        const cursor = completeness && "nextCursor" in completeness ? completeness.nextCursor : undefined;
        return store.getKnowledgeHistory({ projectRoot: alpha.root, knowledgeId: seedKnowledgeId, limit: 1, cursor });
      },
      "no hit": (store) => store.getKnowledgeHistory({ projectRoot: alpha.root, knowledgeId: "st-knowledge-missing" }),
      "prefix excluded": (store) => store.getKnowledgeHistory({ projectRoot: beta.root, knowledgeId: seedKnowledgeId }),
    },
    listAgentReads: {
      "first page": (store) => store.listAgentReads({ page: 1, pageSize: 20 }),
      "deep page": (store) => store.listAgentReads({ page: 5, pageSize: 20 }),
      "no hit": (store) => store.listAgentReads({ agentClient: "absent-agent", page: 1, pageSize: 20 }),
      "prefix excluded": (store) => store.listAgentReads({ projectId: alpha.id, page: 1, pageSize: 20 }),
    },
    getGraphPath: {
      "first page": (store) =>
        store.getGraphPath({ projectId: alpha.id, from: `project:${alpha.id}`, to: `file:${alpha.id}:src/area-1.ts` }),
      "deep page": (store) =>
        store.getGraphPath({ projectId: beta.id, from: `project:${beta.id}`, to: `file:${beta.id}:src/area-3.ts` }),
      "no hit": (store) =>
        store.getGraphPath({ projectId: alpha.id, from: `project:${alpha.id}`, to: `file:${alpha.id}:src/none.ts` }),
      "prefix excluded": (store) =>
        store.getGraphPath({
          projectId: sparse.id,
          from: `project:${sparse.id}`,
          to: `file:${sparse.id}:src/shared.ts`,
        }),
    },
    getTimeline: {
      "first page": (store) => store.getTimeline({ from: "2026-01-01", to: "2026-12-31" }),
      "deep page": (store) => store.getTimeline({ from: "2026-01-01", to: "2026-12-31", limit: 50 }),
      "no hit": (store) => store.getTimeline({ from: "2025-01-01", to: "2025-12-31" }),
      "prefix excluded": (store) => store.getTimeline({ from: "2026-01-01", to: "2026-12-31", projectId: alpha.id }),
    },
    "pending Agent review and candidates": {
      "first page": (store) => store.listAgentReviewPending(),
      "deep page": (store) => store.getKnowledgeCandidateContext({ requestId: "st-candidates" }),
      "no hit": (store) => store.getAttention({ projectId: sparse.id, kind: "decision" }),
      "prefix excluded": (store) => store.getAttention({ kind: "decision" }),
    },
    getHotspots: {
      "first page": (store) => store.getHotspots({ limit: 20 }),
      "deep page": (store) =>
        store.getHotspots({ projectId: beta.id, from: "2026-01-02", to: "2026-01-20", limit: 20 }),
      "no hit": (store) => store.getHotspots({ from: "2025-06-01", to: "2025-06-30", limit: 20 }),
      "prefix excluded": (store) => store.getHotspots({ projectId: alpha.id, groupBy: "directory", limit: 20 }),
    },
  };
  return Object.fromEntries(
    Object.entries(reads).flatMap(([name, cases]) =>
      CASES.map((label) => [`${name} (${label})`, cases[label]] as const),
    ),
  );
}

function observe(read: Read, path: string, added = 0) {
  const store = new WorkIntelligenceStore(path);
  try {
    return observeReads(dbOf(store), () => read(store, added));
  } finally {
    store.close();
  }
}

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/**
 * A copy of the fixture file changed by `change`, then brought to where setup left the fixture: the search index caught
 * up and the page reviewed through the current data revision. Every file a comparison measures is made this way. No
 * search read comes first: how far one catches up depends on the clock, and so would the queue rows left to pass.
 */
function copyOf(name: string, change: (store: Store, db: DatabaseSync) => void): string {
  const path = join(directory, `${name}.sqlite`);
  copyFileSync(databasePath, path);
  const store = new WorkIntelligenceStore(path);
  try {
    const db = dbOf(store);
    change(store, db);
    store.getRelatedWork(relatedSessionId);
    buildProjections(store);
    db.prepare(
      `UPDATE knowledge_pages SET reviewed_through_revision = (SELECT data_revision FROM change_revisions WHERE singleton = 1)
       WHERE project_id = ? AND slug = 'pitfalls'`,
    ).run(alpha.id);
  } finally {
    store.close();
  }
  return path;
}

/**
 * Adds `count` tracked projects with no rows. Their ids sort before every generated one, so each project's seek stops
 * at another project's row, as in a file where every project holds some, and never at the end of an index (2 steps
 * apart), which a random id would make vary between files.
 */
function addEmptyTracked(db: DatabaseSync, count: number) {
  const insert = db.prepare(
    `INSERT INTO projects (id, name, root_path, status, created_at, updated_at) VALUES (?, ?, ?, 'tracked', ?, ?)`,
  );
  for (let index = 0; index < count; index += 1) {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    insert.run(id, `Scope added ${index}`, join(directory, `added-${index}`), stamp(-20), stamp(-20));
  }
}

/** The work a read does on top of `before`: statements, rows returned and VM steps. */
function added(before: ObservedRead[], after: ObservedRead[]) {
  const sum = (reads: ObservedRead[], of: (read: ObservedRead) => number) =>
    reads.reduce((total, read) => total + of(read), 0);
  return {
    statements: after.length - before.length,
    rows: sum(after, (read) => read.rows) - sum(before, (read) => read.rows),
    vmSteps: sum(after, (read) => read.vmSteps ?? 0) - sum(before, (read) => read.vmSteps ?? 0),
  };
}

/**
 * The read's statements that read no search table: full-text and path search are driven by the `search_*` tables
 * (named as `sqlite_schema` lists them, so an alias such as `search_events` is no table), which no index leads with a
 * project, so a hit outside the scope is read before it is dropped. The read's other statements are held to E1 and E2.
 */
function withoutSearchTables(reads: ObservedRead[], searchTables: RegExp): ObservedRead[] {
  return reads.filter((read) => !searchTables.test(read.sql));
}

/**
 * The title a context reads for its best Session left out: one row when the answer has room for it, none when not. The
 * list of projects shares that room, so P decides whether it is read and never how much: a step of one, not a slope.
 */
const NAMES_LEFT_OUT = /^SELECT s\.id, s\.title FROM json_each\(\?\) ids CROSS JOIN sessions s /;

/** The other reads of a context, once those of a title it had room for are held to one row in all. */
function withoutNamedLeftOut(name: string, reads: ObservedRead[]): ObservedRead[] {
  if (!name.startsWith("getContext (")) return reads;
  const isNaming = (read: ObservedRead) => NAMES_LEFT_OUT.test(read.sql.replace(/\s+/g, " ").trim());
  const naming = reads.filter(isNaming);
  expect.soft(naming.length, `${name}: titles read for what is left out`).toBeLessThanOrEqual(1);
  expect
    .soft(
      naming.reduce((rows, read) => rows + read.rows, 0),
      `${name}: rows of those`,
    )
    .toBeLessThanOrEqual(1);
  return reads.filter((read) => !isNaming(read));
}

/** The tables full-text and path search read, as `sqlite_schema` names them. */
function searchTablesOf(path: string): RegExp {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const names = (
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'search\\_%' ESCAPE '\\'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    if (names.length === 0) throw new Error("The fixture has no search tables.");
    return new RegExp(`\\b(?:${names.join("|")})\\b`);
  } finally {
    db.close();
  }
}

/** A statement as the equalities compare it: its text with each run of white space one space. */
const normalized = (sql: string) => sql.replace(/\s+/g, " ").trim();

/** The ledger key of one statement of one read. */
const statementKey = (read: string, sql: string) => `${read} | ${sql}`;

/** The columns a Session row maps, as every read of Sessions names them (#659 U1, projection). */
const SESSION_COLUMNS_SQL =
  "s.id, s.project_id, s.external_session_id, s.idempotency_key, s.title, s.summary, s.work_summary_json, s.status, s.execution_status, s.completed_at, s.created_at, s.commit_sha, s.git_branch, s.checkout, s.changed_files_json, s.changed_files_provenance_json, s.changed_file_changes_json, s.verification_json, s.voided_at, s.void_reason, s.started_at, s.updated_at, s.changed_files_confirmed, s.redaction_count, s.agent_client, s.agent_model";

/** The cross-project Session walks, by normalized text. */
const WALK = {
  /** The Session list's page: a limit and an offset. */
  LIST_PAGE: normalized(
    `SELECT ${SESSION_COLUMNS_SQL} FROM sessions s INDEXED BY idx_sessions_completed WHERE s.voided_at IS NULL AND s.project_id IN
    (SELECT p.id FROM projects p INDEXED BY idx_projects_status_id WHERE p.status = 'tracked') ORDER BY
    s.completed_at DESC, s.walk_seq DESC LIMIT ? OFFSET ?`,
  ),
  /** The Session list's cursor page. */
  LIST_CURSOR: normalized(
    `SELECT s.id, s.project_id, s.external_session_id, s.idempotency_key, s.title, s.summary,
    s.work_summary_json, s.status, s.execution_status, s.completed_at, s.created_at, s.commit_sha, s.git_branch, s.checkout,
    s.changed_files_json, s.changed_files_provenance_json, s.changed_file_changes_json, s.verification_json,
    s.voided_at, s.void_reason, s.started_at, s.updated_at, s.changed_files_confirmed, s.redaction_count,
    s.agent_client, s.agent_model, s.walk_seq FROM sessions s INDEXED BY idx_sessions_completed WHERE
    s.voided_at IS NULL AND s.project_id IN (SELECT p.id FROM projects p INDEXED BY idx_projects_status_id WHERE
    p.status = 'tracked') ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT ?`,
  ),
  /** The newest Sessions (the dashboard, a context without a project root). */
  RECENT_SESSIONS: normalized(
    `SELECT ${SESSION_COLUMNS_SQL} FROM sessions s INDEXED BY idx_sessions_completed WHERE s.voided_at IS NULL AND s.project_id IN
    (SELECT p.id FROM projects p INDEXED BY idx_projects_status_id WHERE p.status = 'tracked') ORDER BY
    s.completed_at DESC, s.walk_seq DESC LIMIT ?`,
  ),
  /** The newest recorded decisions of a context without a project root. */
  RECENT_DECISIONS: normalized(
    `SELECT s.id, s.title, s.completed_at, json_extract(s.work_summary_json, '$.decisions') AS decisions_json
    FROM sessions s INDEXED BY idx_sessions_completed WHERE s.project_id IN (SELECT p.id FROM projects p INDEXED
    BY idx_projects_status_id WHERE p.status = 'tracked') AND s.voided_at IS NULL AND
    json_valid(s.work_summary_json) AND json_type(s.work_summary_json, '$.decisions') = 'array' AND
    json_array_length(s.work_summary_json, '$.decisions') > 0 ORDER BY s.completed_at DESC, s.walk_seq DESC
    LIMIT 12`,
  ),
  /** A report's Sessions started in its period. */
  REPORT_STARTED: normalized(
    `SELECT ${SESSION_COLUMNS_SQL} FROM sessions s INDEXED BY idx_sessions_completed WHERE s.voided_at IS NULL AND ${SESSION_NOT_IN_PROGRESS_SQL} AND s.completed_at >= ? AND s.started_at >= ? AND s.started_at < ? AND s.project_id IN (SELECT
    p.id FROM projects p INDEXED BY idx_projects_status_id WHERE p.status = 'tracked') ORDER BY s.completed_at
    DESC, s.walk_seq DESC LIMIT ?`,
  ),
  /** A report's evidence page: Sessions completed in its period. */
  REPORT_COMPLETED: normalized(
    `SELECT ${SESSION_COLUMNS_SQL} FROM sessions s INDEXED BY idx_sessions_completed WHERE s.voided_at IS NULL AND ${SESSION_NOT_IN_PROGRESS_SQL} AND s.completed_at >= ? AND s.completed_at < ? AND s.project_id IN (SELECT p.id FROM projects
    p INDEXED BY idx_projects_status_id WHERE p.status = 'tracked') ORDER BY s.completed_at DESC, s.walk_seq
    DESC LIMIT ?`,
  ),
  /** The Session list's text query. */
  TEXT_QUERY: normalized(
    `SELECT s.id FROM sessions s INDEXED BY idx_sessions_completed WHERE s.voided_at IS NULL AND (CASE WHEN
    wi_list_search_charge(COALESCE(octet_length(s.title), 0) + COALESCE(octet_length(s.summary), 0) +
    COALESCE(octet_length(s.work_summary_json), 0) + COALESCE(octet_length(s.changed_files_json), 0), s.rowid)
    AND (instr(LOWER(s.title), ?) > 0 OR instr(LOWER(s.summary), ?) > 0 OR EXISTS ( SELECT 1 FROM json_each(CASE WHEN
    json_valid(s.work_summary_json) THEN s.work_summary_json ELSE '{}' END) section, json_each(CASE WHEN
    section.type = 'array' THEN section.value ELSE '[]' END) line WHERE instr(LOWER(line.value), ?) > 0 ) OR
    EXISTS ( SELECT 1 FROM json_each(CASE WHEN json_valid(s.changed_files_json) AND
    json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END) file WHERE
    instr(LOWER(file.value), ?) > 0 ) OR COALESCE(wi_list_search_more_again(s.rowid),
    wi_list_search_more((SELECT COALESCE(SUM(octet_length(charged_events.summary)), 0) FROM work_events
    charged_events INDEXED BY idx_events_session_occurred WHERE charged_events.session_id = s.id), s.rowid)) AND
    EXISTS ( SELECT 1 FROM work_events search_events INDEXED BY idx_events_session_occurred WHERE
    search_events.session_id = s.id AND instr(LOWER(search_events.summary), ?) > 0 )) THEN 1 ELSE 0 END) AND
    s.project_id IN (SELECT p.id FROM projects p INDEXED BY idx_projects_status_id WHERE p.status = 'tracked')
    ORDER BY s.completed_at DESC, s.walk_seq DESC`,
  ),
};

/**
 * The statements that do not meet E1 yet, each named by its read and its normalized text: a cross-project Session walk
 * follows `idx_sessions_completed` in time order over every project and drops the rows of the projects out of scope,
 * so each row outside the scope adds work (7 to 70 VM steps a row). Phase 3's list projection reads the scope's range
 * of one index instead (#659, phase-3 inputs E1-E4). The ledger is by statement: every other statement of a listed
 * read is still held to E1. It only shrinks: an entry whose statement meets E1 fails the last test and is removed. E2
 * compares a read's whole added work, which these walks meet, so no entry names it.
 */
const PHASE_3: ReadonlyArray<{ read: string; sql: string; issue: "#659"; reason: string }> = (
  [
    ["listSessionsPage (all projects)", WALK.LIST_PAGE],
    ["listSessionsPage (all projects, page 20)", WALK.LIST_PAGE],
    ["listSessionsByCursor (all projects)", WALK.LIST_CURSOR],
    ["getDashboardSummary", WALK.RECENT_SESSIONS],
    ["getContext (FTS and recent decisions) (prefix excluded)", WALK.RECENT_SESSIONS],
    ["getContext (FTS and recent decisions) (prefix excluded)", WALK.RECENT_DECISIONS],
    ["getReport (decisions, events, evidence) (first page)", WALK.REPORT_STARTED],
    ["getReport (decisions, events, evidence) (deep page)", WALK.REPORT_COMPLETED],
    ["getReport (decisions, events, evidence) (no hit)", WALK.REPORT_STARTED],
    ["listSessionsPage (text query) (first page)", WALK.TEXT_QUERY],
    ["listSessionsPage (text query) (deep page)", WALK.TEXT_QUERY],
    ["listSessionsPage (text query) (no hit)", WALK.TEXT_QUERY],
  ] as const
).map(([read, sql]) => ({
  read,
  sql,
  issue: "#659",
  reason: "Phase 3: a cross-project Session walk reads every project's Sessions by completion time.",
}));

/** The listed statements by key. */
const listed = new Set(PHASE_3.map(({ read, sql }) => statementKey(read, sql)));
/** The listed statements measured, and those seen missing E1 on some run. */
const measured = new Set<string>();
const missed = new Set<string>();

/**
 * Holds a read to E1 statement by statement: the same statements in the same order, and each unlisted one the same rows
 * and VM steps. A listed statement records whether it still misses E1.
 */
function holdE1(read: string, grown: ObservedRead[], base: ObservedRead[]) {
  const [after, before] = [grown, base].map((reads) =>
    reads.map(({ sql, rows, vmSteps }) => ({ sql: normalized(sql), rows, vmSteps })),
  );
  const texts = [after!, before!].map((reads) => reads.map(({ sql }) => sql));
  if (texts[0]!.join("\n") !== texts[1]!.join("\n")) {
    expect.soft(texts[0], `E1 ${read}: statements`).toEqual(texts[1]);
    return;
  }
  after!.forEach((statement, index) => {
    const key = statementKey(read, statement.sql);
    if (!listed.has(key)) {
      expect.soft(statement, `E1 ${key}`).toEqual(before![index]);
      return;
    }
    measured.add(key);
    if (statement.rows !== before![index]!.rows || statement.vmSteps !== before![index]!.vmSteps) missed.add(key);
  });
}

describe("a read's work grows only with its scope (E1, E2)", () => {
  const P = 10;

  it.skipIf(!vmStepsAvailable())("E1: rows of a paused project and empty paused projects add no work", () => {
    const searchTables = searchTablesOf(databasePath);
    const before = copyOf("e1-before", () => undefined);
    const after = copyOf("e1-after", (store, db) => {
      grow(db, 3360, 300, () => ({ project: paused, voided: false }));
      for (let index = 0; index < 20; index += 1) addProject(store, `outside-${index}`, "paused");
    });
    for (const [name, read] of Object.entries(READS)) {
      const [base, grown] = [before, after].map((path) => withoutSearchTables(observe(read, path).reads, searchTables));
      holdE1(name, grown!, base!);
    }
  });

  // One long Session before and 2,001 after: a seek in the long-Session index costs a few steps more where any row
  // follows than in an empty one, which the number of rows does not change.
  it.skipIf(!vmStepsAvailable())("E1: long Sessions of a paused project add no work to the timeline", () => {
    const [before, after] = [1, 2001].map((count) => copyOf(`e1-long-${count}`, (_store, db) => growLong(db, count)));
    const timeline = Object.entries(READS).filter(([name]) => name.startsWith("getTimeline"));
    expect(timeline.length).toBeGreaterThan(0);
    for (const [name, read] of timeline) holdE1(name, observe(read, after!).reads, observe(read, before!).reads);
  });

  it.skipIf(!vmStepsAvailable())(`E2: two batches of ${P} empty tracked projects each add the same work`, () => {
    const searchTables = searchTablesOf(databasePath);
    const files = [0, P, 2 * P].map((count) => copyOf(`e2-${count}`, (_store, db) => addEmptyTracked(db, count)));
    for (const [name, read] of Object.entries(READS)) {
      const [zero, one, two] = files.map((path, index) =>
        withoutNamedLeftOut(name, withoutSearchTables(observe(read, path, index * P).reads, searchTables)),
      );
      expect.soft(added(one!, two!), `E2 ${name}`).toEqual(added(zero!, one!));
    }
  });

  it("lists only texts whose normalized form keeps their meaning: no -- comment, no whitespace in a quote", () => {
    for (const { read, sql } of PHASE_3) expect(ledgerKeyProblems(sql), read).toEqual([]);
  });

  it.skipIf(!vmStepsAvailable())(
    "lists only statements that still miss E1 (a statement that meets it is removed)",
    () => {
      const keys = [...listed];
      expect(
        keys.filter((key) => !measured.has(key)),
        "listed but not measured",
      ).toEqual([]);
      expect(
        keys.filter((key) => !missed.has(key)),
        "listed but meeting E1",
      ).toEqual([]);
    },
  );
});
