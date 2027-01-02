/*
 * What the calls of `damaged-cell-entries.ts` and of the write lists leave out. A read takes another way for each option
 * of an operation, and another for what the database happens to hold, so each option is asked for at least once
 * (`unusedOptions`), and each way a stored text is read has an entry that gets there (`stored-reads.test.ts`).
 */
import { vi } from "vitest";
import { join } from "node:path";
import { cancelOpen, reportOf, type WriteEntry, type WriteWorld } from "./write-world.js";

type Entries = Readonly<Record<string, WriteEntry>>;
type Store = WriteWorld["user"];

export const DAY = "2026-09-20";
export const DAYS = { from: "2026-09-01", to: "2026-09-30" };
export const WHOLE = { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] };

/** The answer, where it is the one the entry is made for. */
export function wanted<Result extends { outcome: string }, Outcome extends Result["outcome"]>(
  result: Result,
  outcome: Outcome,
): Extract<Result, { outcome: Outcome }> {
  if (result.outcome !== outcome) throw new Error(result.outcome);
  return result as Extract<Result, { outcome: Outcome }>;
}

export const asked = <Result extends { outcome: string }>(result: Result): { request: string } => {
  if (!("request" in result)) throw new Error(result.outcome);
  return { request: (result.request as { id: string }).id };
};

/** Another finished Session of the project. */
export const finish = ({ user, root }: WriteWorld, key: string, more: object = {}, caller = {}): string =>
  wanted(
    user.finalizeSession(
      {
        projectRoot: root,
        idempotencyKey: key,
        title: `Zebra ${key}`,
        summary: `A zebra ${key}.`,
        changedFiles: ["src/first.ts"],
        verification: { status: "passed" },
        ...more,
      },
      caller,
    ),
    "finalized",
  ).session.id;

const byUser = (text: string, more: object = {}) => ({ text, origin: "user_requested" as const, ...more });
const at = (day: string) => `2026-${day}T10:00:00.000Z`;

