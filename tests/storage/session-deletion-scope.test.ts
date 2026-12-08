import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

type Fate = "deleted" | "unlinked" | "kept";
type Ids = Record<string, string>;

/**
 * What permanently deleting a Session does, in the order the delete dialog (session.deleteSessionPermanentlyMessage) and
 * docs/user-guide.md name it; the related-work row is a derived index neither names. `rows` counts the class's rows of the
 * fixture; `linked` counts those still pointing at the Session.
 */
interface DeletionClaim {
  name: string;
  fate: Fate;
  tables: readonly string[];
  rows: readonly string[];
  linked?: string;
}

const AT = "2026-10-01T00:00:00.000Z";

const bySession = (table: string, where = "session_id = :s"): string =>
  `SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`;

const CLAIMS: readonly DeletionClaim[] = [
  { name: "the Session", fate: "deleted", tables: ["sessions"], rows: [bySession("sessions", "id = :s")] },
  { name: "events", fate: "deleted", tables: ["work_events"], rows: [bySession("work_events")] },
  {
    name: "handoff",
    fate: "deleted",
    tables: ["raw_snapshots"],
    rows: [bySession("raw_snapshots", "session_id = :s AND kind = 'handoff'")],
  },
  { name: "Evidence", fate: "deleted", tables: ["evidence"], rows: [bySession("evidence")] },
  { name: "diagrams", fate: "deleted", tables: ["session_diagrams"], rows: [bySession("session_diagrams")] },
  { name: "decisions", fate: "deleted", tables: ["session_decisions"], rows: [bySession("session_decisions")] },
  {
    name: "Agent review items of its decisions",
    fate: "deleted",
    tables: ["agent_review_request_items"],
    rows: [bySession("agent_review_request_items", "source_session_id = :s AND item_kind = 'decision'")],
  },
  {
    name: "edit history",
    fate: "deleted",
    tables: ["session_summary_updates", "session_work_summary_updates", "session_verification_updates"],
    rows: [
      bySession("session_summary_updates"),
      bySession("session_work_summary_updates"),
      bySession("session_verification_updates"),
    ],
  },
  { name: "void history", fate: "deleted", tables: ["void_audit"], rows: [bySession("void_audit")] },
  {
    name: "open items it created, with their history",
    fate: "deleted",
    tables: ["outstanding_items", "outstanding_item_events"],
    rows: [
      bySession("outstanding_items", "source_session_id = :s"),
      bySession("outstanding_item_events", "item_id = :ownItem"),
    ],
  },
  {
    name: "cleanup request rows of its open items",
    fate: "deleted",
    tables: ["outstanding_cleanup_request_items", "outstanding_cleanup_proposal_evidence"],
    rows: [
      bySession("outstanding_cleanup_request_items", "source_session_id = :s"),
      bySession("outstanding_cleanup_proposal_evidence"),
    ],
  },
  {
    name: "links with other Sessions",
    fate: "deleted",
    tables: ["session_links"],
    rows: [bySession("session_links", "session_id = :s"), bySession("session_links", "related_session_id = :s")],
  },
  {
    name: "its Knowledge confirmations and contradictions",
    fate: "deleted",
    tables: ["knowledge_feedback"],
    rows: [
      bySession("knowledge_feedback", "session_id = :s AND kind = 'applied'"),
      bySession("knowledge_feedback", "session_id = :s AND kind = 'contradicted'"),
    ],
  },
  {
    name: "related-work file index",
    fate: "deleted",
    tables: ["related_work_paths", "related_work_dirty"],
    rows: [
      `SELECT (SELECT COUNT(*) FROM related_work_paths WHERE doc_id = :s)
              + (SELECT COUNT(*) FROM related_work_dirty WHERE session_id = :s) AS count`,
    ],
  },
  {
    name: "Agent read lookups by this Session",
    fate: "deleted",
    tables: ["agent_read_audit_records"],
    rows: [bySession("agent_read_audit_records", "record_type = 'session' AND record_id = :s")],
  },
  {
    name: "Agent read log entries naming it",
    fate: "kept",
    tables: ["agent_read_audit"],
    rows: [bySession("agent_read_audit", "instr(session_ids_json, :s) > 0")],
  },
  {
    name: "Knowledge whose latest confirmation is this Session, and that confirmation time",
    fate: "unlinked",
    tables: ["knowledge"],
    rows: [bySession("knowledge", "id = :confirmedKnowledge")],
    linked: bySession(
      "knowledge",
      "id = :confirmedKnowledge AND (last_confirmed_session_id = :s OR last_confirmed_at IS NOT NULL)",
    ),
  },
  {
    name: "Knowledge confirmed later by a person keeps its confirmation time",
    fate: "kept",
    tables: ["knowledge"],
    rows: [
      bySession(
        "knowledge",
        "id = :manualKnowledge AND last_confirmed_session_id IS NULL AND last_confirmed_at = :manualAt",
      ),
    ],
  },
  {
    name: "Knowledge it created",
    fate: "unlinked",
    tables: ["knowledge"],
    rows: [bySession("knowledge", "id = :createdKnowledge")],
    linked: bySession("knowledge", "id = :createdKnowledge AND session_id = :s"),
  },
  {
    name: "candidates from it",
    fate: "unlinked",
    tables: ["knowledge_candidates"],
    rows: [bySession("knowledge_candidates", "id = 'scope-candidate'")],
    linked: bySession("knowledge_candidates", "id = 'scope-candidate' AND session_id = :s"),
  },
  {
    name: "Knowledge pages citing it",
    fate: "kept",
    tables: ["knowledge_pages"],
    rows: [bySession("knowledge_pages", "id = :page AND instr(sections_json, :s) > 0")],
  },
  {
    name: "Knowledge page review position at it",
    fate: "unlinked",
    tables: ["knowledge_pages"],
    rows: [bySession("knowledge_pages", "id = :page")],
    linked: bySession("knowledge_pages", "id = :page AND checked_through_session_id = :s"),
  },
  {
    name: "reports citing it",
    fate: "kept",
    tables: ["report_summaries"],
    rows: [bySession("report_summaries", "id = :report AND instr(source_session_ids_json, :s) > 0")],
  },
  {
    name: "other Sessions' open items it closed keep their status",
    fate: "kept",
    tables: ["outstanding_items"],
    rows: [
      `SELECT COUNT(*) AS count FROM outstanding_items i JOIN outstanding_item_events e ON e.item_id = i.id
       WHERE i.id = :otherItem AND i.status = 'completed' AND e.actor_session_id = :s`,
    ],
  },
];

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

