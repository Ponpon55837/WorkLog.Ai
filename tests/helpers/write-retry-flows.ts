/*
 * The write flows the retry contract sweeps: one row each, saying how the database is prepared, what is sent, and what
 * the same call answers and writes once it is stored. A new write flow is a new row.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "./build-projections.js";

export interface World {
  readonly store: WorkIntelligenceStore;
  /** A tracked project's folder. */
  readonly root: string;
  readonly projectId: string;
  /** A folder of the world, for what a flow needs beside the project (another database, files). */
  readonly directory: string;
}

type Answer = Record<string, unknown>;

export interface Calls {
  send(store: WorkIntelligenceStore): unknown;
  /** What the call answers when it stores. */
  stored: Answer;
  /** What the same call answers once it is stored: an answer, or the code it is refused with. */
  again: Answer | { refusedWith: string };
  /** The tables the same call writes once it is stored; none unless named. */
  againWrites?: readonly string[];
  /** The same key with other content. */
  conflict?: { send(store: WorkIntelligenceStore): unknown; answers: Answer };
  /** For a batch stored item by item: its items, and the same call with only `kept` of them. */
  batch?: { items: readonly string[]; send(store: WorkIntelligenceStore, kept: readonly string[]): unknown };
}

export interface Flow {
  name: string;
  /** Takes an idempotency key; `prepare` then answers `conflict`. */
  keyed?: boolean;
  /**
   * Commits, then writes in slices that commit on their own: the cleanup of a deletion, of which `finishDeletion` run
   * again does what is left, or the index the answer is read through, which the next read catches up.
   */
  writesAfterCommit?: boolean;
  prepare(world: World): Calls;
}

const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour)).toISOString();

/** Takes the request's context as an Agent would, and answers the `seen` of each item, which its verdict repeats. */
export function seenIn(world: World, requestId: string): (itemId: string) => string {
  const { items } = expectOutcome(world.store.getAgentReviewContext({ requestId }), "agent_review_context");
  return (itemId) => items.find((item) => item.id === itemId)!.seen!;
}