/** Something for every filter of a list: one that matches nothing shows nothing of a bad text either. */
export function filled(w: WriteWorld): Record<string, string> {
  const { user, root, projectId, ids } = w;
  for (const status of ["failed", "in_progress", "not_run"]) finish(w, status, { verification: { status } });
  finish(w, "partial", { verification: { status: "passed", gaps: ["One platform"] } });
  finish(w, "earlier", { startedAt: at("08-20"), completedAt: at("09-18") });
  finish(w, "later", { startedAt: at("09-18") });
  const updated = finish(w, "updated", { startedAt: at("08-01"), completedAt: at("08-10") });
  finish(w, "told", {
    title: "Orchard",
    verification: { status: "passed", summary: "First checked." },
    events: [{ type: "note", summary: "First seen." }],
    handoffContent: "First done.",
    relatedSessionIds: [ids.first],
  });
  const src = (nextStep?: number) => ({ places: [{ place: "src", ...(nextStep === undefined ? {} : { nextStep }) }] });
  const sessionId = finish(w, "decided", {
    workSummary: {
      ...WHOLE,
      decisions: [
        byUser("Open", src(0)),
        byUser("Not needed", src(1)),
        byUser("Done", src()),
        byUser("Rule", { places: [], rule: true }),
        byUser("Unknown"),
      ],
      nextSteps: ["Still open", "No longer"],
    },
  });
  // A decision somebody reviewed stays, off the list.
  const left = finish(w, "left", {
    workSummary: { ...WHOLE, decisions: [{ text: "Left", origin: "agent_autonomous" }] },
  });
  const { decisions } = user.getSessionDetail(left)!;
  user.reviewSessionDecision({ projectRoot: root, decisionId: decisions[0]!.id, reviewStatus: "confirmed" });
  user.updateSessionWorkSummary(
    { sessionId: left, idempotencyKey: "left", mode: "patch", workSummary: { decisions: [] } },
    "agent",
  );
  const items = wanted(
    user.listOutstandingItems({ status: "pending", sourceSessionId: sessionId }),
    "outstanding_items",
  );
  user.updateOutstandingItemStatus(items.items.find(({ text }) => text === "No longer")!.id, "not_needed", "web");
  wanted(
    user.submitOutstandingCleanupProposals({
      requestId: ids.cleanup!,
      idempotencyKey: "filled",
      examinedItemIds: [ids.item!],
      proposals: [{ itemId: ids.item!, status: "completed", reason: "Done.", evidenceSessionIds: [ids.second!] }],
    }),
    "outstanding_cleanup_proposals_submitted",
  );
  user.setKnowledgeConvention({ projectRoot: root, knowledgeId: ids.forkA!, confirmed: true });
  const candidate = {
    sourceSessionId: ids.gap!,
    kind: "gotcha" as const,
    title: "More",
    body: "Seen.",
    rationale: "Seen.",
  };
  wanted(
    user.submitKnowledgeCandidates({ requestId: ids.candidateRequest!, candidates: [candidate] }),
    "knowledge_candidates_submitted",
  );
  user.decideKnowledgeCandidate({ candidateId: ids.proposed!, decision: "accept" });
  const range = { period: "custom" as const, from: "2026-09-01", to: "2026-09-30", timeZone: "UTC" };
  const [saved] = [{ projectId }, {}].map((scope) => {
    const { request } = asked(user.createReportSynthesisRequest({ ...range, ...scope }));
    wanted(user.saveReportSummary(reportOf(request, ids.first!)), "report_summary_saved");
    return request;
  });
  const attention = wanted(user.getAttention({ projectId }), "attention");
  const { kind, sourceId, sourceRevision } = attention.items.find((entry) => "sourceId" in entry)!;
  user.updateAttentionPreference({ projectId, kind, sourceId, sourceRevision, expectedRevision: 0, action: "hide" });
  finish(w, "both", { changedFiles: ["src/first.ts", "src/second.ts"] });
  user.setSessionVoid({ sessionId: finish(w, "void"), voided: true, reason: "Wrong." });
  vi.setSystemTime(Date.now() + 120_000);
  user.updateSessionTitle({ sessionId: updated, title: "Updated" }, "web");
  return {
    saved: saved!,
    from: `file:${projectId}:src/first.ts`,
    to: `file:${projectId}:src/second.ts`,
  };
}

const contextOf = (user: Store, root: string, slug = "gates") => {
  const read = user.getKnowledgePageContext({ projectRoot: root, slug });
  if (!("sessions" in read)) throw new Error(read.outcome);
  return read;
};