function createTrackedDiskStore(): { store: WorkIntelligenceStore; root: string; databasePath: string } {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-session-delete-scope-"));
  tempDirs.push(directory);
  const root = join(directory, "workspace");
  mkdirSync(root);
  const databasePath = join(directory, "data", "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const project = store.addProject("Session Deletion Scope Fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, root, databasePath };
}

function withDb<T>(databasePath: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(databasePath);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function count(db: DatabaseSync, sql: string, ids: Ids): number {
  const parameters: Record<string, SQLInputValue> = {};
  for (const [, name] of sql.matchAll(/:(\w+)/g)) parameters[name!] = ids[name!] ?? null;
  return (db.prepare(sql).get(parameters) as { count: number }).count;
}

function knowledgeId(store: WorkIntelligenceStore, root: string, title: string, sessionId?: string): string {
  const recorded = store.recordKnowledge({
    projectRoot: root,
    idempotencyKey: `scope-${title}`,
    kind: "gotcha",
    title,
    body: `Synthetic body: ${title}.`,
    appliesTo: ["src/fixture.ts"],
    ...(sessionId ? { sessionId } : {}),
  });
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected synthetic Knowledge to be recorded");
  return recorded.knowledge.id;
}

/** A voided Session with a row in every class of CLAIMS. */
function seedDeletableSession(): { store: WorkIntelligenceStore; databasePath: string; ids: Ids } {
  const { store, root, databasePath } = createTrackedDiskStore();
  const projectId = store.listProjects()[0]!.id;
  const other = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "scope-other",
    title: "Synthetic other Session",
    summary: "Synthetic other summary.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Synthetic item it closes."] },
    changedFiles: ["src/other.ts"],
    verification: { status: "passed" },
  });
  if (other.outcome !== "finalized") throw new Error("Expected the other Session to be finalized");
  const otherItem = withDb(databasePath, (db) =>
    db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ?").get(other.session.id),
  ) as { id: string };
  const confirmedKnowledge = knowledgeId(store, root, "confirmed by the deleted Session");
  const manualKnowledge = knowledgeId(store, root, "confirmed again by a person");
  const contradictedKnowledge = knowledgeId(store, root, "contradicted by the deleted Session");

  const finalized = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "scope-target",
    title: "Synthetic Session to delete",
    summary: "Synthetic summary with a lantern phrase.",
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: "Synthetic decision of the deleted Session.", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: ["Synthetic item it created."],
    },
    handoffContent: "Synthetic handoff for the Session to delete.",
    changedFiles: ["src/fixture.ts"],
    verification: { status: "passed" },
    events: [{ type: "execution", summary: "Synthetic event." }],
    appliedKnowledgeIds: [confirmedKnowledge, manualKnowledge],
    contradictedKnowledgeIds: [contradictedKnowledge],
    resolvedOutstandingItemIds: [otherItem.id],
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected the synthetic Session to be finalized");
  const s = finalized.session.id;

  store.updateKnowledge({ projectRoot: root, knowledgeId: manualKnowledge, confirm: true });
  const createdKnowledge = knowledgeId(store, root, "created by the deleted Session", s);
  store.attachEvidence({ sessionId: s, kind: "test", reference: "synthetic-evidence", summary: "Synthetic." });
  const diagram = store.attachDiagram({
    sessionId: s,
    idempotencyKey: "scope-diagram",
    title: "Flow",
    kind: "architecture",
    formatVersion: 1,
    source: JSON.stringify({ version: 1, nodes: [{ id: "entry", label: "Entry" }] }),
  });
  if (diagram.outcome !== "diagram_attached") throw new Error("Expected a diagram");
  store.updateSessionSummary({ sessionId: s, idempotencyKey: "scope-summary", mode: "append", summary: "More." });
  store.updateSessionWorkSummary({
    sessionId: s,
    idempotencyKey: "scope-work-summary",
    mode: "patch",
    workSummary: { outcomes: ["Synthetic outcome."] },
  });
  store.updateSessionVerification(s, { status: "failed" });
  store.linkSessions({ sessionId: other.session.id, relatedSessionId: s, relation: "related", linked: true }, "web");
  const third = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "scope-third",
    title: "Synthetic third Session",
    summary: "Synthetic third summary.",
    changedFiles: [],
  });
  if (third.outcome !== "finalized") throw new Error("Expected the third Session to be finalized");
  store.linkSessions({ sessionId: s, relatedSessionId: third.session.id, relation: "related", linked: true }, "web");
  expect(store.requestAgentReview({ projectRoot: root, idempotencyKey: "scope-review" })).toMatchObject({
    outcome: "agent_review_request",
  });
  store.recordAgentRead({
    tool: "work_get_session",
    result: store.getSessionDetailForAgent({ sessionId: s, includeRawSnapshots: false }),
  });
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: "pitfalls" });
  const page = store.saveKnowledgePage({
    projectRoot: root,
    slug: "pitfalls",
    idempotencyKey: "scope-page",
    sections: [{ heading: "Lanterns", content: "Synthetic page content.", sourceSessionIds: [s] }],
  });
  if (page.outcome !== "knowledge_page_saved") throw new Error(`Expected a saved page, got ${page.outcome}`);
  const request = store.createReportSynthesisRequest({
    period: "day",
    date: new Date().toISOString().slice(0, 10),
    timeZone: "UTC",
    projectId,
  });
  if (request.outcome !== "report_synthesis_request") throw new Error(`Expected a request, got ${request.outcome}`);
  const report = store.saveReportSummary({
    requestId: request.request.id,
    title: "Synthetic report",
    executiveSummary: "A fictional day.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [s],
    generatedByAgent: "claude",
    promptVersion: "report-synthesis-v2",
  });
  if (report.outcome !== "report_summary_saved") throw new Error(`Expected a saved report, got ${report.outcome}`);

  const ownItem = withDb(databasePath, (db) => {
    db.exec("PRAGMA foreign_keys = ON");
    db.prepare("UPDATE knowledge_pages SET checked_through_session_id = ? WHERE id = ?").run(s, page.page.id);
    db.prepare(
      `INSERT INTO knowledge_candidate_requests (id, project_id, status, requested_at, source_session_ids_json, candidate_count)
       VALUES ('scope-candidate-request', ?, 'pending', ?, ?, 1)`,
    ).run(projectId, AT, JSON.stringify([s]));
    db.prepare(
      `INSERT INTO knowledge_candidates (id, request_id, project_id, session_id, kind, title, body, rationale, status, created_at)
       VALUES ('scope-candidate', 'scope-candidate-request', ?, ?, 'gotcha', 'Candidate', 'Body.', 'Because.', 'proposed', ?)`,
    ).run(projectId, s, AT);
    const item = db.prepare("SELECT id, updated_at FROM outstanding_items WHERE source_session_id = ?").get(s) as {
      id: string;
      updated_at: string;
    };
    db.prepare(
      `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, item_count)
       VALUES ('scope-cleanup', ?, 'scope-cleanup-key', 'awaiting_review', ?, 1)`,
    ).run(projectId, AT);
    db.prepare(
      `INSERT INTO outstanding_cleanup_submissions (id, request_id, project_id, idempotency_key, payload_hash, created_at)
       VALUES ('scope-submission', 'scope-cleanup', ?, 'scope-submission-key', 'hash', ?)`,
    ).run(projectId, AT);
    db.prepare(
      `INSERT INTO outstanding_cleanup_request_items (
         id, request_id, project_id, item_id, source_session_id, position, text,
         item_updated_at, source_updated_at, source_fingerprint, source_completed_at
       ) VALUES ('scope-cleanup-item', 'scope-cleanup', ?, ?, ?, 0, 'Synthetic item it created.', ?, ?, 'fp', ?)`,
    ).run(projectId, item.id, s, item.updated_at, AT, AT);
    db.prepare(
      `INSERT INTO outstanding_cleanup_proposals (
         id, request_id, project_id, request_item_id, submission_id, target_status, reason, review_status, created_at
       ) VALUES ('scope-proposal', 'scope-cleanup', ?, 'scope-cleanup-item', 'scope-submission', 'completed',
         'Synthetic reason.', 'pending', ?)`,
    ).run(projectId, AT);
    db.prepare(
      `INSERT INTO outstanding_cleanup_proposal_evidence (
         id, proposal_id, project_id, session_id, session_updated_at, session_fingerprint, session_completed_at
       ) VALUES ('scope-proposal-evidence', 'scope-proposal', ?, ?, ?, 'fp', ?)`,
    ).run(projectId, s, AT, AT);
    return item.id;
  });
  expect(store.setSessionVoid({ sessionId: s, voided: true, reason: "Recorded as a test." })).toMatchObject({
    outcome: "session_void_updated",
  });
  const manualAt = withDb(databasePath, (db) =>
    db.prepare("SELECT last_confirmed_at AS at FROM knowledge WHERE id = ?").get(manualKnowledge),
  ) as { at: string };

  return {
    store,
    databasePath,
    ids: {
      s,
      ownItem,
      otherItem: otherItem.id,
      confirmedKnowledge,
      manualKnowledge,
      manualAt: manualAt.at,
      createdKnowledge,
      page: page.page.id,
      report: report.summary.id,
    },
  };
}

