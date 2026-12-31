/* The rows of the write retry contract for what hangs on a record: evidence, diagrams, links, pages, reports, rules. */
import { randomUUID } from "node:crypto";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { seen } from "./stale-write-cases.js";
import { expectOutcome, recorded, rule, savedPage, session, type Flow, type World } from "./write-retry-flows.js";

const diagram = (sessionId: string) => ({
  sessionId,
  idempotencyKey: "diagram",
  title: "Fictional sheds",
  kind: "architecture" as const,
  formatVersion: 1 as const,
  source: JSON.stringify({ version: 1, nodes: [{ id: "shed", label: "Shed" }] }),
});

const evidenceOf = (sessionId: string) => ({ sessionId, kind: "test", reference: "vitest:fiction", summary: "ok" });

function storedPage(world: World) {
  const source = session(world, "source");
  expectOutcome(world.store.saveKnowledgePage(savedPage(world, "architecture", source.id)), "knowledge_page_saved");
  const { items } = expectOutcome(world.store.listKnowledgePages({ projectId: world.projectId }), "knowledge_pages");
  return { source, page: items[0]! };
}

function savedReport(world: World) {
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
  const { summary } = expectOutcome(
    world.store.saveReportSummary({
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
    }),
    "report_summary_saved",
  );
  return summary.id;
}

function linked(world: World, already: boolean) {
  const input = {
    sessionId: session(world, "first").id,
    relatedSessionId: session(world, "second", 2).id,
    relation: "continues" as const,
  };
  if (already) world.store.linkSessions({ ...input, linked: true }, "agent");
  return { ...input, linked: !already };
}

const linkFlow = (name: string, already: boolean): Flow => ({
  name,
  prepare: (world) => {
    const input = linked(world, already);
    return {
      send: (store) => store.linkSessions(input, "agent"),
      stored: { outcome: "session_link_updated", duplicate: false },
      again: { outcome: "session_link_updated", duplicate: true },
    };
  },
});

const conventionFlow = (name: string, confirmed: boolean): Flow => ({
  name,
  prepare: (world) => {
    const knowledgeId = recorded(world, "custom");
    const asked = { projectRoot: world.root, knowledgeId, confirmed };
    if (!confirmed) world.store.setKnowledgeConvention({ ...asked, confirmed: true });
    const input = { ...asked, basedOn: seen(world, knowledgeId), operationId: randomUUID() };
    return {
      send: (store) => store.setKnowledgeConvention(input),
      stored: { outcome: "knowledge_updated" },
      again: { outcome: "knowledge_updated", duplicate: true },
      conflict: {
        send: (store) => store.setKnowledgeConvention({ ...input, confirmed: !confirmed }),
        answers: { outcome: "idempotency_conflict" },
      },
    };
  },
});

