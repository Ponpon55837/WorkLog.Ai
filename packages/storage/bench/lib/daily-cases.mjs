// The work cases for the writes of a working day (docs/testing.md, "每一句查詢都有情境"): each is the whole round of one
// kind of record, as the App and the Agent run it, so every query on the way has a measured scenario. They keep a small
// store of their own, opened when the first of them runs: no other case reads what they write.

import { performance } from "node:perf_hooks";
import { SESSION_READ_FIELDS } from "@work-intelligence/core";

/** @typedef {import("../../src/index.js").WorkIntelligenceStore} WorkIntelligenceStore */

/**
 * An answer, when it is the one the round needs to go on.
 * @template {{ outcome: string }} Answer @template {Answer["outcome"]} Outcome
 * @param {Answer} answer @param {Outcome} outcome
 * @returns {Extract<Answer, { outcome: Outcome }>}
 */
function expectOutcome(answer, outcome) {
  if (answer.outcome !== outcome) throw new Error(`Expected ${outcome}: ${JSON.stringify(answer).slice(0, 500)}`);
  return /** @type {Extract<Answer, { outcome: Outcome }>} */ (answer);
}

const REFUSED = /reject|not_found|conflict|stale|skipped|invalid|not_ready|request_active|not_open|incomplete/;

/** The store, with an answer that refuses thrown: a round that is refused halfway measures only its first half. */
function answering(/** @type {WorkIntelligenceStore} */ store) {
  return new Proxy(store, {
    get(target, name) {
      const method = Reflect.get(target, name, target);
      if (typeof method !== "function") return method;
      return (/** @type {unknown[]} */ ...values) => {
        const answer = method.apply(target, values);
        if (REFUSED.test(String(answer?.outcome)))
          throw new Error(`${String(name)} refused: ${JSON.stringify(answer).slice(0, 500)}`);
        return answer;
      };
    },
  });
}

/**
 * A round on a clock that stands still. A read right after a write catches the projections up for a slice of real time,
 * so on a running clock the work of a round would depend on how busy the machine is; here a slice ends when nothing is owed.
 * @template T @param {() => T} round @returns {() => T}
 */
const onStillClock = (round) => () => {
  const stopped = performance.now();
  Object.defineProperty(performance, "now", { configurable: true, value: () => stopped });
  try {
    return round();
  } finally {
    Reflect.deleteProperty(performance, "now");
  }
};

/**
 * @param {{ open: () => WorkIntelligenceStore, projectRoot: string, settle: (store: WorkIntelligenceStore) => void }} options
 * @returns {{ cases: Record<string, () => unknown>, before: () => void }} `before` runs before each run of a case
 */
