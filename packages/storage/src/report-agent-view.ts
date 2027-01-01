import type {
  AnswerId,
  AnswerLabel,
  Completeness,
  ProjectRecord,
  ReportBlock,
  ReportNote,
  ReportEvidence,
  ReportInsight,
  ReportPageFrame,
  ReportProjectSummary,
  ReportQueryResult,
  ReportQueryArguments,
  ReportSource,
  ReportSourcePreview,
  ReportSourcesResult,
  ReportSpanningList,
  ReportSpanningSession,
  ReportSpanningSessions,
  ReportSynthesisContextFrame,
  ReportSynthesisContextQueryResult,
  ReportSynthesisContextResult,
  ReportSynthesisRequest,
  ReportSynthesisRequestNotReadyResult,
  SessionDecisionRecord,
  WorkReport,
  WorkSessionRecord,
} from "@work-intelligence/core";
import {
  AGENT_LABEL_WIDTH,
  KEYSET_CURSOR_SHAPES,
  answerId,
  answerLabel,
  answerRecordId,
  combineCompleteness,
  countedSources,
  itemWeight,
  serializedLength,
  widestCompleteness,
} from "@work-intelligence/core";
import { truncateAtCodeUnitLimit, sliceWholeCharacters } from "@work-intelligence/shared";
import { withoutRepeatedUpdate } from "./digest.js";
import { sessionSource, withSource, type Sourced, type SessionSources } from "./session-source.js";
import { recordedVerification } from "./session-verification.js";
import { marksOf } from "./stored-fields.js";

/*
 * The Agent's report reads (`work_get_report` with view agent, `work_get_report_context`). A read is a keyset walk over
 * source Sessions, each with its own evidence (`ReportSource`): a page is the longest prefix of sources whose previews
 * and evidence fit the answer with its frame (`k = max{ j : F + w1 + ... + wj <= B }`, `k >= 1`). F is the first page's
 * period block (bounded on its own, below) or, on a cursor page, the page's envelope alone.
 */

export interface ReportAgentProjection {
  version: 2;
  view: "agent";
  previewOnly: true;
  maxCharacters: number;
  omittedFields: string[];
  /** Block entries left out so the block fits the answer; the sources are never cut here, they page. */
  budgetOmitted: Record<string, number>;
  /** Beside `source` and `details`, every key is an argument of `details`: together they ask for this same report. */
  readWith: { source: "work_get_session"; details: "work_get_report"; view: "full" } & WithRecordIds<
    ReportQueryArguments,
    "projectId"
  >;
}

/** The context has one form, so its projection names no view; full text is one read of the Session away. */
type ReportContextProjection = Omit<ReportAgentProjection, "view" | "readWith"> & {
  readWith: { source: "work_get_session" };
};

export type BoundedSourceIds<T extends { sourceSessionIds: string[] }> = T & { sourceSessionIdsOmittedCount?: number };

/** `T` with its record ids `K` as an answer gives them: one no operation takes is marked instead (`answerRecordId`). */
type WithRecordIds<T, K extends string> = Omit<T, K> & AnswerId<K>;

/** Evidence names its Session by id only: the Session's preview is on the same page. */
export type AgentReportEvidence = WithRecordIds<
  Omit<ReportEvidence, "sessionTitle" | "projectName">,
  "sessionId" | "evidenceId"
>;

type AgentSourcePreview = Sourced<WithRecordIds<ReportSourcePreview, "id">>;

/** The period's block with the record ids of its entries as an answer gives them. */
type ShownBlock = Omit<
  ReportBlock,
  "project" | "decisions" | "notes" | "risks" | "projects" | "agentAutonomousDecisions" | "spanning" | "inProgress"
