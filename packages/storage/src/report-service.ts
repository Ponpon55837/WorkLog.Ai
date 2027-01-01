import type { DatabaseSync } from "node:sqlite";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import type {
  ReportKnowledgeCounts,
  ProjectRecord,
  ReportEvidenceKind,
  ReportExportFormat,
  ReportExportResult,
  ReportInProgressSessions,
  ReportPeriod,
  ReportQueryResult,
  ReportDecisions,
  ReportNotes,
  ReportProjectSummary,
  ReportSpanningList,
  ReportSpanningSession,
  ReportSpanningSessions,
  ReportVerificationStatus,
  TimelineDayTotal,
  SessionDecisionRecord,
  SkippedReportResult,
  WorkReportPeriod,
  WorkReport,
  WorkSessionRecord,
} from "@work-intelligence/core";
import {
  CALENDAR_RANGE_RULES,
  COMPLETE,
  SESSION_DECISION_REVIEW_STATUSES,
  calendarDateIn,
  calendarRangeIssue,
  filenamePart,
  isCalendarDate,
  isCalendarRangeIssue,
  readingZone,
  reportCalendarInstants,
  reportCalendarParts,
  resolveCalendarRange,
  storedCalendarRange,
  type CalendarRangeIssue,
  type ClosedCalendarRange,
  type ReportCalendarParts,
  type UnreadableReportSessions,
} from "@work-intelligence/core";
import { windowScan } from "./query/scan-window.js";
import {
  buildSourceReportEvidence,
  filterReportEvidence,
  readEvidenceRows,
  type ReportEvidenceRows,
} from "./report-source-evidence.js";
import { ReportBuilder } from "./report-builder.js";
import { periodRiskFacts, reportRisk, reportRiskFacts, type ReportRiskFact } from "./report-wording.js";
import { REPORT_SUMMARY_TEXT } from "./report-summary-text.js";
import { SERVER_NOTE_SQL } from "./server-facts.js";
import { CHANGED_FILES_NORMAL } from "./search-repository.js";
import { SESSION_NOT_IN_PROGRESS_SQL, type SessionListOptions } from "./session-repository.js";
import {
  buildReportDays,
  buildReportTimeSlots,
  buildReportTrends,
  compareReportMetric,
  getReportRange,
  getReportTrendGranularity,
  type ReportPeriodSession,
  type ReportTimelineRow,
} from "./report-utils.js";
import { OPEN_DECISION_SQL } from "./query/attention-index-sql.js";
import { LIVE_DECISION_SQL, LIVE_FEEDBACK_SQL, SESSION_VERIFICATION_SQL } from "./query/validity.js";
import { throughIndex } from "./database-schema.js";
import { perTrackedProject, PROJECT_NAME_SQL, GIVEN_PROJECT_TRACKED_SQL } from "./query/single-candidate.js";
import {
  continuedLaterSql,
  countSpanning,
  startedEarlierSql,
  newestFirst,
  updatedInPeriodSql,
  type SpanningRead,
} from "./query/spanning-sessions.js";
import { refusal } from "./policy-helper.js";
import { CELLS } from "./stored-cells.js";
import { readable } from "./stored-json.js";
import { storedCellSql, storedCountSql } from "./stored-cell-sql.js";

/** A report's period: its days and the period before, and the calendar both are read from. */
interface ReportPeriods {
  period: WorkReportPeriod;
  range: ClosedCalendarRange;
  previous: ClosedCalendarRange;
  calendar: ReportCalendarParts;
}

/** A calendar stored on a report synthesis request, with the dates it belongs to and its zone label. */
export interface StoredReportCalendar {
  /** The zone the request was created in; a label only, never read for rules. */
  timeZone: string;
  period: WorkReportPeriod;
  range: { from: string; to: string };
  instants: readonly number[];
}

/** A request's stored calendar; undefined for a request from before stored calendars, and where nobody can read it. */
export function storedCalendar(row: {
  id: string;
  time_zone: string | null;
  period: WorkReportPeriod;
  range_from: string;
  range_to: string;
  calendar_json: string | null;
}): StoredReportCalendar | undefined {
  const instants = readable(CELLS.report_synthesis_requests.calendar_json, row.calendar_json);
  if (!instants) return undefined;
  if (row.time_zone === null) throw new Error(`Report synthesis request ${row.id} has a calendar without its zone.`);
  return {
    timeZone: row.time_zone,
    period: row.period,
    range: { from: row.range_from, to: row.range_to },
    instants,
  };
}

/** A report's periods read from a calendar: the range and the previous range end at its instants. */
export function reportPeriodsFromCalendar(stored: StoredReportCalendar): ReportPeriods {
  const calendar = reportCalendarParts(stored.instants, stored.period, stored.range);
  const start = calendar.days[0]!.start;
  return {
    period: stored.period,
    range: storedCalendarRange(stored.timeZone, stored.range, start, calendar.end),
    previous: storedCalendarRange(stored.timeZone, calendar.previous, calendar.previousStart, start),
    calendar,
  };
}

