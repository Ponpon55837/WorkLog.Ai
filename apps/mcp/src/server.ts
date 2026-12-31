import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import {
  AGENT_ANSWER_CHARACTERS,
  answerId,
  addedLength,
  answerFrameLength,
  countedSources,
  fitRow,
  fitAnswer,
  fittedBudget,
  isCalendarRangeIssue,
  itemWeight,
  KEYSET_CURSOR_SHAPES,
  listFrameLength,
  serializedLength,
  shownProject,
  widestCompleteness,
  WIDEST_INTEGER,
  withShownProjectName,
  type AgentKnowledgeQueryResult,
  type AgentOutstandingItem,
  type CompactKnowledgeItem,
  type Completeness,
  type CountedSources,
  lowercaseSpans,
  type KnowledgeListFrame,
  type KnowledgeRecord,
  type ListFrame,
  type AgentMetadataBackfillItem,
  type SessionSource,
  type MetadataBackfillRequest,
  type OutstandingCleanupRequest,
  type OutstandingItem,
  type OutstandingItemFrame,
  type ReportSynthesisRequest,
  type SessionDigest,
  type SessionListFrame,
} from "@work-intelligence/core";
import { z } from "zod";
import {
  attachDiagramInputSchema,
  attachDiagramInputSchemaBase,
  attachEvidenceInputSchema,
  cancelMetadataBackfillRequestInputSchema,
  cancelReportSynthesisRequestInputSchema,
  contextQuerySchema,
  fileHistoryQuerySchema,
  fileHistoryQuerySchemaBase,
  graphPathQuerySchema,
  graphQuerySchema,
  handoffImportApplyInputSchema,
  handoffImportOptionsSchema,
  mcpKnowledgeHistoryQuerySchema,
  mcpKnowledgeHistoryQuerySchemaBase,
  knowledgePageContextQuerySchema,
  knowledgePageContextQuerySchemaBase,
  markKnowledgePageCheckedInputSchema,
  markKnowledgePageCheckedInputSchemaBase,
  mcpKnowledgeQuerySchema,
  mcpCreateMetadataBackfillRequestInputSchema,
  mcpCreateReportSynthesisRequestInputSchema,
  mcpCreateReportSynthesisRequestInputObjectSchema,
  mcpFinalizeSessionInputSchema,
  mcpListDecisionsInputSchema,
  mcpListDecisionsInputSchemaBase,
  mcpListSessionsInputSchema,
  CLEANUP_REQUESTS_PAGE_LIMIT,
  KNOWLEDGE_ITEMS_PAGE_LIMIT,
  REPORT_SOURCES_PAGE_LIMIT,
  SESSION_DIGESTS_PAGE_LIMIT,
  mcpListSessionsInputSchemaBase,
  mcpOutstandingItemListQuerySchema,
  resolveOutstandingItemsInputSchema,
  resolveOutstandingItemsInputSchemaBase,
  mcpOutstandingCleanupRequestQuerySchema,
  mcpOutstandingCleanupRequestQuerySchemaBase,
  requestOutstandingCleanupInputSchema,
  outstandingCleanupContextQuerySchema,
  outstandingCleanupContextQuerySchemaBase,
  submitOutstandingCleanupProposalsInputSchema,
  requestAgentReviewInputSchema,
  agentReviewContextQuerySchema,
  agentReviewContextQuerySchemaBase,
  submitAgentReviewVerdictsInputSchema,
  submitAgentReviewVerdictsInputSchemaBase,
  metadataBackfillApplyInputSchema,
  mcpMetadataBackfillPreviewQuerySchema,
  metadataBackfillRequestContextQuerySchema,
  mcpMetadataBackfillRequestQuerySchema,
  BACKFILL_CONTEXT_PAGE_LIMIT,
  BACKFILL_PREVIEW_PAGE_LIMIT,
  BACKFILL_REQUESTS_PAGE_LIMIT,
  SYNTHESIS_REQUESTS_PAGE_LIMIT,
  projectStatusQuerySchema,
  recallQuerySchema,
  recallQuerySchemaBase,
  recordKnowledgeInputSchema,
  requestKnowledgePageUpdateInputSchema,
  reportExportQueryObjectSchema,
  reportExportQuerySchema,
  mcpReportQueryObjectSchema,
  mcpReportQuerySchema,
  mcpReportSynthesisContextQuerySchema,
  mcpReportSynthesisRequestQuerySchema,
  mcpReportSynthesisRequestQueryObjectSchema,
  retryReportSynthesisRequestInputSchema,
  saveKnowledgePageInputSchema,
  saveKnowledgePageInputSchemaBase,
  saveReportSummaryInputSchema,
  searchQuerySchema,
  searchQuerySchemaBase,
  sessionDetailQuerySchema,
  sessionDetailQuerySchemaBase,
  setEvidenceVoidInputSchema,
  setEvidenceVoidInputSchemaBase,
  setSessionVoidInputSchema,
  setSessionVoidInputSchemaBase,
  linkSessionsInputSchema,
  knowledgeCandidateContextQuerySchema,
  knowledgeCandidateContextQuerySchemaBase,
  mcpRequestKnowledgeCandidatesInputSchema,
  submitKnowledgeCandidatesInputSchema,
  updateKnowledgeInputSchema,
  updateKnowledgeInputSchemaBase,
  updateSessionMetadataInputSchema,
  updateSessionMetadataInputSchemaBase,
  updateSessionSummaryInputSchema,
  updateSessionTitleInputSchema,
  updateSessionWorkSummaryInputSchema,
  updateSessionWorkSummaryInputSchemaBase,
  flattenInputError,
  type UnrecognizedKeys,
} from "@work-intelligence/schema";
import { truncateAtCodeUnitLimit, truncateText, sliceWholeCharacters } from "@work-intelligence/shared";
import type { McpBuildCheck, McpRestartStatus } from "@work-intelligence/shared/mcp-runtime";
import {
  DIGEST_ITEM_LENGTH,
  DIGEST_OPEN_ITEMS,
  databaseUnavailableMessage,
  databaseUnavailableReason,
  isDatabaseBusyError,
  DATABASE_SCHEMA_CHANGED_CODE,
  DATABASE_UNAVAILABLE_CODES,
  SAVE_WAIT_MS,
  toSessionDigest,
  toSessionDigests,
  agentContextFrameLength,
  agentReportFrameLength,
  agentSourceWeight,
  toAgentReport,
  toAgentReportContext,
  toFullReport,
  StoredValueTooLargeError,
  WIDEST_LATER_CHANGE_PENDING,
  agentPageContext,
  sessionSource,
  withSource,
  withoutRepeatedUpdate,
  type AgentStore,
  type GitObservedChanges,
  type SeenHead,
  type Sourced,
} from "@work-intelligence/storage";
import { BACKFILL_ROW, KNOWLEDGE_ROW, REVIEW_ROW, TEXT_ROW, type BackfillRowItem } from "./answer-rows.js";
import { agentForm } from "./agent-form.js";
import {
  registerAgentResources,
  registerToolContractsResource,
  type AgentToolContractOperation,
} from "./agent-resources.js";
import {
  agentReviewContract,
  elsewhereRequestContract,
  outstandingClosingContract,
  privateSelectionContract,
  QUOTED_TEXT,
  implementationDetail,
  knowledgeCandidateContract,
  knowledgePageContract,
  metadataBackfillContract,
  outstandingCleanupContract,
  reportSynthesisContract,
  serverInstructions,
  workRecordContract,
} from "./contracts.js";
import {
  toAgentReviewVerdictsReceipt,
  toBackfillApplyReceipt,
  toCleanupProposalsReceipt,
  toHandoffImportReceipt,
  toKnowledgeCandidatesReceipt,
  toOutstandingItemsReceipt,
} from "./batch-receipt.js";
import { FINALIZE_RECEIPT_GUIDE, toFinalizeReceipt } from "./finalize-receipt.js";
import { agentGraph, agentGraphPath, type AgentGraph, type AgentGraphPath } from "./graph-answer.js";
import {
  toDiagramReceipt,
  toEvidenceReceipt,
  toEvidenceVoidReceipt,
  toKnowledgeRecordReceipt,
  toKnowledgeUpdateReceipt,
} from "./item-receipt.js";
import {
  toKnowledgePageCheckedReceipt,
  toKnowledgePageRequestReceipt,
  toKnowledgePageSaveReceipt,
} from "./knowledge-page-receipt.js";
import { matchingProjectCount, withMatchingProjects } from "./matching-projects.js";
import {
  captureFinalizeBaselineFingerprint,
  observeFinalizeChangedFiles,
  type FinalizeInput,
} from "./finalize-observation.js";
import { describeUnknownArguments, parseMcpInput, parseReadInput, placeOfKey } from "./input.js";
import { SegmentObserver, opensSegment, type ObservedSegmentStart } from "./segment-observer.js";
import type { ReceiptSurroundings } from "./receipt-blocks.js";
import { scopeProject, withoutProjectFields } from "./project-scope.js";
import {
  toBackfillCancelReceipt,
  toBackfillRequestReceipt,
  toCandidatesRequestReceipt,
  toCleanupRequestReceipt,
  toReportCancelReceipt,
  toReportRequestReceipt,
  toReportRetryReceipt,
  toReportSaveReceipt,
  toReviewRequestReceipt,
  type ReportRequestResult,
} from "./request-receipt.js";
import { listDecisions } from "./decision-list.js";
import { PROCESS_TEXT } from "./process-text.js";
import { PROMPT_TEXT } from "./prompt-text.js";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import { serverLanguage } from "./server-language.js";
import { countResponseChars, sessionTextResult, textResult } from "./result.js";
import { describeUnknownOperation, servedElsewhere } from "./unknown-operation.js";
import { NOTES_CONTRACT, WRITE_NOTES_CONTRACT } from "./write-notes.js";
import { McpStoreAccess, type McpStartupFailure, type StoreResolution } from "./store-access.js";
import {
  toSessionLinkReceipt,
  toSessionMetadataReceipt,
  toSessionSummaryReceipt,
  toSessionTitleReceipt,
  toSessionVoidReceipt,
  toSessionWorkSummaryReceipt,
} from "./session-update-receipt.js";

interface StoreToolBase<S extends z.ZodType, O extends object> {
  title: string;
  description: string;
  /** Advertised input shape; may be the unrefined base object of `schema`. */
  inputShape: z.ZodObject["shape"];
  schema: S;
  validationNotes?: readonly string[];
  invalidMessage: string;
  sessionResult?: boolean;
  includeServerStatus?: boolean;
  /** A read whose path is the thing asked about, not a project scope: it takes no alias of `projectRoot`. */
  pathIsSubject?: true;
  /** What this operation's own `skipped` answer adds to the standard one. */
  skippedExtra?: Record<string, unknown>;
  /**
   * What a write reads from Git, taken before the write transaction opens and passed to `run` as it is. Set by every
   * tool whose store write would otherwise ask Git inside it; it returns an object, so `run` never observes again.
   */
  observe?: (input: z.infer<S>) => O;
  /** The HEAD `observe` read, for the segment this call may open: a read that observed asks Git once. */
  seenHead?: (observed: O) => SeenHead | undefined;
  run: (
    input: z.infer<S>,
    context: {
      agentClient?: string;
      connectionId: string;
      previousSaveAt?: string;
      serverStatus: McpRestartStatus;
      observedStartedAt?: ObservedSegmentStart;
      observedChangedFileChanges?: GitObservedChanges;
    },
    observed: O,
  ) => unknown;
  /** Runs after the write commits, so reminders that storage attaches after the commit are included. */
  present?: (result: unknown, input: z.infer<S>) => unknown;
}

type ReadAnnotations = ToolAnnotations & { readOnlyHint: true };
type WriteAnnotations = ToolAnnotations & { readOnlyHint: false };

/**
 * How an operation's answer is kept within one. A write says it: `receipt`, or `paged` for one that moves a request on
 * and answers with a page of its context. A write that says neither fails to compile.
 */
type StoreToolAnswer<S extends z.ZodType> =
  | { annotations: ReadAnnotations; receipt?: never; paged?: never }
  | {
      annotations: WriteAnnotations;
      /** In place of `present` and the wrappers after it: the whole answer as one bounded value. */
      receipt: (result: unknown, input: z.infer<S>, around: ReceiptSurroundings) => unknown;
      paged?: never;
    }
  | { annotations: WriteAnnotations; paged: true; receipt?: never };

type StoreToolDefinition<S extends z.ZodType, O extends object = object> = StoreToolBase<S, O> & StoreToolAnswer<S>;

export type { McpStartupFailure } from "./store-access.js";

interface RegisteredStoreTool extends AgentToolContractOperation {
  invoke: (input: unknown) => Promise<CallToolResult>;
}

interface ToolDispatcherDefinition {
  name: string;
  title: string;
  description: string;
  annotations: ToolAnnotations;
}

const READ_ONLY: ReadAnnotations = { readOnlyHint: true, openWorldHint: false };
const COMPACT_KNOWLEDGE_VIEW = {
  view: "compact",
  readFull:
    "Items omit body, tags, references, appliesTo and trust signals: read one with work_get_knowledge_history (view current).",
} as const;
// work_recall keeps each hit's matched fields in strength order up to this many (there are 11 possible names).
const RECALL_MATCHED_IN_LIMIT = 4;
const OUTSTANDING_ITEM_TEXT_LENGTH = 4_000;
/** The widest `openItems` a Session digest can hold: a control character takes six characters of JSON. */
const WIDEST_OPEN_ITEMS = Array.from({ length: DIGEST_OPEN_ITEMS }, () => "\u0001".repeat(DIGEST_ITEM_LENGTH));
const SOURCE_SUPPORT_TOOLS = new Set(["work_recall", "work_search", "work_get_context"]);
const SOURCE_SUPPORT_GUIDANCE =
  "After reading the full source, cite it only if it directly supports the answer; otherwise say 資料不足 and do not infer from wording, confidence, rank, or recency.";
const ADDITIVE_IDEMPOTENT: WriteAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const ADDITIVE: WriteAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const OVERWRITE_IDEMPOTENT: WriteAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

const TOOL_DISPATCHERS: readonly ToolDispatcherDefinition[] = [
  {
    name: "work_read",
    title: "Read Work Intelligence",
    description:
      "Run one read-only Work Intelligence operation. Read its contract (operation index) for the complete schema and result rules. Only server.restartRequired stops operations and requires reconnecting.",
    annotations: READ_ONLY,
  },
  {
    name: "work_write_idempotent",
    title: "Write Work Intelligence records",
    description: "Run one idempotent additive write. Read its complete contract before the first write.",
    annotations: ADDITIVE_IDEMPOTENT,
  },
  {
    name: "work_write_additive",
    title: "Add Work Intelligence records or proposals",
    description:
      "Create an additive record, request, proposal, or processing attempt; repeated calls may create another item. Read its complete contract first.",
    annotations: ADDITIVE,
  },
  {
    name: "work_write_overwrite",
    title: "Update or void Work Intelligence records",
    description:
      "Update, link, void, or restore existing data with destructive, idempotent semantics. Read its complete contract and verify scope before writing.",
    annotations: OVERWRITE_IDEMPOTENT,
  },
];

/**
 * An outstanding item as the Agent's list shows it: its text up to 4,000 characters (`textTruncated` when cut; storage
 * keeps the whole text), without the status the answer says once, the Session fields its page's dictionary says once
 * (`agentOutstandingSession`) and the project fields, which are the answer's or the Session's.
 * @internal test-only: exported for the test that holds it to the lightest item `limit` is derived from.
 */
export function agentOutstandingItem(item: OutstandingItem): AgentOutstandingItem {
  const {
    status: _status,
    sourceSessionTitle: _title,
    sourceSessionCompletedAt: _completedAt,
    projectId: _projectId,
    projectName: _projectName,
    updatedAt,
    ...rest
  } = item;
  const boundedText = truncateAtCodeUnitLimit(rest.text, OUTSTANDING_ITEM_TEXT_LENGTH);
  return {
    ...rest,
    ...(updatedAt === rest.createdAt ? {} : { updatedAt }),
    text: boundedText.text,
    ...(boundedText.truncated ? { textTruncated: true as const } : {}),
  };
}

function isSessionHit(hit: { type: string }): boolean {
  return hit.type === "session";
}

/** No source is wider: Git names a worktree by one directory's name, at most 255 characters that JSON writes as they are. */
const WIDEST_SOURCE: SessionSource = `linked:${"x".repeat(255)}`;

/** What every item of one source Session shares, said once a page under the Session's id. */
function agentOutstandingSession(item: OutstandingItem, projectAtTop: boolean, checkout: SessionSource) {
  return {
    title: item.sourceSessionTitle,
    completedAt: item.sourceSessionCompletedAt,
    checkout,
    ...(projectAtTop ? {} : { projectId: item.projectId, projectName: item.projectName }),
  };
}

/** A digest's `updatedAt` is left out when it is its `completedAt`: the one time is said once (the Session was not edited after it). */
type SessionDigestForAgent = Omit<SessionDigest, "updatedAt"> & { updatedAt?: string };
type AgentSessionDigest = (
  Sourced<SessionDigestForAgent> | Omit<Sourced<SessionDigestForAgent>, "projectId" | "projectName">
) & { textTruncated?: true };

/**
 * A Session digest as the Agent reads it: without the project fields when the read names its project once at the top,
 * and without `updatedAt` when it equals `completedAt` (#706: the room each row's `checkout` takes comes from the field
 * that repeats it; a reader takes an absent `updatedAt` as `completedAt`).
 * @internal test-only: exported for the test that holds it to the lightest digest `limit` is derived from.
 */