export function dailyCases({ open, projectRoot, settle }) {
  /** @type {WorkIntelligenceStore} */
  let store;
  let round = 0;
  /** @type {string} */
  let projectId;
  const key = (/** @type {string} */ name) => `daily-${name}-${round}`;
  /** @param {string} name @param {Partial<Parameters<WorkIntelligenceStore["finalizeSession"]>[0]>} [input] */
  const finalize = (name, input) =>
    expectOutcome(
      store.finalizeSession({
        projectRoot,
        idempotencyKey: key(name),
        title: `Orchard work ${name}`,
        summary: "Synthetic orchard work.",
        verification: { status: "passed" },
        ...input,
      }),
      "finalized",
    ).session.id;
  /** @param {string} name @param {Partial<Parameters<WorkIntelligenceStore["recordKnowledge"]>[0]>} [input] */
  const record = (name, input) =>
    expectOutcome(
      store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: key(name),
          kind: "gotcha",
          title: `Orchard rule ${name} ${round}`,
          body: `Synthetic rule about ${name}.`,
          appliesTo: [`src/${name}.ts`],
          ...input,
        },
        "agent",
      ),
      "knowledge_recorded",
    ).knowledge.id;
  const decisionsOf = (/** @type {string} */ sessionId) => {
    const session = store.getSessionDetail(sessionId);
    return (session?.decisions ?? []).map(({ id }) => id);
  };
  const work = (/** @type {Record<string, unknown>} */ lists) => ({
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [], ...lists },
  });
  const agentDecision = (/** @type {string} */ text) => ({ text, origin: /** @type {const} */ ("agent_autonomous") });
  const pageToken = (page = { projectRoot, slug: "build" }) =>
    expectOutcome(store.getKnowledgePageContext(page), "knowledge_page_context").reviewToken;

  const crowdedRoot = `${projectRoot}-crowded`;
  /** A project of four pages, any three of which fill what a context shows of them. */
  const fillPages = () => {
    store.updateProject(store.addProject("Grove", crowdedRoot).id, { status: "tracked" });
    for (const slug of ["harvest", "nets", "paths", "water"]) {
      const page = { projectRoot: crowdedRoot, slug };
      const sessionId = finalize(slug, { projectRoot: crowdedRoot });
      store.requestKnowledgePageUpdate({ ...page, title: `Orchard ${slug}`, question: `What is known of ${slug}?` });
      store.saveKnowledgePage({
        ...page,
        idempotencyKey: key(`page-${slug}`),
        sections: [{ heading: slug, content: "。".repeat(2_000), sourceSessionIds: [sessionId] }],
        reviewToken: pageToken(page),
      });
    }
  };

  /** @type {Record<string, () => unknown>} */
  const cases = {
    "daily: Session edits": () => {
      const first = finalize(
        "edited",
        work({ outcomes: ["Pruned"], nextSteps: ["Rake"], decisions: ["Keep the nets"] }),
      );
      const second = finalize("beside", { changedFiles: ["src/a.ts"], parentSessionId: first });
      const detail = store.getSessionDetail(first);
      store.updateSessionTitle({ sessionId: first, title: `Another title ${round}` });
      store.updateSessionSummary({ sessionId: first, idempotencyKey: key("summary"), summary: "Another summary." });
      store.updateSessionWorkSummary(
        {
          sessionId: first,
          idempotencyKey: key("work"),
          mode: "patch",
          workSummary: { decisions: [agentDecision("Fold the nets")], nextSteps: ["Rake", "Water"] },
        },
        "web",
      );
      store.updateSessionVerification(first, { status: "failed", summary: "Checked." }, "agent");
      store.updateSessionMetadata({
        sessionId: first,
        changedFiles: ["src/a.ts", "src/b.ts"],
        verification: { status: "passed" },
        git: { branch: "synthetic", commitSha: "abcdef1".padEnd(40, "0") },
      });
      const baseVersion = store.getSessionDetail(first)?.session.writeRevision ?? "";
      const saved = store.saveSessionEdits(
        {
          sessionId: first,
          idempotencyKey: key("edits"),
          baseVersion,
          title: `Edited title ${round}`,
          summary: "Edited summary.",
        },
        "web",
      );
      store.linkSessions({ sessionId: first, relatedSessionId: second, relation: "related", linked: true }, "agent");
      const links = store.listSessionLinks({ sessionId: first });
      store.linkSessions({ sessionId: first, relatedSessionId: second, relation: "related", linked: false }, "agent");
      const [decisionId] = decisionsOf(first);
      const reviewed = store.reviewSessionDecision({ decisionId, projectRoot, reviewStatus: "confirmed" });
      store.setSessionVoid({ sessionId: second, voided: true, reason: "Synthetic." });
      store.setSessionVoid({ sessionId: second, voided: false });
      return { before: detail?.session.title, saved: saved.outcome, links, reviewed: reviewed.outcome };
    },
    "daily: evidence and diagrams": () => {
      const sessionId = finalize("evidence");
      const evidence = { sessionId, kind: "test", reference: "pnpm test", summary: "Synthetic." };
      const evidenceId = expectOutcome(store.attachEvidence(evidence), "evidence_attached").evidence.id;
      const voided = expectOutcome(
        store.setEvidenceVoid({ evidenceId, voided: true, reason: "Synthetic." }),
        "evidence_void_updated",
      ).evidence.voided;
      store.attachEvidence({ ...evidence, summary: "Corrected.", correctsVoidedAt: voided?.at });
      const diagramId = expectOutcome(
        store.attachDiagram({
          sessionId,
          idempotencyKey: key("diagram"),
          title: "Flow",
          kind: "architecture",
          formatVersion: 1,
          source: JSON.stringify({ version: 1, nodes: [{ id: "entry", label: "Entry" }] }),
        }),
        "diagram_attached",
      ).diagram.id;
      store.setDiagramVoid({ diagramId, voided: true, reason: "Synthetic." });
      return store.setDiagramVoid({ diagramId, voided: false }).outcome;
    },
    "daily: Knowledge kept": () => {
      const first = record("nets");
      const second = record("nets-again", { supersedesId: first });
      const third = record("nets-beside");
      const fork = store.getKnowledgeFork({ projectRoot, knowledgeId: second });
      const edit = { knowledgeId: second, body: `Edited ${round}.`, appliesTo: ["src/nets/**"] };
      expectOutcome(store.updateKnowledge({ projectRoot, ...edit }, "agent"), "knowledge_updated");
      expectOutcome(
        store.updateKnowledge({ projectRoot, knowledgeId: second, confirm: true }, "agent"),
        "knowledge_updated",
      );
      store.setKnowledgeConvention({ projectRoot, knowledgeId: second, confirmed: true });
      const reporting = finalize("reports", {
        changedFiles: ["src/nets/a.ts"],
        appliedKnowledgeIds: [third],
        contradictedKnowledgeIds: [second],
      });
      store.updateSessionMetadata({ sessionId: reporting, appliedKnowledgeIds: [second] });
      store.setKnowledgeConvention({ projectRoot, knowledgeId: second, confirmed: false });
      expectOutcome(
        store.updateKnowledge({ projectRoot, knowledgeId: third, status: "archived" }, "agent"),
        "knowledge_updated",
      );
      const history = store.getKnowledgeHistory({ projectRoot, knowledgeId: second });
      return { fork: fork.outcome, history: history.outcome };
    },
    "daily: Knowledge candidates": () => {
      const sourceSessionId = finalize("candidates", work({ decisions: ["Use the shared crate cache"] }));
      const ask = () =>
        expectOutcome(store.requestKnowledgeCandidates(projectRoot), "knowledge_candidate_request").request.id;
      store.cancelKnowledgeCandidateRequest(ask());
      const requestId = ask();
      store.getKnowledgeCandidateContext({ requestId });
      const candidate = (/** @type {string} */ title) => ({
        sourceSessionId,
        kind: /** @type {const} */ ("gotcha"),
        title: `${title} ${round}`,
        body: "Synthetic body.",
        rationale: "The Session describes it.",
      });
      const candidates = [candidate("Cache keys include the lockfile"), candidate("Nets tear in wind")];
      const submitted = expectOutcome(
        store.submitKnowledgeCandidates({ requestId, candidates }),
        "knowledge_candidates_submitted",
      );
      store.submitKnowledgeCandidates({ requestId, candidates });
      const [accepted, rejected] = submitted.candidates;
      store.decideKnowledgeCandidate({ candidateId: accepted.id, decision: "accept" });
      store.decideKnowledgeCandidate({ candidateId: rejected.id, decision: "reject" });
      return store.listKnowledgeCandidates({ projectRoot });
    },
    "daily: Agent review": () => {
      const reviewed = finalize(
        "reviewed",
        work({ decisions: [agentDecision("Fold the nets"), agentDecision("Sell")] }),
      );
      const [first, second] = decisionsOf(reviewed);
      const review = expectOutcome(
        store.requestAgentReview({ projectRoot, idempotencyKey: key("review") }),
        "agent_review_request",
      );
      const requestId = review.request.id;
      const context = expectOutcome(store.getAgentReviewContext({ requestId }), "agent_review_context");
      const seenOf = (/** @type {string} */ id) => context.items.find((item) => item.id === id)?.seen ?? "";
      const reason = "Synthetic reason.";
      expectOutcome(
        store.submitAgentReviewVerdicts({
          requestId,
          idempotencyKey: key("verdicts"),
          verdicts: [
            { itemKind: "decision", itemId: first, verdict: "confirm", reason, seen: seenOf(first) },
            {
              itemKind: "decision",
              itemId: second,
              verdict: "promote",
              reason,
              seen: seenOf(second),
              knowledge: { kind: "decision", title: `Sell ${round}`, body: "Synthetic." },
            },
          ],
          complete: true,
        }),
        "agent_review_verdicts_submitted",
      );
      const listed = store.listAgentReviewRequests({ projectId });
      const overturned = store.overturnAgentReview({
        projectRoot,
        itemKind: "decision",
        itemId: first,
        expectedRequestId: requestId,
      });
      return { listed: listed.outcome, overturned: overturned.outcome };
    },
    "daily: next steps and their cleanup": () => {
      const steps = ["Rake", "Water", "Prune", "Mow"].map((step) => `${step} the orchard ${round}`);
      const sessionId = finalize("steps", work({ nextSteps: steps }));
      const [first, second, third, fourth] = store.pendingOutstandingItemsForSessions([sessionId]);
      store.updateOutstandingItemStatus(first.id, "completed", "web");
      store.batchUpdateOutstandingItemStatus({ itemIds: [first.id, second.id], status: "not_needed" });
      const later = finalize("steps-later");
      store.resolveOutstandingItems({ sessionId: later, resolvedOutstandingItemIds: [fourth.id] });
      const ask = (/** @type {string} */ name) =>
        expectOutcome(
          store.createOutstandingCleanupRequest({ projectId, idempotencyKey: key(name) }),
          "outstanding_cleanup_request_created",
        ).request.id;
      store.cancelOutstandingCleanupRequest(ask("cleanup-cancelled"));
      const requestId = ask("cleanup");
      const { items } = expectOutcome(store.getOutstandingCleanupContext({ requestId }), "outstanding_cleanup_context");
      expectOutcome(
        store.submitOutstandingCleanupProposals({
          requestId,
          idempotencyKey: key("proposals"),
          examinedItemIds: items.map(({ id }) => id),
          proposals: [{ itemId: third.id, status: "completed", reason: "Synthetic.", evidenceSessionIds: [later] }],
        }),
        "outstanding_cleanup_proposals_submitted",
      );
      const proposals = store.listOutstandingCleanupProposals({ requestId });
      return [store.listOutstandingCleanupRequests({ projectRoot }).outcome, proposals];
    },
    "daily: Knowledge page saved": () => {
      const sessionId = finalize("page", { changedFiles: ["src/build.ts"] });
      const page = { projectRoot, slug: "build" };
      const section = (/** @type {string} */ heading) => ({
        heading,
        content: `${heading} ${round}.`,
        sourceSessionIds: [sessionId],
      });
      store.requestKnowledgePageUpdate({ ...page, title: "Build", question: "How is the orchard built?" });
      const saved = expectOutcome(
        store.saveKnowledgePage({
          ...page,
          idempotencyKey: key("page"),
          sections: [section("Build")],
          reviewToken: pageToken(),
        }),
        "knowledge_page_saved",
      ).page;
      const later = finalize("page-later", { changedFiles: ["src/build.ts"], maintainedKnowledgePages: ["build"] });
      store.saveKnowledgePage({
        ...page,
        idempotencyKey: key("section"),
        upsertSections: [section("Harvest")],
        reviewToken: pageToken(),
      });
      finalize("page-last");
      store.markKnowledgePageChecked({ ...page, throughSessionId: later, reviewToken: pageToken() });
      store.updateKnowledgePage({ pageId: saved.id, sections: [section("Edited")] });
      const versions = expectOutcome(store.listKnowledgePageVersions(saved.id, {}), "knowledge_page_version_list");
      const earlier = store.getKnowledgePageVersion({ pageId: saved.id, versionId: versions.versions[0].id });
      store.updateSessionMetadata({ sessionId, changedFiles: ["src/build.ts", "src/late.ts"] });
      store.listKnowledgePages({ projectRoot });
      store.setSessionVoid({ sessionId, voided: true, reason: "Synthetic." });
      store.getAttention({ projectId, kind: "knowledge_page" });
      store.setSessionVoid({ sessionId, voided: false });
      const context = store.getKnowledgePageContext({ ...page, query: "orchard" });
      return { versions, earlier: earlier.outcome, context: context.outcome };
    },
    "daily: context of more Knowledge pages than it shows": () => {
      const { knowledgePages, omitted = [] } = expectOutcome(store.getContext(crowdedRoot), "context");
      if (knowledgePages.length !== 3 || !omitted.some(({ section }) => section === "knowledgePages"))
        throw new Error(`Expected a page left out: ${JSON.stringify(omitted).slice(0, 500)}`);
      return omitted;
    },
    "daily: report written": () => {
      const sessionId = finalize("report");
      const summary = store.getSessionDetail(sessionId);
      const date = summary?.session.completedAt.slice(0, 10);
      const report = { period: /** @type {const} */ ("day"), date, projectId };
      const ask = () =>
        expectOutcome(
          store.createReportSynthesisRequest({ ...report, idempotencyKey: key("report") }),
          "report_synthesis_request",
        ).request.id;
      const cancelled = ask();
      store.cancelReportSynthesisRequest(cancelled);
      const requestId = expectOutcome(store.retryReportSynthesisRequest(cancelled), "report_synthesis_request_retried")
        .request.id;
      store.getReportSynthesisContext({ requestId });
      const saved = expectOutcome(
        store.saveReportSummary({
          requestId,
          title: "Synthetic report",
          executiveSummary: "A synthetic day.",
          themes: [],
          highlights: [{ title: "Work", detail: "Done.", sourceSessionIds: [sessionId] }],
          verification: [],
          comparison: [],
          risks: [],
          decisions: [],
          nextSteps: [],
          sourceSessionIds: [sessionId],
          generatedByAgent: "synthetic",
          promptVersion: "report-synthesis-v2",
        }),
        "report_summary_saved",
      ).summary;
      const state = store.getReportSynthesisState(report);
      const { revision } = store.updateReportPresentation({
        summaryId: saved.id,
        expectedRevision: 0,
        state: { pinned: [], hidden: ["highlights"], overrides: [] },
      });
      const impact = store.getSessionVoidImpact(sessionId);
      const { summaries } = expectOutcome(store.listReportSummaries({ projectId }), "report_summaries");
      store.deleteReportSummary(saved.id);
      return { state, listed: summaries.length, revision, impact };
    },
    "daily: metadata backfill": () => {
      const sessionId = finalize("backfill", { verification: { status: "not_run" } });
      const preview = store.previewMetadataBackfillByCursor({ projectRoot });
      const ask = () =>
        expectOutcome(store.createMetadataBackfillRequest({ projectId }), "metadata_backfill_request").request.id;
      store.cancelMetadataBackfillRequest(ask());
      const requestId = ask();
      store.getMetadataBackfillContext({ requestId });
      const applied = store.applyMetadataBackfill({
        requestId,
        updates: [{ sessionId, changedFiles: ["src/a.ts"], verification: { status: "passed", summary: "Checked." } }],
      });
      return { preview: preview.outcome, applied: applied.outcome };
    },
    "daily: reminder hidden and shown again": () => {
      finalize("reminder", work({ decisions: [agentDecision(`Turn the soil ${round}`)] }));
      /** @param {"hide" | "restore"} action @param {"visible" | "suppressed"} view @param {string} [wanted] */
      const change = (action, view, wanted) => {
        const { items } = expectOutcome(store.getAttention({ projectId, kind: "decision", view }), "attention");
        const item = items
          .flatMap((entry) => ("preview" in entry ? entry.preview : [entry]))
          .find((entry) => "preference" in entry && (wanted === undefined || entry.sourceId === wanted));
        if (!item) throw new Error(`The decision to ${action} must be among the ${view} reminders.`);
        const { kind, sourceId, sourceRevision, preference } = /** @type {any} */ (item);
        const expectedRevision = preference.revision;
        store.updateAttentionPreference({ projectId, kind, sourceId, sourceRevision, expectedRevision, action });
        return sourceId;
      };
      return change("restore", "suppressed", change("hide", "visible"));
    },
    "daily: Session continued and read by an Agent": () => {
      const started = { idempotencyKey: key("continued"), changedFiles: ["src/a.ts"] };
      const sessionId = finalize("continued", { ...started, verification: { status: "in_progress" } });
      const done = {
        ...started,
        diagrams: [
          {
            title: "Flow",
            kind: /** @type {const} */ ("architecture"),
            formatVersion: /** @type {const} */ (1),
            source: JSON.stringify({ version: 1, nodes: [{ id: "entry", label: "Entry" }] }),
          },
        ],
      };
      finalize("continued", done);
      finalize("continued", done);
      const link = { sessionId, relatedSessionId: finalize("before"), relation: /** @type {const} */ ("continues") };
      store.linkSessions({ ...link, linked: true }, "agent");
      const reads = [
        store.getSessionDetailForAgent({ sessionId, view: "completion" }),
        store.getSessionDetailForAgent({ sessionId, view: "handoff" }),
        store.getSessionDetailForAgent({ sessionId, select: [...SESSION_READ_FIELDS] }),
      ];
      const read = reads.at(-1);
      store.recordAgentRead({ tool: "get_session", agentClient: "synthetic", projectId, result: read });
      return [reads.map(({ outcome }) => outcome), store.getAgentReadsForRecord("session", sessionId, 5).total];
    },
    "daily: projects and Sessions around a Session": () => {
      const ids = ["around-1", "around-2", "around-3"].map((name) => finalize(name));
      const middle = ids[1];
      store.updateProject(projectId, { name: `Orchard ${round}` });
      store.countProjects();
      const text = store.searchForAgent("synthetic orchard", projectRoot);
      return [
        store.getAdjacentSessions({ sessionId: middle, projectId }),
        store.getTimeline({ projectId }),
        store.walkSessionIds({ projectId }),
        store.listSessionsByCursor({ projectId, query: "orchard" }),
        text.outcome,
      ];
    },
    "daily: what a period did to Knowledge": () => {
      record("counted-again", { supersedesId: record("counted") });
      const date = new Date().toISOString().slice(0, 10);
      const report = store.getReportPage({
        period: "month",
        date,
        projectId,
        language: "zh-TW",
        knowledgeCounts: true,
      });
      const { knowledge } = expectOutcome(report, "report");
      if (!knowledge?.created || !knowledge.revised)
        throw new Error(`Expected Knowledge added and revised: ${JSON.stringify(knowledge)}`);
      return knowledge;
    },
  };

  return {
    cases: Object.fromEntries(Object.entries(cases).map(([name, round]) => [name, onStillClock(round)])),
    before() {
      round += 1;
      if (!store) {
        store = answering(open());
        projectId = store.addProject("Orchard", projectRoot).id;
        store.updateProject(projectId, { status: "tracked" });
        fillPages();
      }
      settle(store);
    },
  };
}