/**
 * A report's days: a custom `from`/`to`, or the named period around `date` (today in the zone by default), checked with
 * the report rule, and the calendar of the zone over them. A date that is not a real day is refused, never thrown.
 */
export function reportPeriods(options: {
  period: ReportPeriod;
  date?: string;
  from?: string;
  to?: string;
  timeZone?: string;
}): (ReportPeriods & { instants: number[] }) | CalendarRangeIssue {
  const zone = readingZone(options.timeZone);
  const custom = options.from && options.to ? { from: options.from, to: options.to } : undefined;
  const anchor = options.date ?? calendarDateIn(zone, Date.now());
  if (!custom && !isCalendarDate(anchor))
    return calendarRangeIssue("not_a_date", "date", "date must be a calendar date (YYYY-MM-DD) that exists.");
  const range = resolveCalendarRange(
    custom ?? getReportRange(options.period, anchor),
    zone,
    CALENDAR_RANGE_RULES.report,
  );
  if (isCalendarRangeIssue(range)) return range;
  const period: WorkReportPeriod = custom ? "custom" : options.period;
  const dates = { from: range.from, to: range.to };
  const instants = reportCalendarInstants(range.timeZone, period, dates);
  if (!instants)
    return calendarRangeIssue(
      "not_a_date",
      custom ? "from" : "date",
      "The previous period, which a report compares with, has no calendar date this early.",
    );
  return { ...reportPeriodsFromCalendar({ timeZone: range.timeZone, period, range: dates, instants }), instants };
}

/**
 * The Sessions of a period: each tracked project's (or the one project's) live Sessions completed in the range, a
 * range of its live-Session index (docs/architecture.md, "資料庫沒有規劃器統計"). Joined to `projects` and left to
 * the planner, the statistics chose between the Session indexes, or a scan of `projects` per Session.
 */
export function reportSessionFilter(
  range: ClosedCalendarRange,
  projectId?: string,
  state: "finished" | "in_progress" = "finished",
): { from: string; sql: string; parameters: string[] } {
  const progress = state === "finished" ? SESSION_NOT_IN_PROGRESS_SQL : `NOT (${SESSION_NOT_IN_PROGRESS_SQL})`;
  const index = "idx_sessions_project_voided_completed";
  return {
    from: projectId ? throughIndex(index, "s") : perTrackedProject(index, "s"),
    sql: `${projectId ? `s.project_id = ? AND ${GIVEN_PROJECT_TRACKED_SQL} AND` : ""} s.voided_at IS NULL
         AND s.completed_at >= ? AND s.completed_at < ? AND ${progress}`,
    parameters: [...(projectId ? [projectId, projectId] : []), range.start, range.end],
  };
}

interface ReportStoreReader {
  getProjectById(projectId: string): ProjectRecord | undefined;
  /** `names`: the tracked projects the caller's snapshot has read; the ones this reads are added. */
  listReportSessions(options: SessionListOptions, names: Map<string, string | null>): WorkSessionRecord[];
  listSpanningSessions(read: SpanningRead, limit: number, names: Map<string, string | null>): WorkSessionRecord[];
  /** The period's decisions, `limit` of them or all. */
  listReportDecisions(scope: { range: ClosedCalendarRange; projectId?: string }, limit?: number): ReportDecisions;
}

interface WorkReportAgentDecisions {
  total: number;
  pending: number;
  pendingItems: SessionDecisionRecord[];
}

interface ReportPeriodMetrics {
  sessions: number;
  events: number;
  changedFiles: number;
  changedFilesOversizedSessions: number;
  verification: Record<ReportVerificationStatus, number>;
  passedWithGaps: number;
  unreadableSessions: Required<UnreadableReportSessions>;
  projects: Array<{ projectId: string; projectName: string; sessionCount: number; eventCount: number }>;
  /** 0 when only the totals are read: the Sessions that name no changed file. */
  noFiles: number;
  /** 0 when only the totals are read: the Sessions without a raw handoff snapshot. */
  noHandoff: number;
  /** Empty when only the totals are read: each Session of the period. */
  timeline: ReportTimelineRow[];
  /** The same Sessions with what a report page counts of each; empty for any other read. */
  periodSessions: ReportPeriodSession[];
}

type ReportProjectMetricsRow = {
  project_id: string;
  project_name: string;
  sessions: number;
  events: number;
  changed_files: number;
  oversized: number;
  passed: number;
  passed_with_gaps: number;
  failed: number;
  in_progress: number;
  not_run: number;
  not_supplied: number;
  unreadable_files: number;
  unreadable_verification: number;
  no_files: number;
  no_handoff: number;
  /** JSON per Session: [completed_at, events], and with `sessions` the rest of a `ReportPeriodSession`. */
  timeline: string;
};