export function agentSessionDigest(digest: SessionDigestForAgent, projectAtTop: boolean): AgentSessionDigest {
  const form = withSource(withoutRepeatedUpdate(digest));
  return projectAtTop ? withoutProjectFields(form) : form;
}

/** A list's total, which only its first page has: a cursor page has no such field. */
function totalField(total: number | undefined): { total?: number } {
  return total === undefined ? {} : { total };
}

/**
 * The frames of a list whose first page carries a total, from the length of its frame: `frame` reserves the widest
 * total on the first page, `rowFrame` on every page, so a row has the same room on each.
 */
function firstPageTotalFrames<Frame>(
  cursor: string | undefined,
  length: (frame: Frame & { total?: number }) => number,
): { frame(frame: Frame): number; rowFrame(frame: Frame): number } {
  const withTotal = (frame: Frame) => length({ ...frame, total: WIDEST_INTEGER });
  return { frame: cursor === undefined ? withTotal : length, rowFrame: withTotal };
}

/** The answer of `work_list_sessions`, and with no items its frame F (`answerFrameLength`). */
function sessionsAnswer<Item>(page: {
  outcome: "sessions";
  project?: { id: string; name: string };
  items: Item[];
  completeness: Completeness;
  total?: number;
  warnings?: string[];
}) {
  return {
    outcome: page.outcome,
    ...(page.project ? { project: page.project } : {}),
    items: page.items,
    completeness: page.completeness,
    ...totalField(page.total),
    ...(page.warnings?.length ? { warnings: page.warnings } : {}),
  };
}

/**
 * The answer of `work_search_knowledge`, and with no items its frame F (`answerFrameLength`): a scoped read names its
 * project once (with its root) and its items come without the project fields; a read across projects gives only their
 * number, because each item names its own and F must not grow with the projects tracked.
 */
function knowledgeAnswer<Item>(result: AgentKnowledgeQueryResult<Item>, compact: boolean) {
  const { project } = result;
  return {
    outcome: result.outcome,
    ...(project ? { project: scopeProject(project) } : { projectCount: result.projects.length }),
    ...(compact ? COMPACT_KNOWLEDGE_VIEW : {}),
    ...(result.match ? { match: result.match } : {}),
    items: result.items,
    completeness: result.completeness,
    ...totalField(result.total),
    ...(result.relaxedMatches
      ? { relaxedMatches: project ? result.relaxedMatches.map(withoutProjectFields) : result.relaxedMatches }
      : {}),
    ...(result.otherStatusMatches ? { otherStatusMatches: result.otherStatusMatches } : {}),
    ...(result.otherStatusFullMatches ? { otherStatusFullMatches: result.otherStatusFullMatches } : {}),
    ...(result.effectiveQuery ? { effectiveQuery: result.effectiveQuery } : {}),
    ...(result.queryTruncated ? { queryTruncated: result.queryTruncated } : {}),
    ...(result.termHits ? { termHits: result.termHits } : {}),
    ...(result.termHitsTruncated ? { termHitsTruncated: result.termHitsTruncated } : {}),
    ...(result.warnings?.length ? { warnings: result.warnings } : {}),
    ...(result.hint ? { hint: result.hint } : {}),
  };
}

type AgentCleanupRequest =
  OutstandingCleanupRequest | Omit<OutstandingCleanupRequest, "projectId" | "projectName" | "projectNameTruncated">;

/**
 * A cleanup request as the Agent reads it: without the project fields when the read names its project once at the top.
 * @internal test-only: exported for the test that holds it to the lightest request `limit` is derived from.
 */
export function agentCleanupRequest(request: OutstandingCleanupRequest, projectAtTop: boolean): AgentCleanupRequest {
  if (!projectAtTop) return request;
  const { projectNameTruncated: _truncated, ...rest } = withoutProjectFields(request);
  return rest;
}

/** The answer of `work_list_outstanding_cleanup_requests`, and with no items its frame F (`answerFrameLength`). */
function cleanupRequestsAnswer<Item>(page: {
  outcome: "outstanding_cleanup_requests";
  project?: { id: string; name: string };
  items: Item[];
  completeness: Completeness;
  total?: number;
}) {
  return {
    outcome: page.outcome,
    ...(page.project ? { project: page.project } : {}),
    items: page.items,
    completeness: page.completeness,
    ...totalField(page.total),
  };
}

/**
 * The answer of a request list (`work_list_report_synthesis_requests`, `work_list_metadata_backfill_requests`), and with
 * no items its frame F. Each request carries the count of its source Sessions, not their IDs (storage reads `json_array_length`, never the list).
 */
function requestsAnswer<Item>(page: { outcome: string; items: Item[]; completeness: Completeness; total?: number }) {
  return {
    outcome: page.outcome,
    items: page.items,
    completeness: page.completeness,
    ...totalField(page.total),
  };
}

/** A Session with gaps as the Agent reads it: `projectRoot` names its project, so the project's id is not repeated. */
function backfillRow({ projectId: _projectId, ...item }: AgentMetadataBackfillItem): BackfillRowItem {
  return item;
}

/** The answer of `work_preview_metadata_backfill`, and with no items its frame F. */
function backfillPreviewAnswer(page: {
  outcome: "backfill_preview";
  project?: { id: string; name: string };
  items: BackfillRowItem[];
  completeness: Completeness;
  total?: number;
}) {
  return {
    outcome: page.outcome,
    ...(page.project ? { project: page.project } : {}),
    items: page.items,
    completeness: page.completeness,
    ...totalField(page.total),
  };
}

/**
 * The answer of `work_get_metadata_backfill_context`, and with no items its frame F: the request, with its counted
 * sources. The dispatcher appends the `server` status, counted beside F.
 */
function backfillContextAnswer<Request>(page: {
  outcome: "metadata_backfill_context";
  request: Request;
  items: BackfillRowItem[];
  completeness: Completeness;
  notCollected?: number;
}) {
  const { outcome, request, items, completeness, notCollected } = page;
  return { outcome, request, items, completeness, ...(notCollected === undefined ? {} : { notCollected }) };
}

/** A context as it is sent (`fitAnswer`); its own `truncated` also tells of a frame that was cut. */
function contextAnswer<Context extends { truncated: boolean }>(
  context: Context,
  rows: ReadonlyArray<keyof Context>,
  added = 0,
): Context {
  const sent = fitAnswer(context, rows, added);
  return sent === context ? context : { ...sent, truncated: true };
}

type CleanupContext = Extract<
  ReturnType<AgentStore["getOutstandingCleanupContextForAgent"]>,
  { outcome: "outstanding_cleanup_context" }
>;

/** The widest id a proposal accepts is 200 characters, quoted here: an id wider than that no write takes. */
const CLEANUP_ID_WIDTH = 202;

/** An imported id can be wider than an answer, and a cut one names another record: such an id is marked instead. */
function markedCleanupRow<Row extends { id: string }>({ id, ...rest }: Row) {
  return { ...answerId("id", id, CLEANUP_ID_WIDTH), ...rest };
}

function markedCleanupRequest({ projectId, ...request }: CleanupContext["request"]) {
  return { ...markedCleanupRow(request), ...answerId("projectId", projectId, CLEANUP_ID_WIDTH) };
}

function markWideIds(context: CleanupContext): CleanupContext {
  const { request, items, sessions, completedAfterRequest } = context;
  return {
    ...context,
    request: markedCleanupRequest(request),
    items: items.map(({ sourceSessionId, ...item }) => ({
      ...markedCleanupRow(item),
      ...answerId("sourceSessionId", sourceSessionId, CLEANUP_ID_WIDTH),
    })),
    sessions: sessions.map(markedCleanupRow),
    ...(completedAfterRequest
      ? {
          completedAfterRequest: {
            ...completedAfterRequest,
            sessions: completedAfterRequest.sessions.map(markedCleanupRow),
          },
        }
      : {}),
    // The marked form keeps every other field; only an id's key is replaced.
  } as CleanupContext;
}

/** The answer budget of a request list: B, its fixed frame (no project), and each request as the Agent reads it. */
function requestListBudget<Request extends object>(
  outcome: string,
  shape: (typeof KEYSET_CURSOR_SHAPES)["synthesisRequests" | "backfillRequests"],
  cursor: string | undefined,
) {
  return fittedBudget({
    capacity: AGENT_ANSWER_CHARACTERS,
    ...firstPageTotalFrames(cursor, ({ total }: ListFrame) => listFrameLength(outcome, shape, { total })),
    row: (request: Request) => request,
    form: TEXT_ROW,
  });
}

function dispatcherForAnnotations(annotations: ToolAnnotations): ToolDispatcherDefinition {
  const dispatcher = TOOL_DISPATCHERS.find(
    (candidate) =>
      candidate.annotations.readOnlyHint === annotations.readOnlyHint &&
      candidate.annotations.destructiveHint === annotations.destructiveHint &&
      candidate.annotations.idempotentHint === annotations.idempotentHint &&
      candidate.annotations.openWorldHint === annotations.openWorldHint,
  );
  if (!dispatcher) throw new Error("Unsupported MCP tool annotation combination.");
  return dispatcher;
}

/** Parses any operation string, so a wrong or misspelled name reaches the handler and gets a short, targeted error. */
function createDispatcherSchema(operations: readonly RegisteredStoreTool[]) {
  const [first, ...rest] = operations.map((operation) => operation.name);
  if (!first) throw new Error("MCP tool dispatcher cannot be empty.");
  // The SDK validates this schema before the handler runs, so a stray envelope key is answered here, in the same
  // bounded wording as every other unknown key (Zod's own message echoes the key unbounded).
  return z.strictObject(
    {
      operation: z.string().meta({ enum: [first, ...rest] }),
      arguments: z.record(z.string(), z.unknown()).optional(),
    },
    {
      error: (issue) =>
        issue.code === "unrecognized_keys"
          ? describeUnknownArguments({ path: [], keys: issue.keys, accepted: ["operation", "arguments"] })
          : undefined,
    },
  );
}

function registerToolDispatchers(server: McpServer, operations: Map<string, RegisteredStoreTool>): void {
  for (const dispatcher of TOOL_DISPATCHERS) {
    const members = [...operations.values()].filter((operation) => operation.dispatcherName === dispatcher.name);
    const inputSchema = createDispatcherSchema(members);
    const served = [...operations.values()];
    server.registerTool(
      dispatcher.name,
      {
        title: dispatcher.title,
        description: dispatcher.description,
        inputSchema,
        annotations: { title: dispatcher.title, ...dispatcher.annotations },
      },
      async (input: unknown) => {
        const parsed = parseMcpInput(inputSchema, input);
        if (!parsed.success) {
          return {
            isError: true,
            ...textResult({
              code: "INVALID_OPERATION_CALL",
              error: "Invalid Work Intelligence operation call.",
              details: flattenInputError(parsed.error),
            }),
          };
        }
        const operation = operations.get(parsed.data.operation);
        if (!operation) {
          return {
            isError: true,
            ...textResult(describeUnknownOperation(parsed.data.operation, dispatcher.name, served)),
          };
        }
        if (operation.dispatcherName !== dispatcher.name) {
          return {
            isError: true,
            ...textResult(servedElsewhere(operation)),
          };
        }
        return operation.invoke(parsed.data.arguments ?? {});
      },
    );
  }
}

function compactSearchExcerpt(
  value: string,
  terms: readonly string[],
  maxLength: number,
): { text: string; truncated: boolean } {
  if (value.length <= maxLength) return { text: value, truncated: false };
  const lower = value.toLowerCase();
  const found = terms.reduce((best, term) => {
    const found = lower.indexOf(term);
    return found >= 0 && (best < 0 || found < best) ? found : best;
  }, -1);
  const position = found < 0 ? found : lowercaseSpans(value)(found, found).start;
  const leadingMarker = position > Math.floor(maxLength / 3);
  const contentLength = maxLength - (leadingMarker ? 2 : 1);
  const start = Math.max(
    0,
    Math.min(position < 0 ? 0 : position - Math.floor(contentLength / 3), value.length - contentLength),
  );
  return {
    text: `${start > 0 ? "…" : ""}${sliceWholeCharacters(value, start, start + contentLength).trimEnd()}…`,
    truncated: true,
  };
}

function withServerRestartStatus(result: unknown, server: McpRestartStatus): unknown {
  return result && typeof result === "object" && !Array.isArray(result) ? { ...result, server } : { result, server };
}

/** An older server is refused a write, so a write is worth the whole check; a read only tells of the new build. */
function buildCheckFor({ readOnlyHint }: ToolAnnotations): McpBuildCheck {
  return readOnlyHint ? "marks" : "full";
}

function isRestartRequiredError(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error.code === "MCP_RESTART_REQUIRED" || error.code === DATABASE_SCHEMA_CHANGED_CODE),
  );
}

/** A fixed audit code; the error's message is never stored. */
function readErrorCode(error: unknown): string {
  if (isRestartRequiredError(error)) return "restart_required";
  if (isDatabaseBusyError(error)) return "database_busy";
  return "internal_error";
}

function failureResponse(error: unknown) {
  if (isRestartRequiredError(error)) {
    return {
      isError: true,
      ...textResult({
        code: "MCP_RESTART_REQUIRED",
        error: PROCESS_TEXT.reconnectAfterSchema[serverLanguage()](),
        server: { restartRequired: true, updateAvailable: false, monitoringAvailable: true },
      }),
    };
  }
  if (error instanceof StoredValueTooLargeError) {
    const { code, field, excess, held } = error;
    return {
      isError: true,
      ...textResult({
        code,
        error: error.describe(serverLanguage()),
        ...(field === undefined ? {} : { field }),
        size: excess.size,
        limit: excess.max,
        ...(held === undefined ? {} : { stored: held }),
      }),
    };
  }
  const unavailable = databaseUnavailableReason(error);
  if (!unavailable) return undefined;
  return {
    isError: true,
    ...textResult({
      code: DATABASE_UNAVAILABLE_CODES[unavailable],
      error: databaseUnavailableMessage(unavailable, error),
    }),
  };
}

/** Best-effort read audit: whatever happens here, the tool response stays unchanged. */
function auditRead(store: AgentStore, input: Parameters<AgentStore["recordAgentRead"]>[0]): void {
  try {
    store.recordAgentRead(input);
  } catch {
    // The audit never fails a read.
  }
}