export const RECORD_FLOWS: readonly Flow[] = [
  {
    name: "attach evidence",
    prepare: (world) => {
      const input = evidenceOf(session(world, "source").id);
      return {
        send: (store) => store.attachEvidence(input),
        stored: { outcome: "evidence_attached", duplicate: false },
        again: { outcome: "evidence_attached", duplicate: true },
      };
    },
  },
  {
    name: "correct a voided evidence record",
    prepare: (world) => {
      const input = evidenceOf(session(world, "source").id);
      const { evidence } = expectOutcome(world.store.attachEvidence(input), "evidence_attached");
      const { evidence: voided } = expectOutcome(
        world.store.setEvidenceVoid({ evidenceId: evidence.id, voided: true, reason: "Misread." }),
        "evidence_void_updated",
      );
      const correction = { ...input, summary: "Corrected.", correctsVoidedAt: voided.voided!.at };
      return {
        send: (store) => store.attachEvidence(correction),
        stored: { outcome: "evidence_attached", duplicate: false },
        again: { outcome: "evidence_attached", duplicate: true },
      };
    },
  },
  {
    name: "attach a diagram",
    keyed: true,
    prepare: (world) => {
      const input = diagram(session(world, "source").id);
      return {
        send: (store) => store.attachDiagram(input),
        stored: { outcome: "diagram_attached", duplicate: false },
        again: { outcome: "diagram_attached", duplicate: true },
        conflict: {
          send: (store) => store.attachDiagram({ ...input, title: "Other sheds" }),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "void a diagram",
    prepare: (world) => {
      const { diagram: attached } = expectOutcome(
        world.store.attachDiagram(diagram(session(world, "source").id)),
        "diagram_attached",
      );
      return {
        send: (store) => store.setDiagramVoid({ diagramId: attached.id, voided: true, reason: "Misdrawn." }),
        stored: { outcome: "diagram_void_updated" },
        again: { outcome: "diagram_void_updated", duplicate: true },
      };
    },
  },
  linkFlow("link two Sessions", false),
  linkFlow("unlink two Sessions", true),
  {
    name: "edit and confirm a rule on the web",
    keyed: true,
    prepare: (world) => {
      const knowledgeId = recorded(world, "kept");
      const input = {
        projectRoot: world.root,
        knowledgeId,
        body: "Fictional rule, rewritten.",
        confirm: true as const,
        basedOn: seen(world, knowledgeId),
        operationId: randomUUID(),
      };
      return {
        send: (store) => store.updateKnowledgeByPerson(input),
        stored: { outcome: "knowledge_updated" },
        again: { outcome: "knowledge_updated", duplicate: true },
        conflict: {
          send: (store) => store.updateKnowledgeByPerson({ ...input, body: "Other fictional rule." }),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "edit a Knowledge page on the web",
    prepare: (world) => {
      const { source, page } = storedPage(world);
      const input = {
        pageId: page.id,
        baseVersion: page.version,
        sections: [{ heading: "Barn", content: "The fictional barn.", sourceSessionIds: [source.id] }],
      };
      return {
        send: (store) => store.updateKnowledgePage(input),
        stored: { outcome: "knowledge_page_updated" },
        again: { outcome: "version_conflict" },
      };
    },
  },
  {
    name: "update a section and mark the page checked",
    keyed: true,
    prepare: (world) => {
      const { source } = storedPage(world);
      const later = session(world, "later", 2);
      world.store.requestKnowledgePageUpdate({ projectRoot: world.root, slug: "architecture" });
      const read = expectOutcome(
        world.store.getKnowledgePageContext({ projectRoot: world.root, slug: "architecture" }),
        "knowledge_page_context",
      );
      const section = { heading: "Shed", content: "The mended shed.", sourceSessionIds: [source.id, later.id] };
      const input = {
        projectRoot: world.root,
        slug: "architecture",
        idempotencyKey: "section",
        reviewToken: read.reviewToken,
        upsertSections: [section],
        checkedThroughSessionId: later.id,
      };
      return {
        send: (store) => store.saveKnowledgePage(input),
        stored: { outcome: "knowledge_page_saved" },
        again: { outcome: "knowledge_page_saved", duplicate: true },
        conflict: {
          send: (store) => store.saveKnowledgePage({ ...input, upsertSections: [{ ...section, content: "Other." }] }),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "mark a Knowledge page checked",
    prepare: (world) => {
      storedPage(world);
      const later = session(world, "later", 2);
      const read = expectOutcome(
        world.store.getKnowledgePageContext({ projectRoot: world.root, slug: "architecture" }),
        "knowledge_page_context",
      );
      const input = {
        projectRoot: world.root,
        slug: "architecture",
        reviewToken: read.reviewToken,
        throughSessionId: later.id,
      };
      return {
        send: (store) => store.markKnowledgePageChecked(input),
        stored: { outcome: "knowledge_page_checked" },
        again: { outcome: "knowledge_page_checked" },
      };
    },
  },
  {
    name: "change how a report is shown",
    prepare: (world) => {
      const summaryId = savedReport(world);
      const input = {
        summaryId,
        expectedRevision: 0,
        state: { pinned: ["highlights" as const], hidden: [], overrides: [] },
      };
      return {
        send: (store) => store.updateReportPresentation(input),
        stored: { revision: 1 },
        again: { refusedWith: "conflict" },
      };
    },
  },
  {
    name: "delete a report summary",
    prepare: (world) => {
      const summaryId = savedReport(world);
      return {
        send: (store) => store.deleteReportSummary(summaryId),
        stored: { outcome: "report_summary_deleted" },
        again: { outcome: "not_found" },
      };
    },
  },
  conventionFlow("mark a rule as a convention", true),
  conventionFlow("withdraw a convention", false),
  {
    name: "record a rule through the MCP schema guard",
    keyed: true,
    prepare: (world) => {
      const input = rule(world, "guarded");
      return {
        send: (store) => store.withCompatibleSchema(LATEST_SCHEMA_VERSION, () => store.recordKnowledge(input, "agent")),
        stored: { outcome: "knowledge_recorded", duplicate: false },
        again: { outcome: "knowledge_recorded", duplicate: true },
        conflict: {
          send: (store) =>
            store.withCompatibleSchema(LATEST_SCHEMA_VERSION, () =>
              store.recordKnowledge({ ...input, body: "Other fictional rule." }, "agent"),
            ),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "keep both sides of a Knowledge fork",
    prepare: (world) => {
      const replaced = recorded(world, "replaced");
      const ruleIds = ["first", "second"].map(
        (key) =>
          expectOutcome(
            world.store.recordKnowledge(rule(world, key, { supersedesId: replaced }), "agent"),
            "knowledge_recorded",
          ).knowledge.id,
      );
      const input = { projectRoot: world.root, knowledgeId: replaced, ruleIds };
      return {
        send: (store) => store.keepKnowledgeFork(input),
        stored: { outcome: "knowledge_fork_kept", duplicate: false },
        again: { outcome: "knowledge_fork_kept", duplicate: true },
      };
    },
  },
  {
    name: "answer Knowledge page update requests",
    prepare: (world) => {
      recorded(world, "kept");
      const { page } = expectOutcome(
        world.store.requestKnowledgePageUpdate({ projectRoot: world.root, slug: "architecture" }),
        "knowledge_page_update_requested",
      );
      const input = {
        pageId: page.id,
        answer: "cancelled" as const,
        requestIds: page.updateRequests!.map(({ id }) => id),
      };
      return {
        send: (store) => store.answerKnowledgePageRequests(input),
        stored: { outcome: "knowledge_page_requests_answered", answered: 1 },
        again: { outcome: "knowledge_page_requests_answered", answered: 0 },
      };
    },
  },
];