> & {
  project?: WithRecordIds<ProjectRecord, "id">;
  decisions: {
    total: number;
    items: Array<
      WithRecordIds<
        Omit<SessionDecisionRecord, "position" | "reviewedAt" | "reviewRequestId">,
        "id" | "sessionId" | "projectId" | "knowledgeId"
      >
    >;
  };
  notes: { total: number; items: Array<WithRecordIds<ReportNote, "sessionId">> };
  risks: Array<BoundedSourceIds<ReportInsight>>;
  projects: Array<BoundedSourceIds<WithRecordIds<ReportProjectSummary, "projectId">>>;
  agentAutonomousDecisions: Omit<ReportBlock["agentAutonomousDecisions"], "pendingItems"> & {
    pendingItems: Array<
      WithRecordIds<
        Omit<SessionDecisionRecord, "origin" | "reviewStatus">,
        "id" | "sessionId" | "projectId" | "knowledgeId"
      >
    >;
  };
  spanning: Record<ReportSpanningList, SpanningSession[]> & Pick<ReportSpanningSessions, "total">;
  inProgress: { total: number; sessions: SpanningSession[] };
};
type SpanningSession = Sourced<Omit<WithRecordIds<ReportSpanningSession, "id">, "updatedAt">> & { updatedAt?: string };

/** A page's sources as the Agent reads them: previews, and their evidence Session by Session. */
interface AgentSources {
  sessions: AgentSourcePreview[];
  evidence: AgentReportEvidence[];
  completeness: Completeness;
  projection: ReportAgentProjection;
}

/** The first page of `work_get_report`: the period's block, then the first sources. */
export type AgentReport = Omit<ShownBlock, "completeness"> & AgentSources;

/** `work_get_report` with view full: the report, its Sessions with where each was made. */
type FullReport = Omit<WorkReport, "sessions" | "completedWork" | "spanning" | "inProgress"> & {
  sessions: Array<Sourced<WorkSessionRecord>>;
  completedWork: Array<Sourced<WorkSessionRecord>>;
  spanning: Record<ReportSpanningList, Array<Sourced<ReportSpanningSession>>> & Pick<ReportSpanningSessions, "total">;
  inProgress: { total: number; sessions: Array<Sourced<ReportSpanningSession>> };
};

/** A cursor page of `work_get_report`: its sources only. */
export type AgentReportPage = { outcome: "report_page" } & AgentSources;

/** The period's block in a context: its free texts cut to a label, its lists cut by the answer. */
export type AgentReportBlock = Omit<ShownBlock, "project" | "timezone" | "periodSummary"> &
  AnswerLabel<"timezone" | "periodSummary"> & {
    project?: Omit<ProjectRecord, "id" | "name" | "rootPath" | "repositoryUrl"> &
      AnswerId<"id"> &
      AnswerLabel<"name" | "rootPath" | "repositoryUrl">;
  };

type AgentRequest = Omit<
  ReportSynthesisRequest,
  | "id"
  | "idempotencyKey"
  | "projectId"
  | "projectName"
  | "timeZone"
  | "calendarKey"
  | "failureReason"
  | "sourceSessionIds"
> &
  AnswerId<"id" | "projectId" | "calendarKey"> &
  AnswerLabel<"idempotencyKey" | "projectName" | "timeZone" | "failureReason">;

export type AgentReportContext = Omit<
  ReportSynthesisContextResult,
  "request" | "report" | "sessions" | "evidence" | "handoffSummaries" | "handoffCharactersTruncated"
> & {
  request: AgentRequest;
  report?: AgentReportBlock;
  sessions: AgentSourcePreview[];
  evidence: AgentReportEvidence[];
  projection: ReportContextProjection;
};

export type AgentReportNotReady = Omit<ReportSynthesisRequestNotReadyResult, "request"> & {
  request: AgentRequest;
  /** Left out where the request's list cannot be read, which `request.unreadable` says. */
  sourceSessionCount?: number;
  projection: ReportContextProjection;
};

const BLOCK_SOURCE_ID_LIMIT = 8;
const PERIOD_SUMMARY_WIDTH = 602;
const MIN_CHARACTERS = 12_000;
const MAX_CHARACTERS = 60_000;

/** `value` with each field named in `shown` given in its place by what `shown` has for it. */
function withShown(value: object, shown: Readonly<Record<string, object>>): object {
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, field]) =>
      Object.hasOwn(shown, key) ? Object.entries(shown[key]!) : [[key, field]],
    ),
  );
}

/** `item` with the ids it has under `keys` given by `answerRecordId`, each in its place. */
function withRecordIds<T extends object, K extends keyof T & string>(
  item: T,
  ...keys: readonly K[]
): WithRecordIds<T, K> {
  const ids = keys.flatMap((key) => (typeof item[key] === "string" ? [[key, answerRecordId(key, item[key])]] : []));
  return withShown(item, Object.fromEntries(ids)) as WithRecordIds<T, K>;
}

