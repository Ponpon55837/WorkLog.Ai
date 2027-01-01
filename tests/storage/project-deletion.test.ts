import { buildProjections } from "../helpers/build-projections.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import {
  databaseUnavailableReason,
  ProjectDeletionError,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { KEEPS_ROWS_NAMING_REMOVED_DATA } from "./project-data-lists.js";
import { seedProjectDataWorld } from "./project-data-world.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function createDiskStore(): { store: WorkIntelligenceStore; directory: string; databasePath: string } {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-project-delete-"));
  tempDirs.push(directory);
  const databasePath = join(directory, "data", "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  return { store, directory, databasePath };
}

function deletionFailure(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

function backupFileNames(directory: string): string[] {
  return readdirSync(directory).filter((name) => name.endsWith(".sqlite"));
}

function createDeletableProject(backupDirectory?: string) {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-project-delete-errors-"));
  tempDirs.push(directory);
  const databasePath = join(directory, "work-intelligence.sqlite");
  const backups = backupDirectory ?? join(directory, "backups");
  const store = new WorkIntelligenceStore(databasePath, { backup: { directory: backups } });
  stores.push(store);
  const root = join(directory, "deletable");
  mkdirSync(root);
  const project = store.addProject("Deletable Fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  const session = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "project-delete-error-session",
    title: "Session that must survive a refused deletion",
    summary: "Synthetic Session for deletion error paths.",
  });
  if (session.outcome !== "finalized") throw new Error("Expected the fixture Session to finalize");
  return { store, directory, databasePath, backups, project, sessionId: session.session.id };
}

