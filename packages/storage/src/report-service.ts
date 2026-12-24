import type { DatabaseSync } from "node:sqlite";
import type {
  ProjectRecord,
  ReportEvidenceKind,
  ReportExportFormat,
  PageInfo,
  ReportExportResult,
  ReportInProgressSessions,
  ReportPeriod,
  ReportQueryResult,
  ReportDecision,
  ReportEvidence,
  ReportProjectSummary,
  ReportSpanningSession,
  ReportSpanningSessions,
  ReportVerificationStatus,
  SessionDecisionRecord,
  SkippedReportResult,
  WorkReportPeriod,
  WorkSessionRecord,
} from "@work-intelligence/core";
import {
  CALENDAR_RANGE_RULES,
  calendarDateIn,
  calendarRangeIssue,
  isCalendarDate,
  isCalendarRangeIssue,
  readingZone,
  reportCalendarInstants,
  reportCalendarParts,
  resolveCalendarRange,
  storedCalendarRange,
  windowCut,
  type CalendarRangeIssue,
  type ClosedCalendarRange,
  type ReportCalendarParts,
} from "@work-intelligence/core";
import { createPageInfo } from "./pagination.js";
import { windowScan } from "./query/scan-window.js";
import { buildSourceReportEvidence, filterReportEvidence } from "./report-source-evidence.js";
import {
  readPeriodDecisions,
  firstSessionIds,
  readPeriodEvidence,
  readPeriodFactGroups,
  REPORT_CHANGED_FILES_COUNT_SQL,
  REPORT_VERIFICATION_JSON,
  sessionCountOf,
  sessionRisks,
  walkPeriodSessions,
  type ListedSession,
  type ReportFactGroup,
  type ReportSessionFilter,
} from "./report-whole-period.js";
import { ReportBuilder } from "./report-builder.js";
import { CHANGED_FILES_NORMAL } from "./search-repository.js";
import { SESSION_NOT_IN_PROGRESS_SQL, type SessionListOptions } from "./session-repository.js";
import {
  buildReportTimeSlots,
  buildReportTrends,
  compareReportMetric,
  getReportRange,
  getReportTrendGranularity,
  type ReportEventRow,
  type ReportTimelineRow,
} from "./report-utils.js";
import { eventColumns } from "./session-record-codecs.js";
import { LIVE_DECISION_SQL } from "./query/validity.js";
import { throughIndex } from "./database-schema.js";
import {
  byIdList,
  idListJson,
  perTrackedProject,
  PROJECT_NAME_SQL,
  SESSION_EVENTS_FROM,
  SESSION_TITLE_SQL,
  GIVEN_PROJECT_TRACKED_SQL,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import { refusal } from "./policy-helper.js";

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
  return { ...reportPeriodsFromCalendar({ timeZone: range.timeZone, period, range: dates, instants }), instants };
}

interface ReportStoreReader {
  getProjectById(projectId: string): ProjectRecord | undefined;
  listSessions(options: SessionListOptions): WorkSessionRecord[];
}

interface ReportSessionReader {
  count(options: SessionListOptions): number;
  listByIds(ids: readonly string[]): WorkSessionRecord[];
}

type ReportAttachedEvidenceRow = {
  id: string;
  session_id: string;
  kind: string;
  reference: string;
  summary: string | null;
  session_title: string;
  project_name: string | null;
};

type ReportSnapshotSummaryRow = {
  session_id: string;
  source_path: string | null;
};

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
  projects: Array<{ projectId: string; projectName: string; sessionCount: number; eventCount: number }>;
}

type ReportProjectMetricsRow = {
  project_id: string;
  project_name: string;
  sessions: number;
  changed_files: number;
  oversized: number;
  passed: number;
  passed_with_gaps: number;
  failed: number;
  in_progress: number;
  not_run: number;
  not_supplied: number;
};

type ReportTimelineQueryRow = { completed_at: string; events: number };

const REPORT_SESSION_LIMIT = 200;
const REPORT_SESSION_WINDOW_ID = "report.sessions";
const REPORT_PENDING_DECISION_LIMIT = 20;
const REPORT_IN_PROGRESS_LIMIT = 20;
const REPORT_DECISION_LIMIT = 8;
const REPORT_COMPLETED_WORK_LIMIT = 10;
const REPORT_SPANNING_LIMIT = 20;