/** The source ids that an operation takes, at most `limit` of them, with how many of the item's `total` they leave out. */
function boundSourceIds<T extends { sourceSessionIds: string[] }>(
  item: T,
  total: number,
  limit: number,
): BoundedSourceIds<T> {
  const taken = item.sourceSessionIds.filter((id) => !("idOmitted" in answerRecordId("id", id))).slice(0, limit);
  const omitted = total - taken.length;
  return omitted === 0 ? item : { ...item, sourceSessionIds: taken, sourceSessionIdsOmittedCount: omitted };
}

function preview(session: WorkSessionRecord & Pick<ReportSourcePreview, "continuation">): AgentSourcePreview {
  return {
    ...answerRecordId("id", session.id),
    title: sliceWholeCharacters(session.title, 0, 120),
    summary: sliceWholeCharacters(session.summary, 0, 240),
    completedAt: session.completedAt,
    checkout: sessionSource(session.checkout),
    ...recordedVerification(session.verification),
    ...marksOf(session, ["verification"]),
    truncatedFields: [session.title.length > 120 ? "title" : "", session.summary.length > 240 ? "summary" : ""].filter(
      Boolean,
    ),
    ...(session.continuation === undefined ? {} : { continuation: session.continuation }),
  };
}

function agentEvidence({
  sessionTitle: _title,
  projectName: _project,
  ...evidence
}: ReportEvidence): AgentReportEvidence {
  return withRecordIds(evidence, "sessionId", "evidenceId");
}

/** `preview` in the context: cut between code points. Never wider than `preview`. */
function contextPreview(session: WorkSessionRecord): AgentSourcePreview {
  const { title: _title, summary: _summary, ...rest } = preview(session);
  return {
    title: truncateAtCodeUnitLimit(session.title, 120).text,
    summary: truncateAtCodeUnitLimit(session.summary, 240).text,
    ...rest,
  };
}

/**
 * w of a source: its preview and each of its evidence entries with the separator before it. The page's two arrays
 * each have one first entry without a separator, so a page is at most two characters shorter than F + sum(w).
 */
export function agentSourceWeight(source: ReportSource): number {
  return (
    itemWeight(preview(source.session)) +
    source.evidence.reduce((sum, item) => sum + itemWeight(agentEvidence(item)), 0)
  );
}

/**
 * F: the answer with no source, less the separator its first preview does not take. Each source's weight counts a
 * separator for its preview and for each evidence entry, so an answer is never longer than F + sum(w).
 */
function frameLength(frame: object): number {
  return serializedLength(frame) - 1;
}

function clampCharacters(maxCharacters: number): number {
  return Math.min(Math.max(Math.trunc(maxCharacters), MIN_CHARACTERS), MAX_CHARACTERS);
}

function contextProjection(maxCharacters: number, omittedFields: string[]): ReportContextProjection {
  return {
    version: 2,
    previewOnly: true,
    maxCharacters: clampCharacters(maxCharacters),
    omittedFields,
    budgetOmitted: {},
    readWith: { source: "work_get_session" },
  };
}

function reportProjection(maxCharacters: number, query: ReportQueryArguments): ReportAgentProjection {
  const { readWith, version, ...rest } = contextProjection(maxCharacters, ["completedWork", "sessionDetails"]);
  return {
    version,
    view: "agent",
    ...rest,
    readWith: { ...readWith, details: "work_get_report", view: "full", ...withRecordIds(query, "projectId") },
  };
}

/**
 * The completeness the page can carry at its longest: the cursor's longest form and, if cut, the block's window; the
 * pending form when the block is pending, which the page's completeness then is.
 */
function widestFor(window: Completeness | undefined): Completeness {
  const cut = window && "unresumable" in window ? window.unresumable : undefined;
  return widestCompleteness(
    KEYSET_CURSOR_SHAPES.reportRequestSources,
    cut ? [cut.window] : [],
    window?.state === "pending" ? window : undefined,
  );
}

/** A list a frame may shorten, by the name its drops are counted under, and how many there are when it is a part. */
type BoundedList = [key: string, items: unknown[], total?: number];