export const MCP_READ_OPTIONS: Entries = {
  "work_get_session with what else it has": {
    input: ({ ids }) => ({ sessionId: ids.first, includeRawSnapshots: true }),
  },
  "work_get_session as a handoff": { input: ({ ids }) => ({ sessionId: ids.first, view: "handoff" }) },
  "work_get_session as its completion": { input: ({ ids }) => ({ sessionId: ids.first, view: "completion" }) },
  "work_get_session in parts": {
    input: ({ ids }) => ({
      sessionId: ids.first,
      select: [
        "session.summary",
        "session.workSummary.decisions",
        "session.workSummary.nextSteps",
        "session.verification",
        "session.changedFiles",
        "session.files",
        "verificationHistory",
        "events",
        "knowledge",
        "diagrams",
      ],
    }),
  },
  "work_list_sessions by words and days": {
    input: ({ projectId }) => ({ projectId, q: "zebra", voided: "include", ...DAYS, limit: 50 }),
  },
  "work_list_sessions with open items": { input: ({ root }) => ({ projectRoot: root, openItems: "only", limit: 50 }) },
  "work_list_decisions that wait": {
    input: ({ projectId }) => ({
      projectId,
      origin: "agent_autonomous",
      status: "pending",
      q: "zebra",
      ...DAYS,
      limit: 50,
    }),
  },
  ...Object.fromEntries(
    ["open", "unknown", "done", "not_needed", "rule"].map((followUp) => [
      `work_list_decisions that are ${followUp}`,
      { given: filled, input: ({ root }: WriteWorld) => ({ projectRoot: root, followUp, limit: 50 }) },
    ]),
  ),
  "work_list_outstanding_items of one Session": {
    input: ({ root, ids }) => ({
      projectRoot: root,
      sourceSessionId: ids.first,
      q: "zebra",
      status: "pending",
      limit: 50,
    }),
  },
  "work_recall by words and days": {
    input: ({ root }) => ({ projectRoot: root, q: "zebra", types: ["session", "knowledge"], ...DAYS, limit: 20 }),
  },
  "work_search of some days": { input: ({ root }) => ({ projectRoot: root, q: "zebra", ...DAYS }) },
  "work_get_context for a task": {
    input: ({ root, ids }) => ({
      projectRoot: root,
      task: "Shut the zebra gates of the orchard",
      paths: ["src/first.ts"],
      linkedSessionIds: [ids.first],
    }),
  },
  "work_get_file_history of a name": {
    input: ({ root }) => ({ projectRoot: root, paths: ["first.ts"], match: "exact", limit: 5 }),
  },
  "work_search_knowledge in short": {
    input: ({ projectId }) => ({ projectId, kind: "pattern", status: "active", view: "compact", limit: 50 }),
  },
  "work_search_knowledge in short by words": {
    input: ({ root }) => ({ projectRoot: root, q: "zebra", view: "compact", limit: 50 }),
  },
  "work_get_knowledge_history in one project": {
    input: ({ root, ids }) => ({ projectRoot: root, knowledgeId: ids.kept, limit: 2 }),
  },
  "work_get_knowledge_page_context by words": {
    input: ({ root }) => ({ projectRoot: root, slug: "gates", query: "zebra" }),
  },
  "work_get_knowledge_page_context by heading": {
    input: ({ root }) => ({ projectRoot: root, slug: "gates", headings: ["All"] }),
  },
  "work_get_knowledge_page_context for review": {
    given: (w) => void finish(w, "late"),
    input: ({ root }) => ({ projectRoot: root, slug: "gates", reviewOnly: true }),
  },
  "work_get_knowledge_page_context after another": {
    copied: ({ user, root }) => ({ token: contextOf(user, root).reviewToken! }),
    input: ({ root, found }) => ({ projectRoot: root, slug: "gates", sessionsSeenIn: found.token }),
  },
  "work_get_graph with what is derived": {
    given: (w) => void finish(w, "both", { changedFiles: ["src/first.ts", "src/second.ts"] }),
    input: ({ projectId }) => ({
      projectId,
      limit: 20,
      maxNodes: 100,
      maxEdges: 200,
      includeDerived: true,
      coChangeMinSessions: 2,
    }),
  },
  "work_get_graph_path between files": {
    given: (w) => void finish(w, "both", { changedFiles: ["src/first.ts", "src/second.ts"] }),
    input: ({ projectId }) => ({
      projectId,
      from: `file:${projectId}:src/first.ts`,
      to: `file:${projectId}:src/second.ts`,
      includeDerived: true,
    }),
  },
  "work_get_report in full": {
    input: ({ projectId }) => ({ ...DAYS, projectId, evidenceKind: "attached", evidenceQuery: "zebra", view: "full" }),
  },
  "work_get_report cut short": { input: () => ({ period: "month", date: DAY, maxCharacters: 12_000, limit: 2 }) },
  "work_export_report of a project": {
    input: ({ projectId }) => ({ ...DAYS, projectId, evidenceKind: "attached", evidenceQuery: "zebra" }),
  },
  "work_list_outstanding_cleanup_requests by status": {
    input: ({ projectId }) => ({ projectId, status: "pending", limit: 5 }),
  },
  "work_get_outstanding_cleanup_context of a folder": { input: ({ root }) => ({ projectRoot: root }) },
  "work_list_report_synthesis_requests by period": {
    input: ({ projectId }) => ({
      period: "week",
      date: DAY,
      projectId,
      scopeType: "project",
      status: "pending",
      limit: 5,
    }),
  },
  "work_list_report_synthesis_requests by days": { given: filled, input: () => ({ ...DAYS, limit: 5 }) },
  "work_list_report_synthesis_requests by ID": { input: ({ ids }) => ({ requestId: ids.report }) },
  "work_preview_metadata_backfill by page": { input: ({ root }) => ({ projectRoot: root, limit: 1 }) },
  "work_list_metadata_backfill_requests by status": {
    input: ({ projectId }) => ({ projectId, scopeType: "project", status: "pending", limit: 5 }),
  },
  "work_list_metadata_backfill_requests by ID": { input: ({ ids }) => ({ requestId: ids.backfill }) },
  "work_preview_handoff_import of a folder": {
    input: ({ root }) => ({
      projectRoot: root,
      handoffDirectory: join(".openspec", "handoffs"),
      excludePaths: ["none.md"],
      maxFiles: 5,
    }),
  },
  ...Object.fromEntries(
    Object.entries({
      work_list_sessions: {},
      work_list_decisions: {},
      work_list_outstanding_items: {},
      work_search_knowledge: {},
      "work_search_knowledge by words": { q: "zebra" },
      work_get_graph: { pageSize: 3 },
      work_preview_metadata_backfill: {},
    }).map(([name, more]) => [
      `${name} and its next page`,
      { continues: "cursor", input: ({ root }: WriteWorld) => ({ projectRoot: root, limit: 1, ...more }) },
    ]),
  ),
};

