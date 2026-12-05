import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataRow, ProjectDataTable } from "../../packages/core/src/index.js";
import {
  reportPresentationStateSchema,
  storedKnowledgeSnapshotSchema,
  verificationSchema,
} from "../../packages/schema/src/index.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { REDACTABLE_FIELDS, redactRow } from "../../packages/storage/src/project-data-export.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

// Fictional data only; credential-shaped text is joined at runtime. Every write API stores each field as its own
// document: bait split across two fields must not mask either field, and every stored row must already be what
// export, import and db:redact would make of it.
const join2 = (...parts: string[]) => parts.join("");
const OPEN = `header ${join2("-----BEGIN", " PRIVATE KEY-----")} opens`;
const CLOSE = `footer ${join2("-----END", " PRIVATE KEY-----")} closes`;
const CONN_HEAD = join2("see post", "gres://admin:", "Pw9x");
const CONN_TAIL = join2("Yz8wQ7Rt", "@db.internal/app");

const roots: string[] = [];
const stores: WorkIntelligenceStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function dbOf(store: WorkIntelligenceStore): DatabaseSync {
  return (store as unknown as { db: DatabaseSync }).db;
}

function writeEverything() {
  const root = mkdtempSync(join(tmpdir(), "wi-redaction-pipeline-"));
  roots.push(root);
  const databasePath = join(root, "pipeline.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const project = store.addProject("Pipeline", root);
  store.updateProject(project.id, { status: "tracked" });

  const finalized = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "pipeline",
    title: OPEN,
    summary: CLOSE,
    completedAt: "2026-09-10T12:00:00.000Z",
    workSummary: {
      outcomes: [OPEN],
      scope: ["src"],
      decisions: [CONN_HEAD],
      verification: [],
      nextSteps: [`${CONN_TAIL} next`],
    },
    verification: { status: "passed", summary: CLOSE, gaps: [OPEN] },
    events: [
      { type: "note", summary: OPEN, details: { text: CLOSE, before: CONN_HEAD } },
      { type: "note", summary: "middle", details: { kept: "plain middle" } },
      { type: "note", summary: CLOSE, details: { lines: [CONN_TAIL] } },
    ],
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  const sessionId = finalized.session.id;

  const patched = store.updateSessionWorkSummary({
    sessionId,
    idempotencyKey: "patch",
    mode: "patch",
    workSummary: { verification: [CLOSE] },
  });
  if (patched.outcome !== "work_summary_updated") throw new Error(`Expected a work summary update: ${patched.outcome}`);
  store.updateSessionVerification(sessionId, { status: "failed", summary: OPEN, gaps: [CLOSE] });

  const recorded = store.recordKnowledge({
    projectRoot: root,
    idempotencyKey: "knowledge",
    kind: "gotcha",
    title: OPEN,
    body: CLOSE,
    tags: [CONN_HEAD],
    references: [CONN_TAIL],
  });
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  const updated = store.updateKnowledge({
    projectRoot: root,
    knowledgeId: recorded.knowledge.id,
    title: CONN_HEAD,
    body: CONN_TAIL,
  });
  if (updated.outcome !== "knowledge_updated") throw new Error(`Expected a Knowledge update: ${updated.outcome}`);

  const request = store.requestKnowledgeCandidates(root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
  const submitted = store.submitKnowledgeCandidates({
    requestId: request.request.id,
    candidates: [
      {
        sourceSessionId: sessionId,
        kind: "gotcha",
        title: OPEN,
        body: CLOSE,
        tags: [CONN_HEAD],
        references: [CONN_TAIL],
        appliesTo: ["src/**"],
        rationale: CLOSE,
      },
    ],
  });
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Expected candidates.");
  store.decideKnowledgeCandidate({ candidateId: submitted.candidates[0]!.id, decision: "accept" });

  const report = store.createReportSynthesisRequest({ period: "week", date: "2026-09-10", projectId: project.id });
  if (report.outcome !== "report_synthesis_request") throw new Error("Expected a report request.");
  store.getReportSynthesisContext({ requestId: report.request.id });
  const block = (title: string, detail: string) => ({ title, detail, sourceSessionIds: [sessionId] });
  const saved = store.saveReportSummary({
    requestId: report.request.id,
    title: OPEN,
    executiveSummary: CLOSE,
    themes: [block(CONN_HEAD, "theme")],
    highlights: [block(CONN_TAIL, "highlight")],
    verification: [block(OPEN, "checked")],
    risks: [block(CLOSE, "risk")],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [sessionId],
    generatedByAgent: OPEN,
    promptVersion: "pipeline-v1",
  });
  if (saved.outcome !== "report_summary_saved") throw new Error(`Expected a report: ${saved.outcome}`);
  store.updateReportPresentation({
    summaryId: saved.summary.id,
    expectedRevision: 0,
    state: { pinned: [], hidden: [], overrides: [{ section: "themes", ordinal: 0, title: OPEN, detail: CLOSE }] },
  });

  const architecture = store.attachDiagram({
    sessionId,
    idempotencyKey: "architecture",
    title: OPEN,
    kind: "architecture",
    formatVersion: 1,
    source: JSON.stringify({
      version: 1,
      nodes: [
        { id: "a", label: OPEN, description: CONN_HEAD },
        { id: "b", label: CLOSE, description: CONN_TAIL },
      ],
      edges: [{ id: "e", from: "a", to: "b", label: CLOSE }],
    }),
  });
  if (architecture.outcome !== "diagram_attached") throw new Error(`Expected a diagram: ${architecture.outcome}`);
  return { store, databasePath, sessionId };
}

describe("redaction of every write API, field by field", () => {
  it("never masks one stored field because of another", () => {
    const { store } = writeEverything();
    const db = dbOf(store);
    const session = db.prepare("SELECT title, summary FROM sessions").get() as Record<string, string>;
    expect(session).toEqual({ title: OPEN, summary: CLOSE });
    const events = db
      .prepare("SELECT summary, details_json FROM work_events WHERE type = 'note' ORDER BY rowid")
      .all() as Array<Record<string, string>>;
    expect(events.slice(0, 3)).toEqual([
      { summary: OPEN, details_json: JSON.stringify({ text: CLOSE, before: CONN_HEAD }) },
      { summary: "middle", details_json: JSON.stringify({ kept: "plain middle" }) },
      { summary: CLOSE, details_json: JSON.stringify({ lines: [CONN_TAIL] }) },
    ]);
    const candidate = db
      .prepare("SELECT title, body, tags_json, references_json, rationale FROM knowledge_candidates")
      .get() as Record<string, string>;
    expect(candidate).toEqual({
      title: OPEN,
      body: CLOSE,
      tags_json: JSON.stringify([CONN_HEAD]),
      references_json: JSON.stringify([CONN_TAIL]),
      rationale: CLOSE,
    });
    const knowledge = db
      .prepare("SELECT title, body, tags_json, references_json FROM knowledge ORDER BY created_at, rowid")
      .all() as Array<Record<string, string>>;
    expect(knowledge[0]).toEqual({
      title: CONN_HEAD,
      body: CONN_TAIL,
      tags_json: JSON.stringify([CONN_HEAD]),
      references_json: JSON.stringify([CONN_TAIL]),
    });
    const report = db
      .prepare("SELECT title, executive_summary, themes_json, highlights_json FROM report_summaries")
      .get() as Record<string, string>;
    expect(report.title).toBe(OPEN);
    expect(report.executive_summary).toBe(CLOSE);
    expect(JSON.parse(report.themes_json!)[0].title).toBe(CONN_HEAD);
    expect(JSON.parse(report.highlights_json!)[0].title).toBe(CONN_TAIL);
    const diagram = db.prepare("SELECT title, source FROM session_diagrams").get() as Record<string, string>;
    expect(diagram.title).toBe(OPEN);
    expect(JSON.parse(diagram.source!).nodes.map((node: { label: string }) => node.label)).toEqual([OPEN, CLOSE]);
  });

  it("masks inside one stored field as export does", () => {
    const { store } = writeEverything();
    const db = dbOf(store);
    const verification = JSON.parse(
      (db.prepare("SELECT verification_json AS v FROM sessions").get() as { v: string }).v,
    ) as { summary: string; gaps: string[] };
    expect(verification.summary).toBe("header [REDACTED:private_key]");
    expect(verification.gaps).toEqual(["[REDACTED:private_key] closes"]);
    const workSummary = JSON.parse(
      (db.prepare("SELECT work_summary_json AS v FROM sessions").get() as { v: string }).v,
    ) as Record<string, string[]>;
    // The patch added a footer after the header the work summary already held: the merged field is one document.
    expect(workSummary).toEqual({
      outcomes: ["header [REDACTED:private_key]"],
      scope: ["[REDACTED:private_key]"],
      decisions: ["[REDACTED:private_key]"],
      verification: ["[REDACTED:private_key] closes"],
      nextSteps: ["[REDACTED:connection_string_password]@db.internal/app next"],
    });
  });

  it("stores every row as export, import and db:redact would leave it", () => {
    const { store, databasePath } = writeEverything();
    const db = dbOf(store);
    const seen = new Set<string>();
    for (const [table, fields] of Object.entries(REDACTABLE_FIELDS) as Array<[ProjectDataTable, readonly string[]]>) {
      const columns = new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name),
      );
      if (!fields.every((field) => columns.has(field))) continue;
      for (const row of db.prepare(`SELECT * FROM ${table}`).all() as ProjectDataRow[]) {
        seen.add(table);
        const again = redactRow(table, row, redactArchitectureDiagramSource);
        expect(again.row === row, `${table}: ${JSON.stringify(again.row)}`).toBe(true);
        expect(again.redactions.total, table).toBe(0);
      }
    }
    expect([...seen].sort()).toEqual(
      expect.arrayContaining([
        "knowledge",
        "knowledge_audit",
        "knowledge_candidates",
        "report_presentations",
        "report_summaries",
        "session_decisions",
        "session_diagrams",
        "session_verification_updates",
        "session_work_summary_updates",
        "sessions",
        "work_events",
      ]),
    );
    store.close();
    stores.splice(0);
    expect(redactDatabase({ databasePath }).redactions.total).toBe(0);
  });
});