/** The block's lists that are not sources: the entries the block may drop, last first, to fit its answer. */
function blockFields(
  block: Pick<
    ShownBlock,
    "decisions" | "notes" | "agentAutonomousDecisions" | "risks" | "projects" | "spanning" | "inProgress" | "trends"
  >,
): BoundedList[] {
  return [
    ["notes", block.notes.items, block.notes.total],
    ["decisions", block.decisions.items, block.decisions.total],
    ["pendingDecisions", block.agentAutonomousDecisions.pendingItems, block.agentAutonomousDecisions.pending],
    ["risks", block.risks],
    ["projects", block.projects],
    ["startedEarlier", block.spanning.startedEarlier],
    ["continuedLater", block.spanning.continuedLater],
    ["updatedInPeriod", block.spanning.updatedInPeriod],
    ["inProgress", block.inProgress.sessions, block.inProgress.total],
    ["trends", block.trends],
  ];
}

/**
 * Bounds the block so its frame fits the answer: over the fields in the order given, drops entries, last first, until
 * F <= B, and counts what the list then leaves out of its total. What stays is the longest prefix, in the fields' reverse order, whose weights fit
 * beside the rest and the counts. Each entry is weighed once and the frame twice: O(|frame|). A frame whose envelope
 * alone is over B fails closed; the context's cannot be (its texts are labels), `work_get_report`'s can.
 */
function boundFrame(
  frame: { projection: Pick<ReportAgentProjection, "maxCharacters" | "budgetOmitted"> },
  fields: BoundedList[],
  length: (frame: object) => number = frameLength,
): void {
  const { maxCharacters, budgetOmitted } = frame.projection;
  let characters = length(frame);
  for (const [key, items, known] of fields) {
    if (characters <= maxCharacters) return;
    if (items.length === 0) continue;
    const total = known ?? items.length + (budgetOmitted[key] ?? 0);
    let marks = serializedLength(budgetOmitted);
    let kept = items.length;
    while (kept > 0 && characters > maxCharacters) {
      kept -= 1;
      // The first entry of a list has no separator before it.
      characters -= serializedLength(items[kept]) + (kept > 0 ? 1 : 0);
      budgetOmitted[key] = total - kept;
      const counted = serializedLength(budgetOmitted);
      characters += counted - marks;
      marks = counted;
    }
    items.length = kept;
  }
  if (length(frame) > maxCharacters) throw new Error("Report projection envelope exceeded its budget.");
}

/**
 * The answer at most B. Pages are cut so that F + sum(w) <= B, except that a page always takes its first source
 * (`k >= 1`): a source whose evidence alone is heavier than the answer leaves the evidence that does not fit, last
 * first, counted in `budgetOmitted.evidence` (the Session's own read has all of it), then, on the first page, block
 * entries. This is the same longest-prefix rule, one level down: the source's evidence `e1..em` keeps
 * `max{ j : F + preview + e1 + ... + ej <= B }`.
 */
function fitAnswer<
  T extends { evidence: unknown[]; projection: Pick<ReportAgentProjection, "maxCharacters" | "budgetOmitted"> },
>(answer: T, fields: BoundedList[]): T {
  boundFrame(answer, [["evidence", answer.evidence], ...fields], (frame) => serializedLength(frame));
  return answer;
}

function blockOf(report: WorkReport): ReportBlock {
  const {
    sourceSessionIds: _ids,
    sessions: _sessions,
    completedWork: _completed,
    evidence: _evidence,
    ...block
  } = report;
  return block;
}