function digestSpanningSession(session: WorkSessionRecord): ReportSpanningSession {
  return {
    id: session.id,
    title: session.title,
    ...(session.projectName ? { projectName: session.projectName } : {}),
    ...(session.startedAt ? { startedAt: session.startedAt } : {}),
    completedAt: session.completedAt,
    updatedAt: session.updatedAt,
  };
}

export interface ReportReadOptions {
  period: ReportPeriod;
  date?: string;
  from?: string;
  to?: string;
  projectId?: string;
  /** IANA zone of the dates; without it, the server's zone. Ignored with `calendar`. */
  timeZone?: string;
  /** A stored calendar to compute in instead of a zone (a report synthesis request's). */
  calendar?: StoredReportCalendar;
  evidencePage?: number;
  evidencePageSize?: number;
  evidenceKind?: ReportEvidenceKind;
  evidenceQuery?: string;
  includeAllEvidence?: boolean;
}

export class ReportReadService {
  private readonly reportBuilder = new ReportBuilder();

  public constructor(
    private readonly db: DatabaseSync,
    private readonly store: ReportStoreReader,
    private readonly sessionReader: ReportSessionReader,
  ) {}

  private getProjectById(projectId: string): ProjectRecord | undefined {
    return this.store.getProjectById(projectId);
  }

  private listSessions(options: SessionListOptions): WorkSessionRecord[] {
    return this.store.listSessions(options);
  }

  private getReportSpanningSessions(
    range: ClosedCalendarRange,
    startedEarlier: { sessions: readonly WorkSessionRecord[]; total: number },
    projectId: string | undefined,
  ): ReportSpanningSessions {
    const scope = { projectId, trackedOnly: true, inProgress: "exclude" as const };
    const listed = (filter: SessionListOptions) => {
      const sessions = this.listSessions({ ...scope, ...filter, limit: REPORT_SPANNING_LIMIT });
      // A list shorter than the limit is the whole list; only a full one is counted.
      const total =
        sessions.length < REPORT_SPANNING_LIMIT ? sessions.length : this.sessionReader.count({ ...scope, ...filter });
      return { sessions, total };
    };
    const continuedLater = listed({ startedIn: range, completedAfter: range });
    const updatedInPeriod = listed({ updatedIn: range, completedBefore: range });
    const lists = [startedEarlier, continuedLater, updatedInPeriod];
    return {
      startedEarlier: startedEarlier.sessions.map(digestSpanningSession),
      continuedLater: continuedLater.sessions.map(digestSpanningSession),
      updatedInPeriod: updatedInPeriod.sessions.map(digestSpanningSession),
      ...(lists.some((list) => list.total > list.sessions.length)
        ? {
            totals: {
              startedEarlier: startedEarlier.total,
              continuedLater: continuedLater.total,
              updatedInPeriod: updatedInPeriod.total,
            },
          }
        : {}),
    };
  }

  private getReportInProgress(range: ClosedCalendarRange, projectId?: string): ReportInProgressSessions {
    const filter = this.getReportSessionFilter(range, projectId, "in_progress");
    const total = this.db
      .prepare(`SELECT COUNT(*) AS count FROM ${filter.from} WHERE ${filter.sql}`)
      .get(...filter.parameters) as { count: number };
    if (total.count === 0) {
      return { total: 0, sessions: [] };
    }
    return {
      total: total.count,
      sessions: this.listSessions({
        completedIn: range,
        projectId,
        trackedOnly: true,
        limit: REPORT_IN_PROGRESS_LIMIT,
        inProgress: "only",
      }).map(digestSpanningSession),
    };
  }

  public getReport(options: ReportReadOptions): ReportQueryResult | CalendarRangeIssue {
    return this.readReport(options).report;
  }

