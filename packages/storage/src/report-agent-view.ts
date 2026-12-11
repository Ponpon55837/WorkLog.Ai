import type {
  Completeness,
  ReportBlock,
  ReportEvidence,
  ReportInsight,
  ReportProjectSummary,
  ReportQueryResult,
  ReportSource,
  ReportSourcePreview,
  ReportSourcesResult,
  ReportSynthesisContextFrame,
  ReportSynthesisContextQueryResult,
  ReportSynthesisContextResult,
  ReportSynthesisRequest,
  ReportSynthesisRequestNotReadyResult,
  WorkReport,
  WorkSessionRecord,
} from "@work-intelligence/core";
import {
  KEYSET_CURSOR_SHAPES,
  combineCompleteness,
  itemWeight,
  serializedLength,
  widestCompleteness,
} from "@work-intelligence/core";

/*
 * The Agent's report reads (`work_get_report`, `work_get_report_context` with view agent). A read is a keyset walk over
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
  readWith: { source: "work_get_session"; details: "work_get_report" | "work_get_report_context"; view: "full" };
}

export type BoundedSourceIds<T extends { sourceSessionIds: string[] }> = T & { sourceSessionIdsOmittedCount?: number };

/** Evidence names its Session by id only: the Session's preview is on the same page. */
export type AgentReportEvidence = Omit<ReportEvidence, "sessionTitle" | "projectName">;

/** A page's sources as the Agent reads them: previews, and their evidence Session by Session. */
interface AgentSources {
  sessions: ReportSourcePreview[];
  evidence: AgentReportEvidence[];
  completeness: Completeness;
  projection: ReportAgentProjection;
}

/** The first page of `work_get_report`: the period's block, then the first sources. */
export type AgentReport = Omit<ReportBlock, "completeness"> & AgentSources;

/** A cursor page of `work_get_report`: its sources only. */
export type AgentReportPage = { outcome: "report_page" } & AgentSources;

export type AgentReportBlock = Omit<ReportBlock, "projects" | "risks"> & {
  projects: Array<BoundedSourceIds<ReportProjectSummary>>;
  risks: Array<BoundedSourceIds<ReportInsight>>;
};

type AgentRequest = Omit<ReportSynthesisRequest, "sourceSessionIds">;

export type AgentReportContext = Omit<
  ReportSynthesisContextResult,
  "request" | "report" | "sessions" | "evidence" | "handoffSummaries" | "handoffCharactersTruncated"
> & {
  request: AgentRequest;
  report?: AgentReportBlock;
  sessions: ReportSourcePreview[];
  evidence: AgentReportEvidence[];
  projection: ReportAgentProjection;
};

export type AgentReportNotReady = Omit<ReportSynthesisRequestNotReadyResult, "request"> & {
  request: AgentRequest;
  sourceSessionCount: number;
  projection: ReportAgentProjection;
};

const BLOCK_SOURCE_ID_LIMIT = 8;
const MIN_CHARACTERS = 12_000;
const MAX_CHARACTERS = 60_000;

function preview(session: WorkSessionRecord): ReportSourcePreview {
  return {
    id: session.id,
    title: session.title.slice(0, 120),
    summary: session.summary.slice(0, 240),
    completedAt: session.completedAt,
    verificationStatus: session.verification?.status ?? "not_supplied",
    truncatedFields: [session.title.length > 120 ? "title" : "", session.summary.length > 240 ? "summary" : ""].filter(
      Boolean,
    ),
  };
}