const CHANGED_FILES = storedCellSql("s.changed_files_json", CELLS.sessions.changed_files_json);
/** 1 for a Session `s` without a raw handoff snapshot. */
export const NO_HANDOFF_SQL = `NOT EXISTS (SELECT 1 FROM ${throughIndex("idx_snapshots_session_captured", "rs")} WHERE rs.session_id = s.id)`;
/** 1 for a Session `s` whose `changed_files_json` is absent or an empty list; a list with an entry nobody can read is not. */
const NO_FILES_SQL = `CASE WHEN ${CHANGED_FILES.unreadable} THEN 0 WHEN NOT ${CHANGED_FILES.certain} THEN 1
                  ELSE json_array_length(s.changed_files_json) = 0 END`;
/** 1 for a Session `s` that names a changed file. A first entry of text, the usual one, answers without the walk. */
export const HAS_FILES_SQL = `CASE WHEN NOT ${CHANGED_FILES.certain} THEN 0
                  WHEN json_type(s.changed_files_json, '$[0]') = 'text' THEN 1
                  ELSE EXISTS (SELECT 1 FROM json_each(s.changed_files_json) WHERE type = 'text') END`;
const VERIFICATION = storedCellSql("s.verification_json", CELLS.sessions.verification_json);
/** The state a period counts a Session `s` under: a verification nobody can read, or of no known status, is none. */
const PERIOD_STATUS_SQL = `CASE WHEN ${VERIFICATION.unreadable} THEN 'unreadable'
                    ELSE CASE ${SESSION_VERIFICATION_SQL("s")} WHEN 'not_supplied' THEN
                      CASE WHEN ${VERIFICATION.certain} THEN 'unreadable' ELSE 'not_supplied' END
                    ELSE ${SESSION_VERIFICATION_SQL("s")} END END`;
/** What a period's read adds to its totals: nothing, the data risks and each Session, or each Session by its id. */
const PERIOD_DETAIL_SQL = `SUM(no_files) AS no_files, SUM(no_handoff) AS no_handoff,
                json_group_array(json_array(completed_at, events)) AS timeline`;
const PERIOD_SESSIONS_SQL = `SUM(no_files) AS no_files, SUM(no_handoff) AS no_handoff,
                json_group_array(json_array(completed_at, events, status, id, no_files, no_handoff)) AS timeline`;
const NO_PERIOD_DETAIL_SQL = "0 AS no_files, 0 AS no_handoff, '[]' AS timeline";
const PERIOD_READ_SQL = { totals: NO_PERIOD_DETAIL_SQL, detail: PERIOD_DETAIL_SQL, sessions: PERIOD_SESSIONS_SQL };
const REPORT_SESSION_LIMIT = 200;
const REPORT_SESSION_WINDOW_ID = "report.sessions";
const REPORT_PENDING_DECISION_LIMIT = 20;
const REPORT_DECISION_LIMIT = 20;
const REPORT_IN_PROGRESS_LIMIT = 20;
const REPORT_SPANNING_LIMIT = 20;
const REPORT_NEWEST_NOTES = 8;
/** A note `e` an Agent wrote. */
const AGENT_NOTE_SQL = `e.type IN ('note', 'closing') AND NOT ${SERVER_NOTE_SQL}`;
/** Every review status but `pending`, as an SQL list. */
const REVIEWED_STATUSES_SQL = SESSION_DECISION_REVIEW_STATUSES.filter((status) => status !== "pending")
  .map((status) => `'${status}'`)
  .join(", ");

export function digestSpanningSession(session: WorkSessionRecord): ReportSpanningSession {
  return {
    id: session.id,
    title: session.title,
    ...(session.projectName ? { projectName: session.projectName } : {}),
    ...(session.startedAt ? { startedAt: session.startedAt } : {}),
    completedAt: session.completedAt,
    updatedAt: session.updatedAt,
  };
}

/** What the totals leave out because nobody can read it; nothing where everything was read. */
function unreadableTotals(
  sessions: Required<UnreadableReportSessions>,
): Pick<WorkReport["totals"], "unreadableSessions"> {
  const left = Object.entries(sessions).filter(([, count]) => count > 0);
  return left.length > 0 ? { unreadableSessions: Object.fromEntries(left) } : {};
}

/** How many Sessions of the period each data risk holds for. */
function riskCounts({ verification, passedWithGaps, noHandoff, noFiles }: ReportPeriodMetrics) {
  const { not_supplied, not_run, failed } = verification;
  return { not_supplied, not_run, failed, gaps: passedWithGaps, no_handoff: noHandoff, no_files: noFiles };
}

