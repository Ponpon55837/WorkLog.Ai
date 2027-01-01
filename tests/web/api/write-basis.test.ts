/*
 * What each write of the web app rests on: the content the person had on screen, the field that says so, and what
 * happens when somebody else changed it first. A write that is not declared here turns this red, and so does a way the
 * person takes to one that leaves out a field: each is run on its own, and its request read.
 */
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AttentionItem,
  KnowledgeRecord,
  OutstandingCleanupProposal,
  ProjectListRecord,
  ProjectRecord,
  ReportPresentationState,
  SessionDecisionRecord,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { knowledgeContentOf, knowledgeSeenOf } from "../../../packages/core/src/index.js";
import type { ApiClient } from "../../../apps/web/src/api/client.js";
import { useAgentReviewActions } from "../../../apps/web/src/composables/useAgentReviewActions.js";
import { useDecisionReview } from "../../../apps/web/src/composables/useDecisionReview.js";
import { useKnowledgeActions } from "../../../apps/web/src/composables/useKnowledge.js";
import { useSessionEditor } from "../../../apps/web/src/composables/useSessionEditor.js";
import { WRITES as CHANGES } from "../../../apps/web/src/stores/api-write.js";
import { useAttentionStore } from "../../../apps/web/src/stores/attention.js";
import { useKnowledgeForkStore } from "../../../apps/web/src/stores/knowledge-fork.js";
import { useKnowledgePagesStore } from "../../../apps/web/src/stores/knowledge-pages.js";
import { useOutstandingCleanupStore } from "../../../apps/web/src/stores/outstanding-cleanup.js";
import { useOutstandingItemsStore } from "../../../apps/web/src/stores/outstanding-items.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { useReportPresentationStore } from "../../../apps/web/src/stores/report-presentation.js";
import { createStoreHarness, type StoreRequest } from "../helpers/store-harness.js";
import { webSourceText } from "../../helpers/web-source-text.js";
import { eventually } from "../../helpers/eventually.js";

vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: () => undefined }) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction: async () => true }));

/** The names a request of `Method` can carry, at the top of any of its arguments. */
type SentField<Method> = Method extends (...args: infer Args) => unknown
  ? { [Index in keyof Args]: Args[Index] extends infer Arg ? (Arg extends object ? keyof Arg : never) : never }[number]
  : never;

/** Handed to the client as an argument of its own, not in an object. */
type OwnArgument = "expectedVersionCount";

interface Basis<Field> {
  /** The content the person decides on. */
  basis: string;
  /** The fields that carry it, compared in the write's own transaction. */
  sends?: readonly Field[];
  /** What the write does when that content was changed first. */
  changedFirst: string;
  /** The client offers it and no screen calls it. */
  uncalled?: true;
}

type WriteName = {
  [Name in keyof ApiClient]: ApiClient[Name] extends (...args: never[]) => unknown ? Name : never;
}[keyof ApiClient];

const NOTHING_READ = "nothing: it starts something new";
const ADDS_ONLY = "adds; no stored words are touched";