/** Work with more items or decisions than one page of a request's context holds. */
const finishMuch = (w: WriteWorld, sections: object): void => {
  for (const key of ["much", "more", "most"]) finish(w, key, { workSummary: { ...WHOLE, ...sections } });
};
const many = (name: string) => Array.from({ length: 140 }, (_, index) => `${name} ${index}`);

export const MCP_READ_PAGES: Entries = {
  "work_get_session unchanged": {
    copied: ({ user, ids }) => {
      const read = user.getSessionDetailForAgent({ sessionId: ids.first! });
      if (!("session" in read) || !("revision" in read.session)) throw new Error("No revision.");
      return { revision: String(read.session.revision) };
    },
    input: ({ ids, found }) => ({ sessionId: ids.first, knownRevision: found.revision }),
  },
  "work_get_session and the next of its links": {
    given: (w) => {
      for (let index = 0; index < 51; index += 1) finish(w, `linked ${index}`, { relatedSessionIds: [w.ids.first] });
    },
    continues: "linksCursor",
    input: ({ ids }) => ({ sessionId: ids.first }),
  },
  "work_list_sessions of a commit": {
    given: (w) => void finish(w, "commit", { git: { commitSha: "a".repeat(40) } }),
    input: ({ root }) => ({ projectRoot: root, commitSha: "a".repeat(40), limit: 50 }),
  },
  "work_list_outstanding_cleanup_requests and its next page": {
    given: ({ user, root, ids }) => {
      user.cancelOutstandingCleanupRequest(ids.cleanup!);
      asked(user.requestOutstandingCleanup({ projectRoot: root, idempotencyKey: "another" }));
    },
    continues: "cursor",
    input: ({ root }) => ({ projectRoot: root, limit: 1 }),
  },
  "work_get_outstanding_cleanup_context and its next page": {
    given: (w) => {
      cancelOpen(w.user, w.ids);
      finishMuch(w, { nextSteps: many("Step") });
      return asked(w.user.requestOutstandingCleanup({ projectRoot: w.root, idempotencyKey: "much" }));
    },
    continues: "cursor",
    input: ({ found }) => ({ requestId: found.request }),
  },
  "work_get_agent_review_context and its next page": {
    given: (w) => {
      cancelOpen(w.user, w.ids);
      finishMuch(w, { decisions: many("Choice").map((text) => ({ text, origin: "agent_autonomous" })) });
      return asked(w.user.requestAgentReview({ projectRoot: w.root, idempotencyKey: "much" }));
    },
    continues: "cursor",
    input: ({ found }) => ({ requestId: found.request }),
  },
  "work_get_file_history and its next page": {
    given: (w) => void finish(w, "again"),
    continues: "cursor",
    input: ({ root }) => ({ projectRoot: root, paths: ["src/first.ts"], limit: 1 }),
  },
  "work_get_knowledge_history and its next page": {
    continues: "cursor",
    input: ({ ids }) => ({ knowledgeId: ids.kept, limit: 1 }),
  },
  "work_get_knowledge_page_context and the next Sessions": {
    given: (w) => {
      w.user.requestKnowledgePageUpdate({ projectRoot: w.root, slug: "sheds", title: "Sheds", question: "Which?" });
      for (let index = 0; index < 60; index += 1) finish(w, `listed ${index}`);
    },
    continues: "cursor",
    input: ({ root }) => ({ projectRoot: root, slug: "sheds" }),
  },
  "work_get_report and its next page": {
    continues: "cursor",
    input: () => ({ period: "month", date: DAY, limit: 1 }),
  },
  "work_list_report_synthesis_requests and its next page": { continues: "cursor", input: () => ({ limit: 1 }) },
  "work_list_metadata_backfill_requests and its next page": {
    given: ({ user, projectId, ids }) => {
      user.cancelMetadataBackfillRequest(ids.backfill!);
      asked(user.createMetadataBackfillRequest({ projectId }));
    },
    continues: "cursor",
    input: () => ({ limit: 1 }),
  },
};