export interface ReportReadOptions {
  /** The language of `periodSummary`. No default: text that is stored or hashed is always asked for in "zh-TW". */
  language: DisplayLanguage;
  period: ReportPeriod;
  date?: string;
  from?: string;
  to?: string;
  projectId?: string;
  /** IANA zone of the dates; without it, the server's zone. Ignored with `calendar`. */
  timeZone?: string;
  /** A stored calendar to compute in instead of a zone (a report synthesis request's). */
  calendar?: StoredReportCalendar;
  evidenceKind?: ReportEvidenceKind;
  evidenceQuery?: string;
  /**
   * How a list with more rows than its limit is answered: cut and said so (`window`, the default: an Agent's report,
   * whose sources are paged beside it), as the first rows of a list the caller reads on (`page`), or whole (`all`).
   */
  rows?: "window" | "page" | "all";
}

/** The report's first sentences. `projectName`: of the one project it covers. */
function periodSummary(
  language: DisplayLanguage,
  { from, to }: ClosedCalendarRange,
  projectName: string | undefined,
  metrics: ReportPeriodMetrics,
  inProgress: number,
): string {
  const { sessions, events, changedFiles, changedFilesOversizedSessions: oversized } = metrics;
  const inProgressNote = inProgress ? REPORT_SUMMARY_TEXT.inProgressNote[language]({ sessions: inProgress }) : "";
  if (!sessions) return REPORT_SUMMARY_TEXT.emptySummary[language]({ from, to }) + inProgressNote;
  const scope =
    projectName === undefined
      ? REPORT_SUMMARY_TEXT.trackedScope[language]({ projects: metrics.projects.length })
      : REPORT_SUMMARY_TEXT.projectScope[language]({ name: projectName });
  const unreadable = metrics.unreadableSessions.changedFiles;
  const note =
    (oversized
      ? REPORT_SUMMARY_TEXT.oversizedNote[language]({ sessions: oversized, limit: CHANGED_FILES_NORMAL })
      : "") + (unreadable ? REPORT_SUMMARY_TEXT.unreadableNote[language]({ sessions: unreadable }) : "");
  return (
    REPORT_SUMMARY_TEXT.summary[language]({ from, to, scope, sessions, events, changedFiles, note }) + inProgressNote
  );
}

/** The period's projects, the one with the most Sessions first, each with its listed Sessions. */
function projectSummaries(
  projects: ReportPeriodMetrics["projects"],
  sessions: readonly WorkSessionRecord[],
): ReportProjectSummary[] {
  const sourceIds = new Map<string, string[]>();
  for (const { id, projectId } of sessions) {
    const ids = sourceIds.get(projectId) ?? [];
    ids.push(id);
    sourceIds.set(projectId, ids);
  }
  return projects
    .map((project) => ({ ...project, sourceSessionIds: sourceIds.get(project.projectId) ?? [] }))
    .sort((left, right) => {
      if (right.sessionCount !== left.sessionCount) return right.sessionCount - left.sessionCount;
      return left.projectName < right.projectName ? -1 : left.projectName > right.projectName ? 1 : 0;
    });
}

/** The report, with what a caller needs beside it (`readReport`). */
interface ReportReading {
  report: ReportQueryResult;
  risks?: ReportRiskFact[];
  evidenceRows?: ReportEvidenceRows;
  /** The period's days with finished Sessions; empty but for a page. */
  days?: TimelineDayTotal[];
}

export class ReportReadService {
  private readonly reportBuilder = new ReportBuilder();

  public constructor(
    private readonly db: DatabaseSync,
    private readonly store: ReportStoreReader,
  ) {}

  private getProjectById(projectId: string): ProjectRecord | undefined {
    return this.store.getProjectById(projectId);
  }

  private getReportSpanningSessions(
    range: ClosedCalendarRange,
    projectId: string | undefined,
    names: Map<string, string | null>,
    limit: number,
  ): ReportSpanningSessions {
    const total: ReportSpanningSessions["total"] = {};
    const newest = (list: ReportSpanningList, read: SpanningRead) => {
      const listed = this.store.listSpanningSessions(newestFirst(read), limit, names).map(digestSpanningSession);
      // Only a full list can be cut.
      const count = listed.length === limit ? countSpanning(this.db, read) : listed.length;
      if (count > listed.length) total[list] = count;
      return listed;
    };
    const lists = {
      startedEarlier: newest("startedEarlier", startedEarlierSql(range, projectId)),
      continuedLater: newest("continuedLater", continuedLaterSql(range, projectId)),
      updatedInPeriod: newest("updatedInPeriod", updatedInPeriodSql(range, projectId)),
    };
    return Object.keys(total).length === 0 ? lists : { ...lists, total };
  }

  private getReportInProgress(
    range: ClosedCalendarRange,
    projectId: string | undefined,
    names: Map<string, string | null>,
    limit: number | undefined,
  ): ReportInProgressSessions {
    const filter = reportSessionFilter(range, projectId, "in_progress");
    const total = this.db
      .prepare(`SELECT COUNT(*) AS count FROM ${filter.from} WHERE ${filter.sql}`)
      .get(...filter.parameters) as { count: number };
    if (total.count === 0) {
      return { total: 0, sessions: [] };
    }
    return {
      total: total.count,
      sessions: this.store
        .listReportSessions(
          {
            completedIn: range,
            projectId,
            trackedOnly: true,
            limit,
            inProgress: "only",
          },
          names,
        )
        .map(digestSpanningSession),
    };
  }