function tablesReferencingSessions(db: DatabaseSync): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT m.name AS name FROM sqlite_master m, pragma_foreign_key_list(m.name) f
         WHERE m.type = 'table' AND f."table" = 'sessions' ORDER BY m.name`,
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("what the Session delete dialog and user guide say a permanent deletion removes and keeps", () => {
  it("names every table that references a Session", () => {
    const { databasePath } = createTrackedDiskStore();
    const claimed = new Set(CLAIMS.flatMap((claim) => claim.tables));

    const unclaimed = withDb(databasePath, tablesReferencingSessions).filter((table) => !claimed.has(table));

    expect(unclaimed).toEqual([]);
  });

  it("deletes, unlinks and keeps each class exactly as written", () => {
    const { store, databasePath, ids } = seedDeletableSession();
    const measure = () =>
      withDb(databasePath, (db) =>
        CLAIMS.map((claim) => ({
          rows: claim.rows.map((sql) => count(db, sql, ids)),
          linked: claim.linked === undefined ? undefined : count(db, claim.linked, ids),
        })),
      );
    const before = measure();

    store.deleteSession(ids.s!);
    const after = measure();

    const outcome = CLAIMS.map((claim, index) => {
      const was = before[index]!;
      const now = after[index]!;
      const rowsKept = now.rows.every((rows, probe) => rows === was.rows[probe]);
      return {
        name: claim.name,
        seeded: was.rows.every((rows) => rows > 0) && (was.linked === undefined || was.linked > 0),
        matches:
          claim.fate === "deleted"
            ? now.rows.every((rows) => rows === 0)
            : claim.fate === "kept"
              ? rowsKept
              : rowsKept && now.linked === 0,
      };
    });
    expect(outcome).toEqual(CLAIMS.map((claim) => ({ name: claim.name, seeded: true, matches: true })));
  });

  it("leaves a Knowledge page citing it flagged for source review, with the source reported missing", () => {
    const { store, ids } = seedDeletableSession();

    store.deleteSession(ids.s!);

    const pages = store.listKnowledgePages();
    const page = pages.outcome === "knowledge_pages" ? pages.items.find((item) => item.id === ids.page) : undefined;
    expect(page?.needsReview).toBe(true);
    expect(page?.reviewSections?.flatMap((section) => section.sources)).toEqual([
      expect.objectContaining({ sourceSessionId: ids.s, reasons: ["source_missing"] }),
    ]);
  });
});