const WRITES = {
  createAgentReviewRequest: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  cancelAgentReviewRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  overturnAgentReview: {
    basis: "the review shown, and the Knowledge it was given on",
    sends: ["expectedRequestId", "expectedKnowledgeRevision"],
    changedFirst: "refused, nothing written",
  },
  updateAttentionPreference: {
    basis: "the reminder shown",
    sends: ["expectedRevision", "sourceRevision"],
    changedFirst: "refused, nothing written",
  },
  createBackup: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  deleteBackup: { basis: "the named file, which is never rewritten", changedFirst: "one already gone is answered so" },
  importHandoffs: { basis: "the files on disk, read again by the import", changedFirst: ADDS_ONLY },
  requestKnowledgePageUpdate: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  updateKnowledgePage: {
    basis: "the page version the editor opened, and the requests it listed",
    sends: ["baseVersion", "seenRequestIds"],
    changedFirst: "version_conflict, nothing written",
  },
  deleteKnowledgePage: {
    basis: "the number of versions the question named",
    sends: ["expectedVersionCount"],
    changedFirst: "refused, nothing deleted",
  },
  recordKnowledge: { basis: NOTHING_READ, changedFirst: ADDS_ONLY, uncalled: true },
  requestKnowledgeCandidates: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  cancelKnowledgeCandidateRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  decideKnowledgeCandidate: {
    basis: "the candidate's text, which is never rewritten",
    changedFirst: "one already decided is answered so, nothing written",
  },
  updateKnowledge: {
    basis: "an edit: the fields it writes over; a confirmation, an archive or a restore: KNOWLEDGE_WRITE_BASIS",
    sends: ["basedOn", "operationId"],
    changedFirst: "version_conflict, nothing written",
  },
  setKnowledgeConvention: {
    basis: "the rule's words and its mark: KNOWLEDGE_WRITE_BASIS",
    sends: ["basedOn", "operationId"],
    changedFirst: "version_conflict, nothing written",
  },
  keepKnowledgeFork: {
    basis: "the rules shown and their text",
    sends: ["ruleIds", "seenRules"],
    changedFirst: "refused, nothing written",
  },
  createMetadataBackfillRequest: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  cancelMetadataBackfillRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  createOutstandingCleanupRequest: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  cancelOutstandingCleanupRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  batchUpdateOutstandingItemStatus: {
    basis: "the items' text and status",
    sends: ["expectedStatus", "versions"],
    changedFirst: "refused whole, nothing written",
  },
  updateOutstandingItemStatus: {
    basis: "the item's text and status",
    changedFirst: "refused for a caller that sends expectedStatus or versions",
    uncalled: true,
  },
  previewProjectDataImport: { basis: NOTHING_READ, changedFirst: "reads only", uncalled: true },
  importProjectData: { basis: "the plan of the preview", changedFirst: "refused for another plan", uncalled: true },
  stageProjectDataImport: { basis: NOTHING_READ, changedFirst: "keeps an uploaded file" },
  previewStagedProjectDataImport: { basis: NOTHING_READ, changedFirst: "reads only" },
  listImportDifferences: { basis: NOTHING_READ, changedFirst: "reads only" },
  importStagedProjectDataImport: { basis: "the plan of the preview", changedFirst: "refused for another plan" },
  discardStagedProjectDataImport: { basis: "the uploaded file", changedFirst: "one already gone is answered so" },
  createProject: { basis: NOTHING_READ, changedFirst: "answers the project the folder has" },
  updateProject: {
    basis: "the repository URL the form opened with; for the tracking state, nothing but the state asked for",
    sends: ["expectedRepositoryUrl"],
    changedFirst: "refused for a URL changed since; a tracking state is set as asked for",
  },
  updateProjectLocation: {
    basis: "the folder shown",
    changedFirst: "sets the folder asked for, checked on disk; a change during the check is refused",
  },
  updateProjectGitSource: {
    basis: "the grant shown",
    changedFirst: "sets the grant asked for; a change during the check is refused",
  },
  deleteProject: { basis: "the project's name, typed again", changedFirst: "refused for another name" },
  previewProjectExport: { basis: NOTHING_READ, changedFirst: "reads only" },
  updateReportPresentation: {
    basis: "the presentation shown",
    sends: ["expectedRevision"],
    changedFirst: "refused, nothing written",
  },
  createReportSynthesisRequest: { basis: NOTHING_READ, changedFirst: ADDS_ONLY },
  retryReportSynthesisRequest: { basis: "the request failed", changedFirst: "another state is left as it is" },
  cancelReportSynthesisRequest: { basis: "the request is open", changedFirst: "a finished one is left as it is" },
  deleteReportSummary: {
    basis: "the report shown, whose text is never rewritten",
    changedFirst: "deletes it with a presentation saved since",
  },
  reviewSessionDecision: {
    basis: "the decision's words, which are never rewritten, and its review",
    sends: ["expectedStatus"],
    changedFirst: "version_conflict, nothing written",
  },
  updateSessionVerification: { basis: "the verification", changedFirst: "writes over it", uncalled: true },
  linkSession: { basis: "that the two are related", changedFirst: "one already there is answered so" },
  unlinkSession: { basis: "that the two are not related", changedFirst: "one already gone is answered so" },
  setSessionVoid: { basis: "the Session shown", changedFirst: "sets the mark asked for; no words are touched" },
  setDiagramVoid: { basis: "the diagram shown", changedFirst: "sets the mark asked for; no words are touched" },
  setEvidenceVoid: {
    basis: "the evidence shown, which is never rewritten",
    changedFirst: "sets the mark asked for; no words are touched",
  },
  deleteSession: { basis: "the Session, whatever it holds", changedFirst: "deletes it, after a backup" },
  updateSessionTitle: { basis: "the title", changedFirst: "writes over it", uncalled: true },
  saveSessionEdits: {
    basis: "the revision the editor opened",
    sends: ["baseVersion"],
    changedFirst: "refused whole, nothing written",
  },
  updateSessionSummary: { basis: "the summary", changedFirst: "writes over it", uncalled: true },
  updateSessionWorkSummary: { basis: "the work summary", changedFirst: "writes over it", uncalled: true },
  pickFolder: { basis: NOTHING_READ, changedFirst: "opens the folder picker" },
  openDesktopAgentSetup: { basis: NOTHING_READ, changedFirst: "opens a window" },
  openDesktopPortSettings: { basis: NOTHING_READ, changedFirst: "opens a window" },
  setDesktopLanguage: { basis: NOTHING_READ, changedFirst: "sets the language asked for" },
  download: { basis: NOTHING_READ, changedFirst: "reads only" },
  scanUsage: { basis: NOTHING_READ, changedFirst: "counts tokens again" },
} satisfies { [Name in WriteName]?: Basis<SentField<ApiClient[Name]> | OwnArgument> };

