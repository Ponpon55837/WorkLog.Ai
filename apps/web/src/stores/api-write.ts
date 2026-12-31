import { useMutation, useQueryCache, type EntryKey } from "@pinia/colada";
import { nextTick } from "vue";
import { expectAnnouncedChange } from "../composables/useAppRefresh";
import { useApi } from "../composables/useApi";
import type { ApiClient } from "../api/client";
import { queryKeys } from "./query-keys";

type Shown = { key: EntryKey; exact?: boolean };

const everywhere: Shown[] = [
  { key: queryKeys.attention.list },
  { key: queryKeys.attention.detail },
  { key: queryKeys.commandPalette.search },
  { key: queryKeys.dashboard.summary },
  { key: queryKeys.views.graph },
  { key: queryKeys.views.reports },
];
/** Exact, because the other keys under it are scans and previews that no record is read from. */
const projectList: Shown = { key: queryKeys.projects.list, exact: true };

/** The queries that show a record of each kind, lists and details alike. */
const SHOWN_BY = {
  session: [
    ...everywhere,
    { key: queryKeys.agentReads.all },
    { key: queryKeys.knowledge.candidates },
    { key: queryKeys.knowledge.history },
    { key: queryKeys.knowledge.list },
    { key: queryKeys.knowledge.pages },
    { key: queryKeys.outstandingCleanup.proposals },
    { key: queryKeys.outstandingCleanup.requests },
    { key: queryKeys.outstandingItems.list },
    { key: queryKeys.outstandingItems.pendingByProject },
    { key: queryKeys.projects.metadataBackfillView },
    { key: queryKeys.sessionDecisions.list },
    { key: queryKeys.sessions.agents },
    { key: queryKeys.sessions.detail },
    { key: queryKeys.sessions.linkCandidates },
    { key: queryKeys.sessions.list },
    { key: queryKeys.sessions.related },
    { key: queryKeys.sessions.voidImpact },
  ],
  knowledge: [
    ...everywhere,
    { key: queryKeys.agentReview.root },
    { key: queryKeys.knowledge.candidates },
    { key: queryKeys.knowledge.conventions },
    { key: queryKeys.knowledge.fork },
    { key: queryKeys.knowledge.history },
    { key: queryKeys.knowledge.list },
    { key: queryKeys.sessions.detail },
    { key: queryKeys.sessions.list },
  ],
  candidate: [
    { key: queryKeys.agentReview.root },
    { key: queryKeys.attention.list },
    { key: queryKeys.knowledge.candidates },
  ],
  page: [...everywhere, { key: queryKeys.knowledge.pages }, { key: queryKeys.knowledge.pageVersions }],
  decision: [
    ...everywhere,
    { key: queryKeys.agentReview.root },
    { key: queryKeys.sessionDecisions.list },
    { key: queryKeys.sessions.detail },
  ],
  outstandingItem: [
    ...everywhere,
    { key: queryKeys.outstandingCleanup.proposals },
    { key: queryKeys.outstandingItems.list },
    { key: queryKeys.outstandingItems.pendingByProject },
    { key: queryKeys.sessions.detail },
    { key: queryKeys.sessions.list },
  ],
  project: [
    ...everywhere,
    projectList,
    { key: queryKeys.outstandingItems.list },
    { key: queryKeys.outstandingItems.pendingByProject },
    { key: queryKeys.sessions.detail },
    { key: queryKeys.sessions.list },
    { key: queryKeys.usage.projects },
  ],
  /** The folder its Git facts are read from. */
  projectGitSource: [projectList],
  projectFolder: [{ key: queryKeys.projects.handoffImportPreview }],
  projectDeletion: [{ key: queryKeys.projects.deletionAudits }],
  /** What an import adds beside the records themselves. */
  importedData: [
    { key: queryKeys.projects.dataExport },
    { key: queryKeys.projects.importHistory },
    { key: queryKeys.projects.metadataBackfillPreview },
  ],
  backup: [{ key: queryKeys.projects.backups }, { key: queryKeys.views.systemStatus }],
  reminder: [{ key: queryKeys.attention.list }],
  reviewRequest: [{ key: queryKeys.agentReview.root }, { key: queryKeys.attention.list }],
  candidateRequest: [{ key: queryKeys.attention.list }, { key: queryKeys.knowledge.candidates }],
  cleanupRequest: [
    { key: queryKeys.attention.list },
    { key: queryKeys.outstandingCleanup.proposals },
    { key: queryKeys.outstandingCleanup.requests },
  ],
  backfillRequest: [
    { key: queryKeys.attention.detail },
    { key: queryKeys.attention.list },
    { key: queryKeys.projects.metadataBackfillView },
  ],
  synthesis: [
    { key: queryKeys.attention.detail },
    { key: queryKeys.attention.list },
    { key: queryKeys.reports.synthesis },
  ],
  reportPresentation: [{ key: queryKeys.reportPresentation }],
} as const satisfies Record<string, readonly Shown[]>;

type RecordKind = keyof typeof SHOWN_BY;

const projectRecords = [
  ...(["project", "session", "knowledge", "candidate", "page"] as const),
  ...(["decision", "outstandingItem", "synthesis", "projectFolder"] as const),
];
const imported = [...projectRecords, "importedData", "backup"] as const;

