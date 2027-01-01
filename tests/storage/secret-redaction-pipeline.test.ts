import { mkdirSync, rmSync, writeFileSync } from "node:fs";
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
import { redactCallerName, redactText } from "../../packages/storage/src/secret-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { everyProject } from "../helpers/every-project.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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
  const root = makeTemporaryDirectory("wi-redaction-pipeline-");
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

  const patched = store.updateSessionWorkSummary(
    {
      sessionId,
      idempotencyKey: "patch",
      mode: "patch",
      workSummary: { verification: [CLOSE] },
    },
    "web",
  );
  if (patched.outcome !== "work_summary_updated") throw new Error(`Expected a work summary update: ${patched.outcome}`);
  store.updateSessionVerification(sessionId, { status: "failed", summary: OPEN, gaps: [CLOSE] }, "agent");

  const recorded = store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: "knowledge",
      kind: "gotcha",
      title: OPEN,
      body: CLOSE,
      tags: [CONN_HEAD],
      references: [CONN_TAIL],
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  const updated = store.updateKnowledge(
    {
      projectRoot: root,
      knowledgeId: recorded.knowledge.id,
      title: CONN_HEAD,
      body: CONN_TAIL,
    },
    "agent",
  );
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
  const root = makeTemporaryDirectory("wi-redaction-names-");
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
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "audit",
        kind: "gotcha",
        title: OPEN,
        body: "body",
        appliesTo: [CLOSE],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    const updated = store.updateKnowledge(
      { projectRoot: root, knowledgeId: recorded.knowledge.id, body: "changed" },
      "agent",
    );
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

const credential = (letter: string) => join2("gh", "p_", letter.repeat(36));

function trackedFileStore() {
  const root = makeTemporaryDirectory("wi-redaction-writes-");
  roots.push(root);
  const databasePath = join(root, "writes.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const project = store.addProject("Writes", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (
    key: string,
    extra: Partial<Parameters<WorkIntelligenceStore["finalizeSession"]>[0]> = {},
    context: Parameters<WorkIntelligenceStore["finalizeSession"]>[1] = {},
  ) => {
    const result = store.finalizeSession(
      { projectRoot: root, idempotencyKey: key, title: `Session ${key}`, summary: "Synthetic.", ...extra },
      context,
    );
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return result;
  };
  const pending = () => redactDatabase({ databasePath }).redactions.total;
  return { store, root, project, databasePath, finalize, pending };
}

const entry = (path: string, ...references: string[]) => ({ path, sources: ["agent" as const], references });

/** Every text cell of every table, leaving out the two keys that are matched as given. */
function storedCells(store: WorkIntelligenceStore): string {
  const db = dbOf(store);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  return tables
    .filter(({ name }) => !name.startsWith("search_fts_"))
    .flatMap(({ name }) => db.prepare(`SELECT * FROM ${name}`).all() as Array<Record<string, unknown>>)
    .flatMap((row) =>
      Object.entries(row).filter(([column]) => column !== "source_path" && column !== "external_session_id"),
    )
    .map(([, value]) => String(value))
    .join("\n");
}