/** The block as an answer gives it, in lists of its own that `boundFrame` may shorten. */
function shownBlock({ project, ...block }: ReportBlock, sources: SessionSources, sourceIdLimit = Infinity): ShownBlock {
  const sessions = (list: readonly ReportSpanningSession[]): SpanningSession[] =>
    sources.mark(list, ({ id }) => id).map((item) => withRecordIds(withoutRepeatedUpdate(item), "id"));
  return {
    ...block,
    ...(project ? { project: withRecordIds(project, "id") } : {}),
    decisions: {
      total: block.decisions.total,
      items: block.decisions.items.map(
        ({ position: _position, reviewedAt: _reviewedAt, reviewRequestId: _request, ...item }) =>
          withRecordIds(item, "id", "sessionId", "projectId", "knowledgeId"),
      ),
    },
    notes: { total: block.notes.total, items: block.notes.items.map((item) => withRecordIds(item, "sessionId")) },
    risks: block.risks.map((item) => boundSourceIds(item, item.sourceSessionCount, sourceIdLimit)),
    projects: block.projects.map((item) =>
      boundSourceIds(withRecordIds(item, "projectId"), item.sessionCount, sourceIdLimit),
    ),
    trends: [...block.trends],
    agentAutonomousDecisions: {
      ...block.agentAutonomousDecisions,
      // The list's name says both: every item is an Agent's own decision that waits for review.
      pendingItems: block.agentAutonomousDecisions.pendingItems.map(
        ({ origin: _origin, reviewStatus: _reviewStatus, ...item }) =>
          withRecordIds(item, "id", "sessionId", "projectId", "knowledgeId"),
      ),
    },
    spanning: {
      ...block.spanning,
      startedEarlier: sessions(block.spanning.startedEarlier),
      continuedLater: sessions(block.spanning.continuedLater),
      updatedInPeriod: sessions(block.spanning.updatedInPeriod),
    },
    inProgress: { total: block.inProgress.total, sessions: sessions(block.inProgress.sessions) },
  };
}

/** The first page's frame of `work_get_report`: the bounded block with empty sources. */
function reportFrame(
  report: WorkReport,
  query: ReportQueryArguments,
  maxCharacters: number,
  sources: SessionSources,
): Omit<AgentReport, "completeness"> & { completeness: Completeness } {
  const { completeness: window, ...block } = shownBlock(blockOf(report), sources);
  const frame = {
    ...block,
    sessions: [],
    evidence: [],
    completeness: widestFor(window),
    projection: reportProjection(maxCharacters, query),
  };
  boundFrame(frame, blockFields(frame));
  return frame;
}

function cursorPageFrame(query: ReportQueryArguments, maxCharacters: number) {
  return {
    sessions: [],
    evidence: [],
    completeness: widestFor(undefined),
    projection: reportProjection(maxCharacters, query),
  };
}

/** F of a `work_get_report` page: the first page's bounded block, or a cursor page's envelope. */
export function agentReportFrameLength(
  { report, query }: ReportPageFrame,
  maxCharacters: number,
  sources: SessionSources,
): number {
  return frameLength(
    report
      ? reportFrame(report, query, maxCharacters, sources)
      : { outcome: "report_page", ...cursorPageFrame(query, maxCharacters) },
  );
}

function pageSources(sources: readonly ReportSource[]): Pick<AgentSources, "sessions" | "evidence"> {
  return {
    sessions: sources.map((source) => preview(source.session)),
    evidence: sources.flatMap((source) => source.evidence.map(agentEvidence)),
  };
}

export function toAgentReport(
  input: ReportSourcesResult,
  maxCharacters: number,
  sources: SessionSources,
): AgentReport | AgentReportPage {
  const page = pageSources(input.sources);
  if (!input.report) {
    return fitAnswer(
      {
        outcome: "report_page" as const,
        ...cursorPageFrame(input.query, maxCharacters),
        ...page,
        completeness: input.completeness,
      },
      [],
    );
  }
  const frame = reportFrame(input.report, input.query, maxCharacters, sources);
  // The block's window (its lists cover the newest Sessions only) rides along with the sources' own cursor.
  const completeness = combineCompleteness(input.completeness, [input.report.completeness]);
  const answer = { ...frame, ...page, completeness };
  return fitAnswer(answer, blockFields(answer));
}

/** MCP view=full: the whole report in one answer, each Session row with where it was made. */
export function toFullReport(
  input: ReportQueryResult,
  sources: SessionSources,
): FullReport | Exclude<ReportQueryResult, WorkReport> {
  if (input.outcome !== "report") return input;
  const { spanning, inProgress } = input;
  const marked = (list: readonly ReportSpanningSession[]) => sources.mark(list, ({ id }) => id);
  return {
    ...input,
    sessions: input.sessions.map(withSource),
    completedWork: input.completedWork.map(withSource),
    spanning: {
      total: spanning.total,
      startedEarlier: marked(spanning.startedEarlier),
      continuedLater: marked(spanning.continuedLater),
      updatedInPeriod: marked(spanning.updatedInPeriod),
    },
    inProgress: { ...inProgress, sessions: marked(inProgress.sessions) },
  };
}