/** A tracked project with one finished Session, for the write APIs that cite Sessions. */
function trackedSession() {
  const root = mkdtempSync(join(tmpdir(), "wi-redaction-names-"));
  roots.push(root);
  const store = new WorkIntelligenceStore(join(root, "names.sqlite"));
  stores.push(store);
  const project = store.addProject("Names", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "names",
    title: "Synthetic",
    summary: "Synthetic.",
    completedAt: "2026-09-10T12:00:00.000Z",
    workSummary: { outcomes: ["o"], scope: [], decisions: [], verification: [], nextSteps: [] },
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  return { store, root, project, sessionId: finalized.session.id };
}

function savedReport(store: WorkIntelligenceStore, projectId: string, sessionId: string) {
  const report = store.createReportSynthesisRequest({ period: "week", date: "2026-09-10", projectId });
  if (report.outcome !== "report_synthesis_request") throw new Error("Expected a report request.");
  store.getReportSynthesisContext({ requestId: report.request.id });
  const block = (title: string) => ({ title, detail: "detail", sourceSessionIds: [sessionId] });
  const saved = store.saveReportSummary({
    requestId: report.request.id,
    title: "Report",
    executiveSummary: "Summary.",
    themes: [block(OPEN), block("plain middle"), block(CLOSE)],
    highlights: [],
    verification: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [sessionId],
    generatedByAgent: "agent",
    promptVersion: "names-v1",
  });
  if (saved.outcome !== "report_summary_saved") throw new Error(`Expected a report: ${saved.outcome}`);
  return saved.summary;
}

// A private key's header in one string and its footer in a later one mask the text between them, but never a name
// the range only passes over: a Session id, an enum value, a time, a section heading.
describe("redaction of names between a private key's header and footer", () => {
  it("keeps report blocks' Session ids, so the presentation still reads, updates and exports", () => {
    const { store, project, sessionId } = trackedSession();
    const summary = savedReport(store, project.id, sessionId);
    const themes = JSON.parse(
      (dbOf(store).prepare("SELECT themes_json AS v FROM report_summaries").get() as { v: string }).v,
    ) as Array<{ title: string; detail: string; sourceSessionIds: string[] }>;
    expect(themes.map((block) => block.sourceSessionIds)).toEqual([[sessionId], [sessionId], [sessionId]]);
    expect(themes.map((block) => block.title)).toEqual([
      "header [REDACTED:private_key]",
      "[REDACTED:private_key]",
      "[REDACTED:private_key] closes",
    ]);
    expect(store.getReportPresentation(summary.id).revision).toBe(0);
    const updated = store.updateReportPresentation({
      summaryId: summary.id,
      expectedRevision: 0,
      state: { pinned: ["themes"], hidden: [], overrides: [] },
    });
    expect(updated.revision).toBe(1);
    const exported = store.exportReportPresentation({ summaryId: summary.id, revision: 1, locale: "en-US" });
    expect(exported).toMatchObject({ outcome: "report_presentation_export", revision: 1 });
    expect(exported.content).toContain("# Report");
  });

  it("keeps presentation overrides' sections, so the stored state stays valid", () => {
    const { store, project, sessionId } = trackedSession();
    const summary = savedReport(store, project.id, sessionId);
    const updated = store.updateReportPresentation({
      summaryId: summary.id,
      expectedRevision: 0,
      state: {
        pinned: [],
        hidden: [],
        overrides: [
          { section: "themes", ordinal: 0, title: OPEN, detail: "first" },
          { section: "themes", ordinal: 2, title: "last", detail: CLOSE },
        ],
      },
    });
    expect(updated.state.overrides.map((item) => [item.section, item.title, item.detail])).toEqual([
      ["themes", "header [REDACTED:private_key]", "[REDACTED:private_key]"],
      ["themes", "[REDACTED:private_key]", "[REDACTED:private_key] closes"],
    ]);
    const stored = (dbOf(store).prepare("SELECT state_json AS v FROM report_presentations").get() as { v: string }).v;
    expect(reportPresentationStateSchema.safeParse(JSON.parse(stored)).success).toBe(true);
  });

  it("keeps Knowledge page headings and Session ids, so sections stay distinct and addressable", () => {
    const { store, root, sessionId } = trackedSession();
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    const context = store.getKnowledgePageContext({ projectRoot: root, slug: "architecture" });
    if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
    const saved = store.saveKnowledgePage({
      projectRoot: root,
      slug: "architecture",
      idempotencyKey: "page",
      sections: [
        { heading: "Keys", content: OPEN, sourceSessionIds: [sessionId] },
        { heading: "Middle", content: "plain", sourceSessionIds: [sessionId] },
        { heading: "End", content: CLOSE, sourceSessionIds: [sessionId] },
      ],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    const sections = JSON.parse(
      (dbOf(store).prepare("SELECT sections_json AS v FROM knowledge_pages").get() as { v: string }).v,
    ) as Array<{ heading: string; content: string; sourceSessionIds: string[] }>;
    expect(sections.map((section) => [section.heading, section.sourceSessionIds])).toEqual([
      ["Keys", [sessionId]],
      ["Middle", [sessionId]],
      ["End", [sessionId]],
    ]);
    expect(sections.map((section) => section.content)).toEqual([
      "header [REDACTED:private_key]",
      "[REDACTED:private_key]",
      "[REDACTED:private_key] closes",
    ]);
    const again = store.getKnowledgePageContext({ projectRoot: root, slug: "architecture" });
    if (again.outcome !== "knowledge_page_context") throw new Error(again.outcome);
    const updated = store.saveKnowledgePage({
      projectRoot: root,
      slug: "architecture",
      idempotencyKey: "page-update",
      reviewToken: again.reviewToken,
      upsertSections: [{ heading: "Middle", content: "rewritten", sourceSessionIds: [sessionId] }],
      removeHeadings: ["End"],
    });
    expect(updated.outcome).toBe("knowledge_page_saved");
    const after = JSON.parse(
      (dbOf(store).prepare("SELECT sections_json AS v FROM knowledge_pages").get() as { v: string }).v,
    ) as Array<{ heading: string; content: string }>;
    expect(after.map((section) => [section.heading, section.content])).toEqual([
      ["Keys", "header [REDACTED:private_key]"],
      ["Middle", "rewritten"],
    ]);
  });

  it("keeps a verification status that sits between the summary and the gaps", () => {
    const { store, root } = trackedSession();
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "status-between",
      title: "Status",
      summary: "Status.",
      completedAt: "2026-09-11T12:00:00.000Z",
      workSummary: { outcomes: ["o"], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { summary: OPEN, status: "passed", gaps: [CLOSE] } as never,
    });
    if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
    const stored = JSON.parse(
      (
        dbOf(store).prepare("SELECT verification_json AS v FROM sessions WHERE id = ?").get(finalized.session.id) as {
          v: string;
        }
      ).v,
    );
    expect(stored).toEqual({
      summary: "header [REDACTED:private_key]",
      status: "passed",
      gaps: ["[REDACTED:private_key] closes"],
    });
    expect(verificationSchema.safeParse(stored).success).toBe(true);
  });

  it("keeps a Knowledge audit snapshot's ids, kind, status and times", () => {
    const { store, root } = trackedSession();
    const recorded = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "audit",
      kind: "gotcha",
      title: OPEN,
      body: "body",
      appliesTo: [CLOSE],
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    const updated = store.updateKnowledge({ projectRoot: root, knowledgeId: recorded.knowledge.id, body: "changed" });
    if (updated.outcome !== "knowledge_updated") throw new Error(updated.outcome);
    const audit = dbOf(store)
      .prepare("SELECT before_json AS before, after_json AS after FROM knowledge_audit WHERE before_json IS NOT NULL")
      .get() as { before: string; after: string };
    for (const snapshot of [JSON.parse(audit.before), JSON.parse(audit.after)]) {
      expect(snapshot).toMatchObject({
        id: recorded.knowledge.id,
        projectId: recorded.knowledge.projectId,
        kind: "gotcha",
        status: "active",
        createdAt: recorded.knowledge.createdAt,
        title: "header [REDACTED:private_key]",
        appliesTo: ["[REDACTED:private_key] closes"],
      });
      expect(storedKnowledgeSnapshotSchema.safeParse(snapshot).success).toBe(true);
    }
  });
});