describe("caller text on every Session write path", () => {
  it("masks it before storing, so db:redact finds nothing after these writes", () => {
    const { store, root, finalize, pending } = trackedFileStore();
    const tokens = ["A", "B", "C", "D", "E", "F", "G"].map(credential);
    const [client, model, first, replaced, appended, backfilled, handoff] = tokens;

    const finalized = finalize(
      "writes",
      {
        agentModel: `model ${model}`,
        changedFilesProvenance: [entry("a.ts", `run ${first}`, join2("<priv", "ate>x</priv", "ate>"))],
      },
      { agentClient: `client ${client}` },
    );
    expect(finalized.redactions?.byKind).toEqual({ github_token: 3, private_block: 1 });
    expect(pending()).toBe(0);
    const sessionId = finalized.session.id;

    const update = (mode: "replace" | "merge", reference: string) => {
      const result = store.updateSessionMetadata({
        sessionId,
        changedFiles: ["a.ts"],
        changedFilesProvenance: [entry("a.ts", reference)],
        changedFilesMode: mode,
      });
      if (result.outcome !== "updated") throw new Error(`Expected an update: ${result.outcome}`);
      return result;
    };
    expect(update("replace", `run ${replaced}`).redactions?.total).toBe(1);
    expect(pending()).toBe(0);
    expect(update("merge", `ran ${appended}`).redactions?.total).toBe(1);
    expect(pending()).toBe(0);
    const resent = update("merge", `ran ${appended}`);
    expect(resent.redactions?.total).toBe(1);
    const references = () => store.getSessionById(sessionId)!.changedFilesProvenance[0]!.references!;
    expect(references()).toHaveLength(2);
    expect(update("merge", references()[1]!).redactions?.total).toBe(0);
    expect(references()).toHaveLength(2);

    const unfinished = finalize("backfill").session.id;
    const request = store.createMetadataBackfillRequest({});
    if (request.outcome !== "metadata_backfill_request") throw new Error("Expected a backfill request.");
    store.getMetadataBackfillContext({ requestId: request.request.id });
    const applied = store.applyMetadataBackfill({
      requestId: request.request.id,
      updates: [
        { sessionId: unfinished, changedFiles: ["b.ts"], changedFilesProvenance: [entry("b.ts", `ran ${backfilled}`)] },
      ],
    });
    expect(applied).toMatchObject({ outcome: "backfill_applied", failures: [], skipped: [] });
    expect(pending()).toBe(0);

    const directory = join(root, ".openspec", "handoffs");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${handoff}.md`), "# Done\n\nStatus: complete\n\nChanged `src/c.ts`.\n", "utf8");
    const imported = store.importHandoffs({ projectRoot: root, sourcePaths: [`.openspec/handoffs/${handoff}.md`] });
    expect(imported).toMatchObject({ outcome: "imported", failures: [], skipped: [] });
    expect(pending()).toBe(0);

    const exported = store.exportProjectData(everyProject(store));
    const portable = JSON.stringify(exported, (key, value: unknown) =>
      key === "source_path" || key === "external_session_id" ? undefined : value,
    );
    for (const token of tokens) {
      expect(storedCells(store)).not.toContain(token);
      expect(portable).not.toContain(token);
      expect(JSON.stringify(store.getSessionById(sessionId))).not.toContain(token);
    }
    const counts = (bundle: typeof exported) => bundle.tables.sessions.map((session) => session.redaction_count);
    expect(counts(store.exportProjectData(everyProject(store)))).toEqual(counts(exported));
  });

  it("keeps a path as written, still matching its file", () => {
    const { finalize, pending } = trackedFileStore();
    const path = `src/${credential("P")}.ts`;
    const { session } = finalize("path", { changedFiles: [path], changedFilesProvenance: [entry(path, "git diff")] });
    expect(session.changedFiles).toEqual([path]);
    expect(session.changedFilesProvenance).toEqual([entry(path, "git diff")]);
    expect(pending()).toBe(0);
  });

  const body = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";

  it("stores the normalized document of a first write in its masked form", () => {
    const { store, finalize, pending } = trackedFileStore();
    finalize("reordered", {
      changedFiles: ["b.ts", "a.ts"],
      changedFilesProvenance: [entry("a.ts", CLOSE), entry("b.ts", `${OPEN} ${body}`)],
    });
    expect(storedCells(store)).not.toContain(body);
    expect(pending()).toBe(0);
  });

  it("stores a merged document in its masked form", () => {
    const { store, finalize, pending } = trackedFileStore();
    const { session } = finalize("merged", { changedFilesProvenance: [entry("a.ts", `${OPEN} ${body}`)] });
    const result = store.updateSessionMetadata({
      sessionId: session.id,
      changedFiles: ["a.ts"],
      changedFilesProvenance: [entry("a.ts", CLOSE)],
      changedFilesMode: "merge",
    });
    expect(result.outcome === "updated" && result.redactions?.total).toBeGreaterThan(0);
    expect(JSON.stringify(store.getSessionById(session.id))).not.toContain(body);
    expect(pending()).toBe(0);
  });

  it("stores an updated summary in its masked form", () => {
    const { store, finalize, pending } = trackedFileStore();
    const { session } = finalize("appended", { summary: `log ${OPEN}\n${body}` });
    const append = () =>
      store.updateSessionSummary({
        sessionId: session.id,
        idempotencyKey: "append",
        mode: "append",
        summary: `${body}\n${CLOSE} done`,
      });
    const result = append();
    expect(result.outcome === "summary_updated" && result.redactions?.total).toBeGreaterThan(0);
    expect(store.getSessionById(session.id)!.summary).not.toContain(body);
    expect(pending()).toBe(0);
    expect(append()).toMatchObject({ outcome: "summary_updated", duplicate: true });
  });

  it("stores the event of a title change in its masked form", () => {
    const { store, finalize, pending } = trackedFileStore();
    const { session } = finalize("titled", { title: join2("move to redis://cache", ":6379") });
    const result = store.updateSessionTitle({ sessionId: session.id, title: "@scope/pkg cache" });
    expect(result).toMatchObject({ outcome: "title_updated", session: { title: "@scope/pkg cache" } });
    expect(pending()).toBe(0);
  });

  it("finds Sessions by a client name as given, whether it was masked when stored or not", () => {
    const { store, finalize } = trackedFileStore();
    const name = `client ${credential("H")}`;
    finalize("client", {}, { agentClient: name });
    expect(store.listSessions({ agentClient: name })).toHaveLength(1);
    dbOf(store).prepare("UPDATE sessions SET agent_client = ?").run(name);
    expect(store.listSessions({ agentClient: name })).toHaveLength(1);
  });

  it("masks a name before cutting it, into a form that masking leaves alone", () => {
    const credentials = [
      [credential("N"), "NNNN"],
      ["API_KEY=abcdef123456", "abcd"],
      ["password: hunter2hunter2", "hunt"],
    ] as const;
    for (let padding = 0; padding < 110; padding += 1) {
      for (const [secret, part] of credentials) {
        const stored = redactCallerName(`${"c".repeat(padding)} ${secret} tail`)!.value;
        expect(stored.length).toBeLessThanOrEqual(100);
        expect(stored).not.toContain(part);
        expect(redactCallerName(stored)!.value).toBe(stored);
        expect(redactText(stored).value).toBe(stored);
      }
    }
    expect(redactCallerName("x".repeat(150))!.value).toBe("x".repeat(100));
    expect(redactCallerName("  ")).toBeUndefined();
  });
});

describe("Agent review text stored beside the request", () => {
  it("masks the completion list as one document", () => {
    const { store, root, finalize, pending } = trackedFileStore();
    const { session } = finalize("review", {
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: "Synthetic decision", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    for (const [slug, title] of [
      ["first", OPEN],
      ["second", CLOSE],
    ] as const) {
      store.requestKnowledgePageUpdate({ projectRoot: root, slug, title, question: "What holds?" });
    }
    buildProjections(store);
    const request = store.requestAgentReview({ projectRoot: root, idempotencyKey: "review" });
    if (request.outcome !== "agent_review_request") throw new Error(`Got ${request.outcome}.`);
    const decisionId = store.getSessionDetail(session.id)!.decisions![0]!.id;
    store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId: request.request.id,
        idempotencyKey: "submit",
        complete: true,
        verdicts: [{ itemKind: "decision", itemId: decisionId, verdict: "confirm", reason: "Holds." }],
      }),
    );
    const stored = dbOf(store).prepare("SELECT completion_pages_json AS json FROM agent_review_requests").get() as {
      json: string;
    };
    expect(stored.json).toContain("[REDACTED:private_key]");
    expect(pending()).toBe(0);
  });
});
