import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { maintainDatabase } from "../../packages/storage/src/database-maintenance.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { LAST_RELEASED_SCHEMA_VERSION } from "../helpers/schema-versions.js";
import {
  enterStats,
  enterStatState,
  HOSTILE_STAT_STATES,
  mixedStats,
  observeReads,
  STAT_STATES,
  takeStats,
  type ObservedRead,
  type StatRow,
} from "../helpers/stat-states.js";

// The reads below plan the same, and so do the same counted work, in every planner statistics state a file can hold
// (docs/architecture.md, "查詢計畫不依賴統計"): the shared states (`STAT_STATES`: none, a fresh ANALYZE, statistics from
// when the tables were small, statistics of different ages on one table); statistics taken right after setup, when
// every table held a handful of rows, kept while the data grew (`seed-only`); an analyzed 1.7 file, upgraded, whose old
// indexes keep their statistics while the indexes 1.8 created or changed have none (`upgraded`); the two combined, a
// file analyzed while small and then upgraded (`seed-upgraded`); statistics of different ages on one table where the
// old ones are those of the small file (`seed-mixed`); the statistics the product's own Database maintenance wrote for
// a file of three Sessions, kept while the data grew (`real-seed`); and statistics no
// ANALYZE of the data writes (`HOSTILE_STAT_STATES`); and the S tier's statistics on this small file, alone, mixed and
// made hostile (`S_TIER`). Each read runs on a store opened afresh in each state, so no result cache answers it; its
// statements, the rows they returned and the VM steps (where Node counts them) must match: for one statement and one
// page size, the same work in every state.

type Project = { id: string; root: string };

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-stat-states-"));
const databasePath = join(directory, "stat-states.sqlite");
let alpha: Project;
let beta: Project;
/** A project whose Sessions, added last, the reads exclude; paused after setup. */
let paused: Project;
/** A tracked project with one outstanding item per 20 Sessions (contracts3 L1). */
let sparse: Project;
let old: StatRow[] = [];
let seedOnly: StatRow[] = [];
let fresh: StatRow[] = [];
let realSeed: StatRow[] = [];
/** The indexes an analyzed 1.7 file has statistics for after its upgrade: those 1.8 kept in the same form. */
let releasedIndexes = new Set<string>();
let relatedSessionId = "";
let seedKnowledgeId = "";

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

/**
 * The statistics Database maintenance (`maintainDatabase`, which runs `ANALYZE`) writes for a new file holding three
 * Sessions of one project: what a user who ran it early carries into a file that then grows.
 */
function realSeedStats(): StatRow[] {
  const seedDirectory = join(directory, "real-seed");
  const root = join(seedDirectory, "project");
  mkdirSync(root, { recursive: true });
  const path = join(seedDirectory, "seed.sqlite");
  const store = new WorkIntelligenceStore(path);
  try {
    const project = { id: store.addProject("Seed", root).id, root };
    store.updateProject(project.id, { status: "tracked" });
    for (let index = 0; index < 3; index += 1)
      finalize(
        store,
        project,
        `real-seed-${index}`,
        stamp(-30 + index),
        [`src/seed-${index}.ts`],
        [{ text: "Seed decision.", origin: "agent_autonomous" }],
      );
  } finally {
    store.close();
  }
  maintainDatabase({ databasePath: path, backup: { directory: join(seedDirectory, "backups") } });
  const db = new DatabaseSync(path);
  try {
    return db.prepare("SELECT tbl, idx, stat FROM sqlite_stat1 ORDER BY tbl, idx").all() as StatRow[];
  } finally {
    db.close();
  }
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
    seedOnly = takeStats(db);
    grow(db, 0, 60, place);
    old = takeStats(db);
    grow(db, 60, 3000, place);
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
    fresh = takeStats(db);
  } finally {
    store.close();
  }
  releasedIndexes = keptThroughUpgrade();
  realSeed = realSeedStats();
});

/**
 * Each index and each table without one, by the name `sqlite_stat1` gives it, with its definition: a primary-key
 * index has none of its own, so it carries its table's, which a rebuild of the table changes.
 */