export function expectOutcome<T extends { outcome: string }, O extends T["outcome"]>(
  result: T,
  outcome: O,
): Extract<T, { outcome: O }> {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result)}.`);
  return result as Extract<T, { outcome: O }>;
}

export interface Seeded {
  id: string;
  decisionIds: string[];
  itemIds: string[];
}

export function session(world: World, key: string, hour = 1, rest: Partial<FinalizeSessionInput> = {}): Seeded {
  const { store, root } = world;
  const { session } = expectOutcome(
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: `Fictional ${key} summary.`,
      completedAt: at(hour),
      workSummary: {
        outcomes: ["Fictional outcome"],
        scope: ["src"],
        decisions: [{ text: `Fictional choice of ${key}`, origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [`Water the ${key} trees`, `Mend the ${key} gate`],
      },
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      ...rest,
    }),
    "finalized",
  );
  const items = store.listOutstandingItems({ projectRoot: root });
  if (!("items" in items)) throw new Error("Could not list the seeded items.");
  return {
    id: session.id,
    decisionIds: (store.getSessionDetail(session.id)!.decisions ?? []).map((decision) => decision.id),
    itemIds: items.items.filter((item) => item.sourceSessionId === session.id).map((item) => item.id),
  };
}

export const rule = (world: World, key: string, rest: { sessionId?: string; supersedesId?: string } = {}) => ({
  projectRoot: world.root,
  idempotencyKey: key,
  kind: "gotcha" as const,
  title: `Rule ${key}`,
  body: `Fictional rule ${key}.`,
  tags: ["fiction"],
  appliesTo: [`src/${key}.ts`],
  ...rest,
});

export const recorded = (world: World, key: string, rest: { sessionId?: string } = {}) =>
  expectOutcome(world.store.recordKnowledge(rule(world, key, rest), "agent"), "knowledge_recorded").knowledge.id;

export const candidateOf = (sourceSessionId: string, title: string) => ({
  sourceSessionId,
  kind: "gotcha" as const,
  title,
  body: `${title} body.`,
  appliesTo: ["src/orchard/**"],
  rationale: "Fictional rationale.",
});

export const candidateRequest = (world: World) =>
  expectOutcome(world.store.requestKnowledgeCandidates(world.root), "knowledge_candidate_request").request.id;

export function savedPage(
  world: World,
  slug: string,
  sourceSessionId: string,
  asked: { title?: string; question?: string } = {},
) {
  const { store, root } = world;
  store.requestKnowledgePageUpdate({ projectRoot: root, slug, ...asked });
  const read = expectOutcome(store.getKnowledgePageContext({ projectRoot: root, slug }), "knowledge_page_context");
  return {
    projectRoot: root,
    slug,
    idempotencyKey: `page-${slug}`,
    reviewToken: read.reviewToken,
    sections: [{ heading: "Shed", content: "The fictional shed.", sourceSessionIds: [sourceSessionId] }],
  };
}

export const voidedSession = (world: World, key: string) => {
  const seeded = session(world, key);
  expectOutcome(
    world.store.setSessionVoid({ sessionId: seeded.id, voided: true, reason: "Fictional." }),
    "session_void_updated",
  );
  return seeded;
};

const revisionOf = (world: World, sessionId: string) => world.store.getSessionDetail(sessionId)!.session.writeRevision!;

export const WRITE_FLOWS: readonly Flow[] = [
  {
    name: "record a rule",
    keyed: true,
    prepare: (world) => {
      const source = session(world, "source");
      const old = recorded(world, "old");
      const input = rule(world, "new", { sessionId: source.id, supersedesId: old });
      return {
        send: (store) => store.recordKnowledge(input, "agent"),
        stored: { outcome: "knowledge_recorded", duplicate: false },
        again: { outcome: "knowledge_recorded", duplicate: true },
        conflict: {
          send: (store) => store.recordKnowledge({ ...input, body: "Other fictional rule." }, "agent"),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "update a rule",
    prepare: (world) => {
      const knowledgeId = recorded(world, "kept");
      const input = {
        projectRoot: world.root,
        knowledgeId,
        body: "Fictional rule, rewritten.",
        appliesTo: ["src/b.ts"],
        confirm: true as const,
      };
      return {
        send: (store) => store.updateKnowledge(input, "agent"),
        stored: { outcome: "knowledge_updated" },
        again: { outcome: "knowledge_updated" },
        againWrites: [
          // The second confirmation is a verdict of its own, so the ledger of reviews gets one too.
          "agent_review_request_items",
          "agent_review_requests",
          "change_revisions",
          "knowledge",
          "knowledge_audit",
          "knowledge_feedback",
          "projects",
          "record_changes",
        ],
      };
    },
  },
  {
    name: "submit Knowledge candidates",
    prepare: (world) => {
      const source = session(world, "source");
      const requestId = candidateRequest(world);
      const input = { requestId, candidates: [candidateOf(source.id, "Valve order"), candidateOf(source.id, "Lid")] };
      return {
        send: (store) => store.submitKnowledgeCandidates(input),
        stored: { outcome: "knowledge_candidates_submitted" },
        again: { outcome: "knowledge_candidates_submitted", duplicate: true },
      };
    },
  },
  {
    name: "save a Knowledge page",
    keyed: true,
    prepare: (world) => {
      const source = session(world, "source");
      const input = savedPage(world, "architecture", source.id);
      return {
        send: (store) => store.saveKnowledgePage(input),
        stored: { outcome: "knowledge_page_saved" },
        again: { outcome: "knowledge_page_saved", duplicate: true },
        conflict: {
          send: (store) =>
            store.saveKnowledgePage({
              ...input,
              sections: [{ heading: "Barn", content: "Another fictional barn.", sourceSessionIds: [source.id] }],
            }),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "submit Agent review verdicts",
    keyed: true,
    prepare: (world) => {
      const source = session(world, "source");
      const submitted = expectOutcome(
        world.store.submitKnowledgeCandidates({
          requestId: candidateRequest(world),
          candidates: [candidateOf(source.id, "Valve order")],
        }),
        "knowledge_candidates_submitted",
      );
      const { request } = expectOutcome(
        world.store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" }),
        "agent_review_request",
      );
      const seen = seenIn(world, request.id);
      const input = {
        requestId: request.id,
        idempotencyKey: "verdicts",
        verdicts: [
          {
            itemKind: "decision" as const,
            itemId: source.decisionIds[0]!,
            seen: seen(source.decisionIds[0]!),
            verdict: "confirm" as const,
            reason: "Fictional.",
          },
          {
            itemKind: "candidate" as const,
            itemId: submitted.candidates[0]!.id,
            seen: seen(submitted.candidates[0]!.id),
            verdict: "accept" as const,
            reason: "Fictional.",
          },
        ],
        complete: true,
      };
      return {
        send: (store) => store.submitAgentReviewVerdicts(input),
        stored: { outcome: "agent_review_verdicts_submitted", duplicate: false },
        again: { outcome: "agent_review_verdicts_submitted", duplicate: true },
        conflict: {
          send: (store) => store.submitAgentReviewVerdicts({ ...input, complete: false }),
          answers: { outcome: "rejected", reason: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "save a report summary",
    prepare: (world) => {
      const source = session(world, "source");
      const { request } = expectOutcome(
        world.store.createReportSynthesisRequest({
          period: "day",
          date: "2026-01-01",
          timeZone: "UTC",
          projectId: world.projectId,
        }),
        "report_synthesis_request",
      );
      world.store.getReportSynthesisContext({ requestId: request.id });
      const input = {
        requestId: request.id,
        title: "Fictional day",
        executiveSummary: "A fictional day.",
        highlights: [{ title: "Fictional highlight", detail: "Fictional detail.", sourceSessionIds: [source.id] }],
        risks: [],
        decisions: [],
        nextSteps: [],
        sourceSessionIds: [source.id],
        generatedByAgent: "fiction",
        promptVersion: "report-synthesis-v2",
      };
      return {
        send: (store) => store.saveReportSummary(input),
        stored: { outcome: "report_summary_saved" },
        again: { outcome: "report_summary_saved", duplicate: true },
      };
    },
  },
  {
    name: "backfill metadata",
    prepare: (world) => {
      const sources = ["first", "second"].map((key) => session(world, key, 1, { changedFiles: [] }));
      world.store.databaseHandle.exec("UPDATE sessions SET verification_json = NULL, changed_files_json = '[]'");
      const { request } = expectOutcome(
        world.store.createMetadataBackfillRequest({ projectId: world.projectId }),
        "metadata_backfill_request",
      );
      const updates = sources.map(({ id }, index) => ({
        sessionId: id,
        changedFiles: [`src/filled-${index}.ts`],
        verification: { status: "passed" as const, summary: "Fictional check passed." },
      }));
      const send = (store: WorkIntelligenceStore, kept: readonly string[]) =>
        store.applyMetadataBackfill({
          requestId: request.id,
          updates: updates.filter((update) => kept.includes(update.sessionId)),
        });
      const items = updates.map((update) => update.sessionId);
      return {
        send: (store) => send(store, items),
        stored: { outcome: "backfill_applied", failures: [], request: { status: "completed" } },
        again: { outcome: "backfill_applied", failures: [], request: { status: "completed" } },
        againWrites: ["change_revisions", "projects", "record_changes", "sessions"],
        batch: { items, send },
      };
    },
  },
  {
    name: "close outstanding items in a batch",
    prepare: (world) => {
      const source = session(world, "source");
      const input = { itemIds: source.itemIds, status: "completed" as const, expectedStatus: "pending" as const };
      return {
        send: (store) => store.batchUpdateOutstandingItemStatus(input),
        stored: { outcome: "outstanding_items_updated", duplicate: false },
        again: { outcome: "rejected", reason: "status_conflict" },
      };
    },
  },
  {
    name: "resolve outstanding items",
    prepare: (world) => {
      const source = session(world, "source");
      const actor = session(world, "actor", 2);
      const input = {
        sessionId: actor.id,
        resolvedOutstandingItemIds: [source.itemIds[0]!],
        supersededOutstandingItemIds: [source.itemIds[1]!],
      };
      return {
        send: (store) => store.resolveOutstandingItems(input),
        stored: { outcome: "outstanding_items_resolved" },
        again: { outcome: "outstanding_items_resolved" },
      };
    },
  },
  {
    name: "update a summary",
    keyed: true,
    prepare: (world) => {
      const { id } = session(world, "source");
      const input = { sessionId: id, idempotencyKey: "summary", mode: "replace" as const, summary: "Rewritten." };
      return {
        send: (store) => store.updateSessionSummary(input),
        stored: { outcome: "summary_updated", duplicate: false },
        again: { outcome: "summary_updated", duplicate: true },
        conflict: {
          send: (store) => store.updateSessionSummary({ ...input, summary: "Other." }),
          answers: { outcome: "summary_update_idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "update a work summary",
    keyed: true,
    prepare: (world) => {
      const { id } = session(world, "source");
      const input = {
        sessionId: id,
        idempotencyKey: "work-summary",
        mode: "patch" as const,
        workSummary: { nextSteps: ["Paint the fence"] },
      };
      return {
        send: (store) => store.updateSessionWorkSummary(input, "agent"),
        stored: { outcome: "work_summary_updated", duplicate: false },
        again: { outcome: "work_summary_updated", duplicate: true },
        conflict: {
          send: (store) => store.updateSessionWorkSummary({ ...input, workSummary: { nextSteps: [] } }, "agent"),
          answers: { outcome: "work_summary_update_idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "save an editor's edits",
    keyed: true,
    prepare: (world) => {
      const { id } = session(world, "source");
      const input = {
        sessionId: id,
        idempotencyKey: "edits",
        baseVersion: revisionOf(world, id),
        title: "Edited title",
        summary: "Edited summary.",
        workSummary: { nextSteps: ["Paint the fence"] },
        verification: { status: "failed" as const },
      };
      return {
        send: (store) => store.saveSessionEdits(input, "web"),
        stored: { outcome: "session_edits_saved", duplicate: false },
        again: { outcome: "session_edits_saved", duplicate: true },
        conflict: {
          send: (store) => store.saveSessionEdits({ ...input, title: "Other title" }, "web"),
          answers: { outcome: "session_edits_idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "update a title",
    prepare: (world) => {
      const { id } = session(world, "source");
      return {
        send: (store) => store.updateSessionTitle({ sessionId: id, title: "Corrected title" }),
        stored: { outcome: "title_updated" },
        again: { outcome: "title_updated" },
      };
    },
  },
  {
    name: "update changed files and verification",
    prepare: (world) => {
      const { id } = session(world, "source");
      const knowledgeId = recorded(world, "applied");
      const input = {
        sessionId: id,
        changedFiles: ["src/c.ts", "src/d.ts"],
        verification: { status: "failed" as const, summary: "Fictional check failed." },
        appliedKnowledgeIds: [knowledgeId],
      };
      return {
        send: (store) => store.updateSessionMetadata(input),
        stored: { outcome: "updated" },
        again: { outcome: "updated" },
        againWrites: ["change_revisions", "projects", "record_changes", "sessions"],
      };
    },
  },
  {
    name: "update a verification",
    prepare: (world) => {
      const { id } = session(world, "source");
      return {
        send: (store) => store.updateSessionVerification(id, { status: "failed" }, "agent"),
        stored: { outcome: "updated" },
        again: { outcome: "updated" },
      };
    },
  },
  {
    name: "void a Session",
    prepare: (world) => {
      const { id } = session(world, "source");
      recorded(world, "cited", { sessionId: id });
      session(world, "later", 2, { parentSessionId: id });
      return {
        send: (store) => store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." }),
        stored: { outcome: "session_void_updated" },
        again: { outcome: "session_void_updated", duplicate: true },
      };
    },
  },
  {
    name: "void an evidence record",
    prepare: (world) => {
      const { id } = session(world, "source");
      const { evidence } = expectOutcome(
        world.store.attachEvidence({ sessionId: id, kind: "test", reference: "vitest:fiction", summary: "ok" }),
        "evidence_attached",
      );
      return {
        send: (store) => store.setEvidenceVoid({ evidenceId: evidence.id, voided: true, reason: "Misread." }),
        stored: { outcome: "evidence_void_updated" },
        again: { outcome: "evidence_void_updated", duplicate: true },
      };
    },
  },
  {
    name: "import project data",
    prepare: (world) => {
      const otherRoot = join(world.directory, "meadow");
      mkdirSync(otherRoot, { recursive: true });
      const other = new WorkIntelligenceStore(":memory:");
      let bundle;
      try {
        const project = other.addProject("Fictional meadow", otherRoot);
        other.updateProject(project.id, { status: "tracked" });
        const source = { ...world, store: other, root: otherRoot, projectId: project.id };
        const { id } = session(source, "brought");
        recorded(source, "brought-rule", { sessionId: id });
        bundle = other.exportProjectData({ projectIds: [project.id] });
      } finally {
        other.close();
      }
      return {
        send: (store) => store.importProjectData({ bundle }),
        stored: { outcome: "project_data_imported" },
        again: { outcome: "project_data_imported" },
        againWrites: ["project_data_import_audits"],
      };
    },
  },
  {
    name: "import handoffs",
    prepare: (world) => {
      const folder = join(world.root, ".openspec/handoffs");
      mkdirSync(folder, { recursive: true });
      const paths = ["h1", "h2"].map((name) => {
        writeFileSync(
          join(folder, `${name}.md`),
          `# ${name}\n\nStatus: complete\nRecorded date: 2026-09-14\n\n## Summary\nFictional ${name}.\n`,
        );
        return `.openspec/handoffs/${name}.md`;
      });
      const send = (store: WorkIntelligenceStore, sourcePaths: readonly string[]) =>
        store.importHandoffs({ projectRoot: world.root, sourcePaths: [...sourcePaths] });
      return {
        send: (store) => send(store, paths),
        stored: { outcome: "imported", failures: [], skipped: [] },
        again: { outcome: "imported", imported: [], failures: [] },
        batch: { items: paths, send },
      };
    },
  },
];