function agentRequest(request: ReportSynthesisRequest): AgentRequest {
  const { sourceSessionIds: _ids, ...rest } = request;
  return withShown(rest, {
    id: answerId("id", request.id),
    idempotencyKey: answerLabel("idempotencyKey", request.idempotencyKey),
    ...(request.projectId === undefined ? {} : { projectId: answerId("projectId", request.projectId) }),
    projectName: answerLabel("projectName", request.projectName),
    timeZone: answerLabel("timeZone", request.timeZone),
    // A stored key is a version and a hash, wider than a record's id.
    ...(request.calendarKey === undefined
      ? {}
      : { calendarKey: answerId("calendarKey", request.calendarKey, AGENT_LABEL_WIDTH) }),
    failureReason: answerLabel("failureReason", request.failureReason),
  }) as AgentRequest;
}

function contextBlock(report: ReportBlock, sources: SessionSources): AgentReportBlock {
  const { project } = report;
  return withShown(shownBlock(report, sources, BLOCK_SOURCE_ID_LIMIT), {
    ...(project
      ? {
          project: {
            project: withShown(project, {
              id: answerId("id", project.id),
              name: answerLabel("name", project.name),
              rootPath: answerLabel("rootPath", project.rootPath),
              repositoryUrl: answerLabel("repositoryUrl", project.repositoryUrl),
            }),
          },
        }
      : {}),
    timezone: answerLabel("timezone", report.timezone),
    periodSummary: answerLabel("periodSummary", report.periodSummary, PERIOD_SUMMARY_WIDTH),
  }) as AgentReportBlock;
}

const CONTEXT_OMITTED = ["request.sourceSessionIds", "report.completedWork", "sessionDetails", "handoffSummaries"];

/** The frame of a context page: request, the first page's bounded block and coverage, empty sources. */
function contextFrame(
  { request, notice, report, coverage }: ReportSynthesisContextFrame,
  maxCharacters: number,
  sources: SessionSources,
  extra: object,
): Omit<AgentReportContext, "completeness"> & { completeness: Completeness } {
  const block = report && contextBlock(report, sources);
  const result = {
    ...extra,
    outcome: "report_context" as const,
    request: agentRequest(request),
    ...(notice === undefined ? {} : { notice }),
    ...(block ? { report: block } : {}),
    ...(coverage ? { coverage } : {}),
    sessions: [],
    evidence: [],
    completeness: widestFor(report?.completeness),
    projection: contextProjection(maxCharacters, CONTEXT_OMITTED),
  };
  if (block) boundFrame(result, blockFields(block));
  return result;
}

/** F of a context page; `extra` is what the MCP adds to every answer (its server status). */
export function agentContextFrameLength(
  frame: ReportSynthesisContextFrame,
  maxCharacters: number,
  sources: SessionSources,
  extra: object = {},
): number {
  return frameLength(contextFrame(frame, maxCharacters, sources, extra));
}

export function toAgentReportContext(
  input: ReportSynthesisContextQueryResult,
  maxCharacters: number,
  sources: SessionSources,
  extra: object = {},
):
  | AgentReportContext
  | AgentReportNotReady
  | Exclude<ReportSynthesisContextQueryResult, ReportSynthesisContextResult | ReportSynthesisRequestNotReadyResult> {
  if (input.outcome === "report_synthesis_request_not_ready") {
    const { sourceSessionCount } = countedSources(input.request);
    return {
      ...extra,
      ...input,
      request: agentRequest(input.request),
      ...(sourceSessionCount === undefined ? {} : { sourceSessionCount }),
      projection: contextProjection(maxCharacters, ["request.sourceSessionIds"]),
    };
  }
  if (input.outcome === "skipped" && input.projectId !== undefined) {
    const { projectId, ...refused } = input;
    return { ...extra, ...refused, ...answerId("projectId", projectId) };
  }
  if (input.outcome !== "report_context") return { ...extra, ...input };
  const { report, completeness } = input;
  const answer = {
    ...contextFrame(input, maxCharacters, sources, extra),
    sessions: input.sessions.map(contextPreview),
    evidence: input.evidence.map(agentEvidence),
    completeness: report ? combineCompleteness(completeness, [report.completeness]) : completeness,
  };
  return fitAnswer(answer, answer.report ? blockFields(answer.report) : []);
}