/** The summary of `ids.first` that a write gives with a private block in it, and that block as the one to mask. */
const PRIVATE = "Seen <private>zebra</private> here.";
const maskingBlock = (field: string) => ({
  copied: ({ user, ids }: WriteWorld) => ({ version: user.getSessionById(ids.first!)!.writeRevision! }),
  selection: ({ found }: WriteWorld) => ({
    baseVersion: found.version,
    blocks: [{ field, start: PRIVATE.indexOf("<private>"), end: PRIVATE.indexOf(" here.") }],
  }),
});
const inSummary = maskingBlock("summary");
const inOutcomes = maskingBlock("workSummary.outcomes");
const unconfirmed = ({ user, ids }: WriteWorld): void => cancelOpen(user, ids);
const block = (source: string | undefined) => ({ title: "Zebra", detail: "Done.", sourceSessionIds: [source] });
const changed = { path: "src/new.ts", status: "renamed", previousPath: "src/first.ts" };
const provenance = { path: "src/new.ts", sources: ["agent"], references: ["a commit"] };
const git = { branch: "main", commitSha: "0".repeat(40), dirty: false };
const seenOf = ({ user, root }: WriteWorld, knowledgeId: string) => ({
  seen: wanted(user.getKnowledgeHistory({ projectRoot: root, knowledgeId, view: "current" }), "knowledge_current").seen,
});
const isConvention = ({ user, root, ids }: WriteWorld): void =>
  void user.setKnowledgeConvention({ projectRoot: root, knowledgeId: ids.rule!, confirmed: true });
const readGates = ({ user, root }: WriteWorld) => {
  const read = contextOf(user, root);
  return { token: read.reviewToken!, last: read.sessions.at(-1)!.id };
};

