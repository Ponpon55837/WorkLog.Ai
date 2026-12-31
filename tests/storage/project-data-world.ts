// A world with a row in every project-data table, shared by the transfer and deletion tests.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import type { ProjectDataRow, ProjectDataTable, ProjectDataValue } from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/** A fixed fixture ID of at least 16 characters. */
export function fixtureId(name: string): string {
  return `${name}-fixture-id`;
}

export function row(table: ProjectDataTable, values: Record<string, ProjectDataValue>): ProjectDataRow {
  return Object.fromEntries(projectDataExportTableColumns[table].map((column) => [column, values[column] ?? null]));
}

export function insertRow(db: DatabaseSync, table: ProjectDataTable, values: ProjectDataRow): void {
  // The database counts the changes of a row itself.
  const columns = projectDataExportTableColumns[table].filter((column) => column !== "vv");
  db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(
    ...columns.map((column) => {
      const value = values[column];
      if (value === undefined) throw new Error(`Test data for ${table} is missing ${column}.`);
      return value;
    }),
  );
}

export interface SeededProjectDataWorld {
  store: WorkIntelligenceStore;
  root: string;
  projectIds: [string, string];
  sessionIds: [[string, string, string], [string, string]];
}

function finalize(
  store: WorkIntelligenceStore,
  projectRoot: string,
  key: string,
  completedAt: string,
  extra: Record<string, unknown> = {},
): string {
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: key,
    title: `Fictional work ${key}`,
    summary: `Fictional summary for ${key}.`,
    workSummary: {
      outcomes: ["Fictional outcome"],
      scope: [],
      decisions: [{ text: `Fictional decision ${key}`, origin: "agent_autonomous" }],
      verification: [],
      nextSteps: [`Fictional next step ${key}`],
    },
    changedFiles: ["README.md"],
    verification: { status: "passed", summary: "Fictional check passed." },
    events: [{ type: "execution", summary: `Fictional event ${key}.` }],
    handoffContent: `Fictional handoff ${key}.`,
    completedAt,
    ...extra,
  });
  if (result.outcome !== "finalized") throw new Error("Fixture projects must accept Sessions.");
  return result.session.id;
}

/**
 * Two tracked projects with a row in every project-data table, most of them the first project's, and cross-project links
 * both ways. Every fixed ID has at least 16 characters (`fixtureId`), so a scan for removed IDs cannot match by chance.
 * The caller closes the store.
 */