describe("project deletion", () => {
  it("says where the sets a restore kept are and how many, each once whichever of its files are there", () => {
    const { store, directory, databasePath, project } = createDeletableProject();
    const kept = (id: string) => `${databasePath}.replaced-20310101T00000${id}Z-0000000${id}`;
    for (const file of [
      kept("1"),
      `${kept("1")}-wal`,
      `${kept("1")}-shm`,
      `${kept("2")}-journal`,
      `${kept("3")}.leaving`,
      join(directory, "other.sqlite.replaced-20310101T000000Z-00000000"),
    ])
      writeFileSync(file, "synthetic");
    expect(store.deleteProject(project.id, project.name).keptByRestore).toEqual({ folder: directory, count: 3 });
  });

  it("says nothing of kept sets when there is none", () => {
    const { store, project } = createDeletableProject();
    expect(store.deleteProject(project.id, project.name)).not.toHaveProperty("keptByRestore");
  });

  it.skipIf(process.platform === "win32")("finds them beside the file a linked database path stands for", () => {
    const { store, directory, databasePath, project } = createDeletableProject();
    store.close();
    stores.splice(stores.indexOf(store), 1);
    const linked = join(directory, "linked");
    mkdirSync(linked);
    symlinkSync(databasePath, join(linked, "work.sqlite"));
    writeFileSync(`${databasePath}.replaced-20310101T000000Z-00000000`, "synthetic");
    const reopened = new WorkIntelligenceStore(join(linked, "work.sqlite"));
    stores.push(reopened);
    const { keptByRestore } = reopened.deleteProject(project.id, project.name);
    expect(keptByRestore).toEqual({ folder: realpathSync(directory), count: 1 });
  });

  it("keeps a report whose list of sources cannot be read, and names it before and after", () => {
    vi.useFakeTimers({ now: Date.UTC(2031, 0, 2, 8), toFake: ["Date"] });
    const { store, databasePath, project, sessionId } = createDeletableProject();
    const publish = (title: string, projectId?: string) => {
      const created = store.createReportSynthesisRequest({
        period: "day",
        date: "2031-01-02",
        timeZone: "UTC",
        ...(projectId ? { projectId } : {}),
      });
      if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request.");
      const saved = store.saveReportSummary({
        requestId: created.request.id,
        title,
        executiveSummary: "A synthetic day.",
        highlights: [],
        risks: [],
        decisions: [],
        nextSteps: [],
        sourceSessionIds: [sessionId],
        generatedByAgent: "claude",
        promptVersion: "report-synthesis-v2",
      });
      if (saved.outcome !== "report_summary_saved") throw new Error(`Expected a saved summary, got ${saved.outcome}.`);
      return { id: saved.summary.id, requestId: created.request.id };
    };
    const ofProject = publish("Of the project", project.id);
    const undecided = publish("Undecided");
    const requestCites = publish("Its request still cites it");
    publish("Cites it");

    const db = new DatabaseSync(databasePath);
    try {
      const damage = db.prepare("UPDATE report_summaries SET source_session_ids_json = ? WHERE id = ?");
      damage.run("[damaged", ofProject.id);
      damage.run("[damaged", undecided.id);
      damage.run("[damaged", requestCites.id);
      db.prepare("UPDATE report_synthesis_requests SET source_session_ids_json = '[]' WHERE id = ?").run(
        undecided.requestId,
      );
      const listed = {
        count: 1,
        items: [
          { id: undecided.id, title: "Undecided", period: "day", rangeFrom: "2031-01-02", rangeTo: "2031-01-02" },
        ],
      };
      expect(store.getProjectDeletionImpact("missing")).toEqual({ outcome: "not_found", projectId: "missing" });
      expect(store.getProjectDeletionImpact(project.id)).toEqual({
        outcome: "project_deletion_impact",
        projectId: project.id,
        undeterminedReports: listed,
      });
      expect(store.deleteProject(project.id, project.name).undeterminedReports).toEqual(listed);
      const left = db.prepare("SELECT id, source_session_ids_json AS sources FROM report_summaries").all();
      expect(left).toEqual([{ id: undecided.id, sources: "[damaged" }]);
    } finally {
      db.close();
    }
  });

  it("says nothing of undecided reports when there is none", () => {
    const { store, project } = createDeletableProject();
    expect(store.getProjectDeletionImpact(project.id)).toMatchObject({ undeterminedReports: { items: [], count: 0 } });
    expect(store.deleteProject(project.id, project.name)).not.toHaveProperty("undeterminedReports");
  });

  it("backs up first, deletes related and cross-project data atomically, and keeps a content-free audit", () => {
    const { store, directory, databasePath } = createDiskStore();
    const targetRoot = join(directory, "target-workspace");
    const otherRoot = join(directory, "other-workspace");
    mkdirSync(targetRoot);
    mkdirSync(otherRoot);
    const targetProject = store.addProject("Deletion Fixture", targetRoot);
    const otherProject = store.addProject("Related Fixture", otherRoot);
    store.updateProject(targetProject.id, { status: "tracked" });
    store.updateProject(otherProject.id, { status: "tracked" });

    const targetSession = store.finalizeSession({
      projectRoot: targetRoot,
      idempotencyKey: "project-delete-target-session",
      title: "Synthetic deletion source",
      summary: "Synthetic target summary for project deletion coverage.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: "Synthetic autonomous decision for deletion coverage.", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: ["Synthetic outstanding item for deletion coverage."],
      },
      handoffContent: "Synthetic target handoff contains deletion search phrase.",
      changedFiles: ["src/target.ts"],
      verification: { status: "passed" },
      events: [{ type: "execution", summary: "Synthetic target event." }],
    });
    const otherSession = store.finalizeSession({
      projectRoot: otherRoot,
      idempotencyKey: "project-delete-other-session",
      title: "Unrelated project session",
      summary: "This unrelated session must remain available after cleanup.",
      changedFiles: ["src/other.ts"],
      verification: { status: "passed" },
    });
    expect(targetSession.outcome).toBe("finalized");
    expect(otherSession.outcome).toBe("finalized");
    if (targetSession.outcome !== "finalized" || otherSession.outcome !== "finalized") {
      throw new Error("Expected both synthetic sessions to be finalized");
    }

    const targetSessionId = targetSession.session.id;
    const otherSessionId = otherSession.session.id;
    store.attachEvidence({
      sessionId: targetSessionId,
      kind: "test",
      reference: "synthetic-project-delete-evidence",
      summary: "Synthetic evidence for deletion coverage.",
    });
    store.updateSessionVerification(
      targetSessionId,
      { status: "failed", summary: "Synthetic verification update." },
      "web",
    );
    store.updateSessionSummary({
      sessionId: targetSessionId,
      idempotencyKey: "project-delete-summary-update",
      mode: "append",
      summary: "Synthetic summary update.",
    });
    store.updateSessionWorkSummary(
      {
        sessionId: targetSessionId,
        idempotencyKey: "project-delete-work-summary-update",
        mode: "patch",
        workSummary: { outcomes: ["Synthetic work summary update."] },
      },
      "web",
    );
    const knowledge = store.recordKnowledge(
      {
        projectRoot: targetRoot,
        idempotencyKey: "project-delete-knowledge",
        kind: "gotcha",
        title: "Synthetic target knowledge",
        body: "Synthetic target knowledge body for deletion coverage.",
        sessionId: targetSessionId,
      },
      "agent",
    );
    expect(knowledge.outcome).toBe("knowledge_recorded");
    if (knowledge.outcome !== "knowledge_recorded") {
      throw new Error("Expected synthetic Knowledge to be recorded");
    }
    const linked = store.linkSessions(
      { sessionId: otherSessionId, relatedSessionId: targetSessionId, relation: "related", linked: true },
      "web",
    );
    expect(linked.outcome).toBe("session_link_updated");
    store.requestKnowledgeCandidates(targetRoot);

    const seed = new DatabaseSync(databasePath);
    try {
      const at = "2026-09-26T00:00:00.000Z";
      const candidateRequestId = "delete-fixture-candidate-request";
      seed
        .prepare(
          `INSERT INTO knowledge_candidate_requests
         (id, project_id, status, requested_at, source_session_ids_json, candidate_count)
         VALUES (?, ?, 'cancelled', ?, ?, 1)`,
        )
        .run(candidateRequestId, targetProject.id, at, JSON.stringify([targetSessionId]));
      seed
        .prepare(
          `INSERT INTO raw_snapshots (id, session_id, project_id, kind, content, captured_at)
           VALUES (?, ?, ?, 'handoff', ?, ?)`,
        )
        .run(
          "delete-fixture-cross-project-snapshot",
          targetSessionId,
          otherProject.id,
          "Synthetic related snapshot",
          at,
        );
      seed
        .prepare(
          `INSERT INTO evidence (id, session_id, project_id, kind, reference, summary, captured_at)
           VALUES (?, ?, ?, 'test', ?, ?, ?)`,
        )
        .run(
          "delete-fixture-cross-project-evidence",
          targetSessionId,
          otherProject.id,
          "synthetic-related-evidence",
          "Synthetic related evidence",
          at,
        );
      seed
        .prepare(
          `INSERT INTO void_audit (id, target_type, target_id, session_id, project_id, action, occurred_at)
           VALUES (?, 'session', ?, ?, ?, 'voided', ?)`,
        )
        .run("delete-fixture-cross-project-void-audit", targetSessionId, targetSessionId, otherProject.id, at);
      seed
        .prepare(
          `INSERT INTO knowledge_candidates
         (id, request_id, project_id, session_id, kind, title, body, rationale, status, created_at)
         VALUES (?, ?, ?, ?, 'gotcha', ?, ?, ?, 'proposed', ?)`,
        )
        .run(
          "delete-fixture-candidate",
          candidateRequestId,
          targetProject.id,
          targetSessionId,
          "Synthetic candidate",
          "Synthetic candidate body",
          "Synthetic candidate rationale",
          at,
        );

      const reportRequestId = "delete-fixture-global-report-request";
      seed
        .prepare(
          `INSERT INTO report_synthesis_requests
         (id, idempotency_key, scope_type, period, range_from, range_to, status, requested_at, source_session_ids_json)
         VALUES (?, ?, 'all', 'day', '2026-09-26', '2026-09-26', 'completed', ?, ?)`,
        )
        .run(reportRequestId, "delete-fixture-global-report", at, JSON.stringify([targetSessionId]));
      seed
        .prepare(
          `INSERT INTO report_summaries
         (id, request_id, period, range_from, range_to, title, executive_summary, source_session_ids_json,
          generated_by_agent, prompt_version, created_at)
         VALUES (?, ?, 'day', '2026-09-26', '2026-09-26', ?, ?, ?, 'synthetic-test', 'test-v1', ?)`,
        )
        .run(
          "delete-fixture-global-report-summary",
          reportRequestId,
          "Synthetic report title",
          "Synthetic report executive summary",
          JSON.stringify([targetSessionId]),
          at,
        );

      seed
        .prepare(
          `INSERT INTO metadata_backfill_requests
         (id, idempotency_key, scope_type, status, requested_at, source_session_ids_json)
         VALUES (?, ?, 'all', 'pending', ?, ?)`,
        )
        .run(
          "delete-fixture-global-backfill",
          "delete-fixture-global-backfill-key",
          at,
          JSON.stringify([targetSessionId]),
        );

      const cleanupItem = seed
        .prepare("SELECT id, position, text, updated_at FROM outstanding_items WHERE source_session_id = ? LIMIT 1")
        .get(targetSessionId) as { id: string; position: number; text: string; updated_at: string };
      const cleanupSource = seed
        .prepare("SELECT updated_at, completed_at FROM sessions WHERE id = ?")
        .get(targetSessionId) as { updated_at: string; completed_at: string };
      const cleanupRequestId = "delete-fixture-cleanup-request";
      const cleanupSubmissionId = "delete-fixture-cleanup-submission";
      const cleanupRequestItemId = "delete-fixture-cleanup-request-item";
      const cleanupProposalId = "delete-fixture-cleanup-proposal";
      const cleanupAt = "2026-09-26T00:01:00.000Z";
      seed
        .prepare(
          `INSERT INTO outstanding_cleanup_requests
         (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
         VALUES (?, ?, ?, 'completed', ?, ?, 1)`,
        )
        .run(cleanupRequestId, targetProject.id, "delete-fixture-cleanup-request-key", at, cleanupAt);
      seed
        .prepare(
          `INSERT INTO outstanding_cleanup_submissions
         (id, request_id, project_id, idempotency_key, payload_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          cleanupSubmissionId,
          cleanupRequestId,
          targetProject.id,
          "delete-fixture-cleanup-submission-key",
          "a".repeat(64),
          cleanupAt,
        );
      seed
        .prepare(
          `INSERT INTO outstanding_cleanup_request_items
         (id, request_id, project_id, item_id, source_session_id, position, text, item_updated_at,
          source_updated_at, source_fingerprint, source_completed_at, examined_submission_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          cleanupRequestItemId,
          cleanupRequestId,
          targetProject.id,
          cleanupItem.id,
          targetSessionId,
          cleanupItem.position,
          cleanupItem.text,
          cleanupItem.updated_at,
          cleanupSource.updated_at,
          "source-version-fixture",
          cleanupSource.completed_at,
          cleanupSubmissionId,
        );
      seed
        .prepare(
          `INSERT INTO outstanding_cleanup_proposals
         (id, request_id, project_id, request_item_id, submission_id, target_status, reason, review_status,
          created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, 'completed', ?, 'accepted', ?, ?)`,
        )
        .run(
          cleanupProposalId,
          cleanupRequestId,
          targetProject.id,
          cleanupRequestItemId,
          cleanupSubmissionId,
          "Synthetic evidence supports this accepted cleanup decision.",
          cleanupAt,
          cleanupAt,
        );
      seed
        .prepare(
          `INSERT INTO outstanding_cleanup_proposal_evidence
         (id, proposal_id, project_id, session_id, session_updated_at, session_fingerprint, session_completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "delete-fixture-cleanup-evidence-link",
          cleanupProposalId,
          targetProject.id,
          targetSessionId,
          cleanupSource.updated_at,
          "evidence-version-fixture",
          cleanupSource.completed_at,
        );
      seed
        .prepare("UPDATE outstanding_items SET status = 'completed', updated_at = ? WHERE id = ?")
        .run(cleanupAt, cleanupItem.id);
      seed
        .prepare(
          `INSERT INTO outstanding_item_events
         (id, item_id, project_id, from_status, to_status, source, actor_session_id, created_at,
          cleanup_request_id, cleanup_proposal_id)
         VALUES (?, ?, ?, 'pending', 'completed', 'web', NULL, ?, ?, ?)`,
        )
        .run(
          "delete-fixture-cleanup-event",
          cleanupItem.id,
          targetProject.id,
          cleanupAt,
          cleanupRequestId,
          cleanupProposalId,
        );
      seed
        .prepare(
          `INSERT INTO agent_review_requests
         (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
         VALUES ('delete-fixture-review-request', ?, 'delete-fixture-review-request-key', 'completed', ?, ?, 1)`,
        )
        .run(targetProject.id, cleanupAt, cleanupAt);
      seed
        .prepare(
          `INSERT INTO agent_review_submissions
         (id, request_id, project_id, idempotency_key, payload_hash, results_json, created_at)
         VALUES ('delete-fixture-review-submission', 'delete-fixture-review-request', ?, 'delete-fixture-review-submission-key', ?, '[]', ?)`,
        )
        .run(targetProject.id, "b".repeat(64), cleanupAt);
      seed
        .prepare(
          `INSERT INTO agent_review_request_items
         (id, request_id, project_id, item_kind, item_id, source_session_id, position, fingerprint, submission_id,
          verdict, outcome, reason, decided_at)
         VALUES ('delete-fixture-review-item', 'delete-fixture-review-request', ?, 'decision', 'delete-fixture-decision', ?, 0, ?,
                 'delete-fixture-review-submission', 'confirm', 'applied', 'Synthetic review reason.', ?)`,
        )
        .run(targetProject.id, targetSessionId, "c".repeat(64), cleanupAt);
    } finally {
      seed.close();
    }

    expect(store.recall({ q: "deletion search phrase", limit: 10 })).toMatchObject({ outcome: "recall" });
    const mismatched = (): unknown => store.deleteProject(targetProject.id, "Wrong Fixture Name");
    expect(mismatched).toThrowError(ProjectDeletionError);
    expect(store.listProjects().some((project) => project.id === targetProject.id)).toBe(true);

    buildProjections(store);
    const result = store.deleteProject(targetProject.id, "Deletion Fixture");
    expect(result).toMatchObject({
      outcome: "project_deleted",
      projectId: targetProject.id,
      backupFileName: expect.stringMatching(/pre-delete-.*\.sqlite$/),
      deletedCounts: {
        projects: 1,
        sessions: 1,
        workEvents: 2,
        rawSnapshots: 2,
        evidence: 2,
        knowledge: 1,
        knowledgeAudit: 1,
        voidAudit: 1,
        sessionVerificationUpdates: 1,
        sessionLinks: 1,
        knowledgeCandidateRequests: 2,
        knowledgeCandidates: 1,
        reportSynthesisRequests: 1,
        reportSummaries: 1,
        metadataBackfillRequests: 1,
        sessionSummaryUpdates: 1,
        sessionWorkSummaryUpdates: 1,
        sessionDecisions: 1,
        outstandingItems: 1,
        outstandingItemEvents: 2,
        outstandingCleanupRequests: 1,
        outstandingCleanupRequestItems: 1,
        outstandingCleanupSubmissions: 1,
        outstandingCleanupProposals: 1,
        outstandingCleanupProposalEvidence: 1,
        agentReviewRequests: 1,
        agentReviewSubmissions: 1,
        agentReviewRequestItems: 1,
      },
    });
    expect(result.deletedCounts.searchChunks).toBeGreaterThan(0);
    expect(result.deletedCounts.searchFts).toBeGreaterThan(0);
    expect(result.deletedCounts.searchPaths).toBeGreaterThan(0);
    const deletionAudits = store.listProjectDeletionAudits();
    expect(deletionAudits).toEqual([
      {
        deletedAt: result.deletedAt,
        projectId: targetProject.id,
        deletedCounts: result.deletedCounts,
      },
    ]);
    expect(JSON.stringify(deletionAudits)).not.toContain("Deletion Fixture");
    expect(JSON.stringify(deletionAudits)).not.toContain("Synthetic target summary");
    expect(store.listProjects().map((project) => project.id)).toContain(otherProject.id);
    expect(store.getSessionById(otherSessionId)).toBeDefined();
    expect(store.recall({ q: "deletion search phrase", limit: 10 })).toMatchObject({ hits: [] });

    const backupPath = join(directory, "data", "backups", result.backupFileName);
    const backup = new DatabaseSync(backupPath, { readOnly: true });
    const postDelete = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(backup.prepare("SELECT COUNT(*) AS count FROM projects WHERE id = ?").get(targetProject.id)).toMatchObject(
        {
          count: 1,
        },
      );
      expect(
        backup
          .prepare("SELECT COUNT(*) AS count FROM outstanding_items WHERE source_session_id = ?")
          .get(targetSessionId),
      ).toMatchObject({ count: 1 });
      expect(
        backup
          .prepare(
            "SELECT COUNT(*) AS count FROM outstanding_item_events WHERE item_id IN (SELECT id FROM outstanding_items WHERE source_session_id = ?)",
          )
          .get(targetSessionId),
      ).toMatchObject({ count: 2 });
      expect(
        postDelete.prepare("SELECT COUNT(*) AS count FROM projects WHERE id = ?").get(targetProject.id),
      ).toMatchObject({
        count: 0,
      });
      expect(
        postDelete
          .prepare("SELECT COUNT(*) AS count FROM outstanding_items WHERE source_session_id = ?")
          .get(targetSessionId),
      ).toMatchObject({ count: 0 });
      expect(
        postDelete
          .prepare("SELECT COUNT(*) AS count FROM outstanding_item_events WHERE project_id = ?")
          .get(targetProject.id),
      ).toMatchObject({ count: 0 });
      for (const table of [
        "outstanding_cleanup_requests",
        "outstanding_cleanup_submissions",
        "outstanding_cleanup_request_items",
        "outstanding_cleanup_proposals",
        "outstanding_cleanup_proposal_evidence",
        "agent_review_requests",
        "agent_review_submissions",
        "agent_review_request_items",
      ]) {
        expect(
          postDelete.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE project_id = ?`).get(targetProject.id),
        ).toMatchObject({
          count: 0,
        });
      }
      expect(postDelete.prepare("SELECT COUNT(*) AS count FROM session_links").get()).toMatchObject({ count: 0 });
      expect(
        postDelete.prepare("SELECT COUNT(*) AS count FROM evidence WHERE session_id = ?").get(targetSessionId),
      ).toMatchObject({ count: 0 });
      expect(
        postDelete.prepare("SELECT COUNT(*) AS count FROM raw_snapshots WHERE session_id = ?").get(targetSessionId),
      ).toMatchObject({ count: 0 });
      expect(
        postDelete.prepare("SELECT COUNT(*) AS count FROM void_audit WHERE session_id = ?").get(targetSessionId),
      ).toMatchObject({ count: 0 });
      expect(postDelete.prepare("SELECT COUNT(*) AS count FROM knowledge_candidates").get()).toMatchObject({
        count: 0,
      });
      expect(postDelete.prepare("SELECT COUNT(*) AS count FROM report_synthesis_requests").get()).toMatchObject({
        count: 0,
      });
      expect(postDelete.prepare("SELECT COUNT(*) AS count FROM report_summaries").get()).toMatchObject({ count: 0 });
      expect(postDelete.prepare("SELECT COUNT(*) AS count FROM metadata_backfill_requests").get()).toMatchObject({
        count: 0,
      });
      const audit = postDelete
        .prepare("SELECT project_id, deleted_counts_json FROM project_deletion_audit WHERE project_id = ?")
        .get(targetProject.id) as { project_id: string; deleted_counts_json: string };
      expect(audit.project_id).toBe(targetProject.id);
      expect(audit.deleted_counts_json).toContain('"projects":1');
      expect(audit.deleted_counts_json).not.toContain("Deletion Fixture");
    } finally {
      backup.close();
      postDelete.close();
    }
  });

  it("removes the project's Agent read audit rows and keeps other projects' rows", () => {
    const { store, directory, databasePath } = createDiskStore();
    const targetRoot = join(directory, "audit-target");
    const otherRoot = join(directory, "audit-other");
    mkdirSync(targetRoot);
    mkdirSync(otherRoot);
    const target = store.addProject("Audit Target", targetRoot);
    const other = store.addProject("Audit Other", otherRoot);
    store.updateProject(target.id, { status: "tracked" });
    store.updateProject(other.id, { status: "tracked" });
    for (const project of [target, other]) {
      store.recordAgentRead({
        tool: "work_recall",
        responseChars: 321,
        result: {
          outcome: "recall",
          hits: [{ type: "session", id: `session-of-${project.id}`, projectId: project.id }],
        },
      });
    }

    store.deleteProject(target.id, target.name);

    const check = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(check.prepare("SELECT project_id, response_chars FROM agent_read_audit").all()).toEqual([
        { project_id: other.id, response_chars: 321 },
      ]);
      expect(check.prepare("SELECT record_id FROM agent_read_audit_records").all()).toEqual([
        { record_id: `session-of-${other.id}` },
      ]);
    } finally {
      check.close();
    }
  });

  it("refuses deletion when the backup cannot be created and leaves the project intact", () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-delete-memory-"));
    tempDirs.push(root);
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const project = store.addProject("Memory Fixture", root);

    expect(() => store.deleteProject(project.id, project.name)).toThrowError(ProjectDeletionError);
    expect(store.getProjectById(project.id)).toBeDefined();
  });

  it("answers project_not_found for an unknown project without writing a backup", () => {
    const { store, backups } = createDeletableProject();
    expect(deletionFailure(() => store.deleteProject("missing-project", "Deletable Fixture"))).toMatchObject({
      code: "project_not_found",
    });
    expect(readdirSync(join(backups, ".."))).not.toContain("backups");
  });

  it("refuses a mismatched name before writing a backup", () => {
    const { store, project, backups } = createDeletableProject();
    expect(deletionFailure(() => store.deleteProject(project.id, "deletable fixture"))).toMatchObject({
      code: "project_name_mismatch",
    });
    expect(readdirSync(join(backups, ".."))).not.toContain("backups");
    expect(store.getProjectById(project.id)).toBeDefined();
  });

  it("answers project_backup_failed and keeps the project when the backup directory is unusable", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-project-delete-backup-"));
    tempDirs.push(directory);
    const blocked = join(directory, "not-a-directory");
    writeFileSync(blocked, "synthetic file where the backup directory should be", "utf8");
    const { store, project, sessionId } = createDeletableProject(blocked);

    const failure = deletionFailure(() => store.deleteProject(project.id, project.name));
    expect(failure).toBeInstanceOf(ProjectDeletionError);
    expect(failure).toMatchObject({ code: "project_backup_failed", message: "project_backup_failed" });
    expect(store.getProjectById(project.id)).toBeDefined();
    expect(store.getSessionById(sessionId)).toBeDefined();
  });

  // The backup is taken under the deletion's own write lock (#659 M-r1): a lock it cannot take leaves no backup.
  it("reports a held write lock as busy, keeps the project, writes no backup, and deletes once the lock is released", () => {
    const { store, databasePath, backups, project, sessionId } = createDeletableProject();
    (store as unknown as { db: DatabaseSync }).db.exec("PRAGMA busy_timeout = 0");
    const holder = new DatabaseSync(databasePath);
    holder.exec("BEGIN IMMEDIATE");
    let failure: unknown;
    try {
      failure = deletionFailure(() => store.deleteProject(project.id, project.name));
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    expect(failure).not.toBeInstanceOf(ProjectDeletionError);
    expect(databaseUnavailableReason(failure)).toBe("busy");
    expect(store.getProjectById(project.id)).toBeDefined();
    expect(store.getSessionById(sessionId)).toBeDefined();
    expect(existsSync(backups)).toBe(false);

    expect(store.deleteProject(project.id, project.name)).toMatchObject({ outcome: "project_deleted" });
    expect(store.getProjectById(project.id)).toBeUndefined();
    expect(backupFileNames(backups)).toHaveLength(1);
  });

  it("reports a read-only database as read-only instead of a failed deletion", () => {
    const { store, project, sessionId } = createDeletableProject();
    const db = (store as unknown as { db: DatabaseSync }).db;
    db.exec("PRAGMA query_only = ON");
    let failure: unknown;
    try {
      failure = deletionFailure(() => store.deleteProject(project.id, project.name));
    } finally {
      db.exec("PRAGMA query_only = OFF");
    }
    expect(failure).not.toBeInstanceOf(ProjectDeletionError);
    expect(databaseUnavailableReason(failure)).toBe("read_only");
    expect(store.getProjectById(project.id)).toBeDefined();
    expect(store.getSessionById(sessionId)).toBeDefined();
  });

  // As an upgrade that did not commit (#659 M-r1): a rollback shown to leave the file unchanged removes its backup, a
  // copy of that same file, and prunes nothing.
  it("rolls back the deletion transaction if SQLite rejects the project removal and removes its backup of the unchanged file", () => {
    const { store, directory, databasePath } = createDiskStore();
    const targetRoot = join(directory, "rollback-target");
    const otherRoot = join(directory, "rollback-other");
    mkdirSync(targetRoot);
    mkdirSync(otherRoot);
    const targetProject = store.addProject("Rollback Fixture", targetRoot);
    store.updateProject(targetProject.id, { status: "tracked" });
    const otherProject = store.addProject("Rollback Relation Fixture", otherRoot);
    store.updateProject(otherProject.id, { status: "tracked" });
    const targetSession = store.finalizeSession({
      projectRoot: targetRoot,
      idempotencyKey: "project-delete-rollback-session",
      title: "Rollback source session",
      summary: "This Session must remain after a transaction rollback.",
    });
    const relationSession = store.finalizeSession({
      projectRoot: otherRoot,
      idempotencyKey: "project-delete-rollback-relation-session",
      title: "Rollback relation session",
      summary: "This Session is the opposite end of a cross-project link.",
    });
    if (targetSession.outcome !== "finalized" || relationSession.outcome !== "finalized") {
      throw new Error("Expected rollback fixture Sessions to finalize");
    }
    store.linkSessions(
      {
        sessionId: relationSession.session.id,
        relatedSessionId: targetSession.session.id,
        relation: "related",
        linked: true,
      },
      "web",
    );

    const sabotage = new DatabaseSync(databasePath);
    try {
      sabotage.exec(
        `CREATE TRIGGER reject_rollback_fixture_delete BEFORE DELETE ON projects
         WHEN OLD.id = '${targetProject.id}'
         BEGIN SELECT RAISE(ABORT, 'private SQLite detail'); END;`,
      );
    } finally {
      sabotage.close();
    }

    let deletionError: unknown;
    try {
      store.deleteProject(targetProject.id, targetProject.name);
    } catch (error) {
      deletionError = error;
    }
    expect(deletionError).toBeInstanceOf(ProjectDeletionError);
    expect(deletionError).toMatchObject({ code: "project_delete_failed", message: "project_delete_failed" });
    expect((deletionError as Error).message).not.toContain("private SQLite detail");
    expect(store.getProjectById(targetProject.id)).toBeDefined();
    expect(store.getSessionById(targetSession.session.id)).toBeDefined();

    const check = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(check.prepare("SELECT COUNT(*) AS count FROM session_links").get()).toMatchObject({ count: 1 });
      expect(check.prepare("SELECT COUNT(*) AS count FROM project_deletion_audit").get()).toMatchObject({ count: 0 });
    } finally {
      check.close();
    }
    const backups = store.listBackups();
    expect(backups.outcome).toBe("database_backups");
    if (backups.outcome === "database_backups") {
      expect(backups.backups.some((backup) => backup.fileName.includes("pre-delete-"))).toBe(false);
    }
    expect(store.getProjectByRootPath(otherRoot)?.id).toBe(otherProject.id);
  });

  // Gate B26 (permanent project deletion and the scan).
  it("says for every exported table how many of its rows went, with none left out", () => {
    const { store, directory } = createDiskStore();
    const world = seedProjectDataWorld(directory, store);
    const [pId] = world.projectIds;
    const db = (store as unknown as { db: DatabaseSync }).db;
    const rowsOf = (table: string) =>
      (db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get() as { count: number }).count;
    const before = new Map(PROJECT_DATA_TABLES.map((table) => [table, rowsOf(table)]));

    const { deletedCounts } = store.deleteProject(pId, store.getProjectById(pId)!.name);

    const told = new Map<string, number>(Object.entries(deletedCounts));
    const keyOf = (table: string) => table.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    const removed = PROJECT_DATA_TABLES.map((table) => [keyOf(table), before.get(table)! - rowsOf(table)] as const);
    expect(removed.filter(([, count]) => count === 0)).toEqual([]);
    expect(removed.map(([key]) => [key, told.get(key)])).toEqual(removed);
  });

  it("removes the project's report records, keeps a global group's record naming a removed version, and leaves no project-data row naming removed project data outside the listed tables", () => {
    const { store, directory, databasePath } = createDiskStore();
    const db = (store as unknown as { db: DatabaseSync }).db;
    // A row in every project-data table, most of them P's, then the reports below.
    const world = seedProjectDataWorld(directory, store);
    const roots = { p: join(directory, "alpha"), q: join(directory, "beta") };
    const [pId, qId] = world.projectIds;
    const p = store.getProjectById(pId)!;
    const q = store.getProjectById(qId)!;
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = (hour: number) => vi.setSystemTime(Date.UTC(2026, 0, 2, hour));
    const finalize = (root: string, key: string) => {
      const session = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: `Report deletion session ${key}`,
        summary: "Synthetic Session for report deletion.",
      });
      if (session.outcome !== "finalized") throw new Error("Expected the Session to finalize.");
      return session.session.id;
    };
    const publish = (projectId: string | undefined, sources: string[]) => {
      const created = store.createReportSynthesisRequest({
        period: "day",
        date: "2026-01-02",
        timeZone: "UTC",
        ...(projectId ? { projectId } : {}),
      });
      if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request.");
      const saved = store.saveReportSummary({
        requestId: created.request.id,
        title: "Fictional report",
        executiveSummary: "A fictional day.",
        highlights: [],
        risks: [],
        decisions: [],
        nextSteps: [],
        sourceSessionIds: sources,
        generatedByAgent: "claude",
        promptVersion: "report-synthesis-v2",
      });
      if (saved.outcome !== "report_summary_saved") throw new Error(`Expected a saved summary, got ${saved.outcome}.`);
      return saved.summary.id;
    };
    at(1);
    const qSession = finalize(roots.q, "report-deletion-q");
    at(2);
    const globalA = publish(undefined, [qSession]);
    at(3);
    const pSession = finalize(roots.p, "report-deletion-p");
    at(4);
    const globalB = publish(undefined, [pSession]);
    at(5);
    publish(p.id, [pSession]);
    at(6);
    publish(p.id, [pSession]);
    publish(q.id, [qSession]);
    at(7);
    publish(q.id, [qSession]);

    const recordRows = () =>
      (db.prepare("SELECT * FROM report_summary_replacements ORDER BY id").all() as Array<Record<string, unknown>>).map(
        (row) => JSON.stringify(row),
      );
    const globalRecord = JSON.stringify([globalA, globalB]);
    const before = recordRows();
    const ofP = (
      db.prepare("SELECT COUNT(*) AS n FROM report_summary_replacements WHERE project_id = ?").get(p.id) as {
        n: number;
      }
    ).n;
    expect(ofP).toBeGreaterThan(0);
    const globalRecordRow = () =>
      db.prepare("SELECT * FROM report_summary_replacements WHERE id = ?").get(globalRecord);
    expect(globalRecordRow()).toMatchObject({ project_id: null });
    const globalRecordBefore = JSON.stringify(globalRecordRow());
    const rowsBefore = new Map<string, Set<string>>();
    for (const table of PROJECT_DATA_TABLES) {
      const rows = db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>;
      rowsBefore.set(table, new Set(rows.flatMap((row) => (typeof row.id === "string" ? [row.id] : []))));
    }
    vi.useRealTimers();

    const result = store.deleteProject(p.id, p.name);
    expect(result.outcome).toBe("project_deleted");
    expect(result.deletedCounts.reportSummaryReplacements).toBe(ofP);
    expect(db.prepare("SELECT COUNT(*) AS n FROM report_summary_replacements WHERE project_id = ?").get(p.id)).toEqual({
      n: 0,
    });
    const after = recordRows();
    expect(after).toEqual(before.filter((row) => !row.includes(`"project_id":"${p.id}"`)));
    expect(JSON.stringify(globalRecordRow())).toBe(globalRecordBefore);
    const listed = store.listReportSummaries({ period: "day", date: "2026-01-02", timeZone: "UTC" } as never);
    expect(listed).toMatchObject({ outcome: "report_summaries" });
    if (listed.outcome === "report_summaries") {
      const global = listed.summaries.filter(
        (summary) => summary.projectId === undefined || summary.projectId === null,
      );
      expect(global.map((summary) => summary.id)).toEqual([globalA]);
    }

    // The scan.
    const removed = new Set<string>([p.id]);
    for (const table of PROJECT_DATA_TABLES) {
      const present = new Set(
        (db.prepare(`SELECT id FROM "${table}"`).all() as Array<{ id: unknown }>).flatMap((row) =>
          typeof row.id === "string" ? [row.id] : [],
        ),
      );
      for (const id of rowsBefore.get(table)!) if (!present.has(id)) removed.add(id);
    }
    // Every project-data table had at least one row the deletion removed, so the scan below is not vacuous for any of
    // them, and a new table without such a row fails here.
    const withoutRemoved = PROJECT_DATA_TABLES.filter((table) => {
      const present = new Set(
        (db.prepare(`SELECT id FROM "${table}"`).all() as Array<{ id: unknown }>).map((row) => String(row.id)),
      );
      return ![...rowsBefore.get(table)!].some((id) => !present.has(id));
    });
    expect(withoutRemoved).toEqual([]);
    for (const id of removed) expect(id.length, id).toBeGreaterThanOrEqual(16);
    const hits = new Map<string, number>();
    for (const table of PROJECT_DATA_TABLES) {
      for (const row of db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>) {
        for (const [column, value] of Object.entries(row)) {
          if (column === "id" || typeof value !== "string") continue;
          for (const run of value.match(/[0-9A-Za-z_-]+/g) ?? []) {
            if (removed.has(run)) hits.set(table, (hits.get(table) ?? 0) + 1);
          }
        }
      }
    }
    expect([...hits.keys()].sort()).toEqual(Object.keys(KEEPS_ROWS_NAMING_REMOVED_DATA).sort());
    void databasePath;
  });
});