export const DELETION_FLOWS: readonly Flow[] = [
  {
    name: "delete a Knowledge page",
    writesAfterCommit: true,
    prepare: (world) => {
      const source = session(world, "source");
      const page = savedPage(world, "frames", source.id, { title: "Frames", question: "Which frames?" });
      expectOutcome(world.store.saveKnowledgePage(page), "knowledge_page_saved");
      const { items } = expectOutcome(
        world.store.listKnowledgePages({ projectId: world.projectId }),
        "knowledge_pages",
      );
      const pageId = items[0]!.id;
      buildProjections(world.store);
      return {
        send: (store) => store.deleteKnowledgePage(pageId),
        stored: { outcome: "knowledge_page_deleted" },
        again: { refusedWith: "knowledge_page_not_found" },
      };
    },
  },
  {
    name: "delete a Session",
    writesAfterCommit: true,
    prepare: (world) => {
      const { id } = voidedSession(world, "gone");
      buildProjections(world.store);
      return {
        send: (store) => store.deleteSession(id),
        stored: { outcome: "session_deleted" },
        again: { refusedWith: "session_not_found" },
      };
    },
  },
];

/** Apart from the other deletions: one file holds at most a minute of tests. */
export const PROJECT_DELETION_FLOWS: readonly Flow[] = [
  {
    name: "delete a project",
    writesAfterCommit: true,
    prepare: (world) => {
      const source = session(world, "gone");
      recorded(world, "gone-rule", { sessionId: source.id });
      buildProjections(world.store);
      return {
        send: (store) => store.deleteProject(world.projectId, "Fictional orchard"),
        stored: { outcome: "project_deleted" },
        again: { refusedWith: "project_not_found" },
      };
    },
  },
];