export function seedProjectDataWorld(
  root: string,
  store = new WorkIntelligenceStore(join(root, "source.sqlite")),
): SeededProjectDataWorld {
  const roots = [join(root, "alpha"), join(root, "beta")] as const;
  const projectIds = roots.map((projectRoot, index) => {
    mkdirSync(projectRoot);
    const project = store.addProject(index === 0 ? "Fictional Alpha" : "Fictional Beta", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    return project.id;
  }) as [string, string];

  const alpha1 = finalize(store, roots[0], "alpha-1", "2026-09-20T10:00:00.000Z");
  const alpha2 = finalize(store, roots[0], "alpha-2", "2026-09-21T10:00:00.000Z", { parentSessionId: alpha1 });
  const beta1 = finalize(store, roots[1], "beta-1", "2026-09-22T10:00:00.000Z", {
    parentSessionId: alpha1,
    relatedSessionIds: [alpha2],
  });
  const beta2 = finalize(store, roots[1], "beta-2", "2026-09-23T10:00:00.000Z");
  expect(
    store.linkSessions({ sessionId: alpha2, relatedSessionId: beta2, relation: "related", linked: true }, "agent")
      .outcome,
  ).toBe("session_link_updated");

  const oldKnowledge = store.recordKnowledge(
    {
      projectRoot: roots[0],
      sessionId: alpha1,
      idempotencyKey: "alpha-knowledge-old",
      kind: "pattern",
      title: "Fictional old pattern",
      body: "Fictional body.",
    },
    "agent",
  );
  if (oldKnowledge.outcome !== "knowledge_recorded") throw new Error("Knowledge should be recorded.");
  const newKnowledge = store.recordKnowledge(
    {
      projectRoot: roots[0],
      sessionId: alpha1,
      idempotencyKey: "alpha-knowledge-new",
      kind: "pattern",
      title: "Fictional new pattern",
      body: "Fictional replacement body.",
      supersedesId: oldKnowledge.knowledge.id,
    },
    "agent",
  );
  if (newKnowledge.outcome !== "knowledge_recorded") throw new Error("Knowledge should be recorded.");
  const alpha3 = finalize(store, roots[0], "alpha-3", "2026-09-24T10:00:00.000Z", {
    appliedKnowledgeIds: [newKnowledge.knowledge.id],
  });
  const betaKnowledge = store.recordKnowledge(
    {
      projectRoot: roots[1],
      sessionId: beta1,
      idempotencyKey: "beta-knowledge",
      kind: "gotcha",
      title: "Fictional beta gotcha",
      body: "Fictional beta body.",
    },
    "agent",
  );
  if (betaKnowledge.outcome !== "knowledge_recorded") throw new Error("Knowledge should be recorded.");
  const diagram = store.attachDiagram({
    sessionId: alpha1,
    idempotencyKey: "alpha-diagram",
    title: "Fictional flow",
    kind: "architecture",
    formatVersion: 1,
    source: JSON.stringify({ version: 1, nodes: [{ id: fixtureId("entry"), label: "Entry" }] }),
  });
  expect(diagram.outcome).toBe("diagram_attached");

  const db = new DatabaseSync(store.databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.prepare(
      "UPDATE session_decisions SET review_status = 'promoted', reviewed_at = ?, knowledge_id = ? WHERE session_id = ?",
    ).run("2026-09-24T11:00:00.000Z", newKnowledge.knowledge.id, alpha1);
    insertRow(
      db,
      "evidence",
      row("evidence", {
        id: fixtureId("evidence-alpha-1"),
        session_id: alpha1,
        project_id: projectIds[0],
        kind: "test",
        reference: "vitest:fictional",
        summary: "Fictional evidence.",
        captured_at: "2026-09-21T11:00:00.000Z",
      }),
    );
    insertRow(
      db,
      "void_audit",
      row("void_audit", {
        id: fixtureId("void-alpha-1"),
        target_type: "evidence",
        target_id: fixtureId("evidence-alpha-1"),
        session_id: alpha1,
        project_id: projectIds[0],
        action: "restored",
        reason: "Fictional confirmation.",
        occurred_at: "2026-09-21T11:01:00.000Z",
      }),
    );
    insertRow(
      db,
      "session_verification_updates",
      row("session_verification_updates", {
        id: fixtureId("verification-update-1"),
        session_id: beta1,
        source: "web",
        resulting_json: JSON.stringify({ status: "passed", summary: "Fictional update." }),
        created_at: "2026-09-22T11:02:00.000Z",
      }),
    );
    insertRow(
      db,
      "session_verification_updates",
      row("session_verification_updates", {
        id: fixtureId("verification-update-alpha"),
        session_id: alpha2,
        source: "web",
        resulting_json: JSON.stringify({ status: "passed", summary: "Fictional update." }),
        created_at: "2026-09-22T11:02:00.000Z",
      }),
    );
    insertRow(
      db,
      "knowledge_pages",
      row("knowledge_pages", {
        id: fixtureId("page-alpha"),
        project_id: projectIds[0],
        covered_through_completed_at: "",
        slug: "fictional-notes",
        title: "Fictional notes",
        question: "Fictional question?",
        sections_json: "[]",
        version: 1,
        last_author: "agent",
        created_at: "2026-09-21T12:00:00.000Z",
        updated_at: "2026-09-21T12:00:00.000Z",
      }),
    );
    insertRow(
      db,
      "knowledge_page_versions",
      row("knowledge_page_versions", {
        id: fixtureId("page-alpha-v1"),
        page_id: fixtureId("page-alpha"),
        project_id: projectIds[0],
        version: 1,
        title: "Fictional notes",
        question: "Fictional question?",
        sections_json: "[]",
        author: "agent",
        created_at: "2026-09-21T12:00:00.000Z",
      }),
    );
    insertRow(
      db,
      "knowledge_page_update_requests",
      row("knowledge_page_update_requests", {
        id: fixtureId("page-request-alpha"),
        page_id: fixtureId("page-alpha"),
        project_id: projectIds[0],
        requested_at: "2026-09-21T11:00:00.000Z",
        answered_by: fixtureId("page-alpha-v1"),
      }),
    );
    insertRow(
      db,
      "knowledge_candidate_requests",
      row("knowledge_candidate_requests", {
        id: fixtureId("candidate-request-alpha"),
        project_id: projectIds[0],
        status: "completed",
        requested_at: "2026-09-21T12:10:00.000Z",
        source_session_ids_json: JSON.stringify([alpha1]),
        candidate_count: 1,
      }),
    );
    insertRow(
      db,
      "knowledge_candidates",
      row("knowledge_candidates", {
        id: fixtureId("candidate-alpha"),
        request_id: fixtureId("candidate-request-alpha"),
        project_id: projectIds[0],
        session_id: alpha1,
        kind: "gotcha",
        title: "Fictional candidate",
        body: "Fictional candidate body.",
        tags_json: "[]",
        references_json: "[]",
        applies_to_json: "[]",
        rationale: "Fictional rationale.",
        status: "accepted",
        knowledge_id: oldKnowledge.knowledge.id,
        created_at: "2026-09-21T12:10:01.000Z",
        decided_at: "2026-09-21T12:11:00.000Z",
      }),
    );
    const reportRequest = (id: string, scope: "project" | "all", projectId: string | null, sources: string[]) =>
      insertRow(
        db,
        "report_synthesis_requests",
        row("report_synthesis_requests", {
          id,
          idempotency_key: `${id}-key`,
          scope_type: scope,
          project_id: projectId,
          period: "week",
          range_from: "2026-09-14",
          range_to: "2026-09-27",
          status: "completed",
          requested_at: "2026-09-27T12:00:00.000Z",
          source_session_ids_json: JSON.stringify(sources),
        }),
      );
    const reportSummary = (id: string, requestId: string, projectId: string | null) =>
      insertRow(
        db,
        "report_summaries",
        row("report_summaries", {
          id,
          request_id: requestId,
          period: "week",
          range_from: "2026-09-14",
          range_to: "2026-09-27",
          project_id: projectId,
          title: `Fictional report ${id}`,
          executive_summary: "Fictional summary.",
          themes_json: "[]",
          highlights_json: "[]",
          verification_json: "[]",
          comparison_json: "[]",
          risks_json: "[]",
          decisions_json: "[]",
          next_steps_json: "[]",
          source_session_ids_json: "[]",
          generated_by_agent: "test-agent",
          prompt_version: "test-v1",
          created_at: "2026-09-27T12:00:02.000Z",
        }),
      );
    reportRequest(fixtureId("report-request-alpha"), "project", projectIds[0], [alpha1, alpha2]);
    reportSummary(fixtureId("report-summary-alpha"), fixtureId("report-request-alpha"), projectIds[0]);
    reportRequest(fixtureId("report-request-alpha-again"), "project", projectIds[0], [alpha1, alpha2]);
    reportSummary(fixtureId("report-summary-alpha-again"), fixtureId("report-request-alpha-again"), projectIds[0]);
    insertRow(
      db,
      "report_summary_replacements",
      row("report_summary_replacements", {
        id: JSON.stringify([fixtureId("report-summary-alpha"), fixtureId("report-summary-alpha-again")]),
        replaced_id: fixtureId("report-summary-alpha"),
        replaced_by_id: fixtureId("report-summary-alpha-again"),
        project_id: projectIds[0],
        period: "week",
        range_from: "2026-09-14",
        range_to: "2026-09-27",
        calendar_key: null,
      }),
    );
    reportRequest(fixtureId("report-request-all"), "all", null, [alpha1, beta1]);
    reportSummary(fixtureId("report-summary-all"), fixtureId("report-request-all"), null);
    insertRow(
      db,
      "report_presentations",
      row("report_presentations", {
        id: fixtureId("report-presentation-all"),
        summary_id: fixtureId("report-summary-all"),
        revision: 1,
        state_json: JSON.stringify({ hidden: [], pinned: [], overrides: [] }),
        actor: "web",
        created_at: "2026-09-27T12:05:00.000Z",
      }),
    );
    insertRow(
      db,
      "attention_preferences",
      row("attention_preferences", {
        id: fixtureId("attention-alpha"),
        project_id: projectIds[0],
        kind: "decision",
        source_id: fixtureId("fictional-source"),
        source_revision: "b".repeat(64),
        state: "hidden",
        revision: 1,
        updated_at: "2026-09-27T12:10:00.000Z",
      }),
    );
    insertRow(
      db,
      "metadata_backfill_requests",
      row("metadata_backfill_requests", {
        id: fixtureId("metadata-request-alpha"),
        idempotency_key: "metadata-request-alpha-key",
        scope_type: "project",
        project_id: projectIds[0],
        status: "completed",
        requested_at: "2026-09-27T12:20:00.000Z",
        source_session_ids_json: JSON.stringify([alpha1]),
      }),
    );
    insertRow(
      db,
      "session_summary_updates",
      row("session_summary_updates", {
        id: fixtureId("summary-update-1"),
        session_id: alpha1,
        idempotency_key: "summary-update-key",
        mode: "append",
        summary: "Fictional addition.",
        previous_summary: "Fictional before.",
        resulting_summary: "Fictional before. Fictional addition.",
        created_at: "2026-09-27T12:30:00.000Z",
      }),
    );
    insertRow(
      db,
      "session_work_summary_updates",
      row("session_work_summary_updates", {
        id: fixtureId("work-summary-update-1"),
        session_id: alpha1,
        idempotency_key: "work-summary-update-key",
        mode: "patch",
        work_summary_json: "{}",
        previous_work_summary_json: "{}",
        resulting_work_summary_json: "{}",
        created_at: "2026-09-27T12:31:00.000Z",
      }),
    );

    const item = db
      .prepare(
        "SELECT id, position, text, updated_at FROM outstanding_items WHERE source_session_id = ? ORDER BY position LIMIT 1",
      )
      .get(alpha1) as { id: string; position: number; text: string; updated_at: string };
    const createdAt = "2026-09-28T12:00:00.000Z";
    insertRow(
      db,
      "outstanding_cleanup_requests",
      row("outstanding_cleanup_requests", {
        id: fixtureId("cleanup-request"),
        project_id: projectIds[0],
        idempotency_key: "cleanup-request-key",
        status: "completed",
        requested_at: createdAt,
        completed_at: createdAt,
        item_count: 1,
      }),
    );
    insertRow(
      db,
      "outstanding_cleanup_submissions",
      row("outstanding_cleanup_submissions", {
        id: fixtureId("cleanup-submission"),
        request_id: fixtureId("cleanup-request"),
        project_id: projectIds[0],
        idempotency_key: "cleanup-submission-key",
        payload_hash: "a".repeat(64),
        created_at: createdAt,
      }),
    );
    insertRow(
      db,
      "outstanding_cleanup_request_items",
      row("outstanding_cleanup_request_items", {
        id: fixtureId("cleanup-request-item"),
        request_id: fixtureId("cleanup-request"),
        project_id: projectIds[0],
        item_id: item.id,
        source_session_id: alpha1,
        position: item.position,
        text: item.text,
        item_updated_at: item.updated_at,
        source_updated_at: createdAt,
        source_fingerprint: "source-fixture",
        source_completed_at: "2026-09-20T10:00:00.000Z",
        examined_submission_id: fixtureId("cleanup-submission"),
      }),
    );
    insertRow(
      db,
      "outstanding_cleanup_proposals",
      row("outstanding_cleanup_proposals", {
        id: fixtureId("cleanup-proposal"),
        request_id: fixtureId("cleanup-request"),
        project_id: projectIds[0],
        request_item_id: fixtureId("cleanup-request-item"),
        submission_id: fixtureId("cleanup-submission"),
        target_status: "completed",
        reason: "Fictional later Session verifies this.",
        review_status: "accepted",
        created_at: createdAt,
        decided_at: createdAt,
        kind: "resolution",
        evidence_count: 1,
      }),
    );
    insertRow(
      db,
      "outstanding_cleanup_proposal_evidence",
      row("outstanding_cleanup_proposal_evidence", {
        id: fixtureId("cleanup-evidence-link"),
        proposal_id: fixtureId("cleanup-proposal"),
        project_id: projectIds[0],
        session_id: alpha2,
        session_updated_at: createdAt,
        session_fingerprint: "evidence-fixture",
        session_completed_at: "2026-09-21T10:00:00.000Z",
      }),
    );
    db.prepare("UPDATE outstanding_items SET status = 'completed', updated_at = ? WHERE id = ?").run(
      createdAt,
      item.id,
    );
    insertRow(
      db,
      "outstanding_item_events",
      row("outstanding_item_events", {
        id: fixtureId("cleanup-event"),
        item_id: item.id,
        project_id: projectIds[0],
        from_status: "pending",
        to_status: "completed",
        source: "web",
        created_at: createdAt,
        cleanup_request_id: fixtureId("cleanup-request"),
        cleanup_proposal_id: fixtureId("cleanup-proposal"),
      }),
    );
    insertRow(
      db,
      "agent_review_requests",
      row("agent_review_requests", {
        id: fixtureId("agent-review-request"),
        project_id: projectIds[0],
        idempotency_key: "agent-review-request-key",
        status: "completed",
        requested_at: createdAt,
        completed_at: createdAt,
        item_count: 1,
        omitted_count: 0,
      }),
    );
    insertRow(
      db,
      "agent_review_submissions",
      row("agent_review_submissions", {
        id: fixtureId("agent-review-submission"),
        request_id: fixtureId("agent-review-request"),
        project_id: projectIds[0],
        idempotency_key: "agent-review-submission-key",
        payload_hash: "b".repeat(64),
        results_json: "[]",
        created_at: createdAt,
      }),
    );
    insertRow(
      db,
      "agent_review_request_items",
      row("agent_review_request_items", {
        id: fixtureId("agent-review-item"),
        request_id: fixtureId("agent-review-request"),
        project_id: projectIds[0],
        item_kind: "decision",
        item_id: "agent-review-decision",
        source_session_id: alpha1,
        position: 0,
        fingerprint: "c".repeat(64),
        submission_id: fixtureId("agent-review-submission"),
        verdict: "confirm",
        outcome: "applied",
        reason: "Fictional reason.",
        decided_at: createdAt,
        decision_sequence: 1,
      }),
    );
  } finally {
    db.close();
  }
  return {
    store,
    root,
    projectIds,
    sessionIds: [
      [alpha1, alpha2, alpha3],
      [beta1, beta2],
    ],
  };
}
