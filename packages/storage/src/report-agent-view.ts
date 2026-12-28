import type {
  AnswerId,
  AnswerLabel,
  Completeness,
  ProjectRecord,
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
  AGENT_LABEL_WIDTH,
  KEYSET_CURSOR_SHAPES,
  answerId,
  answerLabel,
  combineCompleteness,
  itemWeight,
  serializedLength,
  widestCompleteness,
} from "@work-intelligence/core";
import { truncateAtCodeUnitLimit, sliceWholeCharacters } from "@work-intelligence/shared";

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
  readWith: { source: "work_get_session"; details: "work_get_report"; view: "full" };
}

/** The context has one form, so its projection names no view; full text is one read of the Session away. */
type ReportContextProjection = Omit<ReportAgentProjection, "view" | "readWith"> & {
  readWith: { source: "work_get_session" };
};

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

/** The period's block in a context: its free texts cut to a label, its lists cut by the answer. */
export type AgentReportBlock = Omit<ReportBlock, "project" | "timezone" | "periodSummary" | "projects" | "risks"> &
  AnswerLabel<"timezone" | "periodSummary"> & {
    project?: Omit<ProjectRecord, "id" | "name" | "rootPath" | "repositoryUrl"> &
      AnswerId<"id"> &
      AnswerLabel<"name" | "rootPath" | "repositoryUrl">;
    projects: Array<BoundedSourceIds<ReportProjectSummary>>;
    risks: Array<BoundedSourceIds<ReportInsight>>;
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

/** A source in the context. An id no read accepts is marked, so its Session is still listed once. */
type ContextSourcePreview = Omit<ReportSourcePreview, "id"> & AnswerId<"id">;
type ContextEvidence = Omit<AgentReportEvidence, "sessionId"> & AnswerId<"sessionId">;

export type AgentReportContext = Omit<
  ReportSynthesisContextResult,
  "request" | "report" | "sessions" | "evidence" | "handoffSummaries" | "handoffCharactersTruncated"
> & {
  request: AgentRequest;
  report?: AgentReportBlock;
  sessions: ContextSourcePreview[];
  evidence: ContextEvidence[];
  projection: ReportContextProjection;
};

export type AgentReportNotReady = Omit<ReportSynthesisRequestNotReadyResult, "request"> & {
  request: AgentRequest;
  sourceSessionCount: number;
  projection: ReportContextProjection;
};

const BLOCK_SOURCE_ID_LIMIT = 8;
/** The JSON text of the longest Session id a read or a saved report takes: 200 units, each up to six characters. */
const SOURCE_ID_WIDTH = 1_202;
const PERIOD_SUMMARY_WIDTH = 602;
const MIN_CHARACTERS = 12_000;
const MAX_CHARACTERS = 60_000;

function preview(session: WorkSessionRecord): ReportSourcePreview {
  return {
    id: session.id,
    title: sliceWholeCharacters(session.title, 0, 120),
    summary: sliceWholeCharacters(session.summary, 0, 240),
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

/** `preview` in the context: cut between code points, an id no read accepts marked. Never wider than `preview`. */
function contextPreview(session: WorkSessionRecord): ContextSourcePreview {
  const { id, title: _title, summary: _summary, ...rest } = preview(session);
  return {
    ...answerId("id", id, SOURCE_ID_WIDTH),
    title: truncateAtCodeUnitLimit(session.title, 120).text,
    summary: truncateAtCodeUnitLimit(session.summary, 240).text,
    ...rest,
  };
}

function contextEvidence(evidence: ReportEvidence): ContextEvidence {
  const { sessionId, ...rest } = agentEvidence(evidence);
  return { ...answerId("sessionId", sessionId, SOURCE_ID_WIDTH), ...rest };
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

function projection(maxCharacters: number, omittedFields: string[]): ReportAgentProjection {
  return {
    version: 2,
    view: "agent",
    previewOnly: true,
    maxCharacters: clampCharacters(maxCharacters),
    omittedFields,
    budgetOmitted: {},
    readWith: { source: "work_get_session", details: "work_get_report", view: "full" },
  };
}

function contextProjection(maxCharacters: number, omittedFields: string[]): ReportContextProjection {
  const { view: _view, ...rest } = projection(maxCharacters, omittedFields);
  return { ...rest, readWith: { source: "work_get_session" } };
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
 * Bounds the block so its frame fits the answer: over the fields in the order given, drops entries, last first, until
 * F <= B, and counts each drop. What stays is the longest prefix, in the fields' reverse order, whose weights fit
 * beside the rest and the counts. Each entry is weighed once and the frame twice: O(|frame|). A frame whose envelope
 * alone is over B fails closed; the context's cannot be (its texts are labels), `work_get_report`'s can.
 */
function boundFrame(
  frame: { projection: Pick<ReportAgentProjection, "maxCharacters" | "budgetOmitted"> },
  fields: Array<[string, unknown[]]>,
  length: (frame: object) => number = frameLength,
): void {
  const { maxCharacters, budgetOmitted } = frame.projection;
  let characters = length(frame);
  for (const [key, items] of fields) {
    if (characters <= maxCharacters) return;
    if (items.length === 0) continue;
    const before = budgetOmitted[key] ?? 0;
    let marks = serializedLength(budgetOmitted);
    let kept = items.length;
    while (kept > 0 && characters > maxCharacters) {
      kept -= 1;
      // The first entry of a list has no separator before it.
      characters -= serializedLength(items[kept]) + (kept > 0 ? 1 : 0);
      budgetOmitted[key] = before + items.length - kept;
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
>(answer: T, fields: Array<[string, unknown[]]>): T {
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
    projection: projection(maxCharacters, ["completedWork", "sessionDetails"]),
  };
  boundFrame(frame, blockFields(frame));
  return frame;
}

function cursorPageFrame(maxCharacters: number) {
  return {
    sessions: [],
    evidence: [],
    completeness: widestFor(undefined),
    projection: projection(maxCharacters, ["completedWork", "sessionDetails"]),
  };
}

/** F of a `work_get_report` page: the first page's bounded block, or a cursor page's envelope. */
export function agentReportFrameLength(report: WorkReport | undefined, maxCharacters: number): number {
  return frameLength(
    report ? reportFrame(report, maxCharacters) : { outcome: "report_page", ...cursorPageFrame(maxCharacters) },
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
        ...cursorPageFrame(maxCharacters),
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

/** The first ids, and how many of the item's `total` sources they leave out. */
function boundSourceIds<T extends { sourceSessionIds: string[] }>(item: T, total: number): BoundedSourceIds<T> {
  const sourceSessionIds = item.sourceSessionIds.slice(0, BLOCK_SOURCE_ID_LIMIT);
  const omitted = total - sourceSessionIds.length;
  return { ...item, sourceSessionIds, ...(omitted > 0 ? { sourceSessionIdsOmittedCount: omitted } : {}) };
}

/** `value` with each field named in `shown` given in its place by what `shown` has for it. */
function withShown(value: object, shown: Readonly<Record<string, object>>): object {
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, field]) =>
      Object.hasOwn(shown, key) ? Object.entries(shown[key]!) : [[key, field]],
    ),
  );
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

function contextBlock(report: ReportBlock): AgentReportBlock {
  const { project } = report;
  const block = {
    ...blockCopy(report),
    projects: report.projects.map((project) => boundSourceIds(project, project.sessionCount)),
    risks: report.risks.map((risk) => boundSourceIds(risk, risk.sourceSessionCount)),
  };
  return withShown(block, {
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
  { request, report, coverage }: ReportSynthesisContextFrame,
  maxCharacters: number,
  extra: object,
): Omit<AgentReportContext, "completeness"> & { completeness: Completeness } {
  const block = report && contextBlock(report);
  const result = {
    ...extra,
    outcome: "report_context" as const,
    request: agentRequest(request),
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
    ...contextFrame(input, maxCharacters, extra),
    sessions: input.sessions.map(contextPreview),
    evidence: input.evidence.map(contextEvidence),
    completeness: report ? combineCompleteness(completeness, [report.completeness]) : completeness,
  };
  return fitAnswer(answer, answer.report ? blockFields(answer.report) : []);
}