export const MCP_WRITE_OPTIONS: Entries = {
  "work_finalize_session with all that it may say": {
    given: unconfirmed,
    input: ({ root, ids }) => ({
      projectRoot: root,
      idempotencyKey: "all",
      title: "All",
      summary: "Synthetic work.",
      workSummary: { ...WHOLE, nextSteps: ["Instead"] },
      changedFiles: ["src/new.ts", "src/first.ts", "src/second.ts"],
      baselineChangedFiles: ["src/first.ts", "src/second.ts"],
      baselineReEditedFiles: ["src/second.ts"],
      changedFilesProvenance: [provenance],
      changedFileChanges: [changed],
      verification: { status: "passed", gaps: ["One platform"] },
      externalSessionId: "external",
      agentModel: "a model",
      handoffPath: join(root, ".openspec", "handoffs", "one.md"),
      events: [{ type: "note", summary: "Seen.", details: { at: 1 } }],
      git,
      startedAt: "2026-09-20T10:00:00.000Z",
      completedAt: "2026-09-20T11:00:00.000Z",
      parentSessionId: ids.first,
      contradictedKnowledgeIds: [ids.rule],
      supersededOutstandingItemIds: [ids.item],
    }),
  },
  "work_finalize_session with a block to mask": {
    given: (w) => {
      const id = finish(w, "start", { verification: { status: "in_progress" } });
      return { version: w.user.getSessionById(id)!.writeRevision! };
    },
    input: (w) => ({
      projectRoot: w.root,
      idempotencyKey: "start",
      title: "Zebra start",
      summary: PRIVATE,
      workSummary: WHOLE,
      changedFiles: ["src/first.ts"],
      verification: { status: "passed" },
      privateSelection: inSummary.selection(w),
    }),
  },
  "work_update_session_metadata that adds files": {
    input: ({ ids }) => ({
      sessionId: ids.first,
      changedFiles: ["src/new.ts"],
      changedFilesMode: "merge",
      changedFilesProvenance: [provenance],
      changedFileChanges: [changed],
      git,
      completedAtNow: true,
      contradictedKnowledgeIds: [ids.rule],
    }),
  },
  "work_update_session_summary that masks a block": {
    copied: inSummary.copied,
    input: (w) => ({
      sessionId: w.ids.first,
      idempotencyKey: "masks",
      mode: "replace",
      summary: PRIVATE,
      privateSelection: inSummary.selection(w),
    }),
  },
  "work_update_session_summary that appends": {
    input: ({ ids }) => ({ sessionId: ids.first, idempotencyKey: "more", mode: "append", summary: "More." }),
  },
  "work_update_session_work_summary that masks a block": {
    copied: inOutcomes.copied,
    input: (w) => ({
      sessionId: w.ids.first,
      idempotencyKey: "masks",
      mode: "patch",
      workSummary: { outcomes: [PRIVATE] },
      privateSelection: inOutcomes.selection(w),
    }),
  },
  "work_update_session_work_summary as a whole": {
    input: ({ ids }) => ({ sessionId: ids.first, idempotencyKey: "whole", mode: "replace", workSummary: WHOLE }),
  },
  "work_attach_evidence that corrects one": {
    given: ({ user, ids }) => {
      const voided = user.setEvidenceVoid({ evidenceId: ids.evidence!, voided: true, reason: "Wrong." });
      if (!("evidence" in voided)) throw new Error(voided.outcome);
      return { at: voided.evidence.voided!.at };
    },
    input: ({ ids, found }) => ({
      sessionId: ids.first,
      kind: "log",
      reference: "logs/a.txt",
      summary: "Corrected.",
      correctsVoidedAt: found.at,
    }),
  },
  "work_import_handoffs of a folder": {
    input: ({ root }) => ({
      projectRoot: root,
      sourcePaths: [".openspec/handoffs/one.md"],
      handoffDirectory: join(".openspec", "handoffs"),
      excludePaths: ["none.md"],
      maxFiles: 5,
    }),
  },
  "work_record_knowledge with all that it may say": {
    given: isConvention,
    copied: (w) => seenOf(w, w.ids.rule!),
    input: ({ root, ids, found }) => ({
      projectRoot: root,
      idempotencyKey: "all",
      kind: "pattern",
      title: "Gate",
      body: "Shut.",
      sessionId: ids.first,
      tags: ["orchard"],
      references: ["docs/gate.md"],
      supersedesId: ids.rule,
      review: { seen: found.seen, reason: "Read." },
    }),
  },
  "work_update_knowledge in all its parts": {
    input: ({ root, ids }) => ({
      projectRoot: root,
      knowledgeId: ids.rule,
      kind: "gotcha",
      body: "Shut.",
      tags: ["orchard"],
      references: ["docs/gate.md"],
      appliesTo: ["src/**"],
    }),
  },
  "work_update_knowledge that confirms": {
    given: isConvention,
    copied: (w) => seenOf(w, w.ids.rule!),
    input: ({ root, ids, found }) => ({
      projectRoot: root,
      knowledgeId: ids.rule,
      confirm: true,
      review: { seen: found.seen, reason: "Read." },
    }),
  },
  "work_request_knowledge_candidates with a key": {
    given: unconfirmed,
    input: ({ root }) => ({ projectRoot: root, idempotencyKey: "k" }),
  },
  "work_save_knowledge_page of some sections": {
    copied: readGates,
    input: ({ root, ids, found }) => ({
      projectRoot: root,
      slug: "gates",
      idempotencyKey: "some",
      upsertSections: [{ heading: "More", content: "Open.", sourceSessionIds: [ids.first] }],
      reviewToken: found.token,
      checkedThroughSessionId: found.last,
    }),
  },
  "work_save_knowledge_page without a section": {
    given: ({ user, root, ids }) =>
      void wanted(
        user.saveKnowledgePage({
          projectRoot: root,
          slug: "gates",
          idempotencyKey: "two",
          sections: ["All", "More"].map((heading) => ({
            heading,
            content: `Zebra ${heading}.`,
            sourceSessionIds: [ids.first!],
          })),
        }),
        "knowledge_page_saved",
      ),
    copied: readGates,
    input: ({ root, found }) => ({
      projectRoot: root,
      slug: "gates",
      idempotencyKey: "less",
      removeHeadings: ["More"],
      reviewToken: found.token,
    }),
  },
  "work_request_report_synthesis of some days of a folder": {
    given: unconfirmed,
    input: ({ root }) => ({ period: "custom", ...DAYS, projectRoot: root }),
  },
  "work_request_report_synthesis of a day": { given: unconfirmed, input: () => ({ period: "month", date: DAY }) },
  "work_save_report_summary with all that it may say": {
    input: ({ ids }) => ({
      ...reportOf(ids.report!, ids.first!),
      themes: [block(ids.first)],
      verification: [block(ids.first)],
      comparison: [block(ids.first)],
      generatedByModel: "a model",
    }),
  },
  "work_retry_report_synthesis in another time zone": {
    given: unconfirmed,
    input: ({ ids }) => ({ requestId: ids.report, timeZone: "UTC" }),
  },
  "work_request_metadata_backfill of a folder": {
    given: unconfirmed,
    input: ({ root }) => ({ projectRoot: root, idempotencyKey: "again" }),
  },
  "work_get_report_context in short, and its next page": {
    continues: "cursor",
    input: ({ ids }) => ({ requestId: ids.report, limit: 1, maxCharacters: 12_000 }),
  },
  "work_get_metadata_backfill_context and its next page": {
    given: (w) => {
      cancelOpen(w.user, w.ids);
      finish(w, "more", { changedFiles: undefined, verification: undefined });
      const asked = wanted(
        w.user.createMetadataBackfillRequest({ projectId: w.projectId }),
        "metadata_backfill_request",
      );
      return { request: asked.request.id };
    },
    continues: "cursor",
    input: ({ found }) => ({ requestId: found.request, limit: 1 }),
  },
  "work_resolve_outstanding_items that another step replaces": {
    given: (w) => {
      cancelOpen(w.user, w.ids);
      return { by: finish(w, "instead", { workSummary: { ...WHOLE, nextSteps: ["Instead"] } }) };
    },
    input: ({ ids, found }) => ({ sessionId: found.by, supersededOutstandingItemIds: [ids.item] }),
  },
};