const declared: Record<string, Basis<string>> = WRITES;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The method or arrow property each write method (`"POST"`, …) is sent from. */
function writesOf(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const visit = (node: ts.Node, owner: string): void => {
    const named = ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node) || ts.isFunctionDeclaration(node);
    const callable = named && (!ts.isPropertyAssignment(node) || ts.isArrowFunction(node.initializer));
    const name = callable && node.name ? node.name.getText(source) : owner;
    if (ts.isStringLiteralLike(node) && WRITE_METHODS.has(node.text) && !ts.isLiteralTypeNode(node.parent)) {
      names.push(name || `${file}: outside a function`);
    }
    ts.forEachChild(node, (child) => visit(child, name));
  };
  visit(source, "");
  return names;
}

const scripts = webSourceText(["**/*.ts", "**/*.vue"]);
const api = Object.entries(scripts).filter(([file]) => file.startsWith("api/"));
const callers = Object.entries(scripts).filter(([file]) => !file.startsWith("api/"));

describe("what a web write rests on", () => {
  it("is declared for every write the API client sends, and for nothing else", () => {
    const sent = api.flatMap(([file, text]) => writesOf(file, text));
    expect([...new Set(sent)].sort()).toEqual(Object.keys(declared).sort());
  });

  it("has no write sent past the API client", () => {
    const past = callers.filter(([, text]) =>
      /["'`](POST|PUT|PATCH|DELETE)["'`]|\bfetch\(["'`$/]|sendBeacon/.test(text),
    );
    expect(past.map(([file]) => file)).toEqual([]);
  });

  it("names the writes no screen calls", () => {
    const uncalled = Object.keys(declared).filter(
      (name) => !callers.some(([, text]) => new RegExp(`\\.${name}\\(|useWrite\\("${name}"`).test(text)),
    );
    expect(uncalled.sort()).toEqual(
      Object.entries(declared)
        .filter(([, write]) => write.uncalled)
        .map(([name]) => name)
        .sort(),
    );
  });

  it("is declared with the records it changes, so the screens that show them are read again", () => {
    // The one write of the transport itself: it hands a file to the browser.
    const { download: _download, ...rest } = declared;
    expect(Object.keys(CHANGES).sort()).toEqual(Object.keys(rest).sort());
  });

  it("goes through the one exit that reads them again", () => {
    const changing = Object.entries(CHANGES).filter(([, kinds]) => kinds.length);
    const past = callers.flatMap(([file, text]) =>
      changing.filter(([name]) => text.includes(`client.${name}(`)).map(([name]) => `${file}: ${name}`),
    );
    expect(past).toEqual([]);
    expect(callers.filter(([, text]) => text.includes("useMutation(")).map(([file]) => file)).toEqual([
      "stores/api-write.ts",
    ]);
  });
});

const project = { id: "p-1", name: "Orchard", rootPath: "/orchard", status: "tracked" } as ProjectRecord;
const knowledge = {
  id: "k-1",
  projectId: "p-1",
  kind: "gotcha",
  title: "Gate",
  body: "The gate opens at dawn.",
  tags: ["gate"],
  references: ["docs/gate.md"],
  appliesTo: ["src/gate.ts"],
  status: "active",
  conventionConfirmedAt: "2030-01-01T00:00:00.000Z",
  conventionWithdrawal: { at: "2030-01-02T00:00:00.000Z", by: "user", reason: "unmarked" },
} as KnowledgeRecord;
const archived = { ...knowledge, status: "archived" as const };
const other = { ...knowledge, id: "k-2", title: "Wall" };
const decision: SessionDecisionRecord = {
  id: "d-1",
  projectId: "p-1",
  sessionId: "s-1",
  position: 0,
  text: "A choice",
  origin: "agent_autonomous",
  reviewStatus: "rejected",
};
const session: WorkSessionRecord = {
  id: "s-1",
  projectId: "p-1",
  title: "Title",
  summary: "Summary",
  idempotencyKey: "key-1",
  status: "finalized",
  executionStatus: "completed",
  completedAt: "2030-01-01T00:00:00.000Z",
  createdAt: "2030-01-01T00:00:00.000Z",
  updatedAt: "2030-01-01T00:00:00.000Z",
  changedFiles: [],
  changedFilesProvenance: [],
  changedFileChanges: [],
  workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
  writeRevision: "db.4",
};
const page = {
  createdAt: "2026-06-01T04:00:00.000Z",
  id: "page-1",
  projectId: "p-1",
  slug: "gate",
  title: "Gate",
  sections: [],
  version: 2,
  status: "current",
};
const reminder = { kind: "decision", sourceId: "s-1", sourceRevision: "a".repeat(64), preference: { revision: 7 } };

const READS: Record<string, unknown> = {
  "/api/projects": [project],
  "/api/knowledge/k-0/fork": {
    outcome: "knowledge_fork",
    replaced: { ...archived, id: "k-0" },
    open: true,
    branches: [],
    ruleIds: ["k-1", "k-2"],
    rules: [knowledge, other],
  },
  "/api/attention": {
    outcome: "attention",
    items: [reminder as AttentionItem],
    groups: [],
    total: 1,
    completeness: { state: "complete" },
  },
  "/api/knowledge-pages": { outcome: "knowledge_pages", items: [page] },
  "/api/knowledge-pages/page-1/version-count": { outcome: "knowledge_page_version_count", versionCount: 3 },
};
const operationId = expect.stringMatching(/^[0-9a-f-]{36}$/) as string;
const seenAs = (record: KnowledgeRecord) => ({ basedOn: knowledgeSeenOf(record), operationId });

interface Way {
  /** What the person does. */
  way: string;
  write: keyof typeof WRITES;
  run: () => unknown;
  /** The end of the path of its request. */
  to: string;
  /** What its request says of what was on screen: all of it. */
  says: Record<string, unknown>;
}

const actions = () => useKnowledgeActions();
const WAYS: Way[] = [
  {
    way: "edits a Knowledge record",
    write: "updateKnowledge",
    run: () => {
      actions().openKnowledgeEditor(knowledge);
      actions().knowledgeEditorForm.value.title = "Gate, renamed";
      return actions().saveKnowledge();
    },
    to: "/knowledge/k-1",
    says: seenAs(knowledge),
  },
  {
    way: "confirms one",
    write: "updateKnowledge",
    run: () => actions().confirmKnowledge(knowledge),
    to: "/knowledge/k-1",
    says: seenAs(knowledge),
  },
  {
    way: "archives one",
    write: "updateKnowledge",
    run: () => actions().setKnowledgeStatus(knowledge, "archived"),
    to: "/knowledge/k-1",
    says: seenAs(knowledge),
  },
  {
    way: "restores one",
    write: "updateKnowledge",
    run: () => actions().setKnowledgeStatus(archived, "active"),
    to: "/knowledge/k-1",
    says: seenAs(archived),
  },
  {
    way: "sets one as a convention",
    write: "setKnowledgeConvention",
    run: () => actions().setKnowledgeConvention(knowledge, true),
    to: "/convention",
    says: seenAs(knowledge),
  },
  {
    way: "keeps every rule of a fork",
    write: "keepKnowledgeFork",
    run: async () => {
      const store = useKnowledgeForkStore();
      store.show({ projectId: "p-1", knowledgeId: "k-0" });
      await eventually(() => expect(store.fork).toBeDefined());
      await store.keepAll();
    },
    to: "/fork/keep",
    says: {
      ruleIds: ["k-1", "k-2"],
      seenRules: [knowledge, other].map((rule) => ({ id: rule.id, ...knowledgeContentOf(rule) })),
    },
  },
  {
    way: "overturns an Agent's review",
    write: "overturnAgentReview",
    run: () =>
      useAgentReviewActions().overturn(
        "knowledge",
        "k-1",
        "/orchard",
        { requestId: "r-1", knowledgeRevision: "17" },
        "archive",
      ),
    to: "/overturn",
    says: { expectedRequestId: "r-1", expectedKnowledgeRevision: "17" },
  },
  {
    way: "snoozes a reminder",
    write: "updateAttentionPreference",
    run: () => useAttentionStore().snoozeSource("decision", "p-1", "s-1"),
    to: "/attention/preferences",
    says: { expectedRevision: 7, sourceRevision: reminder.sourceRevision },
  },
  {
    way: "saves a Knowledge page",
    write: "updateKnowledgePage",
    run: () =>
      useKnowledgePagesStore().updatePage({ pageId: "page-1", sections: [], baseVersion: 2, seenRequestIds: ["r-1"] }),
    to: "/knowledge-pages/page-1",
    says: { baseVersion: 2, seenRequestIds: ["r-1"] },
  },
  {
    way: "deletes a Knowledge page",
    write: "deleteKnowledgePage",
    run: async () => {
      const store = useKnowledgePagesStore();
      store.setListActive(true);
      store.showPage("page-1");
      await eventually(() => expect(store.openPage?.id).toBe("page-1"));
      await store.deleteOpenPage();
    },
    to: "/knowledge-pages/page-1",
    says: { expectedVersionCount: 3 },
  },
  {
    way: "closes open items",
    write: "batchUpdateOutstandingItemStatus",
    run: () =>
      useOutstandingItemsStore().batchUpdateStatusInChunks({
        items: [{ id: "i-1", version: "v-1" }],
        status: "completed",
        expectedStatus: "pending",
      }),
    to: "/outstanding-items/batch",
    says: { expectedStatus: "pending", versions: { "i-1": "v-1" } },
  },
  {
    way: "opens again what an Agent closed",
    write: "batchUpdateOutstandingItemStatus",
    run: () =>
      useOutstandingCleanupStore().reopen([
        { itemId: "i-1", itemVersion: "v-1", itemStatus: "not_needed" } as OutstandingCleanupProposal,
      ]),
    to: "/outstanding-items/batch",
    says: { expectedStatus: "not_needed", versions: { "i-1": "v-1" } },
  },
  {
    way: "saves a repository URL",
    write: "updateProject",
    run: () =>
      useProjectsStore().updateProjectRepository(
        project,
        "https://example.invalid/mine",
        "https://example.invalid/shown",
        () => undefined,
      ),
    to: "/projects/p-1",
    says: { expectedRepositoryUrl: "https://example.invalid/shown" },
  },
  {
    way: "saves a report's presentation",
    write: "updateReportPresentation",
    run: () =>
      useReportPresentationStore().save({
        summaryId: "report-1",
        expectedRevision: 5,
        state: {} as ReportPresentationState,
      }),
    to: "/presentation",
    says: { expectedRevision: 5 },
  },
  {
    way: "reviews a decision",
    write: "reviewSessionDecision",
    run: () => useDecisionReview().review(decision, "confirmed"),
    to: "/d-1/review",
    says: { expectedStatus: "rejected" },
  },
  {
    way: "reviews several decisions",
    write: "reviewSessionDecision",
    run: () => useDecisionReview().reviewMany([decision], "confirmed"),
    to: "/d-1/review",
    says: { expectedStatus: "rejected" },
  },
  {
    way: "makes a decision Knowledge",
    write: "reviewSessionDecision",
    run: () => {
      actions().openAgentDecisionEditor(decision, project);
      actions().knowledgeEditorForm.value.title = "A rule";
      return actions().saveKnowledge();
    },
    to: "/d-1/review",
    says: { expectedStatus: "rejected" },
  },
  {
    way: "saves a Session",
    write: "saveSessionEdits",
    run: () => {
      const editor = useSessionEditor();
      editor.openSessionEditor(session);
      editor.sessionEditorForm.value.title = "Title, corrected";
      return editor.saveSessionEditor();
    },
    to: "/sessions/s-1/edits",
    says: { baseVersion: "db.4" },
  },
];

describe("the request of a person who", () => {
  let harness: ReturnType<typeof createStoreHarness>;

  beforeEach(() => {
    harness = createStoreHarness(({ url, method }: StoreRequest) => {
      if (method === "GET") return READS[url.pathname] ?? {};
      return url.pathname === "/api/knowledge"
        ? { outcome: "knowledge_recorded", knowledge }
        : { outcome: "not_found" };
    });
    vi.spyOn(useProjectsStore(), "projects", "get").mockReturnValue([project as ProjectListRecord]);
  });

  afterEach(async () => harness.cleanup());

  it.each(WAYS)("$way says what was on screen", async ({ run, to, write, says }) => {
    await run();
    const sent = harness.calls.filter(({ method, url }) => method !== "GET" && url.pathname.endsWith(to));
    expect(sent).toHaveLength(1);
    const body = sent[0]!.body as Record<string, unknown>;
    const basis = declared[write]!.sends ?? [];
    expect(Object.fromEntries(basis.map((field) => [field, body[field]]))).toEqual(says);
  });

  it("is read for every write that names a field", () => {
    const naming = Object.keys(declared).filter((name) => declared[name]!.sends);
    expect([...new Set(WAYS.map(({ write }) => write))].sort()).toEqual(naming.sort());
  });
});