  /**
   * The report, with what a caller needs beside it: the range it covers, for reading more of the same period (the store's
   * hotspot risks), the facts its data risks were worded from, for wording them again in another language, and what the
   * evidence of its listed Sessions was made of, for a page of the same Sessions. The period's dates come from one
   * place: `resolveCalendarRange` with the report rule.
   */
  public readReport(options: ReportReadOptions): ReportReading & { range?: ClosedCalendarRange } {
    const periods = options.calendar ? reportPeriodsFromCalendar(options.calendar) : reportPeriods(options);
    if (isCalendarRangeIssue(periods)) return { report: periods };
    return { ...this.buildReport(options, periods), range: periods.range };
  }

  /**
   * What the period did to Knowledge, in one statement of three index range reads per tracked project in scope:
   * created items, successors created in the period, and feedback of the period. The items behind the last two are
   * read by their key. A successor supersedes only within its project, and `supersession` archives nothing for
   * one that is on a cycle or not active, so only an archived predecessor counts.
   */
  public knowledgeCounts(range: ClosedCalendarRange, projectId: string | undefined): ReportKnowledgeCounts {
    const given = projectId !== undefined;
    const scope = given ? [projectId] : [];
    const within = [...scope, range.start, range.end];
    return this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM ${perTrackedProject("idx_knowledge_project_created_walk", "k", given)}
             WHERE k.created_at >= ? AND k.created_at < ?) AS created,
           (SELECT COUNT(*) FROM (
             SELECT old.id FROM ${perTrackedProject("idx_knowledge_project_superseding", "replacement", given)}
               CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "old")} ON old.id = replacement.supersedes_id
               WHERE replacement.supersedes_id IS NOT NULL AND replacement.created_at >= ? AND replacement.created_at < ?
                 AND old.project_id = replacement.project_id AND old.status = 'archived'
             UNION
             SELECT f.knowledge_id FROM ${perTrackedProject("idx_knowledge_feedback_project_occurred_walk", "f", given)}
               WHERE f.occurred_at >= ? AND f.occurred_at < ? AND f.kind = 'contradicted' AND ${LIVE_FEEDBACK_SQL("f")}
           )) AS revised`,
      )
      .get(...within, ...within, ...within) as unknown as ReportKnowledgeCounts;
  }

  /**
   * The period and the project scope a report reads, without reading the report: what a page of its sources needs.
   * A project scope must be tracked.
   */
  public reportScope(
    options: Omit<ReportReadOptions, "language">,
  ): { range: ClosedCalendarRange; project?: ProjectRecord } | SkippedReportResult | CalendarRangeIssue {
    const periods = options.calendar ? reportPeriodsFromCalendar(options.calendar) : reportPeriods(options);
    if (isCalendarRangeIssue(periods)) return periods;
    const project = this.trackedProject(options.projectId);
    if (project && "outcome" in project) return project;
    return { range: periods.range, ...(project ? { project } : {}) };
  }

  private trackedProject(projectId: string | undefined): ProjectRecord | SkippedReportResult | undefined {
    if (!projectId) return undefined;
    const project = this.getProjectById(projectId);
    if (!project) {
      return refusal(undefined, { projectId }, "Project is not registered.");
    }
    if (project.status !== "tracked") {
      return refusal(
        { projectStatus: project.status, reason: "Project reporting is not enabled for this tracking state." },
        { projectId: project.id },
      );
    }
    return project;
  }

  private buildReport(options: ReportReadOptions, periods: ReportPeriods): ReportReading {
    const tracked = this.trackedProject(options.projectId);
    if (tracked && "outcome" in tracked) return { report: tracked };
    const project = tracked;

    const { period, range, previous } = periods;
    const { timeZone } = range;
    const { rows = "window" } = options;
    const first = (limit: number) => (rows === "all" ? undefined : limit);
    const agentAutonomousDecisions = this.getAgentAutonomousDecisions(
      range,
      project?.id,
      first(REPORT_PENDING_DECISION_LIMIT),
    );
    // Counts cover the whole period; only the listed Sessions and what is derived from them stop at the limit.
    const currentMetrics = this.getReportPeriodMetrics(range, project?.id, rows === "page" ? "sessions" : "detail");
    const previousMetrics = this.getReportPeriodMetrics(previous, project?.id, "totals");
    const names = new Map(currentMetrics.projects.map((summary) => [summary.projectId, summary.projectName]));
    if (project) names.set(project.id, project.name);
    const sessions = this.store.listReportSessions(
      {
        completedIn: range,
        projectId: project?.id,
        trackedOnly: true,
        limit: first(REPORT_SESSION_LIMIT),
        inProgress: "exclude",
      },
      names,
    );
    const completeness =
      rows === "window"
        ? windowScan(REPORT_SESSION_WINDOW_ID, currentMetrics.sessions, REPORT_SESSION_LIMIT)
        : COMPLETE;
    const sessionIds = sessions.map((session) => session.id);
    // A page names no Sessions behind its numbers and lists no evidence: `evidence` is a list of its own.
    const sources = rows === "page" ? [] : sessions;
    const evidenceRows = readEvidenceRows(this.db, sources);

    const comparison = {
      sessions: compareReportMetric(currentMetrics.sessions, previousMetrics.sessions),
      events: compareReportMetric(currentMetrics.events, previousMetrics.events),
      changedFiles: compareReportMetric(currentMetrics.changedFiles, previousMetrics.changedFiles),
    };
    const inProgress = this.getReportInProgress(range, project?.id, names, first(REPORT_IN_PROGRESS_LIMIT));

    // The first of each.
    const snapshotsBySession = new Map([...evidenceRows.snapshots].reverse().map((row) => [row.session_id, row]));

    const riskFacts =
      rows === "page"
        ? periodRiskFacts(currentMetrics.periodSessions)
        : reportRiskFacts(riskCounts(currentMetrics), sources, (sessionId) => snapshotsBySession.has(sessionId));
    const risks = riskFacts.map((fact) => reportRisk(fact, "zh-TW"));

    const newest = sessionIds.slice(0, REPORT_SESSION_LIMIT);
    const notes = this.getReportNotes(range, project?.id, names, newest, first(REPORT_NEWEST_NOTES));
    // A page reads them as lists of their own, as it does the evidence.
    const decisions =
      rows === "page"
        ? { total: 0, items: [] }
        : this.store.listReportDecisions({ range, projectId: project?.id }, first(REPORT_DECISION_LIMIT));

    const spanning = this.getReportSpanningSessions(range, project?.id, names, first(REPORT_SPANNING_LIMIT) ?? -1);
    const trendGranularity = getReportTrendGranularity(period, range);
    const trends = buildReportTrends(trendGranularity, periods.calendar.days, currentMetrics.timeline);
    const timeSlots =
      period === "day" ? buildReportTimeSlots(periods.calendar.slotStarts, currentMetrics.timeline) : [];

    const evidence = buildSourceReportEvidence(sources, snapshotsBySession, evidenceRows);

    const report: WorkReport = {
      outcome: "report",
      period,
      range: { from: range.from, to: range.to },
      previousRange: { from: previous.from, to: previous.to },
      timezone: timeZone,
      project,
      periodSummary: periodSummary(options.language, range, project?.name, currentMetrics, inProgress.total),
      sourceSessionIds: sessionIds,
      sessions,
      completeness,
      completedWork: sessions.slice(0, 10),
      projects: projectSummaries(currentMetrics.projects, sessions),
      totals: {
        sessions: currentMetrics.sessions,
        events: currentMetrics.events,
        changedFiles: currentMetrics.changedFiles,
        changedFilesOversizedSessions: currentMetrics.changedFilesOversizedSessions,
        verification: currentMetrics.verification,
        passedWithGaps: currentMetrics.passedWithGaps,
        ...unreadableTotals(currentMetrics.unreadableSessions),
      },
      comparison,
      risks,
      decisions,
      notes,
      agentAutonomousDecisions,
      trendGranularity,
      trends,
      timeSlots,
      spanning,
      inProgress,
      evidence: filterReportEvidence(evidence, options),
    };
    const days = buildReportDays(periods.calendar.days, currentMetrics.periodSessions);
    return { report, risks: riskFacts, evidenceRows, days };
  }

  /**
   * The counts of a period over every Session of it, not only the listed ones, from one walk: per project, and with
   * `detail` or `sessions` the data risks and each Session's completion and events, so the totals and what is made of
   * them add up the same reads. Cost: the period's Sessions, their events and one snapshot seek each, and the name of each project once;
   * `LIMIT -1` keeps the inner read apart, or each expression would run once for every sum that uses it.
   */
  private getReportPeriodMetrics(
    range: ClosedCalendarRange,
    projectId: string | undefined,
    read: keyof typeof PERIOD_READ_SQL,
  ): ReportPeriodMetrics {
    const { from: sessions, sql: sessionFilter, parameters } = reportSessionFilter(range, projectId);
    const rows = this.db
      .prepare(
        `SELECT project_id, ${PROJECT_NAME_SQL("period")} AS project_name, COUNT(*) AS sessions, SUM(events) AS events,
                SUM(CASE WHEN files <= ${CHANGED_FILES_NORMAL} THEN files ELSE 0 END) AS changed_files,
                TOTAL(files > ${CHANGED_FILES_NORMAL}) AS oversized,
                SUM(status IN ('passed', 'partial')) AS passed, SUM(status = 'partial') AS passed_with_gaps, SUM(status = 'failed') AS failed,
                SUM(status = 'in_progress') AS in_progress, SUM(status = 'not_run') AS not_run, SUM(status = 'not_supplied') AS not_supplied,
                SUM(files IS NULL) AS unreadable_files, SUM(status = 'unreadable') AS unreadable_verification,
                ${PERIOD_READ_SQL[read]}
         FROM (
           SELECT s.project_id, s.completed_at,
                  (SELECT COUNT(*) FROM ${throughIndex("idx_events_session_occurred", "e")} WHERE e.session_id = s.id)
                    AS events,
                  ${storedCountSql("s.changed_files_json", CELLS.sessions.changed_files_json)} AS files,
                  ${read === "sessions" ? "s.id, " : ""}${read !== "totals" ? `${NO_FILES_SQL} AS no_files, ${NO_HANDOFF_SQL} AS no_handoff,` : ""} ${PERIOD_STATUS_SQL} AS status
           FROM ${sessions}
           WHERE ${sessionFilter} LIMIT -1
         ) period
         GROUP BY project_id`,
      )
      .all(...parameters) as unknown as ReportProjectMetricsRow[];

    const metrics: ReportPeriodMetrics = {
      sessions: 0,
      events: 0,
      changedFiles: 0,
      changedFilesOversizedSessions: 0,
      verification: { passed: 0, failed: 0, in_progress: 0, not_run: 0, not_supplied: 0 },
      passedWithGaps: 0,
      unreadableSessions: { changedFiles: 0, verification: 0 },
      noFiles: 0,
      noHandoff: 0,
      projects: [],
      timeline: [],
      periodSessions: [],
    };
    for (const row of rows) {
      metrics.sessions += row.sessions;
      metrics.events += row.events;
      metrics.changedFiles += row.changed_files;
      metrics.changedFilesOversizedSessions += row.oversized;
      metrics.verification.passed += row.passed;
      metrics.verification.failed += row.failed;
      metrics.verification.in_progress += row.in_progress;
      metrics.verification.not_run += row.not_run;
      metrics.verification.not_supplied += row.not_supplied;
      metrics.passedWithGaps += row.passed_with_gaps;
      metrics.unreadableSessions.changedFiles += row.unreadable_files;
      metrics.unreadableSessions.verification += row.unreadable_verification;
      metrics.projects.push({
        projectId: row.project_id,
        projectName: row.project_name,
        sessionCount: row.sessions,
        eventCount: row.events,
      });
      metrics.noHandoff += row.no_handoff;
      metrics.noFiles += row.no_files;
      for (const [completedAt, events, ...session] of JSON.parse(row.timeline) as Array<
        [string, number] | [string, number, ReportPeriodSession["status"], string, number, number]
      >) {
        metrics.timeline.push({ completedAt, events });
        if (session.length === 0) continue;
        const [status, id, noFiles, noHandoff] = session;
        metrics.periodSessions.push({ completedAt, events, status, id, noFiles, noHandoff });
      }
    }
    return metrics;
  }

  /**
   * The notes and closing events Agents wrote, of every Session of a period: the newest `limit`, or all without it.
   * `some` are Sessions of that period: their `limit`-th newest note is a floor no later than that of all, so each
   * Session is one seek for the events from the floor on. Without that many notes in `some` there is no floor.
   * A list that may be cut is counted by a read of the period's events: O(events).
   */
  private getReportNotes(
    range: ClosedCalendarRange,
    projectId: string | undefined,
    names: ReadonlyMap<string, string | null>,
    some: readonly string[],
    limit: number | undefined,
  ): ReportNotes {
    const { from, sql, parameters } = reportSessionFilter(range, projectId);
    const notes = `FROM ${from} CROSS JOIN ${throughIndex("idx_events_session_occurred", "e")} ON e.session_id = +s.id
         WHERE ${sql} AND ${AGENT_NOTE_SQL}`;
    const k = limit ?? -1;
    const rows = this.db
      .prepare(
        `SELECT e.session_id, s.title, s.project_id, e.summary, e.occurred_at
         ${notes} AND e.occurred_at >= (
           SELECT CASE WHEN COUNT(*) = ? THEN MIN(occurred_at) ELSE '' END FROM (
             SELECT e.occurred_at
             FROM json_each(?) ids CROSS JOIN ${throughIndex("idx_events_session_occurred", "e")} ON e.session_id = ids.value
             WHERE ${AGENT_NOTE_SQL} ORDER BY e.occurred_at DESC LIMIT ?))
         ORDER BY e.occurred_at DESC, e.id DESC LIMIT ?`,
      )
      .all(...parameters, k, JSON.stringify(limit === undefined ? [] : some), k, k) as Array<{
      session_id: string;
      title: string;
      project_id: string;
      summary: string;
      occurred_at: string;
    }>;
    const items = rows.map((row) => ({
      sessionId: row.session_id,
      sessionTitle: row.title,
      projectName: names.get(row.project_id) ?? undefined,
      summary: row.summary,
      occurredAt: row.occurred_at,
    }));
    if (items.length !== limit) return { total: items.length, items };
    const { total } = this.db.prepare(`SELECT COUNT(*) AS total ${notes}`).get(...parameters) as { total: number };
    return { total, items };
  }

  /** `limit`: how many of the pending ones are listed; all of them without it. */
  private getAgentAutonomousDecisions(
    range: ClosedCalendarRange,
    projectId: string | undefined,
    limit: number | undefined,
  ): WorkReportAgentDecisions {
    const { start: from, end: to } = range;
    const scopeParams = projectId ? [projectId] : [];
    const given = projectId !== undefined;
    // |all| = |reviewed| + |pending|. The reviewed ones are counted from the decisions, each tracked project's through
    // its partial index, then each one's Session by its key: a year covers every Session, and most have no reviewed one.
    const reviewed = this.db
      .prepare(
        `SELECT COUNT(*) AS total
         FROM ${perTrackedProject("idx_session_decisions_pending_project", "d", given)}
         CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = d.session_id
         WHERE s.voided_at IS NULL AND ${SESSION_NOT_IN_PROGRESS_SQL}
           AND d.origin = 'agent_autonomous' AND d.review_status IN (${REVIEWED_STATUSES_SQL}) AND ${LIVE_DECISION_SQL("d")}
           AND s.completed_at >= ? AND s.completed_at < ?`,
      )
      .get(...scopeParams, from, to) as { total: number };
    // The pending ones from the period's Sessions that have one (`open_sessions`, live ones only): none of another
    // period is read. O(P log 20) for the P that wait.
    const rows = this.db
      .prepare(
        `SELECT d.id, d.session_id, d.project_id, d.position, d.text, d.origin, d.review_status,
                d.knowledge_id, s.title AS session_title,
                s.completed_at AS session_completed_at, COUNT(*) OVER () AS pending
         FROM ${perTrackedProject("idx_open_sessions_order", "o", given)}
         CROSS JOIN ${throughIndex("idx_session_decisions_open", "d")} ON d.session_id = +o.session_id
         CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = d.session_id
         WHERE o.kind = 'decision' AND o.completed_at >= ? AND o.completed_at < ?
           AND ${SESSION_NOT_IN_PROGRESS_SQL} AND ${OPEN_DECISION_SQL("d.")}
         ORDER BY s.completed_at DESC, d.session_id DESC, d.position ASC
         LIMIT ?`,
      )
      .all(...scopeParams, from, to, limit ?? -1) as Array<{
      id: string;
      session_id: string;
      project_id: string;
      position: number;
      text: string;
      origin: SessionDecisionRecord["origin"];
      review_status: SessionDecisionRecord["reviewStatus"];
      knowledge_id: string | null;
      session_title: string;
      session_completed_at: string;
      pending: number;
    }>;
    const pending = rows[0]?.pending ?? 0;
    return {
      total: reviewed.total + pending,
      pending,
      pendingItems: rows.map((row) => ({
        id: row.id,
        sessionId: row.session_id,
        projectId: row.project_id,
        position: row.position,
        text: row.text,
        origin: row.origin,
        reviewStatus: row.review_status,
        ...(row.knowledge_id ? { knowledgeId: row.knowledge_id } : {}),
        sessionTitle: row.session_title,
        sessionCompletedAt: row.session_completed_at,
      })),
    };
  }

  public exportReport(options: {
    language: DisplayLanguage;
    period: ReportPeriod;
    date?: string;
    from?: string;
    to?: string;
    projectId?: string;
    timeZone?: string;
    format: ReportExportFormat;
    evidenceKind?: ReportEvidenceKind;
    evidenceQuery?: string;
  }): ReportExportResult {
    const { report: full, risks = [] } = this.readReport({ ...options, rows: "all" });
    if (full.outcome !== "report") {
      return full;
    }
    const query = options.evidenceQuery?.trim() || undefined;
    const kind = options.evidenceKind;
    const filtered = Boolean(kind || query);
    const report = filtered ? { ...full, evidenceFilter: { kind, query } } : full;
    const filterNote = filtered
      ? REPORT_SUMMARY_TEXT.evidenceFilterNote[options.language]({
          kind: Boolean(kind),
          keyword: Boolean(query),
          count: full.evidence.length,
        })
      : undefined;

    const projectSuffix = report.project ? "-" + filenamePart(report.project.name, "all-projects") : "-all-projects";
    const baseName =
      "work-report-" + report.period + "-" + report.range.from + "-to-" + report.range.to + projectSuffix;
    const contentType = options.format === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8";
    const content =
      options.format === "json"
        ? JSON.stringify(report, null, 2) + "\n"
        : this.reportBuilder.toMarkdown(report, risks, options.language, filterNote);

    return {
      outcome: "report_export",
      format: options.format,
      filename: baseName + (options.format === "json" ? ".json" : ".md"),
      contentType,
      content,
      report,
    };
  }
}