  /**
   * The report and the range it covers, for a caller that reads more of the same period (the store's hotspot risks).
   * The period's dates come from one place: `resolveCalendarRange` with the report rule.
   */
  public readReport(options: ReportReadOptions): {
    report: ReportQueryResult | CalendarRangeIssue;
    range?: ClosedCalendarRange;
  } {
    const periods = options.calendar ? reportPeriodsFromCalendar(options.calendar) : reportPeriods(options);
    if (isCalendarRangeIssue(periods)) return { report: periods };
    return { report: this.buildReport(options, periods), range: periods.range };
  }

  /**
   * The period and the project scope a report reads, without reading the report: what a page of its sources needs.
   * A project scope must be tracked.
   */
  public reportScope(
    options: ReportReadOptions,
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

  private buildReport(options: ReportReadOptions, periods: ReportPeriods): ReportQueryResult {
    const tracked = this.trackedProject(options.projectId);
    if (tracked && "outcome" in tracked) return tracked;
    const project = tracked;

    const { period, range, previous } = periods;
    const { timeZone } = range;
    const agentAutonomousDecisions = this.getAgentAutonomousDecisions(range, project?.id);
    const sessions = this.listSessions({
      completedIn: range,
      projectId: project?.id,
      trackedOnly: true,
      limit: REPORT_SESSION_LIMIT,
      inProgress: "exclude",
    });
    // Counts cover the whole period; only the listed Sessions and what is derived from them stop at the limit.
    const currentMetrics = this.getReportPeriodMetrics(range, project?.id);
    const previousMetrics = this.getReportPeriodMetrics(previous, project?.id);
    const completeness = windowScan(REPORT_SESSION_WINDOW_ID, currentMetrics.sessions, REPORT_SESSION_LIMIT);
    const sessionTruncation = {
      currentPeriod: windowCut(completeness, REPORT_SESSION_WINDOW_ID) !== undefined,
      previousPeriod: previousMetrics.sessions > REPORT_SESSION_LIMIT,
    };
    const sessionIds = sessions.map((session) => session.id);
    const { eventRows, eventsBySession, snapshotsBySession } = this.readSessionEvidenceRows(sessionIds);
    const attachedEvidenceRows = sessionIds.length
      ? (this.db
          .prepare(
            `SELECT e.*, ${SESSION_TITLE_SQL("e")} AS session_title, ${PROJECT_NAME_SQL("e")} AS project_name
             FROM ${byIdList("idx_evidence_session_live", "e")} ON e.session_id = ids.value
             WHERE e.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("e")}
             ORDER BY e.captured_at ASC, e.id ASC`,
          )
          .all(idListJson(sessionIds)) as ReportAttachedEvidenceRow[])
      : [];

    const sourceIdsByProject = new Map<string, string[]>();
    for (const session of sessions) {
      const ids = sourceIdsByProject.get(session.projectId) ?? [];
      ids.push(session.id);
      sourceIdsByProject.set(session.projectId, ids);
    }
    const projectSummaries: ReportProjectSummary[] = currentMetrics.projects.map((summary) => ({
      ...summary,
      sourceSessionIds: sourceIdsByProject.get(summary.projectId) ?? [],
    }));

    const comparison = {
      sessions: compareReportMetric(currentMetrics.sessions, previousMetrics.sessions),
      events: compareReportMetric(currentMetrics.events, previousMetrics.events),
      changedFiles: compareReportMetric(currentMetrics.changedFiles, previousMetrics.changedFiles),
    };
    const periodScope = project ? `專案「${project.name}」` : `${projectSummaries.length} 個記錄中專案`;
    const oversizedNote = currentMetrics.changedFilesOversizedSessions
      ? `（另有 ${currentMetrics.changedFilesOversizedSessions} 個 Session 列出超過 ${CHANGED_FILES_NORMAL} 個檔案，未計入）`
      : "";
    const inProgress = this.getReportInProgress(range, project?.id);
    const inProgressNote = inProgress.total ? `另有 ${inProgress.total} 筆進行中的工作記錄，未計入完成。` : "";
    const periodSummary =
      (currentMetrics.sessions
        ? `${range.from} 至 ${range.to}，${periodScope}完成 ${currentMetrics.sessions} 個 Session，留下 ${currentMetrics.events} 個事件與 ${currentMetrics.changedFiles} 筆檔案變更 metadata${oversizedNote}。`
        : `${range.from} 至 ${range.to} 沒有可彙整的完成工作。`) + inProgressNote;

    // The listed Sessions are the whole period unless the list was cut; then the period is read for what it is.
    const cut = sessionTruncation.currentPeriod;
    const filter = this.getReportSessionFilter(range, project?.id);
    const listed = sessions.map((session): ListedSession => ({
      id: session.id,
      facts: {
        status: session.verification?.status ?? "not_supplied",
        gaps: Boolean(session.verification?.gaps?.length),
        files: session.changedFiles.length > 0,
        snapshot: snapshotsBySession.has(session.id),
        verified: Boolean(session.verification),
        noted: (eventsBySession.get(session.id) ?? []).some(
          (event) => event.type === "verification" || event.type === "note" || event.type === "closing",
        ),
        earlier: Boolean(session.startedAt && session.startedAt < range.start),
      },
    }));
    const groups = cut
      ? readPeriodFactGroups(this.db, filter, range.start, REPORT_SESSION_LIMIT)
      : listed.map(({ id, facts }, position): ReportFactGroup => ({ facts, count: 1, first: [{ id, position }] }));
    const risks = sessionRisks(groups, REPORT_SESSION_LIMIT);

    const { decisions, total: decisionTotal } = cut
      ? readPeriodDecisions(this.db, filter, REPORT_DECISION_LIMIT)
      : this.listedDecisions(sessions, eventRows);

    const earlier = groups.filter((group) => group.facts.earlier);
    const shownEarlier = new Set(firstSessionIds(earlier, REPORT_SPANNING_LIMIT));
    const spanning = this.getReportSpanningSessions(
      range,
      {
        sessions: cut
          ? this.sessionReader.listByIds([...shownEarlier])
          : sessions.filter((session) => shownEarlier.has(session.id)),
        total: sessionCountOf(earlier),
      },
      project?.id,
    );
    const trendGranularity = getReportTrendGranularity(period, range);
    const timeline = this.getReportTimeline(range, project?.id);
    const trends = buildReportTrends(trendGranularity, periods.calendar.days, timeline);
    const timeSlots = period === "day" ? buildReportTimeSlots(periods.calendar.slotStarts, timeline) : [];

    const listedEvidence = buildSourceReportEvidence(
      sessions,
      snapshotsBySession,
      eventsBySession,
      attachedEvidenceRows,
    );
    const {
      evidence: pageEvidence,
      pageInfo: evidencePageInfo,
      total: evidenceTotal,
    } = this.getReportEvidence(
      options,
      listedEvidence,
      cut ? { filter, groups, sessions: () => walkPeriodSessions(this.db, filter, range.start, listed) } : undefined,
    );

    return {
      outcome: "report",
      period,
      range: { from: range.from, to: range.to },
      previousRange: { from: previous.from, to: previous.to },
      timezone: timeZone,
      project,
      periodSummary,
      sourceSessionIds: sessionIds,
      sessions,
      sessionTruncation,
      completeness,
      completedWork: sessions.slice(0, REPORT_COMPLETED_WORK_LIMIT),
      projects: projectSummaries.sort((left, right) => {
        if (right.sessionCount !== left.sessionCount) {
          return right.sessionCount - left.sessionCount;
        }
        return left.projectName < right.projectName ? -1 : left.projectName > right.projectName ? 1 : 0;
      }),
      totals: {
        sessions: currentMetrics.sessions,
        events: currentMetrics.events,
        changedFiles: currentMetrics.changedFiles,
        changedFilesOversizedSessions: currentMetrics.changedFilesOversizedSessions,
        verification: currentMetrics.verification,
        passedWithGaps: currentMetrics.passedWithGaps,
      },
      comparison,
      risks,
      decisions,
      ...(decisionTotal > decisions.length ? { decisionCount: decisionTotal } : {}),
      agentAutonomousDecisions,
      trendGranularity,
      trends,
      timeSlots,
      spanning,
      inProgress,
      evidence: pageEvidence,
      ...(evidenceTotal === undefined ? {} : { evidenceTotal }),
      evidencePageInfo,
    };
  }

  private listedDecisions(
    sessions: readonly WorkSessionRecord[],
    eventRows: readonly ReportEventRow[],
  ): { decisions: ReportDecision[]; total: number } {
    const sessionById = new Map(sessions.map((session) => [session.id, session]));
    const events = eventRows.filter((event) => event.type === "note" || event.type === "closing");
    const decisions = events
      .sort((left, right) => {
        if (right.occurred_at !== left.occurred_at) {
          return right.occurred_at < left.occurred_at ? -1 : 1;
        }
        return right.id < left.id ? -1 : right.id > left.id ? 1 : 0;
      })
      .slice(0, REPORT_DECISION_LIMIT)
      .flatMap((event) => {
        const session = sessionById.get(event.session_id);
        return session
          ? [
              {
                sessionId: session.id,
                sessionTitle: session.title,
                projectName: session.projectName,
                summary: event.summary,
                occurredAt: event.occurred_at,
              },
            ]
          : [];
      });
    return { decisions, total: events.length };
  }

  private readSessionEvidenceRows(sessionIds: string[]) {
    const eventRows = this.getReportEvents(sessionIds);
    const snapshotRows = sessionIds.length
      ? (this.db
          .prepare(
            `SELECT rs.session_id, rs.source_path
             FROM ${byIdList("idx_snapshots_session_captured", "rs")} ON rs.session_id = ids.value
             WHERE ${TRACKED_PROJECT_SQL("rs")}
             ORDER BY rs.captured_at ASC, rs.id ASC`,
          )
          .all(idListJson(sessionIds)) as ReportSnapshotSummaryRow[])
      : [];
    const eventsBySession = new Map<string, ReportEventRow[]>();
    for (const event of eventRows) {
      const events = eventsBySession.get(event.session_id) ?? [];
      events.push(event);
      eventsBySession.set(event.session_id, events);
    }
    const snapshotsBySession = new Map<string, ReportSnapshotSummaryRow>();
    for (const snapshot of snapshotRows) {
      if (!snapshotsBySession.has(snapshot.session_id)) {
        snapshotsBySession.set(snapshot.session_id, snapshot);
      }
    }
    return { eventRows, eventsBySession, snapshotsBySession };
  }

  /**
   * The evidence the report answers with. A read of every entry gives the listed Sessions' and says the period's total;
   * a page is cut from the whole period.
   */
  private getReportEvidence(
    options: ReportReadOptions,
    listed: ReportEvidence[],
    cut:
      | { filter: ReportSessionFilter; groups: readonly ReportFactGroup[]; sessions: () => Iterable<ListedSession> }
      | undefined,
  ): { evidence: ReportEvidence[]; pageInfo: PageInfo; total?: number } {
    const matching = filterReportEvidence(listed, options);
    const page = { ...options, page: options.evidencePage, pageSize: options.evidencePageSize };
    const period = cut
      ? readPeriodEvidence(
          this.db,
          cut.filter,
          cut.groups,
          cut.sessions,
          page,
          (ids) => this.sessionReader.listByIds(ids),
          (sessions) => {
            const rows = this.readSessionEvidenceRows(sessions.map((session) => session.id));
            return buildSourceReportEvidence([...sessions], rows.snapshotsBySession, rows.eventsBySession, []);
          },
          !options.includeAllEvidence,
        )
      : undefined;
    if (period && !options.includeAllEvidence) return period;
    const pageInfo = createPageInfo(page.page, page.pageSize, matching.length, 100);
    if (options.includeAllEvidence) {
      const total = period?.pageInfo.total;
      return {
        evidence: matching,
        pageInfo,
        ...(total !== undefined && total > matching.length ? { total } : {}),
      };
    }
    const from = (pageInfo.page - 1) * pageInfo.pageSize;
    return { evidence: matching.slice(from, from + pageInfo.pageSize), pageInfo };
  }

  /**
   * The Sessions of a period: each tracked project's (or the one project's) live Sessions completed in the range, a
   * range of its live-Session index (docs/architecture.md, "資料庫沒有規劃器統計"). Joined to `projects` and left to
   * the planner, the statistics chose between the Session indexes, or a scan of `projects` per Session.
   */
  private getReportSessionFilter(
    range: ClosedCalendarRange,
    projectId?: string,
    state: "finished" | "in_progress" = "finished",
  ): ReportSessionFilter {
    const progress = state === "finished" ? SESSION_NOT_IN_PROGRESS_SQL : `NOT (${SESSION_NOT_IN_PROGRESS_SQL})`;
    const index = "idx_sessions_project_voided_completed";
    return {
      from: projectId ? throughIndex(index, "s") : perTrackedProject(index, "s"),
      sql: `${projectId ? `s.project_id = ? AND ${GIVEN_PROJECT_TRACKED_SQL} AND` : ""} s.voided_at IS NULL
           AND s.completed_at >= ? AND s.completed_at < ? AND ${progress}`,
      parameters: [...(projectId ? [projectId, projectId] : []), range.start, range.end],
    };
  }

  // Every Session of the period, not only the listed ones, so buckets always add up to the totals.
  private getReportTimeline(range: ClosedCalendarRange, projectId?: string): ReportTimelineRow[] {
    const filter = this.getReportSessionFilter(range, projectId);
    const rows = this.db
      .prepare(
        `SELECT s.completed_at,
           (SELECT COUNT(*) FROM ${throughIndex("idx_events_session_occurred", "e")} WHERE e.session_id = s.id) AS events
         FROM ${filter.from}
         WHERE ${filter.sql}`,
      )
      .all(...filter.parameters) as ReportTimelineQueryRow[];
    return rows.map((row) => ({ completedAt: row.completed_at, events: row.events }));
  }

  private getReportPeriodMetrics(range: ClosedCalendarRange, projectId?: string): ReportPeriodMetrics {
    const { from: sessions, sql: sessionFilter, parameters } = this.getReportSessionFilter(range, projectId);
    const rows = this.db
      .prepare(
        `SELECT project_id, project_name, COUNT(*) AS sessions,
                SUM(CASE WHEN files <= ${CHANGED_FILES_NORMAL} THEN files ELSE 0 END) AS changed_files,
                SUM(files > ${CHANGED_FILES_NORMAL}) AS oversized,
                SUM(status = 'passed') AS passed, SUM(status = 'passed' AND gaps > 0) AS passed_with_gaps, SUM(status = 'failed') AS failed,
                SUM(status = 'in_progress') AS in_progress, SUM(status = 'not_run') AS not_run, SUM(status = 'not_supplied') AS not_supplied
         FROM (
           SELECT s.project_id, ${PROJECT_NAME_SQL("s")} AS project_name,
                  ${REPORT_CHANGED_FILES_COUNT_SQL} AS files,
                  COALESCE(json_extract(${REPORT_VERIFICATION_JSON}, '$.status'), 'not_supplied') AS status,
                  COALESCE(json_array_length(${REPORT_VERIFICATION_JSON}, '$.gaps'), 0) AS gaps
           FROM ${sessions}
           WHERE ${sessionFilter}
         )
         GROUP BY project_id`,
      )
      .all(...parameters) as unknown as ReportProjectMetricsRow[];
    const eventCounts = new Map(
      (
        this.db
          .prepare(
            `SELECT s.project_id, COUNT(*) AS events
             FROM ${sessions}
             CROSS JOIN ${throughIndex("idx_events_session_occurred", "e")} ON e.session_id = s.id
             WHERE ${sessionFilter}
             GROUP BY s.project_id`,
          )
          .all(...parameters) as Array<{ project_id: string; events: number }>
      ).map((row) => [row.project_id, row.events]),
    );

    const metrics: ReportPeriodMetrics = {
      sessions: 0,
      events: 0,
      changedFiles: 0,
      changedFilesOversizedSessions: 0,
      verification: { passed: 0, failed: 0, in_progress: 0, not_run: 0, not_supplied: 0 },
      passedWithGaps: 0,
      projects: [],
    };
    for (const row of rows) {
      const eventCount = eventCounts.get(row.project_id) ?? 0;
      metrics.sessions += row.sessions;
      metrics.events += eventCount;
      metrics.changedFiles += row.changed_files;
      metrics.changedFilesOversizedSessions += row.oversized;
      metrics.verification.passed += row.passed;
      metrics.verification.failed += row.failed;
      metrics.verification.in_progress += row.in_progress;
      metrics.verification.not_run += row.not_run;
      metrics.verification.not_supplied += row.not_supplied;
      metrics.passedWithGaps += row.passed_with_gaps;
      metrics.projects.push({
        projectId: row.project_id,
        projectName: row.project_name,
        sessionCount: row.sessions,
        eventCount,
      });
    }
    return metrics;
  }

  private getAgentAutonomousDecisions(range: ClosedCalendarRange, projectId?: string): WorkReportAgentDecisions {
    const { start: from, end: to } = range;
    const scopeParams = projectId ? [projectId] : [];
    // The Agent's decisions drive, each tracked project's (or the one project's) through its partial index, then each
    // one's Session by its key: a year covers every Session, so driving from the completion range would read them all
    // and probe decisions per Session (docs/architecture.md, "資料庫沒有規劃器統計"). The project ids lead even for one
    // project, so the Session seek follows a loop without statistics and gets no Bloom filter. Cost: the tracked
    // project ids, then the project's decisions and a Session seek each.
    const decisions = `${perTrackedProject("idx_session_decisions_pending_project", "d", projectId !== undefined)}
         CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = d.session_id`;
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN d.review_status = 'pending' THEN 1 ELSE 0 END) AS pending
         FROM ${decisions}
         WHERE s.voided_at IS NULL AND ${SESSION_NOT_IN_PROGRESS_SQL}
           AND d.origin = 'agent_autonomous' AND ${LIVE_DECISION_SQL("d")}
           AND s.completed_at >= ? AND s.completed_at < ?`,
      )
      .get(...scopeParams, from, to) as { total: number; pending: number | null };
    const rows = this.db
      .prepare(
        `SELECT d.id, d.session_id, d.project_id, d.position, d.text, d.origin, d.review_status,
                d.knowledge_id, s.title AS session_title,
                s.completed_at AS session_completed_at
         FROM ${decisions}
         WHERE s.voided_at IS NULL AND ${SESSION_NOT_IN_PROGRESS_SQL}
           AND d.origin = 'agent_autonomous' AND d.review_status = 'pending' AND ${LIVE_DECISION_SQL("d")}
           AND s.completed_at >= ? AND s.completed_at < ?
         ORDER BY s.completed_at DESC, d.session_id DESC, d.position ASC
         LIMIT ${REPORT_PENDING_DECISION_LIMIT}`,
      )
      .all(...scopeParams, from, to) as Array<{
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
    }>;
    return {
      total: totals.total,
      pending: totals.pending ?? 0,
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
    period: ReportPeriod;
    date?: string;
    from?: string;
    to?: string;
    projectId?: string;
    timeZone?: string;
    format: ReportExportFormat;
    evidencePage?: number;
    evidencePageSize?: number;
    evidenceKind?: ReportEvidenceKind;
    evidenceQuery?: string;
  }): ReportExportResult {
    const report = this.getReport({ ...options, includeAllEvidence: true });
    if (report.outcome !== "report") {
      return report;
    }

    const projectSuffix = report.project ? "-" + this.reportBuilder.filenamePart(report.project.name) : "-all-projects";
    const baseName =
      "work-report-" + report.period + "-" + report.range.from + "-to-" + report.range.to + projectSuffix;
    const contentType = options.format === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8";
    const content =
      options.format === "json" ? JSON.stringify(report, null, 2) + "\n" : this.reportBuilder.toMarkdown(report);

    return {
      outcome: "report_export",
      format: options.format,
      filename: baseName + (options.format === "json" ? ".json" : ".md"),
      contentType,
      content,
      report,
    };
  }

  private getReportEvents(sessionIds: string[]): ReportEventRow[] {
    if (!sessionIds.length) {
      return [];
    }

    return this.db
      .prepare(
        `SELECT ${eventColumns("e")}, s.project_id
         FROM ${SESSION_EVENTS_FROM}
         WHERE ${TRACKED_PROJECT_SQL("s")}
         ORDER BY e.occurred_at ASC, e.id ASC`,
      )
      .all(idListJson(sessionIds)) as unknown as ReportEventRow[];
  }
}