function statKeys(db: DatabaseSync): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT m.name, m.type, COALESCE(m.sql, (SELECT t.sql FROM sqlite_master t WHERE t.name = m.tbl_name)) AS sql
       FROM sqlite_master m WHERE m.type IN ('index', 'table')`,
    )
    .all() as Array<{ name: string; type: string; sql: string }>;
  return new Map(rows.map((row) => [`${row.type} ${row.name}`, row.sql.replace(/\s+/g, " ")]));
}

/**
 * The statistics an analyzed 1.7 file keeps after its upgrade: the upgrade runs no ANALYZE, and dropping an index or
 * rebuilding a table removes its `sqlite_stat1` rows, so only an index (or index-less table) 1.7 had in the same form
 * keeps its row.
 */
function keptThroughUpgrade(): Set<string> {
  const copy = join(directory, "released.sqlite");
  copyFileSync(databasePath, copy);
  const raw = new DatabaseSync(copy);
  try {
    const current = statKeys(raw);
    undoMigrationsAfter(raw, LAST_RELEASED_SCHEMA_VERSION);
    const released = statKeys(raw);
    return new Set([...current].filter(([key, sql]) => released.get(key) === sql).map(([key]) => key));
  } finally {
    raw.close();
    rmSync(copy, { force: true });
  }
}

/** The rows of `stats` an upgrade keeps (`keptThroughUpgrade`). */
function keptStats(stats: StatRow[]): StatRow[] {
  return stats.filter((row) => releasedIndexes.has(row.idx === null ? `table ${row.tbl}` : `index ${row.idx}`));
}

/**
 * The `sqlite_stat1` an ANALYZE wrote for the S tier (5,000 Sessions, `packages/storage/bench/lib/synthetic-scale.mjs`).
 * The planner reads only these numbers, not the rows, so the small fixture plans as the S tier would; mixed with the
 * small file's statistics and turned hostile, they make the plan choices the S tier showed that the small numbers do
 * not. Regenerate it with `ANALYZE` of an S-tier file when an index it names changes (the first test fails).
 */
const S_TIER: StatRow[] = JSON.parse(
  readFileSync(new URL("../fixtures/s-tier-stat1.json", import.meta.url), "utf8"),
) as StatRow[];

/**
 * The statements whose work still depends on the statistics, each with the states it may differ in (all when none are
 * named) and why no statistics-free form exists; only their text and rows are compared. Each must still differ in some
 * state, so an entry that no longer does is removed (the last test).
 */
const STATISTICS_DEPENDENT: Array<{ sql: string; states?: ReadonlySet<string>; reason: string }> = [
  {
    sql: "search_chunks c NOT INDEXED ON c.id = search_fts.rowid",
    states: new Set(["one-row", "garbage"]),
    reason:
      "A full-text hit's chunk is a join on `search_chunks`'s rowid (`byRowid`), and a rowid table always offers the " +
      "planner a full scan beside the rowid seek. When the statistics say the table holds at most one row, the scan's " +
      "prerequisites are a subset of the seek's at no higher cost or output, so SQLite discards the seek " +
      "(`whereLoopFindLesser`) and scans the chunks per hit; only `INDEXED BY` takes the scan away, and no index leads " +
      "with the rowid. ANALYZE writes such numbers only for a file that held one indexed chunk at the time.",
  },
];
const dependentSeen = new Set<string>();

/** The listed statement `sql` is, when its work may differ in `state`. */
function statisticsDependent(sql: string, state: string): string | undefined {
  return STATISTICS_DEPENDENT.find((entry) => sql.includes(entry.sql) && (entry.states?.has(state) ?? true))?.sql;
}

/** Every statistics state, by name, and how it fills `sqlite_stat1`. */
const STATES: Record<string, (db: DatabaseSync) => void> = {
  "s-tier": (db) => enterStats(db, S_TIER),
  "s-tier-seed-mixed": (db) => enterStats(db, mixedStats(seedOnly, S_TIER, false)),
  "s-tier-seed-mixed-inverse": (db) => enterStats(db, mixedStats(seedOnly, S_TIER, true)),
  "s-tier-real-mixed": (db) => enterStats(db, mixedStats(realSeed, S_TIER, false)),
  "s-tier-real-mixed-inverse": (db) => enterStats(db, mixedStats(realSeed, S_TIER, true)),
  "s-tier-flags": (db) => enterStats(db, HOSTILE_STAT_STATES.flags(S_TIER)),
  ...Object.fromEntries(
    STAT_STATES.map((state) => [state, (db: DatabaseSync) => enterStatState(db, state, old, fresh)] as const),
  ),
  "seed-only": (db) => enterStats(db, seedOnly),
  upgraded: (db) => enterStats(db, keptStats(fresh)),
  "seed-upgraded": (db) => enterStats(db, keptStats(seedOnly)),
  "seed-mixed": (db) => enterStats(db, mixedStats(seedOnly, fresh, false)),
  "real-seed": (db) => enterStats(db, realSeed),
  ...Object.fromEntries(
    Object.entries(HOSTILE_STAT_STATES).map(
      ([state, make]) => [state, (db: DatabaseSync) => enterStats(db, make(fresh))] as const,
    ),
  ),
};

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

type Store = WorkIntelligenceStore;

/** The first page and a continuation page of the sparse project's pending items, at one page size. */
const OUTSTANDING_PAGES = [1, 2] as const;
function outstandingPage(page: number) {
  return (store: Store) => store.listOutstandingItems({ projectId: sparse.id, status: "pending", page, pageSize: 5 });
}
const CASES = ["first page", "deep page", "no hit", "prefix excluded"] as const;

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
  "getGraph (all projects)": (store) => store.getGraph({}),
  getDashboardSummary: (store) => store.getDashboardSummary(),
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
function gapReads(): Record<string, (store: Store) => unknown> {
  const reads: Record<string, Record<(typeof CASES)[number], (store: Store) => unknown>> = {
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
      "first page": (store) => store.getReport({ period: "month", date: "2026-02-11" }),
      "deep page": (store) => store.getReport({ period: "year", date: "2026-02-11", evidencePage: 2 }),
      "no hit": (store) => store.getReport({ period: "month", date: "2025-06-11" }),
      "prefix excluded": (store) => store.getReport({ period: "month", date: "2026-05-20", projectId: alpha.id }),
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
      "prefix excluded": (store) => store.getGraph({ pageSize: 60 }),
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
      "first page": (store) => store.listSessionsPage({ query: "summary", page: 1, pageSize: 20 }),
      "deep page": (store) => store.listSessionsPage({ query: "summary", page: 10, pageSize: 20 }),
      "no hit": (store) => store.listSessionsPage({ query: "zzzqqq", page: 1, pageSize: 20 }),
      "prefix excluded": (store) =>
        store.listSessionsPage({ query: "step", projectId: alpha.id, page: 1, pageSize: 20 }),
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

function observe(state: string, read: (store: WorkIntelligenceStore) => unknown, path = databasePath) {
  const store = new WorkIntelligenceStore(path);
  try {
    const db = dbOf(store);
    STATES[state]!(db);
    return observeReads(db, () => read(store));
  } finally {
    store.close();
  }
}

/**
 * The work of each statement: its text, the rows it returned and its VM steps, where Node counts them. The plan is
 * not compared: two plans that do the same work are the same read, and one plan can do different work (a Bloom filter
 * or a seek key the statistics chose prints the same); it is printed to diagnose a difference.
 */
function shape(reads: ObservedRead[]) {
  return reads.map(({ sql, rows, vmSteps }) => ({ sql: sql.replace(/\s+/g, " ").trim(), rows, vmSteps }));
}

/**
 * A copy of the fixture file changed by `change`, then brought to where setup left the fixture: the search index caught
 * up and the page reviewed through the current data revision. Every file a comparison measures is made this way.
 */
function copyOf(name: string, change: (store: Store, db: DatabaseSync) => void): string {
  const path = join(directory, `${name}.sqlite`);
  copyFileSync(databasePath, path);
  const store = new WorkIntelligenceStore(path);
  try {
    const db = dbOf(store);
    change(store, db);
    store.getRelatedWork(relatedSessionId);
    store.recall({ q: "summary" });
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
    insert.run(id, `Stat added ${index}`, join(directory, `added-${index}`), stamp(-20), stamp(-20));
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
 * Whether a statement of the read reads a `search_*` table: full-text and path search are driven by those tables,
 * which no index leads with a project, so a hit outside the scope is read before it is dropped.
 */
function readsSearchIndex(reads: ObservedRead[]): boolean {
  return reads.some((read) => /\bsearch_\w+/.test(read.sql));
}

/** The result without the server clock, which differs between any two calls. */
function withoutClock(result: unknown): unknown {
  return JSON.parse(JSON.stringify(result ?? null, (key, value) => (key === "serverTime" ? undefined : value)));
}

describe("reads whose plan does not depend on the planner statistics", () => {
  it("has S-tier statistics for indexes and tables this schema has", () => {
    const store = new WorkIntelligenceStore(databasePath);
    try {
      const names = new Set(
        (
          dbOf(store).prepare("SELECT name FROM sqlite_schema WHERE type IN ('table', 'index')").all() as Array<{
            name: string;
          }>
        ).map((row) => row.name),
      );
      expect(S_TIER.filter((row) => !names.has(row.idx ?? row.tbl))).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("has statistics that differ between the states", () => {
    expect(old.length).toBeGreaterThan(0);
    expect(fresh.map((row) => row.stat)).not.toEqual(old.map((row) => row.stat));
    expect(seedOnly.length).toBeGreaterThan(0);
    // The upgrade keeps some statistics and drops others, or the state would equal "analyzed" or "none".
    const kept = keptStats(fresh);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(fresh.length);
  });

  for (const [name, read] of Object.entries(READS)) {
    it(`${name}: the same statements, rows and VM steps in every statistics state`, () => {
      const none = observe("none", read);
      expect(none.reads.length, name).toBeGreaterThan(0);
      for (const state of Object.keys(STATES).filter((state) => state !== "none")) {
        const other = observe(state, read);
        const expected = shape(none.reads);
        const actual = shape(other.reads);
        expect.soft(actual.length, `${name} [${state}]: statements`).toBe(expected.length);
        actual.forEach((entry, index) => {
          const base = expected[index];
          const dependent = statisticsDependent(entry.sql, state);
          if (dependent !== undefined && base !== undefined && base.sql === entry.sql) {
            if (entry.vmSteps !== base.vmSteps) dependentSeen.add(dependent);
            expect.soft({ sql: entry.sql, rows: entry.rows }, `${name} [${state}]: ${entry.sql}`).toEqual({
              sql: base.sql,
              rows: base.rows,
            });
            return;
          }
          expect
            .soft(
              entry,
              `${name} [${state}]: ${entry.sql}\n${none.reads[index]?.plan}\n-- ${state}:\n${other.reads[index]?.plan}`,
            )
            .toEqual(base);
        });
        expect.soft(withoutClock(other.result), `${name} [${state}]`).toEqual(withoutClock(none.result));
      }
    });
  }
});

describe("the statements still listed as depending on the statistics", () => {
  it.skipIf(!vmStepsAvailable())("each still differs in some state (an entry that no longer does is removed)", () => {
    expect(STATISTICS_DEPENDENT.filter((entry) => !dependentSeen.has(entry.sql)).map((entry) => entry.sql)).toEqual([]);
    expect(STATISTICS_DEPENDENT.every((entry) => entry.reason.trim().length > 0)).toBe(true);
  });
});

// The closed form of a read's work is W = c0 + wP * P + wN * N (docs/architecture.md, "查詢計畫不依賴統計"): P the
// tracked projects in scope, N the rows the answer must read. Two equalities pin it with no constant: rows outside the
// scope add no work (E1), and each added tracked project adds the same work (E2). Reads of the search index are out of
// both (`readsSearchIndex`).
describe("a read's work grows only with its scope (E1, E2)", () => {
  const P = 10;

  it.skipIf(!vmStepsAvailable())("E1: rows of a paused project and empty paused projects add no work", () => {
    const before = copyOf("e1-before", () => undefined);
    const after = copyOf("e1-after", (store, db) => {
      grow(db, 3360, 300, () => ({ project: paused, voided: false }));
      for (let index = 0; index < 20; index += 1) addProject(store, `outside-${index}`, "paused");
    });
    for (const [name, read] of Object.entries(READS)) {
      const base = observe("none", read, before).reads;
      if (readsSearchIndex(base)) continue;
      expect.soft(shape(observe("none", read, after).reads), `E1 ${name}`).toEqual(shape(base));
    }
  });

  it.skipIf(!vmStepsAvailable())(`E2: two batches of ${P} empty tracked projects each add the same work`, () => {
    const files = [0, P, 2 * P].map((count) => copyOf(`e2-${count}`, (_store, db) => addEmptyTracked(db, count)));
    for (const [name, read] of Object.entries(READS)) {
      const [zero, one, two] = files.map((path) => observe("none", read, path).reads);
      if (readsSearchIndex(zero!)) continue;
      expect.soft(added(one!, two!), `E2 ${name}: second batch against first`).toEqual(added(zero!, one!));
    }
  });
});

/** The SQLite this run plans with, named in the test title so the output shows it. */
const SQLITE_VERSION = (() => {
  const db = new DatabaseSync(":memory:");
  try {
    return (db.prepare("SELECT sqlite_version() AS version").get() as { version: string }).version;
  } finally {
    db.close();
  }
})();

describe("the outstanding list's Session walk (contracts3 L1, L3)", () => {
  // The conditions hold whatever the version; when a new SQLite plans the walk otherwise, they fail.
  it(`runs as a co-routine, with no Bloom filter and no sort of the whole order, in every statistics state (sqlite_version() ${SQLITE_VERSION})`, () => {
    console.log(`sqlite_version() ${SQLITE_VERSION}`);
    for (const page of OUTSTANDING_PAGES) {
      for (const state of Object.keys(STATES)) {
        const walks = observe(state, outstandingPage(page)).reads.filter((read) => /LIMIT -1\)/.test(read.sql));
        expect(walks.length, `page ${page} [${state}]`).toBeGreaterThan(0);
        for (const { plan } of walks) {
          const label = `page ${page} [${state}]\n${plan}`;
          expect.soft(plan, label).toMatch(/CO-ROUTINE/);
          expect.soft(plan, label).not.toMatch(/BLOOM FILTER/);
          // `USE TEMP B-TREE FOR LAST n TERMS OF ORDER BY` sorts within one Session and is allowed.
          expect.soft(plan, label).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/);
        }
      }
    }
  });
});