export function createWorkIntelligenceMcpServer(
  storeOrAccess: AgentStore | McpStoreAccess | null,
  version: string,
  schemaVersion: number,
  startupFailure?: McpStartupFailure,
  getRestartStatus: (check: McpBuildCheck) => McpRestartStatus = () => ({
    restartRequired: false,
    monitoringAvailable: false,
  }),
  language: DisplayLanguage = serverLanguage(),
): McpServer {
  if (!storeOrAccess && !startupFailure) {
    throw new Error("An initialized store or a startup failure is required to create the MCP server.");
  }

  const access = storeOrAccess instanceof McpStoreAccess ? storeOrAccess : undefined;
  let store = (access ? undefined : storeOrAccess) as AgentStore;
  const failureInstructions = startupFailure
    ? ` Database startup failed (${startupFailure.code}): ${startupFailure.message} All tools return this startup error until the MCP process is restarted.`
    : "";
  const instructions = `${serverInstructions} Application version: ${version}; schema version: ${schemaVersion}.${failureInstructions}`;
  const server = new McpServer({ name: "work-intelligence", version }, { instructions });
  registerAgentResources(server, language);
  const registeredStoreTools = new Map<string, RegisteredStoreTool>();
  const segmentObserver = new SegmentObserver<SeenHead>();
  const connectionId = randomUUID();

  async function resolveStore(deadline: number): Promise<StoreResolution> {
    if (access) return access.resolve(deadline);
    return startupFailure ? { failure: startupFailure } : { store };
  }

  /** `write` after the wait for another process's announced long write. */
  function save(deadline: number, write: () => unknown): Promise<unknown> {
    return store.enterWrite(() => store.withCompatibleSchema(schemaVersion, write), deadline);
  }

  function registerStoreTool<S extends z.ZodType, O extends object>(
    name: string,
    definition: StoreToolDefinition<S, O>,
  ): void {
    if (registeredStoreTools.has(name)) throw new Error(`Duplicate MCP operation: ${name}`);
    const dispatcher = dispatcherForAnnotations(definition.annotations);
    registeredStoreTools.set(name, {
      name,
      dispatcherName: dispatcher.name,
      title: definition.title,
      description: SOURCE_SUPPORT_TOOLS.has(name)
        ? `${definition.description} ${SOURCE_SUPPORT_GUIDANCE}`
        : definition.description,
      inputShape: definition.inputShape,
      schema: definition.schema,
      validationNotes: definition.validationNotes,
      annotations: { title: definition.title, ...definition.annotations },
      invoke: async (input: unknown) => {
        const deadline = performance.now() + SAVE_WAIT_MS;
        const resolved = await resolveStore(deadline);
        if ("failure" in resolved) {
          return {
            isError: true,
            ...textResult({ code: resolved.failure.code, error: resolved.failure.message }),
          };
        }
        store = resolved.store;

        const readOnly = definition.annotations.readOnlyHint === true;
        // The client name comes from the MCP initialize handshake, never from the Agent's arguments.
        const agentClient = server.server.getClientVersion()?.name;
        const own = { name, title: definition.title, inputShape: definition.inputShape };
        const describe = (finding: UnrecognizedKeys) =>
          describeUnknownArguments(finding, (key) => placeOfKey(key, own, registeredStoreTools.values()));
        const parsed: ReturnType<typeof parseReadInput<S>> =
          readOnly && !definition.pathIsSubject
            ? parseReadInput(definition.schema, definition.inputShape, input, describe)
            : parseMcpInput(definition.schema, input, describe);
        if (!parsed.success) {
          const invalidResponse = {
            isError: true,
            ...textResult({ error: definition.invalidMessage, details: flattenInputError(parsed.error) }),
          };
          if (readOnly) {
            auditRead(store, {
              tool: name,
              agentClient,
              connectionId,
              errorCode: "invalid_input",
              responseChars: countResponseChars(invalidResponse),
            });
          }
          return invalidResponse;
        }
        let projectId: string | undefined;
        const startedAt = performance.now();
        let audited = false;
        try {
          const restartStatus = getRestartStatus(buildCheckFor(definition.annotations));
          if (!readOnly && restartStatus.restartRequired) {
            return {
              isError: true,
              ...textResult({
                code: "MCP_RESTART_REQUIRED",
                error: PROCESS_TEXT.reconnectBeforeWrite[serverLanguage()](),
                server: restartStatus,
              }),
            };
          }
          // A project given by the other key becomes the operation's own; an untracked one is skipped before `run`.
          let skipped: object | undefined;
          if (parsed.pending) {
            const { key, given } = parsed.pending;
            const scope = store.resolveProjectScope(given);
            const data = parsed.data as Record<string, unknown>;
            if ("outcome" in scope) {
              skipped = { ...scope, ...definition.skippedExtra };
              delete data[key];
            } else {
              data[key] = scope[key];
            }
          }
          const inputProjectId = (parsed.data as { projectId?: unknown } | null)?.projectId;
          projectId = typeof inputProjectId === "string" ? inputProjectId : parsed.pending?.given.projectId;
          // A save is not its own start: look before recording, and only for a save of work that just finished.
          const projectRoot = (parsed.data as { projectRoot?: unknown } | null)?.projectRoot;
          const observedRoot = typeof projectRoot === "string" ? projectRoot : undefined;
          const isFinalize = name === "work_finalize_session";
          const finalizeInput = parsed.data as {
            startedAt?: unknown;
            completedAt?: unknown;
            verification?: { status?: unknown };
          };
          const startRecord =
            isFinalize && !finalizeInput.completedAt && finalizeInput.verification?.status === "in_progress";
          const segmentStart = isFinalize && observedRoot ? segmentObserver.peek(observedRoot) : undefined;
          const observedStartedAt =
            segmentStart && !finalizeInput.startedAt && !finalizeInput.completedAt ? segmentStart : undefined;
          // The Sessions this call says have just finished: one metadata update, or the updates of a backfill batch (the
          // store writes the first update of each Session and fails the later ones). Each folder is the record's own,
          // read before the write can change what it says of its checkout.
          const metadataUpdates = (
            name === "work_update_session_metadata"
              ? [parsed.data]
              : name === "work_apply_metadata_backfill"
                ? (parsed.data as { updates: unknown[] }).updates
                : []
          ) as Array<{ sessionId: string; completedAtNow?: true }>;
          const finishedNow = metadataUpdates
            .filter(
              (update, index) =>
                update.completedAtNow &&
                metadataUpdates.findIndex((other) => other.sessionId === update.sessionId) === index,
            )
            .map((update) => ({ id: update.sessionId, folder: store.sessionFolder(update.sessionId) }));
          // Git runs before the write lock is taken, never inside it; any failure only omits the observation.
          const [observedChangedFileChanges, baselineFingerprint] =
            isFinalize && !readOnly
              ? await Promise.all([
                  observeFinalizeChangedFiles(store, parsed.data as FinalizeInput, segmentStart?.head),
                  captureFinalizeBaselineFingerprint(store, parsed.data as FinalizeInput),
                ])
              : [undefined, undefined];
          const previousSaveAt = isFinalize && observedRoot ? segmentObserver.lastSaveAt(observedRoot) : undefined;
          const context = {
            agentClient,
            connectionId,
            ...(previousSaveAt ? { previousSaveAt } : {}),
            serverStatus: restartStatus,
            ...(observedStartedAt ? { observedStartedAt } : {}),
            ...(startRecord && segmentStart?.head
              ? { segmentBase: { head: segmentStart.head, observedAt: segmentStart.at } }
              : {}),
            ...(observedChangedFileChanges ? { observedChangedFileChanges } : {}),
            ...(baselineFingerprint ? { baselineFingerprint } : {}),
          };
          // A tool with no `observe` ignores the argument.
          const observed = definition.observe?.(parsed.data) as O;
          if (observedRoot && !isFinalize && opensSegment(name)) {
            const root = observedRoot;
            const { seenHead } = definition;
            segmentObserver.record(root, name, () => (seenHead ? seenHead(observed) : store.observeHeadAt(root)));
          }
          const stored = readOnly
            ? (skipped ?? (await definition.run(parsed.data, context, observed)))
            : await save(deadline, () => definition.run(parsed.data, context, observed));
          // A range the store refuses is invalid input, reported like a schema refusal (the same rule, its own clock).
          if (typeof stored === "object" && stored !== null && isCalendarRangeIssue(stored)) {
            const invalidResponse = {
              isError: true,
              ...textResult({
                error: definition.invalidMessage,
                details: { formErrors: [], fieldErrors: { [stored.field]: [stored.reason] } },
              }),
            };
            if (readOnly) {
              auditRead(store, {
                tool: name,
                agentClient,
                connectionId,
                errorCode: "invalid_input",
                responseChars: countResponseChars(invalidResponse),
              });
              audited = true;
            }
            return invalidResponse;
          }
          const finalized = stored as { outcome?: unknown; duplicate?: unknown } | null;
          // A replayed request saved nothing, so it moves no segment.
          if (observedRoot && finalized?.outcome === "finalized" && !finalized.duplicate) {
            // A backfill (completedAt) saves earlier work, so the segment stays open for the work in progress.
            if (startRecord) {
              segmentObserver.clearStart(observedRoot);
            } else if (isFinalize && !finalizeInput.completedAt) {
              segmentObserver.reset(observedRoot);
            }
          }
          const written = stored as { outcome?: unknown; updated?: Array<{ id: string }> } | null;
          for (const finished of finishedNow) {
            const saved =
              written?.outcome === "updated" || written?.updated?.some((record) => record.id === finished.id);
            if (saved && finished.folder) segmentObserver.reset(finished.folder);
          }
          // A receipt is one bounded value: what the wrappers would add (server state, matching projects) goes
          // through its shape too.
          const presented = definition.receipt
            ? undefined
            : agentForm(definition.present ? definition.present(stored, parsed.data) : stored);
          const appendsServer = definition.includeServerStatus || !definition.annotations.readOnlyHint;
          const result = definition.receipt
            ? undefined
            : withMatchingProjects(
                presented,
                observedRoot,
                (root) => store.matchingProjects(root),
                appendsServer ? restartStatus : undefined,
              );
          const durationMs = performance.now() - startedAt;
          const output = definition.receipt
            ? definition.receipt(stored, parsed.data, {
                server: restartStatus,
                matchingProjects: matchingProjectCount(stored, observedRoot, (root) => store.matchingProjects(root)),
              })
            : appendsServer
              ? withServerRestartStatus(result, restartStatus)
              : result;
          const response = definition.sessionResult ? sessionTextResult(output) : textResult(output);
          if (readOnly) {
            auditRead(store, {
              tool: name,
              agentClient,
              connectionId,
              result,
              projectId,
              durationMs,
              responseChars: countResponseChars(response),
            });
            audited = true;
          }
          return response;
        } catch (cause) {
          const error = store.explainFailure(cause);
          const failure = failureResponse(error);
          // A failure after the read was audited must not add a second row.
          if (readOnly && !audited) {
            auditRead(store, {
              tool: name,
              agentClient,
              connectionId,
              projectId,
              durationMs: performance.now() - startedAt,
              errorCode: readErrorCode(error),
              responseChars: failure ? countResponseChars(failure) : undefined,
            });
          }
          if (!failure) {
            throw error;
          }
          return failure;
        }
      },
    });
  }

  registerStoreTool("work_get_project_status", {
    title: "Get project recording status",
    description:
      "Return whether a workspace root is tracked, paused, ignored, or unregistered in Work Intelligence, plus MCP build status. Use it only when you do not need context, e.g. a quick check; work_get_context with projectRoot already returns tracking status (projectStatus, tracked), clock, and server state, so do not call both. Only tracked projects are recorded. The result includes clock (serverTime, timeZone, utcOffset): take the current time from it, never from your own estimate. Only server.restartRequired stops operations; server.updateAvailable permits normal reads and writes with one reminder at closing. This is read-only and cannot change recording status; only the user can do that in the Web UI. Any operation refused because its projectRoot is unregistered may add matchingProjects: up to 5 tracked or paused projects (name, rootPath, status only) whose folder or project name equals the path's folder name, or whose root contains the path or sits inside it. Ask the user whether one is meant; never read or write through it on your own.",
    inputShape: projectStatusQuerySchema.shape,
    pathIsSubject: true,
    schema: projectStatusQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid project status query.",
    includeServerStatus: true,
    run: (input) => store.getProjectStatus(input.projectRoot),
  });

  registerStoreTool("work_finalize_session", {
    title: "Finalize a work session",
    description:
      "Finalize after execution, verification and closing. in_progress is a start record; the same idempotencyKey completes it." +
      WRITE_NOTES_CONTRACT +
      " " +
      privateSelectionContract +
      " Sensitive values are masked. finalized wrote the Session (duplicate: already stored); rejected, idempotency_conflict (cause content_differs: sessionId is done with other content, use an update tool; unconfirmed: nothing kept to compare: read it, add what it lacks; key_held_elsewhere: a new key) and skipped (untracked project) wrote nothing. matchingProjects: projects possibly meant (work_get_project_status): ask the user, never switch yourself. idOmitted, sessionIdOmitted: id over 64 characters (work_list_sessions). changedFilesDiffer: see work_get_session. Lists (omitted: not shown, partial: incomplete): continued, related, knowledgeToReview, unreportedKnowledge, nextStepsFlags (transient-looking), originUnsaid and placesAllChanged: answer the question. Read a pointer's source (work_get_session) and item (work_list_outstanding_items) before work_resolve_outstanding_items; possiblyDone: verify first; possibleDuplicateOf: a nextSteps index; Knowledge still true: work_update_knowledge confirm: true; used Knowledge: work_update_session_metadata appliedKnowledgeIds/contradictedKnowledgeIds. " +
      FINALIZE_RECEIPT_GUIDE +
      " " +
      workRecordContract(language),
    inputShape: mcpFinalizeSessionInputSchema.shape,
    schema: mcpFinalizeSessionInputSchema,
    validationNotes: [
      "A changedFileChanges entry with status=renamed must include previousPath.",
      "Timestamps with offsets are normalized to UTC; future values are rejected. A start record's later start is dropped with a warning.",
    ],
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid finalize payload.",
    sessionResult: true,
    observe: (input) => store.observeFinalize(input),
    run: (input, context, observed) => store.finalizeSession(input, context, observed),
    receipt: (result, input, around) =>
      toFinalizeReceipt(input, result as ReturnType<AgentStore["finalizeSession"]>, around),
  });

  registerStoreTool("work_get_session", {
    title: "Get one work session",
    description:
      "Return one tracked Session with its five-section workSummary, decision provenance and review state, changed files, verification, events, evidence, and linked Knowledge. Raw handoff snapshot content is omitted (only its length is returned) unless includeRawSnapshots is true. Prefer view=handoff (summary, workSummary, verification, decisions, links, and session.files: one entry per changed path with its status, sources, and references) or view=completion; fixed select fields return only the requested families. Omit view only when you need raw changedFilesProvenance/changedFileChanges, events, evidence, or Knowledge. Projection v1 identifies included and unavailable fields; lifecycle and void state always remain. Without view/select the full legacy result is unchanged. Partial reads never replace complete relevant source evidence. No view bounds the whole answer; select only the families you need. Every body carries session.revision; to re-read a Session whose body is still in your context, pass it as knownRevision: outcome session_unchanged (id, projectId, title, revision, voided) means reuse what you hold. Sessions of non-tracked projects are skipped quietly.",
    inputShape: sessionDetailQuerySchemaBase.shape,
    schema: sessionDetailQuerySchema,
    annotations: READ_ONLY,
    validationNotes: [
      "view and select are mutually exclusive. select contains 1–19 distinct fixed fields; unknown fields and parent paths are rejected.",
      "workSummary.decisions includes decisions provenance; session.verification includes verificationHistory. includedFields uses canonical order. Selected missing historical values are unavailableFields, never assumed passed or empty.",
      "includeRawSnapshots=true in projection requires select to include rawSnapshots. Presets omit raw. Omitted fields were not read; obtain all relevant evidence before acting on a source.",
      "knownRevision is 16 base64url characters. revision hashes the full detail without raw content or the project record (also on view/select reads), so any change it shows, including derived Knowledge trust and linked Sessions, yields a new revision. view/select/includeRawSnapshots apply only to a returned body; not_found and skipped are unchanged.",
    ],
    invalidMessage: "Invalid session query.",
    run: (input) => store.getSessionDetailForAgent(input),
  });

  registerStoreTool("work_list_outstanding_cleanup_requests", {
    title: "List outstanding cleanup requests",
    description:
      "Read Web-created cleanup requests for tracked projects, newest first, optionally of one status. Each page is filled up to the answer's size (about 24,000 characters), so its request count varies; limit caps it lower. Every request that stays listed comes exactly once; the first page gives total. projectRoot or projectId (not both; policy-gated) scopes the read to one project, named once as project { id, name } instead of on every request. Process pending requests with work_get_outstanding_cleanup_context, not historical item status updates. Non-tracked scopes skip quietly. " +
      elsewhereRequestContract,
    inputShape: mcpOutstandingCleanupRequestQuerySchemaBase.shape,
    schema: mcpOutstandingCleanupRequestQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid outstanding cleanup request query.",
    run: (input) => {
      const scoped = input.projectRoot !== undefined || input.projectId !== undefined;
      const { budget, row } = fittedBudget({
        capacity: AGENT_ANSWER_CHARACTERS,
        ...firstPageTotalFrames(input.cursor, (frame: ListFrame) =>
          answerFrameLength(
            cleanupRequestsAnswer({
              outcome: "outstanding_cleanup_requests",
              ...(frame.project ? { project: frame.project } : {}),
              items: [],
              completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.cleanupRequests),
              ...totalField(frame.total),
            }),
          ),
        ),
        row: (request: OutstandingCleanupRequest) => agentCleanupRequest(request, scoped),
        form: TEXT_ROW,
      });
      const result = store.listOutstandingCleanupRequestsForAgent({
        ...input,
        limit: input.limit ?? CLEANUP_REQUESTS_PAGE_LIMIT,
        budget,
      });
      if (result.outcome !== "outstanding_cleanup_requests") return result;
      return fitAnswer(cleanupRequestsAnswer({ ...result, items: result.items.map(row) }), ["items"]);
    },
  });

  registerStoreTool("work_request_outstanding_cleanup", {
    title: "Request outstanding cleanup",
    description:
      `Only when the user asks to ${QUOTED_TEXT.cleanupAsk[language]()} for this tracked project; never on your own initiative. Creates the Web UI's fixed-snapshot request, or returns the open one (outstanding_cleanup_request_active); idempotencyKey is optional; not_needed when nothing is pending. Request only: it changes no item; the verdicts you submit afterwards apply directly. ` +
      outstandingCleanupContract,
    inputShape: requestOutstandingCleanupInputSchema.shape,
    schema: requestOutstandingCleanupInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid outstanding cleanup request.",
    run: (input) => store.requestOutstandingCleanup(input),
    receipt: (result, _input, around) =>
      toCleanupRequestReceipt(result as ReturnType<AgentStore["requestOutstandingCleanup"]>, around),
  });

  registerStoreTool("work_get_outstanding_cleanup_context", {
    title: "Read outstanding cleanup evidence context",
    description:
      "Read a tracked request's fixed pending-item snapshot (pass requestId, or projectRoot for the project's open request, else its newest one if in progress elsewhere; request_not_open tells why it cannot be worked, no_open_request that neither exists), then the later nonvoided finalized Session pointers that can be its evidence. Each page is filled up to the answer's size (about 24,000 characters), items in snapshot order first, then Sessions newest first, so its counts vary. Every snapshot item comes exactly once; the Sessions are a live list read as of each page. They hold Sessions completed/created no later than requestedAt and after the earliest item's source, so they may be newer than only some items; validate each item's actual source date. The first page (no cursor) also carries completedAfterRequest { total, sessions } (at most 10 newest, only id, title and completedAt): Sessions completed after the request, which are valid evidence too but are not in the paged list; read them with work_get_session before citing one. truncated fields expose shortened text; read full source Sessions with work_get_session. Stale items stay identifiable and must not get guessed proposals; an examined item without a verdict may still get one later when the evidence is there. This read never claims or changes a request. " +
      outstandingCleanupContract,
    inputShape: outstandingCleanupContextQuerySchemaBase.shape,
    schema: outstandingCleanupContextQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid outstanding cleanup context query.",
    run: (input) => {
      const result = store.getOutstandingCleanupContextForAgent(input);
      if (result.outcome === "outstanding_cleanup_context") {
        return contextAnswer(markWideIds(result), ["items", "sessions"]);
      }
      return result.outcome === "request_not_open"
        ? fitAnswer({ ...result, request: markedCleanupRequest(result.request) }, [])
        : result;
    },
  });

  registerStoreTool("work_submit_outstanding_cleanup_proposals", {
    title: "Submit outstanding cleanup verdicts",
    description:
      'Submit up to 100 examined snapshot item IDs with a subset of verdicts; each verdict is { itemId, status, reason, evidenceSessionIds } and the field is `status` (completed/not_needed/acknowledged), not `verdict`. completed and not_needed need a reason and 1–10 supporting later Session IDs, acknowledged (a scope exclusion or known limitation with no later action; stored as not_needed) needs only a reason. They apply directly: each verdict changes the item status and writes an Agent-sourced audit event linked to the request; the user can reopen items in Web. Same idempotency key and normalized payload replays; differing payload conflicts, and so does an item that already has a verdict or an examined item resubmitted without one; an item examined earlier without a verdict can get its verdict now, while the request is pending. Only pending requests accept new pages. Evidence and item/source eligibility are rechecked atomically: one ineligible verdict rejects the whole submission. A rejection names what you sent by 0-based position: positions (examinedItemIds or proposals), and for invalid_evidence evidenceIssues, code → "proposal.citation" (not_found_or_other_project, voided, not_finalized, not_completed, not_later_than_source, completed_in_future). ' +
      outstandingCleanupContract,
    inputShape: submitOutstandingCleanupProposalsInputSchema.shape,
    schema: submitOutstandingCleanupProposalsInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    validationNotes: [
      "Examined and evidence IDs must be distinct; proposal item IDs form a unique subset of examined IDs. Evidence sources must belong to this request's tracked project, be finalized, completed, nonvoided and strictly later than each item's source, and not completed in the future; a Session completed after requestedAt qualifies. acknowledged verdicts may omit evidence. Same-key payload conflicts reject without writes.",
    ],
    invalidMessage: "Invalid outstanding cleanup proposals.",
    run: (input) => store.submitOutstandingCleanupProposals(input),
    receipt: (result, input, around) =>
      toCleanupProposalsReceipt(input, result as ReturnType<AgentStore["submitOutstandingCleanupProposals"]>, around),
  });

  registerStoreTool("work_request_agent_review", {
    title: "Request Agent review",
    description:
      "Only when the user explicitly asks you to review this tracked project's pending Agent decisions, Knowledge candidates and active Knowledge in doubt; never on your own initiative. Creates the Web UI's snapshot request, or returns the open one (duplicate: true); agent_review_not_needed when nothing is pending; agent_review_unchecked when nothing could be placed but Knowledge that later work put in doubt could not be told in full (not nothing to review: tell the user unchecked.reason). remaining/request.omittedCount count only the 500-item cap's leftovers, for another request; unchecked (also on a created request) is never in them; follow unchecked.reason. It gives no verdict. " +
      agentReviewContract(language),
    inputShape: requestAgentReviewInputSchema.shape,
    schema: requestAgentReviewInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid Agent review request.",
    run: (input) => store.requestAgentReview(input),
    receipt: (result, _input, around) =>
      toReviewRequestReceipt(result as ReturnType<AgentStore["requestAgentReview"]>, around),
  });

  registerStoreTool("work_get_agent_review_context", {
    title: "Get Agent review context",
    description:
      "Start processing an Agent review request (projectRoot's open one, else its newest if elsewhere; or requestId) and return one page of its snapshot items, filled up to the answer's size (about 24,000 characters): decisions, Knowledge candidates and Knowledge in doubt (decisions and candidates carry sourceSessionId, resolved in the page's sessions list, each Session excerpt once; Knowledge: doubt and laterSessions), state and overlaps. The first page (no cursor) also carries existingKnowledge (titles grouped by status and kind, at most 12,000 characters). Every snapshot item comes exactly once. A completeness that names the candidates.overlap window means the overlaps left records uncompared. When the database is busy, call once again as is. " +
      agentReviewContract(language),
    inputShape: agentReviewContextQuerySchemaBase.shape,
    schema: agentReviewContextQuerySchema,
    validationNotes: ["At least one of requestId or projectRoot is required; both may be supplied."],
    annotations: ADDITIVE_IDEMPOTENT,
    paged: true,
    invalidMessage: "Invalid Agent review context query.",
    run: (input, { serverStatus: server }) => {
      const result = store.getAgentReviewContext({
        ...input,
        budget: {
          capacity: AGENT_ANSWER_CHARACTERS,
          // The dispatcher appends the runtime status to the answer, so the budget counts it beside F.
          frame: (frame) => answerFrameLength(frame) + addedLength({ server }),
          weigh: itemWeight,
          fit: (item, room) => fitRow(item, room, REVIEW_ROW),
        },
      });
      return result.outcome === "agent_review_context"
        ? contextAnswer(result, ["items", "sessions", "existingKnowledge"], addedLength({ server }))
        : result;
    },
  });

  registerStoreTool("work_submit_agent_review_verdicts", {
    title: "Submit Agent review verdicts",
    description:
      "Submit up to 50 evidence-based verdicts for a request's snapshot items; they apply directly, changing the review state of existing decisions, candidates and Knowledge (promote, accept and supersede create Knowledge; archive and supersede archive it), and the previous state stays in audit history. The receipt names a verdict by its 0-based position: results, knowledgeOutcome, knowledgeReason and warnings (convention_withdrawn: tell the user) are code → positions, knowledgeIds is position → created Knowledge. A replay (duplicate: true) returns the first result, without redactions. Refused as index_behind, nothing is stored: resend the same verdicts and key later. " +
      agentReviewContract(language),
    inputShape: submitAgentReviewVerdictsInputSchemaBase.shape,
    schema: submitAgentReviewVerdictsInputSchema,
    validationNotes: [
      "Each item appears once. Provide verdicts, or set complete to true. A decision verdict promote requires knowledge and knowledge is only allowed with promote; candidate edits are only allowed with accept. A Knowledge verdict supersede requires knowledge (title and body) and knowledge is only allowed with supersede.",
    ],
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid Agent review verdicts.",
    run: (input) => store.submitAgentReviewVerdicts(input),
    receipt: (result, input, around) =>
      toAgentReviewVerdictsReceipt(input, result as ReturnType<AgentStore["submitAgentReviewVerdicts"]>, around),
  });

  registerStoreTool("work_list_sessions", {
    title: "List work sessions",
    description:
      "List finalized tracked-project Session digests, newest first, with optional keyword (q), inclusive from/to calendar dates in the server's local time zone, a projectRoot or projectId scope, voided (exclude by default, include, or only), openItems (only: the Sessions with a nextSteps item still pending), and commitSha (a full sha or an unambiguous prefix of at least 7 hex characters; the recorded sha is the HEAD seen at finalize, which can be the commit before the work was committed; an ambiguous prefix returns ambiguous_commit_sha). Each digest has a truncated summary, verification status, changed-file count, and up to three nextSteps items currently marked pending; it omits changed-file paths, events, evidence, and full workSummary. Each page is filled up to the answer's size (about 24,000 characters), so its digest count varies; limit caps it lower. A q search examines at most 2,000 Sessions a page, so a page can hold fewer than asked, even none, and still have a nextCursor. The first page gives total. This is display order: a Session finalized again while you page can move, so it may appear twice or not at all. A projectRoot or projectId scope names the project once as project { id, name } instead of on every digest. Read one full record with work_get_session. Non-tracked scopes skip quietly.",
    inputShape: mcpListSessionsInputSchemaBase.shape,
    schema: mcpListSessionsInputSchema,
    validationNotes: [
      "When both from and to are supplied, to must be on or after from (inclusive YYYY-MM-DD calendar dates in server time zone).",
    ],
    annotations: READ_ONLY,
    invalidMessage: "Invalid session list query.",
    run: (input) => {
      const scoped = input.projectRoot !== undefined || input.projectId !== undefined;
      const digests = new Map<string, AgentSessionDigest>();
      const { budget, row } = fittedBudget({
        capacity: AGENT_ANSWER_CHARACTERS,
        ...firstPageTotalFrames(input.cursor, (frame: SessionListFrame & { total?: number }) =>
          answerFrameLength(
            sessionsAnswer({
              outcome: "sessions",
              ...(frame.project ? { project: frame.project } : {}),
              items: [],
              completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.sessionsList, frame.windows),
              ...totalField(frame.total),
              warnings: frame.warnings,
            }),
          ),
        ),
        row: (digest: SessionDigest) => agentSessionDigest(digest, scoped),
        form: TEXT_ROW,
      });
      const result = store.listSessionsForAgent({
        ...input,
        limit: input.limit ?? SESSION_DIGESTS_PAGE_LIMIT,
        budget: {
          ...budget,
          // A lower bound of the digest: the page's open items are read once (`exact`), so this leaves them out. One that
          // is whole with the widest open items is whole with any; the size of any other is known only once they are read.
          weigh: (session) => {
            const widest = row(toSessionDigest(session, WIDEST_OPEN_ITEMS));
            return widest.textTruncated ? 0 : itemWeight({ ...widest, openItems: [] });
          },
          exact: (sessions) => {
            const pending = store.pendingOutstandingItemsForSessions(sessions.map((session) => session.id));
            return toSessionDigests(sessions, pending).map((stored) => {
              const agentDigest = row(stored);
              digests.set(stored.id, agentDigest);
              return itemWeight(agentDigest);
            });
          },
        },
      });
      if (result.outcome !== "sessions") return result;
      const items = result.items.map((session) => digests.get(session.id)!);
      return fitAnswer(sessionsAnswer({ ...result, items }), ["items"]);
    },
  });

  registerStoreTool("work_list_decisions", {
    title: "List recorded decisions",
    description:
      "List the decisions tracked Sessions recorded, newest Session first, each with its own words (text), origin (user_requested: the user decided it; agent_autonomous: an Agent did; unspecified: not recorded), reviewStatus, and the id, title and completedAt of its Session. Use it for what the user decided (origin user_requested) instead of reading Sessions one by one. The first page gives total, and unspecifiedOriginCount: decisions the other filters match whose origin nobody recorded. Some of those may be the user's, so when it is above 0 say so, or read them with origin unspecified. For what the user decided and is not done yet, add followUp open. followUp.state is the largest of what the decision left as it stands now: open (an item is pending; left names it), unknown (nobody said what is left, or an item cannot be traced; never read it as done), rule (it governs later work; nothing else is left), not_needed or done. selfReported: only the Agent that recorded it says it is done, and no later work confirms it. sourceState verification_failed: a Session the answer rests on failed its verification; check before you rely on it. With origin user_requested the first page gives followUpCounts for every state, doneSelfReported being the part of done that is only self-reported; when unknown is above 0 say so. sessionOpenItemCount counts the whole Session's pending items, whichever decision they belong to. q: every word must be in the decision's text. from/to: inclusive dates of the Session's completion, server time zone. projectRoot or projectId scopes the list to one project, named once at the top. Each page is filled up to the answer's size (about 24,000 characters); limit caps it lower. A cursor continues only the same filters. Decisions rewritten out of their Session and voided Sessions are left out.",
    inputShape: mcpListDecisionsInputSchemaBase.shape,
    schema: mcpListDecisionsInputSchema,
    validationNotes: ["When both from and to are supplied, to must be on or after from."],
    annotations: READ_ONLY,
    invalidMessage: "Invalid decision list query.",
    run: (input) => listDecisions(store, input),
  });

  registerStoreTool("work_list_outstanding_items", {
    title: "List outstanding work items",
    description:
      'List source-linked nextSteps items from tracked Sessions in arrival order, oldest first. They are follow-ups a Session left, not decisions: for what the user decided, carried out or not, read work_list_decisions, since a decision often has no item here. status defaults to pending and may select completed or not_needed. Each page is filled up to the answer\'s size (about 24,000 characters), so its item count varies; limit caps it lower. q keeps the items with every word ("a phrase" counts as one word) in the text or in sourceSessionTitle. Every item that stays in the list is listed exactly once, even while you close items between pages, and items added meanwhile appear at the end. total (the exact count) comes with the first page only. With projectRoot, the project appears once as project { id, name } instead of on every item. text is up to 4,000 characters (textTruncated when cut; storage keeps the whole text). This is read-only; update status in the Web UI, and only resolve pending items you verified as completed by passing their ids to work_finalize_session. A projectRoot is policy-gated before reading; untracked projects are skipped quietly.',
    inputShape: mcpOutstandingItemListQuerySchema.shape,
    schema: mcpOutstandingItemListQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid outstanding item query.",
    run: (input) => {
      const projectAtTop = input.projectRoot !== undefined;
      const { status } = input;
      const frame = ({ project, total, warnings }: OutstandingItemFrame) =>
        listFrameLength("outstanding_items", KEYSET_CURSOR_SHAPES.outstandingIds, {
          ...(projectAtTop && project ? { project } : {}),
          ...(total === undefined ? {} : { total }),
        }) +
        addedLength({ status, warnings }) +
        // The dictionary's braces: each entry counts the separator before it, which the first one does not take.
        addedLength({ sessions: {} }) -
        1;
      // A row is fitted as the item with its own Session's entry, which is never narrower than the two apart: so the
      // first row of a page fits with its dictionary, however wide the Session's title is. The entry's id is a text of
      // the row too: an imported id too wide to show is cut as the item's `sourceSessionId` is, and so is its key.
      const { budget, row } = fittedBudget({
        capacity: AGENT_ANSWER_CHARACTERS,
        frame,
        // Only the first page has a total; its widest is counted on every page, so a row has the same room on each.
        rowFrame: (framed) => frame({ ...framed, total: WIDEST_INTEGER }),
        row: ({ item, checkout }: { item: OutstandingItem; checkout: SessionSource }) => ({
          ...agentOutstandingItem(item),
          session: { id: item.sourceSessionId, ...agentOutstandingSession(item, projectAtTop, checkout) },
        }),
        form: TEXT_ROW,
      });
      const parts = (stored: OutstandingItem, checkout: SessionSource) => {
        const { session, ...item } = row({ item: stored, checkout });
        const { id, ...entry } = session;
        return { item, dictionary: { [id]: entry } };
      };
      const sources = store.sessionSources();
      // Every row of a page with its Session's source, which the page reads once.
      const partsOf = (page: readonly OutstandingItem[]) => {
        const checkouts = sources.of(page.map((stored) => stored.sourceSessionId));
        return page.map((stored) => ({ stored, ...parts(stored, checkouts.get(stored.sourceSessionId)!) }));
      };
      const result = store.walkOutstandingItems({
        ...input,
        budget: {
          ...budget,
          // A lower bound of a row: without the dictionary entry, which only a Session's first item of a page brings, and
          // cut as beside the widest source, which is known only once the page is read.
          weigh: (stored) => itemWeight(parts(stored, WIDEST_SOURCE).item),
          exact: (items) => {
            const seen = new Set<string>();
            return partsOf(items).map(({ stored, item, dictionary }) => {
              const entry = seen.has(stored.sourceSessionId) ? 0 : addedLength(dictionary);
              seen.add(stored.sourceSessionId);
              return itemWeight(item) + entry;
            });
          },
        },
      });
      if (result.outcome !== "outstanding_items") return result;
      const { outcome, project, items, completeness, total, warnings } = result;
      // The first item of each Session gives the page's entry, as `exact` counted it.
      const entries = new Map<string, ReturnType<typeof parts>["dictionary"]>();
      const shown = partsOf(items).map(({ stored, item, dictionary }) => {
        if (!entries.has(stored.sourceSessionId)) entries.set(stored.sourceSessionId, dictionary);
        return item;
      });
      const answer = {
        outcome,
        status,
        ...(projectAtTop && project ? { project } : {}),
        // Built from entries, not assigned: an imported Session may be named `__proto__`.
        sessions: Object.fromEntries([...entries.values()].flatMap((entry) => Object.entries(entry))),
        items: shown,
        completeness,
        ...(total === undefined ? {} : { total }),
        warnings,
      };
      return fitAnswer(answer, ["sessions", "items"]);
    },
  });

  registerStoreTool("work_resolve_outstanding_items", {
    title: "Close verified outstanding items",
    description:
      "Right after work_finalize_session, close pending items that this Session's own work directly verified: resolvedOutstandingItemIds become completed, supersededOutstandingItemIds become not_needed (they need this Session's nextSteps to be non-empty, unless they are its own that the user added), both audited with sessionId as the actor. Use it for items listed in the finalize receipt's continued or related (possiblyDone: true means the item names an issue or version this Session also names: verify it first), or in the context, that you verified yourself, and for this Session's own nextSteps that its later work finished. It only changes a pending item in the same project whose source Session is nonvoided and not held by a cleanup request (held_by_cleanup: submit the verdict through the request in cleanupRequestIds with work_submit_outstanding_cleanup_proposals), and whose source is either this Session itself (in supersededOutstandingItemIds only those the user added or opened again: its others you close by leaving them off nextSteps) or completed earlier than this Session; anything else is left as it was, in unchanged: for each list you sent, code → 0-based positions in it. An id in both lists changes nothing. Repeating a call counts alreadyApplied: what this Session closed and is still so. reopened: this Session closed it and the user opened it again, so ask them; already_completed and already_not_needed are the state it has. It never closes uncertain items, never bypasses cleanup review, and cannot reopen items; ranking or wording similarity is not evidence. Untracked projects are skipped quietly. " +
      outstandingClosingContract,
    inputShape: resolveOutstandingItemsInputSchemaBase.shape,
    schema: resolveOutstandingItemsInputSchema,
    validationNotes: [
      "At least one of resolvedOutstandingItemIds or supersededOutstandingItemIds must be non-empty; each list has at most 200 distinct ids.",
    ],
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid outstanding item resolution payload.",
    run: (input) => store.resolveOutstandingItems(input),
    receipt: (result, input, around) =>
      toOutstandingItemsReceipt(input, result as ReturnType<AgentStore["resolveOutstandingItems"]>, around),
  });

  registerStoreTool("work_recall", {
    title: "Recall related work",
    description:
      'Ranked recall across tracked-project Sessions (title, summary, five-section workSummary, verification gaps, changed files, branch, events, and raw handoff sections) and active Knowledge. Use it before starting a task (describe the task in q and pass the files you will change as paths), when an error appears (pass the error message), or when the user asks about past work. Multi-word and Chinese queries are supported; words are matched independently and records containing more of them rank higher. Structured Session fields (title, summary, and workSummary) carry more weight than raw handoff text. Raw section content is normalized and hashed per project; only the earliest Session reference keeps full raw weight and later duplicates are downweighted. This helps completed implementation records rank ahead of repeated old planning excerpts while keeping raw-only answers searchable. A Session that continues an earlier hit and scores at least 30% of it is placed directly above that hit, so the latest state of a chain comes first and the earlier record follows. For ranking, query words found only in raw handoff text count half; raw-only answers are still returned, just lower. paths match changed files, Knowledge references, and (for Knowledge) appliesTo by path suffix (absolute, project-prefixed, or relative). Returns confidence, knowledgeConfidence, and ranked hits with id, type, title, matchedIn (up to 4 fields), matchedVia "synonym" when only a built-in synonym matched (weaker), raw section heading, an excerpt capped at 110 characters, and score; truncated excerpts are marked. matchedIn verificationGaps: that Session did NOT verify the matched words. confidence is "none" when no hit has meaningful query coverage or a path match, "low" for weak partial matches or matches found only in raw handoff text, and "high" when a hit matches most of the query in its title, summary, workSummary, or Knowledge, or matches a path. When confidence is "none", hits is empty and you must not use the result as evidence; rephrase the query or try a path. "high" and "low" only measure how much of the query wording a hit matches, not whether it answers the question: a question no record answers can still be "high", and a correct answer is often "low". knowledgeConfidence is the same rule over Knowledge hits alone; "none" does not mean no Knowledge applies: repeat with the files you will change as paths. Read the full record before citing it. Raw section headings are capped at 24 characters. Hits carry no links: read the links of a Session with work_get_session, whose links page continues with linksCursor. With projectRoot, the project appears once as project { id, name } and hits omit projectId and projectName. Read full records with work_get_session or work_search_knowledge and cite the sessionId or knowledgeId you rely on. termHits lists words that matched nothing so you can rephrase; termHitsTruncated: true means words past the first 32 terms were not searched. types keeps only Sessions or Knowledge; omitted counts, per type, the matches past limit. When the user names a time ("last week", "in June", "yesterday"), pass from and/or to as calendar dates in the server time zone (get today from work_get_project_status clock); Sessions are dated by completion and Knowledge by its last update. A projectRoot scope is policy-gated first. completeness pending rebuilding or newer_version: the index was not read, so no hits says nothing.',
    inputShape: recallQuerySchemaBase.shape,
    schema: recallQuerySchema,
    validationNotes: [
      "At least one of q or a non-empty paths array is required; both may be supplied.",
      "When both from and to are supplied, to must be on or after from (inclusive YYYY-MM-DD calendar dates in server time zone).",
    ],
    annotations: READ_ONLY,
    invalidMessage: "Invalid recall query.",
    run: (input) => {
      const result = store.recall(input);
      if (result.outcome !== "recall") return result;
      const sources = store.sessionSources().of(result.hits.filter(isSessionHit).map((hit) => hit.id));
      const hits = result.hits.map((hit) => ({
        ...hit,
        matchedIn: hit.matchedIn.slice(0, RECALL_MATCHED_IN_LIMIT),
        ...(hit.section ? { section: truncateText(hit.section, 24) } : {}),
        ...(isSessionHit(hit) ? { checkout: sources.get(hit.id)! } : {}),
      }));
      if (!input.projectRoot || !result.project) return { ...result, hits };
      return {
        outcome: result.outcome,
        project: shownProject({ id: result.project.id, name: result.project.name }),
        confidence: result.confidence,
        knowledgeConfidence: result.knowledgeConfidence,
        hits: hits.map(withoutProjectFields),
        ...(result.omitted ? { omitted: result.omitted } : {}),
        ...(result.termHits ? { termHits: result.termHits } : {}),
        ...(result.termHitsTruncated ? { termHitsTruncated: result.termHitsTruncated } : {}),
        completeness: result.completeness,
      };
    },
  });

  registerStoreTool("work_search", {
    title: "Search work history",
    description:
      'Search finalized work sessions with the same ranked engine as work_recall, Sessions only (up to 20 compact hits with id, title, date, matchedIn, matchedVia, optional raw section heading, excerpt capped at 110 characters, and verificationStatus; truncated excerpts are marked). matchedIn verificationGaps: that Session did NOT verify the matched words. Structured Session fields carry more weight than raw handoff text; repeated raw planning excerpts after the earliest project reference are downweighted. Returns { outcome: "search", confidence, hits, omitted?, termHits?, termHitsTruncated?, completeness? }. matchedVia "synonym" marks a synonym-only (weaker) hit. confidence is "none" when no hit has meaningful query coverage, "low" for weak partial matches or matches found only in raw handoff text, and "high" when a hit matches most of the query in its title, summary, or workSummary. When confidence is "none", hits is empty and you must not use the result as evidence; rephrase the query. "high" and "low" only measure wording overlap, not whether a hit answers the question; read the Session before citing it. When title is the strongest match and the Session summary also matches a query term, the excerpt uses the summary to keep answer context. A project-scoped result omits repeated project identifiers. Prefer work_recall, which also returns Knowledge and accepts paths. Read the full record with work_get_session. Pass from and/or to (YYYY-MM-DD, server time zone) when the user names a time such as last week or June. Search is limited to tracked projects, and a projectRoot query is policy-gated before any project-scoped access. completeness: see work_recall.',
    inputShape: searchQuerySchemaBase.shape,
    schema: searchQuerySchema,
    validationNotes: [
      "When both from and to are supplied, to must be on or after from (inclusive YYYY-MM-DD calendar dates in server time zone).",
    ],
    annotations: READ_ONLY,
    invalidMessage: "Invalid search query.",
    run: (input) => {
      const result = store.searchForAgent(input.q, input.projectRoot, { from: input.from, to: input.to });
      if (result.outcome !== "search") return result;
      const queryTerms = input.q.toLocaleLowerCase().match(/[\p{L}\p{M}\p{N}_-]+/gu) ?? [];
      const hits = result.hits.map(({ session, matchedIn, matchedVia, section, excerpt }) => {
        const summary = session.summary.toLocaleLowerCase();
        const excerptSource =
          matchedIn === "title" && queryTerms.some((term) => summary.includes(term)) ? session.summary : excerpt;
        const compactExcerpt = compactSearchExcerpt(excerptSource, queryTerms, 110);
        return {
          id: session.id,
          ...(!input.projectRoot
            ? withShownProjectName({
                projectId: session.projectId,
                ...(session.projectName ? { projectName: session.projectName } : {}),
              })
            : {}),
          title: session.title,
          date: session.completedAt,
          ...(matchedIn ? { matchedIn } : {}),
          ...(matchedVia ? { matchedVia } : {}),
          ...(section ? { section: truncateText(section, 80) } : {}),
          excerpt: compactExcerpt.text,
          ...(compactExcerpt.truncated ? { truncated: true } : {}),
          verificationStatus: session.verificationStatus,
          ...(session.partiallyVerified ? { partiallyVerified: true } : {}),
          checkout: sessionSource(session.checkout),
        };
      });
      return {
        outcome: result.outcome,
        confidence: result.confidence,
        hits,
        ...(result.omitted ? { omitted: result.omitted } : {}),
        ...(result.termHits ? { termHits: result.termHits } : {}),
        ...(result.termHitsTruncated ? { termHitsTruncated: result.termHitsTruncated } : {}),
        completeness: result.completeness,
      };
    },
  });

  registerStoreTool("work_get_context", {
    title: "Get work context",
    description:
      'Return recent tracked-project digests, metadataFollowUps counts, pending Agent requests, server clock and MCP build status. pendingRequests.knowledgePages lists at most 10 pages to update, morePagesWaiting: the rest; knowledgePagesCompleteness: still being organised, not none. pendingOutstandingItems lists at most 5 pending nextSteps items (source Session id, text capped at 500 characters) with counts; work_list_outstanding_items walks the complete list by cursor. Pass task and/or paths for task-first relevant Knowledge, decisions, Sessions with open items, hotspots and matching Knowledge-page sections. Pass the files you plan to change as paths at the start, and again (or use work_get_file_history) when more become known: Knowledge scoped to files (appliesTo) is matched by paths; without paths, only Knowledge covering files similar Sessions changed is offered as inferred supplements (not evidence). conventions (at most 5: id, title) are user-confirmed: read them with work_get_knowledge_history (view current) before planning. relevant.outstandingItems holds at most 5 ranked pointers (text up to 240 characters) with counts. linkedSessionIds (Sessions you will link) adds relevant.continuedOutstandingItems, their pending items. relevant.confidence is "none", "low" or "high" by how well results match query or paths; when "none", relevant.knowledge and relevant.sessions are empty and no evidence. relevant.knowledgeConfidence rates Knowledge alone; "none" does not mean none applies. The answer is size-capped: check omitted, whose readWith names the read tool (as work_get_session; reading-records guide). position: the checkout projectRoot is in now (main, linked:<name>, none; unconfirmed, why in gitOmitted, is not main), its branch and head. A Session checkout: where it was made, not where you are; unknown: not observed. With projectRoot this is the tracking check: a tracked project returns tracked: true; any other root only outcome "skipped", tracked: false and reason (an unregistered root may add matchingProjects).',
    inputShape: contextQuerySchema.shape,
    schema: contextQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid context query.",
    includeServerStatus: true,
    skippedExtra: { tracked: false },
    observe: ({ projectRoot }) => ({ start: projectRoot === undefined ? undefined : store.observeStart(projectRoot) }),
    seenHead: ({ start }) => start?.head,
    run: ({ projectRoot, task, paths, linkedSessionIds }, _context, { start }) =>
      store.getContextForAgent(projectRoot, { task, paths, linkedSessionIds }, start),
  });

  registerStoreTool("work_get_file_history", {
    title: "Get the history of a file",
    description:
      "Before editing a file, read what happened to it: for 1–3 repository-relative paths of a tracked project, every non-voided Session whose recorded changedFiles or rename list contain the path (nothing inferred). match is key (default: letter case and Unicode composition ignored; with no record of the path as written, a :line or #L suffix or a leading project name is dropped, and resolved names the path answered) or exact (that spelling only). A folder, or an unrecorded path with * or ?, gives outcome not_a_file: patterns are not expanded. Each path returns totals over the whole history (Sessions, first/last dates, counts by verification status, Sessions with decisions, pending outstanding items from them, broad changes over 20 files), the newest Sessions as digests (default 5, limit up to 10; first decisions and pending items shortened), and older failed or not_run Sessions as attention (at most 3). omitted counts what was left out. recent is a page (cursor needs that one path and the same match; a cursor call returns outcome file_history_page without totals, attention or knowledge, or invalid_cursor for a cursor of another project, path or match, or one from before this release). A digest's renamedFrom names the paths that Session renamed into this one (uncertain when the source is not single; omitted when too long or no path a read takes); a single source carries a cursor: sent with that path alone, it reads the Sessions before the rename, without those of a later file of that name, and a file's spellings lists the recorded spellings match=key merges, when they (with the asked one in exact, which counts it alone) are more than one. completeness is pending while the path index may not hold every change: reason behind or skipped (rows given, counts may be off), rebuilding or newer_version (no rows; retry later, or update the app). knowledge lists active Knowledge whose appliesTo covers a path, so call it again whenever another file you will change becomes known. Capped at 4,000 characters for one path, 3,000 more per extra path; budgetTrimmed marks shortened digests. Reads stored records only; non-tracked projects are skipped quietly. Read a full Session with work_get_session.",
    inputShape: fileHistoryQuerySchemaBase.shape,
    schema: fileHistoryQuerySchema,
    validationNotes: [
      "Paths are relative to the repository root (either separator); a path with a leading separator or a '..' segment is rejected, any other recorded name is taken as it is, spaces included. match=key ignores letter case and Unicode composition; match=exact does not.",
      "cursor requires exactly one path.",
    ],
    annotations: READ_ONLY,
    invalidMessage: "Invalid file history query.",
    run: (input) => store.getFileHistory(input),
  });

  registerStoreTool("work_update_session_metadata", {
    title: "Update session metadata",
    description:
      "Backfill confirmed verification and changed-files metadata on an existing session without creating a duplicate. verification replaces the stored object, so resend status, summary and gaps together; it takes no privateSelection, so never send private content in it. To change changed files, inspect the worktree/diff first and provide the confirmed changedFiles list ([] only when the work intentionally changed no files); omit changedFiles to leave the stored files, provenance, and changes untouched (for example when only correcting startedAt or completedAt). By default changedFilesMode is replace; use changedFilesMode=merge for a separately verified stage or later commit so paths and provenance are safely unioned and deduplicated. Optionally provide changedFilesProvenance and changedFileChanges. It can also correct startedAt and completedAt from evidence (never estimates): a startedAt or completedAt correction is kept as a note event on the Session, and a value that would put startedAt after completedAt is not applied and is reported in timestampWarnings. If you continued this same Session and it has now finished, pass completedAtNow=true instead of completedAt (server time). Send git.commitSha and git.branch together: a different value replaces both. appliedKnowledgeIds and contradictedKnowledgeIds report recalled Knowledge this Session actually used after its save (for example a finalize receipt's unreportedKnowledge); repeating a report changes nothing, the opposite report replaces the earlier one (once), and knowledgeFeedback counts the ids the Session now records. The receipt holds no content, read it with work_get_session; session.changedFilesDiffer: from your list; knowledgeWarnings: 0-based places in your id lists. Non-tracked projects are skipped quietly." +
      WRITE_NOTES_CONTRACT,
    inputShape: updateSessionMetadataInputSchemaBase.shape,
    schema: updateSessionMetadataInputSchema,
    validationNotes: [
      "A changedFileChanges entry with status=renamed must include previousPath.",
      "Timestamps with offsets are normalized to UTC; future values are rejected. If startedAt is after completedAt, it is not applied and the result includes a timestamp warning.",
    ],
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid session metadata payload.",
    sessionResult: true,
    observe: (input) => store.observeSessionMetadata(input),
    run: (input, _context, observed) => store.updateSessionMetadata(input, observed),
    receipt: (result, input, around) =>
      toSessionMetadataReceipt(input, result as ReturnType<AgentStore["updateSessionMetadata"]>, around),
  });

  registerStoreTool("work_update_session_summary", {
    title: "Update a finalized session summary",
    description:
      "Update the primary summary text of an existing finalized Session without creating a new Session. mode=replace replaces the complete summary; mode=append adds a clearly separated follow-up paragraph. changedFiles, verification, events, evidence, handoff snapshots, and the Session id are preserved. It has its own idempotencyKey; retrying the same payload never appends twice. mode=append hides the <private> blocks it sends. mode=replace: " +
      privateSelectionContract +
      " Sensitive values are masked; the result reports counts by type only and never returns a token fragment. The receipt holds no content: masked means the stored text is not what you sent; read it with work_get_session. Non-tracked projects are skipped quietly." +
      WRITE_NOTES_CONTRACT,
    inputShape: updateSessionSummaryInputSchema.shape,
    schema: updateSessionSummaryInputSchema,
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid session summary payload.",
    sessionResult: true,
    run: (input) => store.updateSessionSummary(input),
    receipt: (result, input, around) =>
      toSessionSummaryReceipt(input, result as ReturnType<AgentStore["updateSessionSummary"]>, around),
  });

  registerStoreTool("work_update_session_title", {
    title: "Correct a finalized session title",
    description:
      "Correct the title of an existing finalized Session when the user asks or confirms the new wording. The previous title is kept as a note event on the Session; nothing else changes. Setting the same title again is a no-op (duplicate: true). It takes no privateSelection, so a <private> block in a title is stored as text: never send private content in one. Sensitive values are masked; results report counts by type only. The receipt shows the replaced title, and the stored one when masked, both cut at 200 characters (...Truncated); work_get_session has them whole. Non-tracked projects are skipped quietly." +
      WRITE_NOTES_CONTRACT,
    inputShape: updateSessionTitleInputSchema.shape,
    schema: updateSessionTitleInputSchema,
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid session title payload.",
    sessionResult: true,
    run: (input) => store.updateSessionTitle(input),
    receipt: (result, input, around) =>
      toSessionTitleReceipt(input, result as ReturnType<AgentStore["updateSessionTitle"]>, around),
  });

  registerStoreTool("work_update_session_work_summary", {
    title: "Update a finalized session work summary",
    description:
      "Update the structured five-section workSummary of an existing finalized Session. mode=replace needs all five sections; mode=patch merges one or more confirmed sections (a legacy missing workSummary starts from empty arrays). The Session id, idempotencyKey, changedFiles, verification, events, evidence, handoff snapshots, and Git metadata are preserved. It has its own idempotencyKey; retries never repeat a change. An item taken off nextSteps is stored as not_needed (outstandingItems.notNeeded), not completed: close a finished one with work_resolve_outstanding_items first, then take it off; one already off, put it back first. outstandingItems.held counts items taken off that stay pending." +
      WRITE_NOTES_CONTRACT +
      " " +
      privateSelectionContract +
      " The receipt holds no content (see work_get_session) but the first words of a decision it asks about: originUnsaid and placesAllChanged each have a question and its items; answer it. masked and nextStepsWarnings give 0-based places, by section or category; decisionsUnsaid those of user_requested decisions with a part nobody spoke for: send decisions and nextSteps again. Non-tracked projects are skipped quietly. " +
      "Sensitive values are masked before storage; the result reports redaction counts by type only and never returns a token fragment. " +
      workRecordContract(language),
    inputShape: updateSessionWorkSummaryInputSchemaBase.shape,
    schema: updateSessionWorkSummaryInputSchema,
    validationNotes: [
      "mode=replace requires all five workSummary arrays: outcomes, scope, decisions, verification, and nextSteps.",
      "mode=patch must provide at least one workSummary section.",
    ],
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid session workSummary payload.",
    sessionResult: true,
    run: (input) => store.updateSessionWorkSummary(input, "agent"),
    receipt: (result, input, around) =>
      toSessionWorkSummaryReceipt(input, result as ReturnType<AgentStore["updateSessionWorkSummary"]>, around),
  });

  registerStoreTool("work_void_session", {
    title: "Void or restore a work session",
    description:
      "Void a Session that was recorded by mistake or as a test (voided: true, with a reason), or restore it (voided: false). This is reversible and audited: the Session stays readable with work_get_session, but leaves Session lists, reports, the graph, context, and recall. Its own pending items leave the pending list with it (outstandingItems.pending); those of other work that it closed stay closed (outstandingItems.closed). Sensitive values in reasons are masked. The receipt has session.voidedAt while void; duplicate: nothing written. Only void when the user asks or confirms; never void to hide real but unwanted work. Non-tracked projects are skipped quietly." +
      NOTES_CONTRACT,
    inputShape: setSessionVoidInputSchemaBase.shape,
    schema: setSessionVoidInputSchema,
    validationNotes: ["voided=true requires a non-empty reason; voided=false may omit it."],
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid session void payload.",
    run: (input) => store.setSessionVoid(input),
    receipt: (result, _input, around) =>
      toSessionVoidReceipt(result as ReturnType<AgentStore["setSessionVoid"]>, around),
  });

  registerStoreTool("work_link_sessions", {
    title: "Link related work sessions",
    description:
      "Link two tracked Sessions so finding one leads to the other: relation continues means sessionId continues relatedSessionId's work (e.g. the implementation of a planning Session), related is a plain association. A pair has one link; a relation you send replaces it, linked: false removes it. A relation the user set: do not change it unless the user asks. Omit relation to keep the pair's link as it is, in either direction; only a pair with no link then becomes related. The receipt gives the relation now stored, seen from sessionId (continued_by: relatedSessionId continues it), and counts all its links; read them with work_get_session or the graph. notes: what to tell the user. Finalize takes parentSessionId or relatedSessionIds instead. Link only when the user or the records confirm it.",
    inputShape: linkSessionsInputSchema.shape,
    schema: linkSessionsInputSchema,
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid session link payload.",
    run: (input) => store.linkSessions(input, "agent"),
    receipt: (result, _input, around) => toSessionLinkReceipt(result as ReturnType<typeof store.linkSessions>, around),
  });

  registerStoreTool("work_void_evidence", {
    title: "Mark evidence as wrong or restore it",
    description:
      "Mark an attached evidence reference as wrong (voided: true, with a reason) or restore it (voided: false). Voided evidence is left out of reports and the graph; every change is audited. The receipt says voidedAt; read the reason with work_get_session. Correct it with work_attach_evidence (correctsVoidedAt). Non-tracked projects are skipped quietly.",
    inputShape: setEvidenceVoidInputSchemaBase.shape,
    schema: setEvidenceVoidInputSchema,
    validationNotes: ["voided=true requires a non-empty reason; voided=false may omit it."],
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid evidence void payload.",
    run: (input) => store.setEvidenceVoid(input),
    receipt: (result, _input, around) =>
      toEvidenceVoidReceipt(result as ReturnType<AgentStore["setEvidenceVoid"]>, around),
  });

  registerStoreTool("work_attach_evidence", {
    title: "Attach session evidence",
    description:
      "Attach an explicit evidence reference to an existing tracked Session, such as a test result, command output, source document, or review link. Only the supplied reference and summary are stored; the referenced source is never read. Sensitive values are masked and counted. Read the evidence with work_get_session. The same session/kind/reference sent again is a duplicate; with another summary it is idempotency_conflict and nothing is written: use another reference. evidence_voided: that reference was marked wrong and nothing was written; to correct it send the same call with the right summary and correctsVoidedAt = its voidedAt, to restore it use work_void_evidence. idempotency_conflict with correctsVoidedAt and no such reference in work_get_session: this computer lacks the original; import the other computer's data first, or for a new observation omit correctsVoidedAt. Non-tracked projects are skipped quietly.",
    inputShape: attachEvidenceInputSchema.shape,
    schema: attachEvidenceInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid evidence payload.",
    run: (input) => store.attachEvidence(input),
    receipt: (result, _input, around) => toEvidenceReceipt(result as ReturnType<AgentStore["attachEvidence"]>, around),
  });

  registerStoreTool("work_attach_diagram", {
    title: "Attach a diagram to a Session",
    description:
      "Attach a validated architecture v1 JSON diagram with explicit kind=architecture and formatVersion=1 that explains a tracked Session's work, such as the flow or data path it changed; finalize also accepts up to five diagrams. Use it on your own, without being asked, when the work changed a cross-module flow or data path, a state machine, an architecture, or a multi-step process (at most two per Session); skip small fixes, styling, configuration, and test-only work. Only attach a diagram of what the recorded work actually did. The Web UI renders architecture cards and shows the source if it does not render. Historical Mermaid is read/import-only. Sensitive values are masked and counted. Read the source with work_get_session. The same idempotencyKey answers duplicate: true; a different diagram under a used key is refused. diagram_voided: that diagram was marked wrong and nothing was written. Diagrams can be voided in the Web UI, never deleted. Non-tracked projects are skipped quietly.",
    inputShape: attachDiagramInputSchemaBase.shape,
    schema: attachDiagramInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid diagram payload.",
    run: (input) => store.attachDiagram(input),
    receipt: (result, _input, around) => toDiagramReceipt(result as ReturnType<AgentStore["attachDiagram"]>, around),
  });

  registerStoreTool("work_record_knowledge", {
    title: "Record explicit work knowledge",
    description:
      "Store an explicitly confirmed decision, pattern, gotcha, procedure, or skill for a tracked project, optionally linked to a finalized Session. Set appliesTo to the project-relative paths or globs it is about, so it is flagged possiblyStale when a later Session changes them; set supersedesId to archive the older Knowledge it replaces; one a person confirmed needs review { seen, reason }, seen from work_get_knowledge_history (view current). A rejected result writes nothing and says what to do in fix. A result with appliesTo carries appliesToBreadth { share, sessions, windowLimit } (how much of the project's newest 200 Sessions with 1-20 changed files, or all when fewer, touch appliesTo; by definition not of older ones) and, when the share is above 15% over at least 10 Sessions, the warning applies_to_broad: narrow appliesTo to specific files or subdirectories. Other warnings: supersedes_not_found (nothing was archived), convention_withdrawn (a project convention lost its confirmation: tell the user), breadth_unchecked (too much to compare). knowledge.forked true: other active Knowledge replaced the same item; tell the user, who decides. Knowledge is never extracted from source files or handoffs. Masked values are counted; read it with work_get_knowledge_history (view current). A retry with the same idempotencyKey and content answers for the original record; other content is idempotency_conflict: nothing is written, use another key. Non-tracked projects are skipped quietly; cause session_voided: sessionId is voided.",
    inputShape: recordKnowledgeInputSchema.shape,
    schema: recordKnowledgeInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid knowledge payload.",
    run: (input) => store.recordKnowledge(input, "agent"),
    receipt: (result, input, around) =>
      toKnowledgeRecordReceipt(input, result as ReturnType<AgentStore["recordKnowledge"]>, around),
  });

  registerStoreTool("work_search_knowledge", {
    title: "Search recorded work knowledge",
    description:
      'Search explicitly recorded knowledge by title, body, tags, references, appliesTo paths, project, or kind, newest first. Each space-separated word (or "quoted phrase") must appear in some field, so several words narrow the list; use work_recall for ranked matching of looser questions. With q, match tells how the search was answered: "strict" when items hold every word; otherwise items stays empty and match is "relaxed" with up to 3 relaxedMatches, or "none". relaxedMatches are digests of ranked records of the same scope and status that share only some query terms: id, kind, status, title, up to 3 appliesTo entries, matchedTerms (the tokenized words, identifier parts, or Chinese character pairs it contains), matchedPaths for a path-like word matched by appliesTo or references, and a body excerpt of up to 400 characters around those terms (excerptTruncated when the body was cut). They are partial matches, not answers: read one in full with work_get_knowledge_history (view current) before relying on it. An empty or relaxed answer also gives otherStatusMatches, a count per status the filter left out (for example archived), otherStatusFullMatches (statuses whose records contain every word; others are partial leads), effectiveQuery (the cut query the counts used when over 8 words, on any answer; resend it), termHits (per word, records containing it; 0 means replace the word), termHitsTruncated, and a hint naming the status to pass. Results are limited to active knowledge from tracked projects by default; a projectRoot or projectId scope is policy-gated before returning data and names the project once as project { id, name, rootPath }, without per-item projectId and projectName; otherwise projectCount says how many projects were read. Each page is filled up to the answer\'s size (about 24,000 characters); limit caps it lower. The first page gives total: how many items (not relaxedMatches) all pages hold. Knowledge edited while you page can move (newest edit first), so it may appear twice or not at all. view "compact" (for long lists and cleanup) keeps the same filters, order and paging but returns items of only id, kind, status, title, updatedAt, appliesToCount (when non-empty), needsReview and forked, adds view and readFull, and leaves relaxedMatches as they are. In possiblyStale, appliesToBreadth.share is of the newest windowLimit (200) Sessions with 1-20 changed files by definition, not cut data; sessionCount, directSessions and areaSessions count every later one. forkedWith (forked in short forms): other active Knowledge replaced the same item, ids (up to 3 of total) and sourceId; the user has not decided which holds, so read them and tell the user, never choose or archive one yourself.',
    inputShape: mcpKnowledgeQuerySchema.shape,
    schema: mcpKnowledgeQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid knowledge query.",
    run: (input) => {
      const { view, ...query } = input;
      const compact = view === "compact";
      const scoped = input.projectRoot !== undefined || input.projectId !== undefined;
      const frames = firstPageTotalFrames(input.cursor, (frame: KnowledgeListFrame & { total?: number }) =>
        answerFrameLength(
          knowledgeAnswer(
            {
              outcome: "knowledge",
              ...frame,
              items: [],
              completeness: widestCompleteness(
                KEYSET_CURSOR_SHAPES.knowledgeList,
                frame.windows,
                WIDEST_LATER_CHANGE_PENDING,
              ),
            },
            compact,
          ),
        ),
      );
      const request = { ...query, limit: input.limit ?? KNOWLEDGE_ITEMS_PAGE_LIMIT };
      if (compact) {
        const { budget, row } = fittedBudget({
          capacity: AGENT_ANSWER_CHARACTERS,
          ...frames,
          row: (item: CompactKnowledgeItem) => (scoped ? withoutProjectFields(item) : item),
          form: TEXT_ROW,
        });
        const result = store.searchKnowledgeCompactForAgent({ ...request, budget });
        return result.outcome === "knowledge"
          ? fitAnswer(knowledgeAnswer({ ...result, items: result.items.map(row) }, true), ["items"])
          : result;
      }
      const { budget, row } = fittedBudget({
        capacity: AGENT_ANSWER_CHARACTERS,
        ...frames,
        row: (item: KnowledgeRecord) => (scoped ? withoutProjectFields(item) : item),
        form: KNOWLEDGE_ROW,
      });
      const result = store.searchKnowledgeForAgent({ ...request, budget });
      return result.outcome === "knowledge"
        ? fitAnswer(knowledgeAnswer({ ...result, items: result.items.map(row) }, false), ["items"])
        : result;
    },
  });

  registerStoreTool("work_request_knowledge_candidates", {
    title: "Request Knowledge candidates",
    description:
      "Open a request to propose Knowledge from a tracked project's recorded Sessions that no earlier request covered (up to 10, highest value first: confirmed decisions, recovered verification, later work built on them, repeated reads; Sessions without such signals only when no valuable one is left), or return the project's open request. A new one has remaining counts. knowledge_candidates_not_needed: none left uncovered. work_get_knowledge_candidate_context reads the Sessions. " +
      implementationDetail,
    inputShape: mcpRequestKnowledgeCandidatesInputSchema.shape,
    schema: mcpRequestKnowledgeCandidatesInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid knowledge candidate request.",
    run: (input) => store.requestKnowledgeCandidates(input.projectRoot),
    receipt: (result, _input, around) =>
      toCandidatesRequestReceipt(result as ReturnType<AgentStore["requestKnowledgeCandidates"]>, around),
  });

  registerStoreTool("work_get_knowledge_candidate_context", {
    title: "Get Knowledge candidate context",
    description:
      "Start processing a Knowledge candidate request (projectRoot's open one, else its newest if elsewhere; or requestId) and return its source Sessions within one answer (about 24,000 characters): each Session's stored item counts (sections), as much of workSummary (decisions, then outcomes, then nextSteps) as its share holds, or the start of its summary when all three are empty, and hasHandoff. A Session marked truncated is incomplete: read it in full with work_get_session (view handoff, also for scope and verification) before proposing candidates from it. unlistedSessionCount and unavailableSessionCount (voided) count the sources not shown. Plus existingKnowledge: titles by status (active, archived, rejected, proposed) and kind, with rejected candidates and those still proposed from earlier requests, so proposals neither repeat nor revive them. existingKnowledgeOmitted counts the titles not shown, by status: read active and archived ones with work_search_knowledge (that status, view compact); rejected and proposed ones have no list, so the overlaps of your submission name those it repeats. Failed or interrupted requests can be processed again; when the database is busy, call once again as is. " +
      elsewhereRequestContract +
      " " +
      implementationDetail,
    inputShape: knowledgeCandidateContextQuerySchemaBase.shape,
    schema: knowledgeCandidateContextQuerySchema,
    validationNotes: ["At least one of requestId or projectRoot is required; both may be supplied."],
    annotations: ADDITIVE_IDEMPOTENT,
    paged: true,
    invalidMessage: "Invalid knowledge candidate context query.",
    run: (input, { serverStatus: server }) =>
      store.getKnowledgeCandidateContext({
        ...input,
        // The dispatcher appends the runtime status to the answer, so the budget counts it in F.
        budget: {
          capacity: AGENT_ANSWER_CHARACTERS,
          frame: (frame) => serializedLength({ ...frame, server }) - 1,
        },
      }),
  });

  registerStoreTool("work_submit_knowledge_candidates", {
    title: "Submit Knowledge candidates",
    description:
      "Submit proposed Knowledge for a request and complete it. Candidates are stored for the user to accept or reject on the Knowledge page; they are not Knowledge yet. A candidate whose source Session is void (or no longer in the project) when written is not stored: skippedCandidates lists those positions under skipped_source_voided, and the rest of the batch is stored. Tell the user what was skipped: it is not proposed again, and once its Session is restored work_record_knowledge can store it. The receipt lists candidates by 0-based position with id and status, and advisory overlaps (possible_duplicate, overlaps_archived, or overlaps_rejected, with the matched type, id, status and score; read Knowledge with work_get_knowledge_history (view current)) among the same project's Knowledge and earlier candidates; they are stored for the Web review and never reject, merge, or change anything. A partial completeness means some records were not compared. Resubmitting the same payload returns the same receipt with duplicate: true, or request_not_open once a skipped source is restored. When more valuable Sessions remain, the result carries next { requestId, sourceSessions, remaining } for the already opened follow-up request (a replay returns the request still open). Sensitive values are masked and counted by type. " +
      knowledgeCandidateContract,
    inputShape: submitKnowledgeCandidatesInputSchema.shape,
    schema: submitKnowledgeCandidatesInputSchema,
    annotations: ADDITIVE,
    invalidMessage: "Invalid knowledge candidates payload.",
    run: (input) => store.submitKnowledgeCandidates(input),
    receipt: (result, _input, around) =>
      toKnowledgeCandidatesReceipt(result as ReturnType<AgentStore["submitKnowledgeCandidates"]>, around),
  });

  registerStoreTool("work_update_knowledge", {
    title: "Update recorded work knowledge",
    description:
      "Update or archive explicitly recorded Knowledge for a tracked project; projectRoot is required so the policy gate runs first. Set status to archived to hide an item from active searches, or active to restore it (an item that an active Knowledge already supersedes is not restored: the result is outcome rejected, reason superseded_by_active, with successorId). Set appliesTo to change the paths it covers (the result then carries appliesToBreadth; warnings are work_record_knowledge's), or confirm: true after checking that it still holds (clears possiblyStale and needsReview until files change again). On Knowledge a person confirmed, archive or confirm takes review { seen, reason }, seen from work_get_knowledge_history (view current), and title and body do not change: replace it instead. A rejected result writes nothing and says what to do in fix. Every change keeps an immutable before/after snapshot. Sensitive values are masked and counted; read the record with work_get_knowledge_history (view current). Non-tracked projects are skipped quietly." +
      WRITE_NOTES_CONTRACT,
    inputShape: updateKnowledgeInputSchemaBase.shape,
    schema: updateKnowledgeInputSchema,
    validationNotes: ["At least one mutable Knowledge field besides knowledgeId and projectRoot must be supplied."],
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid knowledge update payload.",
    run: (input) => store.updateKnowledge(input, "agent"),
    receipt: (result, _input, around) =>
      toKnowledgeUpdateReceipt(result as ReturnType<AgentStore["updateKnowledge"]>, around),
  });

  registerStoreTool("work_get_knowledge_history", {
    title: "Get Knowledge audit history",
    description:
      "Return the immutable audit history for one Knowledge item (created, updated, archived, restored snapshots with changed fields) and its confirmations (a withdrawn one carries reversedAt and counts for nothing), newest first, as pages history and feedback ({ items, completeness }). A page that is not complete carries completeness.nextCursor: pass it as cursor to read only that list's next page (outcome knowledge_history_page). view current answers what holds now: the record with its trust (forkedWith and possiblyStale: see work_search_knowledge) and seen, reading no history. view changes answers what changed: newest first as changes, each with action, occurredAt, changedFields and before and after of those fields only (a creation: the first record as after), so limit 1 is the latest change. The default full is the history described above. knowledgeId is enough; projectRoot is optional, and a project that does not own the Knowledge answers not_found. The policy gate runs before anything of the Knowledge is read; non-tracked projects are skipped quietly.",
    inputShape: mcpKnowledgeHistoryQuerySchemaBase.shape,
    schema: mcpKnowledgeHistoryQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid knowledge history query.",
    run: (input) => store.getKnowledgeHistory(input),
  });

  registerStoreTool("work_request_knowledge_page_update", {
    title: "Request a Knowledge page update",
    description:
      `Mark a tracked project's standing Knowledge page as needing an update, creating it if needed. Default pages are ${QUOTED_TEXT.defaultPages[language]()}; a custom page needs a new slug plus title and question. Returns invalid_page for an unknown slug without a title and question. The title and question of a page that exists stay as they are. Each call adds one request, so do not repeat it for the same need. Then get its context and save it. ` +
      implementationDetail,
    inputShape: requestKnowledgePageUpdateInputSchema.shape,
    schema: requestKnowledgePageUpdateInputSchema,
    annotations: ADDITIVE,
    invalidMessage: "Invalid knowledge page request.",
    run: (input) => store.requestKnowledgePageUpdate(input),
    receipt: (result, _input, around) =>
      toKnowledgePageRequestReceipt(result as ReturnType<AgentStore["requestKnowledgePageUpdate"]>, around),
  });

  registerStoreTool("work_get_knowledge_page_context", {
    title: "Get Knowledge page context",
    description:
      "To answer one topic, pass query (up to 200 characters) and/or headings (up to 12, from relevant.knowledgePages or a previous otherSections): the response is a focused read with only the matching sections in full (heading, content, sourceSessionIds) and page slug, title, version, status, newSessionCount, updatedAt and needsReview flags, plus otherSections (heading and chars of the rest, in page order; needsReview: true on one whose sources need a check) and no Sessions or reviewSections (sessionsOmitted: true). match is \"none\" when nothing matched; choose a heading from otherSections and call again. A focused read also returns reviewToken, which keeps the page's coverage, for a section update. To maintain a written page with section updates, pass reviewOnly: true (not with query or headings: that is rejected as invalid input): review is \"sections\", \"new_sessions\", \"none\" (nothing to review; the response stays small), \"full_rewrite\" (empty or requested page) or \"use_full_read\" (more than half the sections or over 4,000 characters of them need review, or the answer would not be smaller): for these two the response is the plain read without reviewOnly (mode, page, Sessions, reviewToken, same budgets) with reviewOnly and review added, so do not read again; sections holds only the sections whose cited sources changed or to which a new Session maps (each new Session maps to at most its 3 strongest sections: it continues or relates to a cited Session, or changed a file one did; a link or file shared by more than 3 sections does not count), each in full with reasons (source reason codes, new_session_linked, new_session_shared_files), changedSources, newSessionIds and lateSessionIds; otherSections and size (sectionCount, maxSections, contentChars, maxContentChars) give the layout and room left; sessions previews the Sessions behind them, each once with its reasons (none: it is new); unmappedSessions lists new and late Sessions that map to no section; checkedThroughCandidate is the newest new Session accounted for, every earlier one included, for work_mark_knowledge_page_checked once they are handled; a partial completeness means read again after that. Its reviewToken keeps the page's coverage. Every read of a page near its limits (11 sections or 7,200 characters) adds size and splitSuggestion (near: sections and/or content; headings: the largest sections; splitWith); nothing is added below them. Remove what no longer answers the page question first; only then offer the user a custom page for those headings. sessionsSeenIn: the first page read's reviewToken; the new Sessions it showed return as previewSeen stubs. Read the whole page, without query, headings and reviewOnly, only to rewrite it. Without them, return one Knowledge page (question, current sections and their sources) plus the Sessions to write it from within a 12,000-character Session budget. Each Session is a preview: id, title, completedAt and the first two workSummary outcomes, decisions and nextSteps, each at most 100 characters (shortened text ends with …, and truncated: true marks a shortened Session); omittedSessionFields names what is left out, which work_get_session with view handoff returns. mode 'full' (an empty page or an explicit update request) gives up to 60 newest non-voided Sessions (in-progress ones excluded) for a complete rewrite; mode 'review' (a written page) gives only Sessions finished after the page's coverage (no reasons, oldest first), late Sessions that reached this machine after the page's last review although they completed no later than its coverage point (reasons ['late'], listed first, the new ones only once every late one fits, completedAt unchanged; also ones a cited source's later files or links made relevant) and cited sources that changed since it was saved (reasons ['source_changed']); a Session that is both is listed once, among the new ones, with both reasons. Pass the returned reviewToken unchanged to work_save_knowledge_page. page.updateRequests are the update requests waiting for an answer (id, requestedAt; the 10 oldest; updateRequestsWaiting counts all): a full save or work_mark_knowledge_page_checked with this reviewToken answers exactly these, and one made after this read keeps waiting. A focused read, or a reviewOnly one that returns sections, answers none. The page can include needsReview and reviewSections with affected headings, cited Session ids/titles, and reason codes (source_updated_after_save, source_voided_after_save, source_restored_after_save, source_missing, or source_state_unknown). A restored Session still needs review; saving a new page version clears the warning only after the page has been rechecked. notListed counts the Sessions a read left out: waiting, changedSources and unreadHistory did not fit (completeness is partial; its notes say how to read on), older ones a rewrite does not show, confirmedUnrelated and partialEvidence; readFrom says where the first read started. While a page has never been written and notListed.unreadHistory is present, call again with cursor: that read's reviewToken (also completeness.nextCursor) for the next older Sessions, after any that finished or changed since the first read, in the same form; unreadHistory is then how many are still left, and the page is saved with the last reviewToken. invalid_cursor (reason) reads nothing. Read-only. A missed lookup returns not_found with reasonCode (page_id_as_slug, slug_looks_like_id, slug_near_match, page_not_requested, or page_unknown), the project's existingSlugs (at most 20), and suggestedSlug when the value is a page id or within two edits of a slug; retry with that slug, and request a new page only for page_not_requested or when the user asks for one. The whole answer has no upper bound; a focused read (query or headings) is smaller.",
    inputShape: knowledgePageContextQuerySchemaBase.shape,
    schema: knowledgePageContextQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid knowledge page context query.",
    run: (input) => agentPageContext(store.getKnowledgePageContext(input)),
  });

  registerStoreTool("work_save_knowledge_page", {
    title: "Save a Knowledge page",
    description:
      "Save a new version of a Knowledge page; earlier versions are kept for the Web UI history. Pass reviewToken from the work_get_knowledge_page_context read the page was written from: the save returns version_conflict (nothing written) when the page was saved since that read, with no new token: redo only your edits with upsertSections from a read of the changed headings as `headings`; a whole-page save needs a read of the whole page again (changed: positions in the lists you sent whose section changed since; changedElsewhere: how many others did, absent when unknown); and Sessions that read did not show (left out for room, or finished after it) stay new: the review position stops before the first one it did not show, so a partial full read can show some again. A token that is not from a read of this page as it is returns invalid_review_token. A full save answers the update requests that read showed; page.updateRequestsWaiting counts those still waiting: read again. Without reviewToken the save is unchecked and answers no request (warning missing_review_token; `notes`: do what each says). Written sections count the cited Sessions the read showed as checked as of the read, not the save: a source changed during or after the read still flags the section; a save without reviewToken checks nothing new. Returns invalid_sources when a cited Session is missing, voided, or from another project: sources maps a section's position in the request to positions in its sourceSessionIds, all from 0. Sensitive values are masked and counted. idempotencyKey retries return the saved version; the same key with different content returns idempotency_conflict and writes nothing. To change a few sections, pass upsertSections and/or removeHeadings instead of sections (see the contract); the update returns no reviewToken (next): read the page again before another write or mark, or send every section of one change in one upsertSections call with checkedThroughSessionId. A section citing more than 20 sourceSessionIds keeps the newest 20 (warning sources_dropped; droppedSources, in the form of sources). Other warnings: coverage_not_advanced (new Sessions still wait), progress_stale and returned_not_listed (saved, but the review position stayed: read again), unread_history (how many older Sessions were not read: unreadHistory). " +
      knowledgePageContract(language),
    inputShape: saveKnowledgePageInputSchemaBase.shape,
    schema: saveKnowledgePageInputSchema,
    validationNotes: [
      "Each section must cite at least one source Session, unless its content is exactly 資料不足 and sourceSessionIds is empty.",
      "The merged page is limited to 12 sections and 8,000 content characters; split only when this save is refused: remove what no longer holds, then offer a custom page; never shorten still-true text.",
      "Pass sections, or upsertSections and/or removeHeadings (with reviewToken), never both.",
    ],
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid knowledge page payload.",
    run: (input) => store.saveKnowledgePage(input),
    receipt: (result, input, around) =>
      toKnowledgePageSaveReceipt(input, result as ReturnType<AgentStore["saveKnowledgePage"]>, around),
  });

  registerStoreTool("work_mark_knowledge_page_checked", {
    title: "Mark a Knowledge page checked",
    description: `Record that the Agent assessed Sessions through throughSessionId and found no page rewrite necessary; it also answers the update requests that read showed (page.updateRequests), and no others. Needs the reviewToken of the read that returned that Session; throughSessionId is no later than its last new Session, and the cursor only moves forward. Omit throughSessionId when only late Sessions were reviewed; listed ones stop being new. After any save, your own section update included, read again. A warning (progress_stale, returned_not_listed) means nothing moved because the page, its progress or its sources changed since the read: read again, as for invalid_review_token. invalid_cursor codes: not_a_finished_session, past_read, before_position (omit throughSessionId). This does not create a page version, change page content, or clear needsReview (to clear a source check, read that section with headings, then save it). The page's ${QUOTED_TEXT.newDataLabel[language]()} count then includes only Sessions after both its saved-through time and this review cursor.`,
    inputShape: markKnowledgePageCheckedInputSchemaBase.shape,
    schema: markKnowledgePageCheckedInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid Knowledge page review cursor.",
    run: (input) => store.markKnowledgePageChecked(input),
    receipt: (result, _input, around) =>
      toKnowledgePageCheckedReceipt(result as ReturnType<AgentStore["markKnowledgePageChecked"]>, around),
  });

  registerStoreTool("work_get_graph", {
    title: "Get deterministic work graph",
    description:
      "Build a read-only graph from tracked project metadata: Projects, finalized Sessions, explicit Knowledge, attached Evidence, and changed-file paths. Every edge carries provenance: recorded (stored in a record); set includeDerived to add derived co_changed edges between loaded files that at least coChangeMinSessions (default 3) Sessions changed together, each with a reason (from the Sessions on this page only). A call is one page of one walk: projects, then Sessions newest first with their files, Knowledge, Evidence and links, then Knowledge without a live Session (under voided Sessions, then none cited), under its project. A call without cursor is the first page. Link candidates and every voided Session the walk passes, with or without Knowledge, are read against a work budget of pageSize: a page that spends it ends with completeness reason work_budget and may be short or empty, so continue with its cursor. pageSize caps nodes per page (at least 3, at most 500), maxEdges caps non-link edges (at least 2), limit caps Sessions (default 50, at most 200). completeness is partial with nextCursor while the walk has more: pass it back as cursor with the same project scope; complete means the walk ended. totalNodes, totalEdges and totalNodesByKind come with the first page only. A cursor from another scope, an earlier version or a restored database returns outcome invalid_cursor: start again without cursor. Nodes can repeat across pages; merge by id, and ignore an edge whose other end is not in the graph (its project was paused mid-walk). A page has no size bound in characters; lower pageSize, limit and maxEdges for a smaller one.",
    inputShape: graphQuerySchema.shape,
    schema: graphQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid graph query.",
    run: (input): AgentGraph => agentGraph(store.getGraph(input), store.sessionSources()),
  });

  registerStoreTool("work_get_graph_path", {
    title: "Explain how two graph nodes are related",
    description:
      "Find the shortest chain of relations between two nodes of the tracked-project graph (node ids from work_get_graph, such as a Session and a file) and explain each step in plain language. Only recorded relations are walked unless includeDerived is set, which also allows co_changed steps (files several Sessions changed together). Recorded relations are read from the database as the search walks them (1,000 candidate relations, valid or not), so older Sessions count; found: false comes with a reason; with a partial completeness, a path that comes with it is real but not proven shortest. Read-only.",
    inputShape: graphPathQuerySchema.shape,
    schema: graphPathQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid graph path query.",
    run: (input): AgentGraphPath => agentGraphPath(store.getGraphPath(input), store.sessionSources()),
  });

  registerStoreTool("work_get_report", {
    title: "Get a work report",
    description:
      "Build a deterministic day, week, month, quarter, or year report from finalized tracked-project sessions, or pass from and to (YYYY-MM-DD, up to 366 days) for a custom range such as a sprint (period is then \"custom\" and the comparison is the same number of days before): period summary, previous-period comparison, completed work, verification, risks, decisions (total of the period and its newest 20 as items, each with its source Session, origin and reviewStatus), notes (total of the period and its newest 8 as items: closings and notes Agents wrote; not decisions), trends (monthly for quarter/year and custom ranges over 92 days), spanning (work that started before, finished after, or was corrected during the period; not counted in the totals), inProgress (start records whose verification is in_progress: listed separately, never counted as completed work), source evidence, and source Session IDs. Calendar dates use the server's local time zone, returned as timezone. A non-tracked project scope is skipped quietly. Default view=agent pages the period's source Sessions, newest first, each as a preview with its own evidence (evidenceKind/evidenceQuery filter the evidence): the first page (no cursor) also carries the period block, a cursor page (outcome report_page) only its sources; each page fits maxCharacters (24000 by default). Read full Session sources before synthesis; projection lists unread fields, and budgetOmitted counts block entries (of a list with a total: all it does not list) and the evidence of a Session too heavy for one answer left out by the budget (read that Session with work_get_session). Explicit view=full returns the whole report with every evidence entry in one answer, without this budget or a cursor; projection.readWith holds, beside source and details, the arguments that ask details for this same report.",
    inputShape: mcpReportQueryObjectSchema.shape,
    schema: mcpReportQuerySchema,
    validationNotes: [
      "Custom from/to dates must be supplied together, in order, and span no more than 366 days.",
      "cursor and limit page view=agent only.",
    ],
    annotations: READ_ONLY,
    invalidMessage: "Invalid report query.",
    run: (input) => {
      // Text an Agent reads stays in one language, whatever the screen shows.
      const language = "zh-TW";
      const sources = store.sessionSources();
      if (input.view === "full") {
        return toFullReport(store.getReport({ ...input, language }), sources);
      }
      const result = store.getReportSources({
        ...input,
        language,
        limit: input.limit ?? SESSION_DIGESTS_PAGE_LIMIT,
        budget: {
          capacity: input.maxCharacters,
          frame: (frame) => agentReportFrameLength(frame, input.maxCharacters, sources),
          weigh: agentSourceWeight,
        },
      });
      return result.outcome === "report_sources" ? toAgentReport(result, input.maxCharacters, sources) : result;
    },
  });

  registerStoreTool("work_export_report", {
    title: "Export a work report",
    description:
      "Export the same deterministic report as work_get_report as Markdown or JSON. The whole answer has no upper bound; a narrower date range or project is smaller. A non-tracked project scope is skipped quietly.",
    inputShape: reportExportQueryObjectSchema.shape,
    schema: reportExportQuerySchema,
    validationNotes: ["Custom from/to dates must be supplied together, in order, and span no more than 366 days."],
    annotations: READ_ONLY,
    invalidMessage: "Invalid report export query.",
    run: (input) => store.exportReport({ ...input, language: "zh-TW" }),
  });

  registerStoreTool("work_request_report_synthesis", {
    title: "Create a report synthesis request",
    description:
      "Create a pending report synthesis request when the user asks for an AI-organized report and none is pending. Scope with projectRoot or projectId (omit both for all tracked projects); date defaults to today in the server's local time zone. For a custom interval, pass period=custom with both from and to (YYYY-MM-DD, up to 366 days). Then get its context (it reads the counted Sessions) and save the summary. idempotency_conflict: use a new key. " +
      implementationDetail,
    inputShape: mcpCreateReportSynthesisRequestInputObjectSchema.shape,
    schema: mcpCreateReportSynthesisRequestInputSchema,
    validationNotes: [
      "Custom from/to dates must be supplied together, in order, and span no more than 366 days.",
      "period=custom requires both from and to.",
    ],
    annotations: ADDITIVE,
    invalidMessage: "Invalid report synthesis request payload.",
    run: (input) => store.requestReportSynthesis(input),
    receipt: (result, _input, around) => toReportRequestReceipt(result as ReportRequestResult, around),
  });

  registerStoreTool("work_list_report_synthesis_requests", {
    title: "Find report synthesis requests",
    description:
      "Find report synthesis requests (tracked-project scopes only), newest first; filter by status (pending or processing for open work), requestId, project, scope or period. Each page is filled up to the answer's size (about 24,000 characters), so its request count varies; limit caps it lower. Every request that stays listed comes exactly once; the first page gives total. Each request carries sourceSessionCount; work_get_report_context reads its sources. " +
      implementationDetail,
    inputShape: mcpReportSynthesisRequestQueryObjectSchema.shape,
    schema: mcpReportSynthesisRequestQuerySchema,
    validationNotes: [
      "If either custom from/to date is supplied, both must be supplied in order and span no more than 366 days.",
    ],
    annotations: READ_ONLY,
    invalidMessage: "Invalid report synthesis request query.",
    run: (input) => {
      const { budget, row } = requestListBudget<CountedSources<ReportSynthesisRequest>>(
        "report_synthesis_requests",
        KEYSET_CURSOR_SHAPES.synthesisRequests,
        input.cursor,
      );
      const result = store.listReportSynthesisRequestsByCursor({
        ...input,
        limit: input.limit ?? SYNTHESIS_REQUESTS_PAGE_LIMIT,
        budget,
      });
      if (result.outcome !== "report_synthesis_requests") return result;
      return fitAnswer(requestsAnswer({ ...result, items: result.items.map(row) }), ["items"]);
    },
  });

  registerStoreTool("work_get_report_context", {
    title: "Get a bounded report context",
    description:
      "Page through a report synthesis request's saved source Sessions in the order it saved them, each with its own evidence; a Session no longer eligible (voided, out of scope) is passed over. The first page (no cursor) also carries the period report block (totals, comparison, projects, risks, decisions, trends, spanning, inProgress) and coverage (requested, eligible and unavailable sources, current-period counts); a cursor page carries only its sources, so keep the block from the first page. Every source that stays eligible is listed exactly once. The answer gives previews and fits each page into maxCharacters (at most 24,000, the default); the budget never drops a source, it ends the page (a Session whose evidence alone outweighs the answer keeps what fits; projection.budgetOmitted.evidence counts the rest). Read the full text, evidence and handoffs with work_get_session. In the block, projects and risks list at most 8 sourceSessionIds plus sourceSessionIdsOmittedCount, and evidence names its Session by sessionId only. This advances a pending request to processing. Treat the returned report and Session IDs as the only factual source. " +
      implementationDetail +
      " " +
      reportSynthesisContract(language),
    inputShape: mcpReportSynthesisContextQuerySchema.shape,
    schema: mcpReportSynthesisContextQuerySchema,
    annotations: ADDITIVE_IDEMPOTENT,
    paged: true,
    invalidMessage:
      "Invalid report synthesis context query: view and maxHandoffCharacters are not accepted, maxCharacters is at most 24,000, and full text comes from work_get_session.",
    run: (input, caller) => {
      // The dispatcher appends the runtime status to the answer, so the budget counts it in F.
      const server = caller.serverStatus;
      const sources = store.sessionSources();
      const context = store.getReportSynthesisContext({
        ...input,
        limit: input.limit ?? REPORT_SOURCES_PAGE_LIMIT,
        budget: {
          capacity: input.maxCharacters,
          frame: (frame) => agentContextFrameLength(frame, input.maxCharacters, sources, { server }),
          weigh: agentSourceWeight,
        },
      });
      return toAgentReportContext(context, input.maxCharacters, sources, { server });
    },
  });

  registerStoreTool("work_save_report_summary", {
    title: "Save an Agent report summary",
    description:
      "Save a grounded report summary. Source records are never modified; previous summaries stay in history." +
      NOTES_CONTRACT +
      " The first publish of a request stands: duplicate: true means it was published before and nothing sent this time was saved; to publish other content, create a new request. The receipt has summary.id and counts, not the text: the user reads it on the Reports page. report_summary_request_not_ready: status failed or cancelled: retry it; completed: its version was deleted, request a new one. " +
      implementationDetail +
      " " +
      "Sensitive values are masked and counted by type only. " +
      reportSynthesisContract(language),
    inputShape: saveReportSummaryInputSchema.shape,
    schema: saveReportSummaryInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid report summary payload.",
    run: (input) => store.saveReportSummary(input),
    receipt: (result, _input, around) =>
      toReportSaveReceipt(result as ReturnType<AgentStore["saveReportSummary"]>, around),
  });

  registerStoreTool("work_retry_report_synthesis", {
    title: "Retry a failed report synthesis request",
    description:
      "Create a fresh pending attempt for the newest failed or cancelled report synthesis request, keeping the previous attempt as history; other states return report_synthesis_retry_rejected with status. The new attempt reads the same days as the old one; timeZone is used only when the old request has no recorded calendar (it was made before calendars were stored), and the server's zone otherwise. " +
      implementationDetail,
    inputShape: retryReportSynthesisRequestInputSchema.shape,
    schema: retryReportSynthesisRequestInputSchema,
    annotations: ADDITIVE,
    invalidMessage: "Invalid report synthesis retry payload.",
    run: (input) =>
      store.retryReportSynthesisRequest(input.requestId, input.timeZone ? { timeZone: input.timeZone } : {}),
    receipt: (result, _input, around) =>
      toReportRetryReceipt(result as ReturnType<AgentStore["retryReportSynthesisRequest"]>, around),
  });

  registerStoreTool("work_cancel_report_synthesis", {
    title: "Cancel a report synthesis request",
    description:
      "Cancel a pending or processing report synthesis request when the user no longer wants a new report. Existing reports and history stay; other states return report_synthesis_cancel_rejected with status. " +
      implementationDetail,
    inputShape: cancelReportSynthesisRequestInputSchema.shape,
    schema: cancelReportSynthesisRequestInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid report synthesis cancellation payload.",
    run: (input) => store.cancelReportSynthesisRequest(input.requestId),
    receipt: (result, _input, around) =>
      toReportCancelReceipt(result as ReturnType<AgentStore["cancelReportSynthesisRequest"]>, around),
  });

  registerStoreTool("work_preview_metadata_backfill", {
    title: "Preview session metadata backfill",
    description:
      "List tracked Sessions whose verification is missing or not_run, or whose changed-files metadata is empty, newest completion first. Read-only; it never guesses file changes. Each page is filled up to the answer's size (about 24,000 characters); limit caps it lower. The first page gives total. projectRoot is policy-gated and names the project once as project { id, name }.",
    inputShape: mcpMetadataBackfillPreviewQuerySchema.shape,
    schema: mcpMetadataBackfillPreviewQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid metadata backfill preview query.",
    run: (input) => {
      const { budget, row } = fittedBudget({
        capacity: AGENT_ANSWER_CHARACTERS,
        ...firstPageTotalFrames(input.cursor, (frame: ListFrame) =>
          answerFrameLength(
            backfillPreviewAnswer({
              outcome: "backfill_preview",
              ...(frame.project ? { project: frame.project } : {}),
              items: [],
              completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.backfillPreview),
              ...totalField(frame.total),
            }),
          ),
        ),
        row: backfillRow,
        form: BACKFILL_ROW,
      });
      const result = store.previewMetadataBackfillByCursor({
        ...input,
        limit: input.limit ?? BACKFILL_PREVIEW_PAGE_LIMIT,
        budget,
      });
      if (result.outcome !== "backfill_preview") return result;
      return fitAnswer(backfillPreviewAnswer({ ...result, items: result.items.map(row) }), ["items"]);
    },
  });

  registerStoreTool("work_request_metadata_backfill", {
    title: "Create a metadata backfill request",
    description:
      "Create a pending metadata backfill request covering the current gaps (at most 500 Sessions, newest first) when the user asks to fill metadata and none is pending. notCollected: gaps of the scope this request does not hold; when it ends and more than 0 are left, tell the user and create another. Scope with projectRoot or projectId (omit both for all tracked projects). metadata_backfill_not_needed: no gaps. idempotency_conflict: use a new key. " +
      implementationDetail,
    inputShape: mcpCreateMetadataBackfillRequestInputSchema.shape,
    schema: mcpCreateMetadataBackfillRequestInputSchema,
    annotations: ADDITIVE,
    invalidMessage: "Invalid metadata backfill request payload.",
    run: (input) => store.requestMetadataBackfill(input),
    receipt: (result, _input, around) =>
      toBackfillRequestReceipt(result as ReturnType<AgentStore["requestMetadataBackfill"]>, around),
  });

  registerStoreTool("work_list_metadata_backfill_requests", {
    title: "Find metadata backfill requests",
    description:
      "Find metadata backfill requests, newest first; filter by status (pending or processing for open work), requestId, project or scope. Each page is filled up to the answer's size (about 24,000 characters); limit caps it lower. Every request that stays listed comes exactly once; the first page gives total. Each request carries sourceSessionCount; work_get_metadata_backfill_context reads its Sessions. " +
      implementationDetail,
    inputShape: mcpMetadataBackfillRequestQuerySchema.shape,
    schema: mcpMetadataBackfillRequestQuerySchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid metadata backfill request query.",
    run: (input) => {
      const { budget, row } = requestListBudget<CountedSources<MetadataBackfillRequest>>(
        "metadata_backfill_requests",
        KEYSET_CURSOR_SHAPES.backfillRequests,
        input.cursor,
      );
      const result = store.listMetadataBackfillRequestsByCursor({
        ...input,
        limit: input.limit ?? BACKFILL_REQUESTS_PAGE_LIMIT,
        budget,
      });
      if (result.outcome !== "metadata_backfill_requests") return result;
      return fitAnswer(requestsAnswer({ ...result, items: result.items.map(row) }), ["items"]);
    },
  });

  registerStoreTool("work_get_metadata_backfill_context", {
    title: "Get metadata backfill context",
    description:
      "Obtain the request's saved Sessions that still have a gap, with their current metadata, in the order the request saved them, before inspecting their worktree, diff, or handoff evidence. Each page is filled up to the answer's size (about 24,000 characters); limit caps it lower. Every Session that keeps a gap is listed exactly once while others are filled. The request carries sourceSessionCount. A read advances a pending request to processing; a read from the start completes it once none of its Sessions keeps a gap, and notCollected then counts the gaps left outside it. An empty list does not mean completed: a paused project's Sessions are not listed and keep the request open. Do not infer changed files from the returned counts or text. " +
      implementationDetail +
      " " +
      metadataBackfillContract,
    inputShape: metadataBackfillRequestContextQuerySchema.shape,
    schema: metadataBackfillRequestContextQuerySchema,
    annotations: ADDITIVE_IDEMPOTENT,
    paged: true,
    invalidMessage: "Invalid metadata backfill context query.",
    run: (input, { serverStatus: server }) => {
      const { budget, row } = fittedBudget({
        capacity: AGENT_ANSWER_CHARACTERS,
        frame: (frame: { request: MetadataBackfillRequest }) =>
          answerFrameLength(
            backfillContextAnswer({
              outcome: "metadata_backfill_context",
              request: countedSources(frame.request),
              items: [],
              completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.backfillContext),
              ...(frame.request.status === "completed" ? { notCollected: Number.MAX_SAFE_INTEGER } : {}),
            }),
          ) + addedLength({ server }),
        row: backfillRow,
        form: BACKFILL_ROW,
      });
      const result = store.getMetadataBackfillContextForAgent({
        ...input,
        limit: input.limit ?? BACKFILL_CONTEXT_PAGE_LIMIT,
        budget,
      });
      if (result.outcome !== "metadata_backfill_context") return result;
      return fitAnswer(
        backfillContextAnswer({
          ...result,
          request: countedSources(result.request),
          items: result.items.map(row),
        }),
        ["items"],
        addedLength({ server }),
      );
    },
  });

  registerStoreTool("work_apply_metadata_backfill", {
    title: "Apply session metadata backfill",
    description:
      "Apply explicit changed-files, verification, and optional Git metadata updates to existing Sessions, with the context's requestId; it completes once its own gaps are filled, and notCollected then counts the gaps left outside it. Updates are policy-gated and create no Session; duplicate sessionIds are returned as failures after the first occurrence is processed. Receipt: code → 0-based places in updates (project_changed: resend). outcome skipped: the whole batch, nothing written." +
      WRITE_NOTES_CONTRACT +
      " " +
      implementationDetail +
      " " +
      metadataBackfillContract,
    inputShape: metadataBackfillApplyInputSchema.shape,
    schema: metadataBackfillApplyInputSchema,
    validationNotes: [
      "updates must contain 1 to 100 entries. For each sessionId, the handler processes the first update and returns each later duplicate as a failure in the result.",
      "Within each update, a changedFileChanges entry with status=renamed must include previousPath; timestamps with offsets are normalized to UTC, future values are rejected, and an invalid startedAt after completedAt is not applied and produces a warning.",
    ],
    annotations: OVERWRITE_IDEMPOTENT,
    invalidMessage: "Invalid metadata backfill payload.",
    observe: (input) => store.observeMetadataBackfill(input),
    run: (input, _context, observed) => store.applyMetadataBackfill(input, observed),
    receipt: (result, input, around) =>
      toBackfillApplyReceipt(input, result as ReturnType<AgentStore["applyMetadataBackfill"]>, around),
  });

  registerStoreTool("work_cancel_metadata_backfill", {
    title: "Cancel a metadata backfill request",
    description:
      "Cancel a pending or processing metadata backfill request when there is nothing to correct or the user no longer wants it; other states return metadata_backfill_cancel_rejected with status. " +
      implementationDetail,
    inputShape: cancelMetadataBackfillRequestInputSchema.shape,
    schema: cancelMetadataBackfillRequestInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid metadata backfill cancellation payload.",
    run: (input) => store.cancelMetadataBackfillRequest(input.requestId),
    receipt: (result, _input, around) =>
      toBackfillCancelReceipt(result as ReturnType<AgentStore["cancelMetadataBackfillRequest"]>, around),
  });

  registerStoreTool("work_preview_handoff_import", {
    title: "Preview historical handoff import",
    description:
      "Dry-run a tracked project's handoff directory: lists eligible, already imported, excluded, blocked, pending, planning-only, unreadable, and non-regular (such as a named pipe) handoffs with reasons. Never creates Sessions; non-tracked projects are skipped before any handoff file is read.",
    inputShape: handoffImportOptionsSchema.shape,
    schema: handoffImportOptionsSchema,
    annotations: READ_ONLY,
    invalidMessage: "Invalid handoff import preview payload.",
    run: (input) => store.previewHandoffImport(input),
  });

  registerStoreTool("work_import_handoffs", {
    title: "Import selected historical handoffs",
    description:
      "Import the sourcePaths selected after work_preview_handoff_import. Only eligible completed handoffs are imported; snapshots are kept, stable keys prevent duplicates and policy is checked before each read. Receipt: code → 0-based places in sourcePaths.",
    inputShape: handoffImportApplyInputSchema.shape,
    schema: handoffImportApplyInputSchema,
    annotations: ADDITIVE_IDEMPOTENT,
    invalidMessage: "Invalid handoff import payload.",
    observe: (input) => store.observeHandoffImport(input),
    run: (input, _context, observed) => store.importHandoffs(input, observed),
    receipt: (result, _input, around) =>
      toHandoffImportReceipt(result as ReturnType<AgentStore["importHandoffs"]>, around),
  });

  registerToolDispatchers(server, registeredStoreTools);
  registerToolContractsResource(server, [...registeredStoreTools.values()]);

  server.registerPrompt(
    "finalize-work",
    {
      title: "Save this work to Work Intelligence",
      description: "Record the work just finished in this workspace as a Work Intelligence Session.",
    },
    () => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: PROMPT_TEXT.finalizeWork[language](),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "synthesize-report",
    {
      title: "Organize a Work Intelligence report",
      description: "Create or pick up a report synthesis request and write the grounded report summary.",
      argsSchema: {
        period: z.enum(["day", "week", "month", "quarter", "year", "custom"]).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
      },
    },
    ({ period, from, to }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              period === "custom"
                ? PROMPT_TEXT.customReport[language]({ from, to })
                : PROMPT_TEXT.periodReport[language]({ period }),
          },
        },
      ],
    }),
  );

  return server;
}