/**
 * The records each request of the API that is no read may change. An empty list says it changes none.
 * `tests/web/api/write-basis.test.ts` holds it against the API client, so a new one is declared here.
 */
export const WRITES = {
  batchUpdateOutstandingItemStatus: ["outstandingItem"],
  cancelAgentReviewRequest: ["reviewRequest"],
  cancelKnowledgeCandidateRequest: ["candidateRequest"],
  cancelMetadataBackfillRequest: ["backfillRequest"],
  cancelOutstandingCleanupRequest: ["cleanupRequest"],
  cancelReportSynthesisRequest: ["synthesis"],
  createAgentReviewRequest: ["reviewRequest"],
  createBackup: ["backup"],
  createMetadataBackfillRequest: ["backfillRequest"],
  createOutstandingCleanupRequest: ["cleanupRequest"],
  createProject: ["project"],
  createReportSynthesisRequest: ["synthesis"],
  decideKnowledgeCandidate: ["candidate", "knowledge"],
  deleteBackup: ["backup"],
  deleteKnowledgePage: ["page"],
  deleteProject: [...projectRecords, "projectDeletion", "backup"],
  deleteReportSummary: ["synthesis"],
  deleteSession: ["session", "backup"],
  discardStagedProjectDataImport: [],
  importHandoffs: ["session", "project", "projectFolder"],
  importProjectData: imported,
  importStagedProjectDataImport: imported,
  keepKnowledgeFork: ["knowledge"],
  linkSession: ["session"],
  listImportDifferences: [],
  openDesktopAgentSetup: [],
  openDesktopPortSettings: [],
  overturnAgentReview: ["decision", "candidate", "knowledge"],
  pickFolder: [],
  previewProjectDataImport: [],
  previewProjectExport: [],
  previewStagedProjectDataImport: [],
  recordKnowledge: ["knowledge"],
  requestKnowledgeCandidates: ["candidateRequest"],
  requestKnowledgePageUpdate: ["page"],
  retryReportSynthesisRequest: ["synthesis"],
  reviewSessionDecision: ["decision", "knowledge"],
  saveSessionEdits: ["session"],
  scanUsage: [],
  setDesktopLanguage: [],
  setDiagramVoid: ["session"],
  setEvidenceVoid: ["session"],
  setKnowledgeConvention: ["knowledge"],
  setSessionVoid: ["session"],
  stageProjectDataImport: [],
  unlinkSession: ["session"],
  updateAttentionPreference: ["reminder"],
  updateKnowledge: ["knowledge"],
  updateKnowledgePage: ["page"],
  updateOutstandingItemStatus: ["outstandingItem"],
  // What a project holds is listed only while it is tracked.
  updateProject: projectRecords,
  updateProjectGitSource: ["projectGitSource"],
  updateProjectLocation: ["project", "projectFolder"],
  updateReportPresentation: ["reportPresentation"],
  updateSessionSummary: ["session"],
  updateSessionTitle: ["session"],
  updateSessionVerification: ["session"],
  updateSessionWorkSummary: ["session"],
} as const satisfies Partial<Record<keyof ApiClient, readonly RecordKind[]>>;

type WriteName = keyof typeof WRITES;

/** Every query that may show what `write` changes, each once. */
export function shownAfter(write: WriteName): Shown[] {
  return [...new Map(WRITES[write].flatMap((kind) => SHOWN_BY[kind]).map((shown) => [shown.key, shown])).values()];
}

/** Reads again what shows the records of `write`. A failed read belongs to its view and does not undo the write. */
export async function rereadAfter(cache: ReturnType<typeof useQueryCache>, write: WriteName): Promise<void> {
  await Promise.allSettled(shownAfter(write).map((shown) => cache.invalidateQueries(shown)));
}

interface WriteOptions<Name extends WriteName, Input, Result> {
  send: (write: ApiClient[Name], input: Input) => Promise<Result>;
  /** Lays the answer over what the cache holds, before that is read again. */
  place?: (result: Result, input: Input) => void;
  /** The write is over once it is answered; the reads go on behind it. */
  background?: boolean;
  /** Waits for the read the server's announcement starts, instead of reading once more. */
  announced?: boolean;
}

/**
 * The one way a store writes to the API. Whatever the answer is, stored, refused or lost, the screens that show the
 * records are read again: what a write says it did is then what they show, and after a refusal the next press rests on
 * the record as it is now.
 */
export function useWrite<Name extends WriteName, Input = void, Result = unknown>(
  name: Name,
  { send, place, background, announced }: WriteOptions<Name, Input, Result>,
) {
  const cache = useQueryCache();
  return useMutation({
    onMutate: () => ({ announcedRead: announced ? expectAnnouncedChange() : undefined }),
    mutation: (input: Input) => send(useApi().client[name], input),
    onSettled: async (result, error, input, { announcedRead }) => {
      if (error || !(await announcedRead?.())) {
        if (!error) place?.(result as Result, input);
        // A query that `place` took off the screen is not asked again.
        await nextTick();
        const reread = rereadAfter(cache, name);
        if (background) return;
        await reread;
      }
      await nextTick();
    },
  });
}