function agentEvidence({ sessionTitle: _title, projectName: _project, ...evidence }: ReportEvidence) {
  return evidence;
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

function projection(
  maxCharacters: number,
  details: "work_get_report" | "work_get_report_context",
  omittedFields: string[],
): ReportAgentProjection {
  return {
    version: 2,
    view: "agent",
    previewOnly: true,
    maxCharacters: clampCharacters(maxCharacters),
    omittedFields,
    budgetOmitted: {},
    readWith: { source: "work_get_session", details, view: "full" },
  };
}

/** The completeness the page can carry at its longest: the cursor's longest form and, if cut, the block's window. */
function widestFor(window: Completeness | undefined): Completeness {
  const cut = window?.state === "partial" && "unresumable" in window ? window.unresumable : undefined;
  return widestCompleteness(KEYSET_CURSOR_SHAPES.reportRequestSources, cut ? [cut.window] : []);
}

/** The block's lists that are not sources: the entries the block may drop, last first, to fit its answer. */
function blockFields(
  block: Pick<
    ReportBlock,
    "decisions" | "agentAutonomousDecisions" | "risks" | "projects" | "spanning" | "inProgress" | "trends"
  >,
): Array<[string, unknown[]]> {
  return [
    ["decisions", block.decisions],
    ["pendingDecisions", block.agentAutonomousDecisions.pendingItems],
    ["risks", block.risks],
    ["projects", block.projects],
    ["startedEarlier", block.spanning.startedEarlier],
    ["continuedLater", block.spanning.continuedLater],
    ["updatedInPeriod", block.spanning.updatedInPeriod],
    ["inProgress", block.inProgress.sessions],
    ["trends", block.trends],
  ];
}

/**
 * Bounds the block so its frame fits the answer: drops block entries, last first, until F <= B, and counts each drop.
 * The rest of the envelope is bounded by the input schemas; a frame still over B fails closed.
 */
function boundFrame(
  frame: { projection: ReportAgentProjection },
  fields: Array<[string, unknown[]]>,
  length: (frame: object) => number = frameLength,
): void {
  const measure = () => length(frame);
  let characters = measure();
  for (const [key, items] of fields) {
    while (items.length && characters > frame.projection.maxCharacters) {
      items.pop();
      frame.projection.budgetOmitted[key] = (frame.projection.budgetOmitted[key] ?? 0) + 1;
      characters = measure();
    }
  }
  if (characters > frame.projection.maxCharacters) throw new Error("Report projection envelope exceeded its budget.");
}

/**
 * The answer at most B. Pages are cut so that F + sum(w) <= B, except that a page always takes its first source
 * (`k >= 1`): a source whose evidence alone is heavier than the answer leaves the evidence that does not fit, last
 * first, counted in `budgetOmitted.evidence` (the Session's own read has all of it), then, on the first page, block
 * entries. This is the same longest-prefix rule, one level down: the source's evidence `e1..em` keeps
 * `max{ j : F + preview + e1 + ... + ej <= B }`.
 */
function fitAnswer<T extends { evidence: unknown[]; projection: ReportAgentProjection }>(
  answer: T,
  fields: Array<[string, unknown[]]>,
): T {
  boundFrame(answer, [["evidence", answer.evidence], ...fields], (frame) => serializedLength(frame));
  return answer;
}

function blockOf(report: WorkReport): ReportBlock {
  const {
    sourceSessionIds: _ids,
    sessions: _sessions,
    completedWork: _completed,
    evidence: _evidence,
    evidencePageInfo: _page,
    sessionTruncation: _legacy,
    ...block
  } = report;
  return block;
}

/** A copy of the block whose lists `boundFrame` may shorten. */
function blockCopy(block: ReportBlock): ReportBlock {
  return {
    ...block,
    decisions: [...block.decisions],
    risks: [...block.risks],
    projects: [...block.projects],
    trends: [...block.trends],
    agentAutonomousDecisions: {
      ...block.agentAutonomousDecisions,
      pendingItems: [...block.agentAutonomousDecisions.pendingItems],
    },
    spanning: {
      startedEarlier: [...block.spanning.startedEarlier],
      continuedLater: [...block.spanning.continuedLater],
      updatedInPeriod: [...block.spanning.updatedInPeriod],
    },
    inProgress: { total: block.inProgress.total, sessions: [...block.inProgress.sessions] },
  };
}

/** The first page's frame of `work_get_report`: the bounded block with empty sources. */
function reportFrame(
  report: WorkReport,
  maxCharacters: number,
): Omit<AgentReport, "completeness"> & { completeness: Completeness } {
  const { completeness: window, ...block } = blockCopy(blockOf(report));
  const frame = {
    ...block,
    sessions: [],
    evidence: [],
    completeness: widestFor(window),
    projection: projection(maxCharacters, "work_get_report", ["completedWork", "sessionDetails"]),
  };
  boundFrame(frame, blockFields(frame));
  return frame;
}

function cursorPageFrame(maxCharacters: number, details: "work_get_report" | "work_get_report_context") {
  return {
    sessions: [],
    evidence: [],
    completeness: widestFor(undefined),
    projection: projection(maxCharacters, details, ["completedWork", "sessionDetails"]),
  };
}

/** F of a `work_get_report` page: the first page's bounded block, or a cursor page's envelope. */
export function agentReportFrameLength(report: WorkReport | undefined, maxCharacters: number): number {
  return frameLength(
    report
      ? reportFrame(report, maxCharacters)
      : { outcome: "report_page", ...cursorPageFrame(maxCharacters, "work_get_report") },
  );
}

function pageSources(sources: readonly ReportSource[]): Pick<AgentSources, "sessions" | "evidence"> {
  return {
    sessions: sources.map((source) => preview(source.session)),
    evidence: sources.flatMap((source) => source.evidence.map(agentEvidence)),
  };
}

export function toAgentReport(input: ReportSourcesResult, maxCharacters: number): AgentReport | AgentReportPage {
  const page = pageSources(input.sources);
  if (!input.report) {
    return fitAnswer(
      {
        outcome: "report_page" as const,
        ...cursorPageFrame(maxCharacters, "work_get_report"),
        ...page,
        completeness: input.completeness,
      },
      [],
    );
  }
  const frame = reportFrame(input.report, maxCharacters);
  // The block's window (its lists cover the newest Sessions only) rides along with the sources' own cursor.
  const completeness = combineCompleteness(input.completeness, [input.report.completeness]);
  const answer = { ...frame, ...page, completeness };
  return fitAnswer(answer, blockFields(answer));
}

/**
 * MCP view=full: the whole report in one answer, every evidence entry included, without `sessionTruncation` or the
 * Web's evidence page (`completeness` is the one place that says the period was cut; REST keeps both).
 */
export function toFullReport(
  input: ReportQueryResult,
): Omit<WorkReport, "sessionTruncation" | "evidencePageInfo"> | Exclude<ReportQueryResult, WorkReport> {
  if (input.outcome !== "report") return input;
  const { sessionTruncation: _legacy, evidencePageInfo: _page, ...report } = input;
  return report;
}

function boundSourceIds<T extends { sourceSessionIds: string[] }>(item: T): BoundedSourceIds<T> {
  if (item.sourceSessionIds.length <= BLOCK_SOURCE_ID_LIMIT) return item;
  return {
    ...item,
    sourceSessionIds: item.sourceSessionIds.slice(0, BLOCK_SOURCE_ID_LIMIT),
    sourceSessionIdsOmittedCount: item.sourceSessionIds.length - BLOCK_SOURCE_ID_LIMIT,
  };
}

function agentRequest(request: ReportSynthesisRequest): AgentRequest {
  const { sourceSessionIds: _ids, ...rest } = request;
  return rest;
}

const CONTEXT_OMITTED = ["request.sourceSessionIds", "report.completedWork", "sessionDetails", "handoffSummaries"];

/** The frame of a context page in the Agent view: request, the first page's bounded block and coverage, empty sources. */
function contextFrame(
  { request, report, coverage }: ReportSynthesisContextFrame,
  maxCharacters: number,
  extra: object,
): Omit<AgentReportContext, "completeness"> & { completeness: Completeness } {
  const block: AgentReportBlock | undefined = report && {
    ...blockCopy(report),
    projects: report.projects.map(boundSourceIds),
    risks: report.risks.map(boundSourceIds),
  };
  const result = {
    ...extra,
    outcome: "report_context" as const,
    request: agentRequest(request),
    ...(block ? { report: block } : {}),
    ...(coverage ? { coverage } : {}),
    sessions: [],
    evidence: [],
    completeness: widestFor(report?.completeness),
    projection: projection(maxCharacters, "work_get_report_context", CONTEXT_OMITTED),
  };
  if (block) boundFrame(result, blockFields(block));
  return result;
}

/** F of a context page in the Agent view; `extra` is what the MCP adds to every answer (its server status). */
export function agentContextFrameLength(
  frame: ReportSynthesisContextFrame,
  maxCharacters: number,
  extra: object = {},
): number {
  return frameLength(contextFrame(frame, maxCharacters, extra));
}

export function toAgentReportContext(
  input: ReportSynthesisContextQueryResult,
  maxCharacters: number,
  extra: object = {},
):
  | AgentReportContext
  | AgentReportNotReady
  | Exclude<ReportSynthesisContextQueryResult, ReportSynthesisContextResult | ReportSynthesisRequestNotReadyResult> {
  if (input.outcome === "report_synthesis_request_not_ready") {
    return {
      ...extra,
      ...input,
      request: agentRequest(input.request),
      sourceSessionCount: input.request.sourceSessionIds.length,
      projection: projection(maxCharacters, "work_get_report_context", ["request.sourceSessionIds"]),
    };
  }
  if (input.outcome !== "report_context") return { ...extra, ...input };
  const { report, completeness } = input;
  const answer = {
    ...contextFrame(input, maxCharacters, extra),
    sessions: input.sessions.map(preview),
    evidence: input.evidence.map(agentEvidence),
    completeness: report ? combineCompleteness(completeness, [report.completeness]) : completeness,
  };
  return fitAnswer(answer, answer.report ? blockFields(answer.report) : []);
}
